import { validMarks, type VideoMark } from "./videoMarks.ts";
import {
  detectProbableSlip,
  EXAM_ELIGIBLE,
  extractMultiItemConcepts,
  GLICKO_DEFAULT_RATING,
  GLICKO_DEFAULT_RD,
  GLICKO_DEFAULT_VOLATILITY,
  GLICKO_MAX_RD,
  GLICKO_MIN_RD,
  gradeToRating,
  IS_PBQ,
  isReviewDue,
  normalizeConceptKey,
  normalizeFluency,
  normalizeObjectiveId,
  Pack,
  ratingFromScore,
  scheduleReview,
  updateMastery,
  type AnyResponse,
  type ConceptMastery,
  type ExamReport,
  type ExamSession,
  type Grade,
  type ObjectiveMastery,
  type ReviewCard,
} from "@kenning/core";
import type { MemorySnapshot } from "./memory.ts";
import { MIGRATIONS } from "./migrations.ts";
import type {
  ItemReport,
  ItemReportInput,
  PackSummary,
  RecordResponseInput,
  Repository,
  SqlExecutor,
  StoredResponse,
} from "./repository.ts";

export interface SnapshotImportCounts {
  packs: number;
  responses: number;
  mastery: number;
  conceptMastery: number;
  reviews: number;
  examSessions: number;
  reports: number;
}

const CONCEPT_MISS_WINDOW_MS = 14 * 86_400_000;

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function finiteOr(value: unknown, fallback: number): number {
  if (value === null || value === undefined || value === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function defaultRatingFor(score: number, attempts: number): number {
  return attempts > 0 ? Number(ratingFromScore(score).toFixed(2)) : GLICKO_DEFAULT_RATING;
}

function defaultRdFor(attempts: number): number {
  if (attempts <= 0) return GLICKO_DEFAULT_RD;
  return Number(
    Math.min(GLICKO_MAX_RD, Math.max(GLICKO_MIN_RD, GLICKO_DEFAULT_RD / Math.sqrt(1 + 0.45 * attempts))).toFixed(2),
  );
}

export class SqliteRepository implements Repository {
  private readonly db: SqlExecutor;
  private writeChain: Promise<unknown> = Promise.resolve();

  constructor(db: SqlExecutor) {
    this.db = db;
  }

  /** Serialize multi-statement mutations in-process to prevent interleaved read-modify-write races. */
  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.writeChain.then(fn, fn);
    this.writeChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async init(): Promise<void> {
    return this.serialize(async () => {
      try {
        await this.db.execute(`PRAGMA busy_timeout = 5000`);
        await this.db.execute(`PRAGMA journal_mode = WAL`);
      } catch {
        // Ignore on drivers/in-memory DBs that don't support WAL pragma.
      }
      await this.db.execute(
        `CREATE TABLE IF NOT EXISTS schema_migrations (
          version INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          applied_at TEXT NOT NULL
        )`,
      );
      const applied = await this.db.select<{ version: number }>(
        `SELECT version FROM schema_migrations`,
      );
      const appliedSet = new Set(applied.map((r) => Number(r.version)));

      for (const migration of MIGRATIONS) {
        if (appliedSet.has(migration.version)) continue;
        for (const stmt of migration.statements) {
          const alterMatch = stmt.match(/^\s*ALTER\s+TABLE\s+(\w+)\s+ADD\s+COLUMN\s+(\w+)\b/i);
          if (alterMatch) {
            const [, table, column] = alterMatch;
            const cols = await this.db.select<{ name: string }>(`PRAGMA table_info(${table})`);
            if (cols.some((c) => c.name.toLowerCase() === column!.toLowerCase())) {
              continue;
            }
            try {
              await this.db.execute(stmt);
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              if (!/duplicate column name/i.test(msg)) throw err;
            }
            continue;
          }
          await this.db.execute(stmt);
        }
        if (migration.migrate) {
          await migration.migrate(this.db);
        }
        await this.db.execute(
          `INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES ($1, $2, $3)`,
          [migration.version, migration.name, new Date().toISOString()],
        );
      }
    });
  }

  async upsertPack(pack: Pack): Promise<void> {
    return this.serialize(() => this.upsertPackUnserialized(pack, new Date().toISOString()));
  }

  private async upsertPackUnserialized(pack: Pack, installedAt: string): Promise<void> {
    await this.db.execute(
      `INSERT INTO course_pack (id, version, title, license, cert_name, cert_vendor, raw_json, installed_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT(id) DO UPDATE SET
         version = excluded.version,
         title = excluded.title,
         license = excluded.license,
         cert_name = excluded.cert_name,
         cert_vendor = excluded.cert_vendor,
         raw_json = excluded.raw_json,
         installed_at = excluded.installed_at`,
      [
        pack.id,
        pack.version,
        pack.title,
        pack.license,
        pack.certification.name,
        pack.certification.vendor,
        JSON.stringify(pack),
        installedAt,
      ],
    );

    await this.db.execute(`DELETE FROM blueprint WHERE pack_id = $1`, [pack.id]);
    await this.db.execute(`DELETE FROM domain WHERE pack_id = $1`, [pack.id]);
    await this.db.execute(`DELETE FROM objective WHERE pack_id = $1`, [pack.id]);
    await this.db.execute(`DELETE FROM item WHERE pack_id = $1`, [pack.id]);
    await this.db.execute(`DELETE FROM item_objective WHERE pack_id = $1`, [pack.id]);

    for (const exam of pack.exams) {
      await this.db.execute(
        `INSERT INTO blueprint (pack_id, exam_code, title, max_questions, minutes, scale_min, scale_max, passing_score, pbq_first)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          pack.id,
          exam.code,
          exam.title,
          exam.blueprint.maxQuestions,
          exam.blueprint.minutes,
          exam.blueprint.scale.min,
          exam.blueprint.scale.max,
          exam.blueprint.passingScore,
          exam.blueprint.pbqFirst ? 1 : 0,
        ],
      );
      if (exam.blueprint.domains.length > 0) {
        await this.insertBatch(
          "INSERT INTO domain (pack_id, exam_code, domain_id, title, weight) VALUES",
          exam.blueprint.domains.map((domain) => [
            pack.id,
            exam.code,
            domain.id,
            domain.title,
            domain.weight,
          ]),
          100,
        );
      }
      if (exam.objectives.length > 0) {
        await this.insertBatch(
          "INSERT INTO objective (pack_id, exam_code, objective_id, domain_id, title) VALUES",
          exam.objectives.map((obj) => [pack.id, exam.code, obj.id, obj.domainId, obj.title]),
          100,
        );
      }
    }

    if (pack.items.length > 0) {
      await this.insertBatch(
        "INSERT INTO item (pack_id, id, type, difficulty, exam_eligible, is_pbq, provenance_json, payload_json) VALUES",
        pack.items.map((item) => [
          pack.id,
          item.id,
          item.type,
          item.difficulty,
          EXAM_ELIGIBLE[item.type] ? 1 : 0,
          IS_PBQ[item.type] ? 1 : 0,
          JSON.stringify(item.provenance),
          JSON.stringify(item),
        ]),
        50,
      );

      const itemObjRows: unknown[][] = [];
      for (const item of pack.items) {
        for (const objId of item.objectives) {
          itemObjRows.push([pack.id, item.id, objId]);
        }
      }
      if (itemObjRows.length > 0) {
        await this.insertBatch(
          "INSERT OR IGNORE INTO item_objective (pack_id, item_id, objective_id) VALUES",
          itemObjRows,
          150,
        );
      }
    }
  }

  private async insertBatch(prefixSql: string, rows: unknown[][], chunkSize: number): Promise<void> {
    if (rows.length === 0) return;
    const cols = rows[0]!.length;
    for (let offset = 0; offset < rows.length; offset += chunkSize) {
      const chunk = rows.slice(offset, offset + chunkSize);
      const params: unknown[] = [];
      const placeholders: string[] = [];
      for (const row of chunk) {
        const tuple: string[] = [];
        for (let c = 0; c < cols; c++) {
          params.push(row[c]);
          tuple.push(`$${params.length}`);
        }
        placeholders.push(`(${tuple.join(", ")})`);
      }
      await this.db.execute(`${prefixSql} ${placeholders.join(", ")}`, params);
    }
  }

  async deletePack(packId: string): Promise<void> {
    return this.serialize(async () => {
      await this.db.execute(`DELETE FROM item_objective WHERE pack_id = $1`, [packId]);
      await this.db.execute(`DELETE FROM item WHERE pack_id = $1`, [packId]);
      await this.db.execute(`DELETE FROM objective WHERE pack_id = $1`, [packId]);
      await this.db.execute(`DELETE FROM domain WHERE pack_id = $1`, [packId]);
      await this.db.execute(`DELETE FROM blueprint WHERE pack_id = $1`, [packId]);
      await this.db.execute(`DELETE FROM video_mark WHERE pack_id = $1`, [packId]);
      await this.db.execute(`DELETE FROM response WHERE pack_id = $1`, [packId]);
      await this.db.execute(`DELETE FROM mastery WHERE pack_id = $1`, [packId]);
      await this.db.execute(`DELETE FROM concept_mastery WHERE pack_id = $1`, [packId]);
      await this.db.execute(`DELETE FROM review_schedule WHERE pack_id = $1`, [packId]);
      await this.db.execute(`DELETE FROM exam_session WHERE pack_id = $1`, [packId]);
      await this.db.execute(`DELETE FROM item_report WHERE pack_id = $1`, [packId]);
      await this.db.execute(`DELETE FROM bundled_pack_sync WHERE pack_id = $1`, [packId]);
      await this.db.execute(`DELETE FROM course_pack WHERE id = $1`, [packId]);
    });
  }

  async getPack(packId: string): Promise<Pack | null> {
    const rows = await this.db.select<{ raw_json: string }>(
      `SELECT raw_json FROM course_pack WHERE id = $1`,
      [packId],
    );
    const row = rows[0];
    if (!row) return null;
    try {
      return Pack.parse(JSON.parse(row.raw_json));
    } catch (err) {
      console.warn(`Skipping corrupted pack "${packId}" in local database:`, err);
      return null;
    }
  }

  async listPacks(): Promise<PackSummary[]> {
    const rows = await this.db.select<{
      id: string;
      version: string;
      title: string;
      license: string;
      cert_name: string;
      cert_vendor: string;
      installed_at: string;
      item_count: number;
    }>(
      `SELECT p.id, p.version, p.title, p.license, p.cert_name, p.cert_vendor, p.installed_at,
              (SELECT COUNT(*) FROM item i WHERE i.pack_id = p.id) AS item_count
       FROM course_pack p
       ORDER BY p.installed_at DESC`,
    );
    return rows.map((r) => ({
      id: r.id,
      version: r.version,
      title: r.title,
      license: r.license,
      certName: r.cert_name,
      certVendor: r.cert_vendor,
      itemCount: Number(r.item_count),
      installedAt: r.installed_at,
    }));
  }

  async recordResponse(input: RecordResponseInput): Promise<StoredResponse> {
    return this.serialize(async () => {
      const id = input.id ?? makeId("resp");
      const createdAt = input.createdAt ?? new Date().toISOString();
      const elapsedMs = input.elapsedMs ?? 0;
      const hintUsed = Boolean(input.hintUsed);
      const eliminatedCount = Math.max(0, Math.floor(input.eliminatedCount ?? 0));
      const assist = hintUsed || eliminatedCount > 0 ? { hintOpened: hintUsed, eliminatedCount } : undefined;

      await this.db.execute(
        `INSERT INTO response (id, pack_id, exam_code, exam_session_id, item_id, mode, response_json, grade_json, score, correct, elapsed_ms, hint_used, eliminated_count, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [
          id,
          input.pack.id,
          input.examCode,
          input.examSessionId ?? null,
          input.item.id,
          input.mode,
          JSON.stringify(input.response),
          JSON.stringify(input.grade),
          input.grade.score,
          input.grade.correct ? 1 : 0,
          elapsedMs,
          hintUsed ? 1 : 0,
          eliminatedCount,
          createdAt,
        ],
      );

      // Load previous FSRS card before updating so slip detection can cushion high-stability slips.
      const existingCards = await this.db.select<ReviewRow>(
        `SELECT * FROM review_schedule WHERE pack_id = $1 AND item_id = $2`,
        [input.pack.id, input.item.id],
      );
      const prevCard = existingCards[0] ? rowToReviewCard(existingCards[0]) : null;
      const fluency = elapsedMs > 0 ? normalizeFluency(input.item.type, elapsedMs).fluency : undefined;

      const exam = input.pack.exams.find((e) => e.code === input.examCode) ?? input.pack.exams[0];
      const multiConcepts = exam ? extractMultiItemConcepts(exam, input.pack.items, 2) : new Set<string>();
      const itemConceptKeys = [
        ...new Set(input.item.concepts.map(normalizeConceptKey).filter((k) => multiConcepts.has(k))),
      ];

      let recentConceptMisses = 0;
      if (exam && !input.grade.correct && itemConceptKeys.length > 0) {
        const conceptSet = new Set(itemConceptKeys);
        const matchingItemIds = new Set(
          input.pack.items
            .filter((it) => it.concepts.some((c) => conceptSet.has(normalizeConceptKey(c))))
            .map((it) => it.id),
        );
        const nowMs = Date.parse(createdAt);
        const cutoffIso = Number.isFinite(nowMs)
          ? new Date(nowMs - CONCEPT_MISS_WINDOW_MS).toISOString()
          : "";
        const recentRows = await this.db.select<{ item_id: string }>(
          `SELECT item_id FROM response
           WHERE pack_id = $1 AND exam_code = $2 AND id != $3 AND correct = 0 AND created_at >= $4
           ORDER BY created_at DESC LIMIT 100`,
          [input.pack.id, exam.code, id, cutoffIso],
        );
        for (const row of recentRows) {
          if (matchingItemIds.has(row.item_id)) recentConceptMisses += 1;
        }
      }
      const isSlip = detectProbableSlip(
        prevCard,
        input.grade,
        elapsedMs,
        input.item.type,
        undefined,
        recentConceptMisses,
        { item: input.item, response: input.response, assist },
      );

      let parentPriorRating = GLICKO_DEFAULT_RATING;
      if (exam) {
        const objRatings: number[] = [];
        for (const ref of input.item.objectives) {
          const objId = normalizeObjectiveId(exam, ref);
          if (!objId) continue;
          const existingRows = await this.db.select<{
            score: number;
            attempts: number;
            correct_count: number;
            rating?: number | null;
            rd?: number | null;
            volatility?: number | null;
            fluency?: number | null;
            updated_at: string;
          }>(
            `SELECT score, attempts, correct_count, rating, rd, volatility, fluency, updated_at FROM mastery
             WHERE pack_id = $1 AND exam_code = $2 AND objective_id = $3`,
            [input.pack.id, exam.code, objId],
          );
          const existing = existingRows[0]
            ? {
                score: Number(existingRows[0].score),
                attempts: Number(existingRows[0].attempts),
                correctCount: Number(existingRows[0].correct_count),
                rating: existingRows[0].rating != null ? Number(existingRows[0].rating) : undefined,
                rd: existingRows[0].rd != null ? Number(existingRows[0].rd) : undefined,
                volatility: existingRows[0].volatility != null ? Number(existingRows[0].volatility) : undefined,
                fluency: existingRows[0].fluency != null ? Number(existingRows[0].fluency) : undefined,
                updatedAt: existingRows[0].updated_at,
              }
            : null;
          const next = updateMastery(existing, input.item.difficulty, input.grade.score, input.grade.correct, {
            nowIso: createdAt,
            prevUpdatedAt: existing?.updatedAt,
            assist,
            fluency,
            isSlip,
          });
          objRatings.push(next.rating);
          await this.db.execute(
            `INSERT INTO mastery (pack_id, exam_code, objective_id, score, attempts, correct_count, rating, rd, volatility, fluency, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
             ON CONFLICT(pack_id, exam_code, objective_id) DO UPDATE SET
               score = excluded.score,
               attempts = excluded.attempts,
               correct_count = excluded.correct_count,
               rating = excluded.rating,
               rd = excluded.rd,
               volatility = excluded.volatility,
               fluency = excluded.fluency,
               updated_at = excluded.updated_at`,
            [
              input.pack.id,
              exam.code,
              objId,
              next.score,
              next.attempts,
              next.correctCount,
              next.rating,
              next.rd,
              next.volatility,
              next.fluency,
              createdAt,
            ],
          );
        }

        if (objRatings.length > 0) {
          parentPriorRating = objRatings.reduce((a, b) => a + b, 0) / objRatings.length;
        }

        // Update non-singleton concept mastery (>= 2 items in exam) with parent objective prior.
        for (const concept of itemConceptKeys) {
          const existingRows = await this.db.select<{
            score: number;
            attempts: number;
            correct_count: number;
            lapses?: number | null;
            rating?: number | null;
            rd?: number | null;
            volatility?: number | null;
            fluency?: number | null;
            updated_at: string;
          }>(
            `SELECT score, attempts, correct_count, lapses, rating, rd, volatility, fluency, updated_at
             FROM concept_mastery
             WHERE pack_id = $1 AND exam_code = $2 AND concept = $3`,
            [input.pack.id, exam.code, concept],
          );
          const existing = existingRows[0]
            ? {
                score: Number(existingRows[0].score),
                attempts: Number(existingRows[0].attempts),
                correctCount: Number(existingRows[0].correct_count),
                lapses: existingRows[0].lapses != null ? Number(existingRows[0].lapses) : 0,
                rating: existingRows[0].rating != null ? Number(existingRows[0].rating) : undefined,
                rd: existingRows[0].rd != null ? Number(existingRows[0].rd) : undefined,
                volatility: existingRows[0].volatility != null ? Number(existingRows[0].volatility) : undefined,
                fluency: existingRows[0].fluency != null ? Number(existingRows[0].fluency) : undefined,
                updatedAt: existingRows[0].updated_at,
              }
            : null;
          const next = updateMastery(existing, input.item.difficulty, input.grade.score, input.grade.correct, {
            nowIso: createdAt,
            prevUpdatedAt: existing?.updatedAt,
            assist,
            fluency,
            isSlip,
            priorRating: parentPriorRating,
          });
          const nextLapses = (existing?.lapses ?? 0) + (!input.grade.correct && !isSlip ? 1 : 0);
          await this.db.execute(
            `INSERT INTO concept_mastery (pack_id, exam_code, concept, score, attempts, correct_count, lapses, rating, rd, volatility, fluency, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
             ON CONFLICT(pack_id, exam_code, concept) DO UPDATE SET
               score = excluded.score,
               attempts = excluded.attempts,
               correct_count = excluded.correct_count,
               lapses = excluded.lapses,
               rating = excluded.rating,
               rd = excluded.rd,
               volatility = excluded.volatility,
               fluency = excluded.fluency,
               updated_at = excluded.updated_at`,
            [
              input.pack.id,
              exam.code,
              concept,
              next.score,
              next.attempts,
              next.correctCount,
              nextLapses,
              next.rating,
              next.rd,
              next.volatility,
              next.fluency,
              createdAt,
            ],
          );
        }
      }

      // Update FSRS spaced-repetition schedule for this item with normalized fluency and slip guard.
      const rating = gradeToRating(input.grade, elapsedMs, input.response, {
        itemType: input.item.type,
        assist,
      });
      const nextCard = scheduleReview(prevCard, input.pack.id, input.item.id, rating, createdAt, {
        isSlip,
      });
      await this.upsertReviewCardUnserialized(nextCard);

      return {
        id,
        packId: input.pack.id,
        examCode: input.examCode,
        examSessionId: input.examSessionId ?? null,
        itemId: input.item.id,
        mode: input.mode,
        response: input.response,
        grade: input.grade,
        score: input.grade.score,
        correct: input.grade.correct,
        elapsedMs,
        hintUsed,
        eliminatedCount,
        createdAt,
      };
    });
  }

  async studyActivity(packId: string, examCode: string, today: string) {
    // Keep answer payloads in SQLite. Older days need only a single row each.
    const rows = await this.db.select<{ day: string; reviewed: string | null }>(
      `SELECT DISTINCT date(created_at, 'localtime') AS day,
        CASE WHEN mode = 'review' AND pack_id = $1 AND exam_code = $2
          AND date(created_at, 'localtime') = $3 THEN item_id END AS reviewed
       FROM response`,
      [packId, examCode, today],
    );
    return {
      days: [...new Set(rows.map(r => r.day).filter(Boolean))],
      reviewed: rows.flatMap(r => r.reviewed ? [r.reviewed] : []),
    };
  }

  async listResponses(
    packId: string,
    opts: { examCode?: string; itemId?: string; mode?: string; limit?: number } = {},
  ): Promise<StoredResponse[]> {
    const clauses = ["pack_id = $1"];
    const params: unknown[] = [packId];
    if (opts.examCode) {
      params.push(opts.examCode);
      clauses.push(`exam_code = $${params.length}`);
    }
    if (opts.itemId) {
      params.push(opts.itemId);
      clauses.push(`item_id = $${params.length}`);
    }
    if (opts.mode) {
      params.push(opts.mode);
      clauses.push(`mode = $${params.length}`);
    }
    const limitSql =
      opts.limit !== undefined && Number.isFinite(opts.limit) && opts.limit > 0
        ? ` LIMIT ${Math.max(1, Math.floor(opts.limit))}`
        : "";
    const rows = await this.db.select<{
      id: string;
      pack_id: string;
      exam_code: string;
      exam_session_id: string | null;
      item_id: string;
      mode: StoredResponse["mode"];
      response_json: string;
      grade_json: string;
      score: number;
      correct: number;
      elapsed_ms: number;
      hint_used?: number;
      eliminated_count?: number;
      created_at: string;
    }>(
      `SELECT * FROM response WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC, rowid DESC${limitSql}`,
      params,
    );
    const out: StoredResponse[] = [];
    for (const r of rows) {
      try {
        out.push({
          id: r.id,
          packId: r.pack_id,
          examCode: r.exam_code,
          examSessionId: r.exam_session_id,
          itemId: r.item_id,
          mode: r.mode,
          response: JSON.parse(r.response_json) as AnyResponse,
          grade: JSON.parse(r.grade_json) as Grade,
          score: Number(r.score),
          correct: Boolean(r.correct),
          elapsedMs: Number(r.elapsed_ms),
          hintUsed: Boolean(r.hint_used),
          eliminatedCount: r.eliminated_count != null ? Number(r.eliminated_count) : 0,
          createdAt: r.created_at,
        });
      } catch {
        // Skip corrupted response row instead of breaking the whole history query.
      }
    }
    return out;
  }

  async getLatestGradesByItem(packId: string, examCode?: string): Promise<Record<string, Grade>> {
    const rows = examCode
      ? await this.db.select<{ item_id: string; grade_json: string }>(
          `SELECT item_id, grade_json FROM response WHERE pack_id = $1 AND exam_code = $2 ORDER BY created_at ASC, rowid ASC`,
          [packId, examCode],
        )
      : await this.db.select<{ item_id: string; grade_json: string }>(
          `SELECT item_id, grade_json FROM response WHERE pack_id = $1 ORDER BY created_at ASC, rowid ASC`,
          [packId],
        );
    const out: Record<string, Grade> = {};
    for (const r of rows) {
      try {
        out[r.item_id] = JSON.parse(r.grade_json) as Grade;
      } catch {
        // Skip corrupted grade JSON.
      }
    }
    return out;
  }

  async getMastery(packId: string, examCode: string): Promise<ObjectiveMastery[]> {
    const rows = await this.db.select<{
      pack_id: string;
      exam_code: string;
      objective_id: string;
      score: number;
      attempts: number;
      correct_count: number;
      rating?: number | null;
      rd?: number | null;
      volatility?: number | null;
      fluency?: number | null;
      updated_at: string;
    }>(
      `SELECT * FROM mastery WHERE pack_id = $1 AND exam_code = $2 ORDER BY objective_id ASC`,
      [packId, examCode],
    );
    return rows.map((r) => {
      const score = Number(r.score);
      const attempts = Number(r.attempts);
      return {
        packId: r.pack_id,
        examCode: r.exam_code,
        objectiveId: r.objective_id,
        score,
        attempts,
        correctCount: Number(r.correct_count),
        rating: finiteOr(r.rating, defaultRatingFor(score, attempts)),
        rd: finiteOr(r.rd, defaultRdFor(attempts)),
        volatility: finiteOr(r.volatility, GLICKO_DEFAULT_VOLATILITY),
        fluency: finiteOr(r.fluency, 0.5),
        updatedAt: r.updated_at,
      };
    });
  }

  async upsertMastery(mastery: ObjectiveMastery): Promise<void> {
    return this.serialize(() => this.upsertMasteryUnserialized(mastery));
  }

  private async upsertMasteryUnserialized(mastery: ObjectiveMastery): Promise<void> {
    const score = finiteOr(mastery.score, 0.5);
    const attempts = Math.max(0, Math.floor(finiteOr(mastery.attempts, 0)));
    const correctCount = Math.max(0, Math.floor(finiteOr(mastery.correctCount, 0)));
    await this.db.execute(
      `INSERT INTO mastery (pack_id, exam_code, objective_id, score, attempts, correct_count, rating, rd, volatility, fluency, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT(pack_id, exam_code, objective_id) DO UPDATE SET
         score = excluded.score,
         attempts = excluded.attempts,
         correct_count = excluded.correct_count,
         rating = excluded.rating,
         rd = excluded.rd,
         volatility = excluded.volatility,
         fluency = excluded.fluency,
         updated_at = excluded.updated_at`,
      [
        mastery.packId,
        mastery.examCode,
        mastery.objectiveId,
        score,
        attempts,
        correctCount,
        finiteOr(mastery.rating, defaultRatingFor(score, attempts)),
        finiteOr(mastery.rd, defaultRdFor(attempts)),
        finiteOr(mastery.volatility, GLICKO_DEFAULT_VOLATILITY),
        finiteOr(mastery.fluency, 0.5),
        mastery.updatedAt,
      ],
    );
  }

  async getConceptMastery(packId: string, examCode: string): Promise<ConceptMastery[]> {
    const rows = await this.db.select<{
      pack_id: string;
      exam_code: string;
      concept: string;
      score: number;
      attempts: number;
      correct_count: number;
      lapses?: number | null;
      rating?: number | null;
      rd?: number | null;
      volatility?: number | null;
      fluency?: number | null;
      updated_at: string;
    }>(
      `SELECT * FROM concept_mastery WHERE pack_id = $1 AND exam_code = $2 ORDER BY concept ASC`,
      [packId, examCode],
    );
    return rows.map((r) => {
      const score = Number(r.score);
      const attempts = Number(r.attempts);
      return {
        packId: r.pack_id,
        examCode: r.exam_code,
        concept: r.concept,
        score,
        attempts,
        correctCount: Number(r.correct_count),
        lapses: r.lapses != null ? Number(r.lapses) : 0,
        rating: finiteOr(r.rating, defaultRatingFor(score, attempts)),
        rd: finiteOr(r.rd, defaultRdFor(attempts)),
        volatility: finiteOr(r.volatility, GLICKO_DEFAULT_VOLATILITY),
        fluency: finiteOr(r.fluency, 0.5),
        updatedAt: r.updated_at,
      };
    });
  }

  async upsertConceptMastery(mastery: ConceptMastery): Promise<void> {
    return this.serialize(() => this.upsertConceptMasteryUnserialized(mastery));
  }

  private async upsertConceptMasteryUnserialized(mastery: ConceptMastery): Promise<void> {
    const concept = normalizeConceptKey(mastery.concept);
    const score = finiteOr(mastery.score, 0.5);
    const attempts = Math.max(0, Math.floor(finiteOr(mastery.attempts, 0)));
    const correctCount = Math.max(0, Math.floor(finiteOr(mastery.correctCount, 0)));
    const lapses = Math.max(0, Math.floor(finiteOr(mastery.lapses, 0)));
    await this.db.execute(
      `INSERT INTO concept_mastery (pack_id, exam_code, concept, score, attempts, correct_count, lapses, rating, rd, volatility, fluency, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT(pack_id, exam_code, concept) DO UPDATE SET
         score = excluded.score,
         attempts = excluded.attempts,
         correct_count = excluded.correct_count,
         lapses = excluded.lapses,
         rating = excluded.rating,
         rd = excluded.rd,
         volatility = excluded.volatility,
         fluency = excluded.fluency,
         updated_at = excluded.updated_at`,
      [
        mastery.packId,
        mastery.examCode,
        concept,
        score,
        attempts,
        correctCount,
        lapses,
        finiteOr(mastery.rating, defaultRatingFor(score, attempts)),
        finiteOr(mastery.rd, defaultRdFor(attempts)),
        finiteOr(mastery.volatility, GLICKO_DEFAULT_VOLATILITY),
        finiteOr(mastery.fluency, 0.5),
        mastery.updatedAt,
      ],
    );
  }

  async listReviewSchedule(packId: string): Promise<ReviewCard[]> {
    const rows = await this.db.select<ReviewRow>(
      `SELECT * FROM review_schedule WHERE pack_id = $1 ORDER BY due_at ASC`,
      [packId],
    );
    return rows.map(rowToReviewCard);
  }

  async getDueReviews(packId: string, nowIso = new Date().toISOString()): Promise<ReviewCard[]> {
    const rows = await this.db.select<ReviewRow>(
      `SELECT * FROM review_schedule WHERE pack_id = $1 ORDER BY due_at ASC`,
      [packId],
    );
    return rows
      .map(rowToReviewCard)
      .filter((c) => isReviewDue(c, nowIso))
      .sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt));
  }

  async upsertReviewCard(card: ReviewCard): Promise<void> {
    return this.serialize(() => this.upsertReviewCardUnserialized(card));
  }

  private async upsertReviewCardUnserialized(card: ReviewCard): Promise<void> {
    await this.db.execute(
      `INSERT INTO review_schedule (pack_id, item_id, due_at, stability, difficulty, reps, lapses, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT(pack_id, item_id) DO UPDATE SET
         due_at = excluded.due_at,
         stability = excluded.stability,
         difficulty = excluded.difficulty,
         reps = excluded.reps,
         lapses = excluded.lapses,
         updated_at = excluded.updated_at`,
      [card.packId, card.itemId, card.dueAt, card.stability, card.difficulty, card.reps, card.lapses, card.updatedAt],
    );
  }

  async saveExamSession(session: ExamSession): Promise<void> {
    return this.serialize(() => this.saveExamSessionUnserialized(session));
  }

  private async saveExamSessionUnserialized(session: ExamSession): Promise<void> {
    await this.db.execute(
      `INSERT INTO exam_session (
         id, pack_id, exam_code, status, strict, duration_seconds, remaining_seconds,
         item_ids_json, answers_json, flagged_ids_json, time_per_item_json,
         current_index, report_json, started_at, completed_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
       ON CONFLICT(id) DO UPDATE SET
         status = excluded.status,
         strict = excluded.strict,
         duration_seconds = excluded.duration_seconds,
         remaining_seconds = excluded.remaining_seconds,
         item_ids_json = excluded.item_ids_json,
         answers_json = excluded.answers_json,
         flagged_ids_json = excluded.flagged_ids_json,
         time_per_item_json = excluded.time_per_item_json,
         current_index = excluded.current_index,
         report_json = excluded.report_json,
         completed_at = excluded.completed_at,
         updated_at = excluded.updated_at`,
      [
        session.id,
        session.packId,
        session.examCode,
        session.status,
        session.strict ? 1 : 0,
        session.durationSeconds,
        session.remainingSeconds,
        JSON.stringify(session.itemIds),
        JSON.stringify(session.answers),
        JSON.stringify(session.flaggedIds),
        JSON.stringify(session.timePerItemMs),
        session.currentIndex,
        session.report ? JSON.stringify(session.report) : null,
        session.startedAt,
        session.completedAt,
        session.updatedAt,
      ],
    );
  }

  async deleteExamSession(sessionId: string): Promise<void> {
    return this.serialize(async () => {
      await this.db.execute(`DELETE FROM exam_session WHERE id = $1`, [sessionId]);
    });
  }

  async getExamSession(sessionId: string): Promise<ExamSession | null> {
    const rows = await this.db.select<ExamSessionRow>(
      `SELECT * FROM exam_session WHERE id = $1`,
      [sessionId],
    );
    const row = rows[0];
    if (!row) return null;
    try {
      return rowToExamSession(row);
    } catch {
      return null;
    }
  }

  async listExamSessions(packId: string, examCode?: string): Promise<ExamSession[]> {
    const rows = examCode
      ? await this.db.select<ExamSessionRow>(
          `SELECT * FROM exam_session WHERE pack_id = $1 AND exam_code = $2 ORDER BY started_at DESC`,
          [packId, examCode],
        )
      : await this.db.select<ExamSessionRow>(
          `SELECT * FROM exam_session WHERE pack_id = $1 ORDER BY started_at DESC`,
          [packId],
        );
    const out: ExamSession[] = [];
    for (const r of rows) {
      try {
        out.push(rowToExamSession(r));
      } catch {
        // Skip corrupted session row.
      }
    }
    return out;
  }

  async reportItem(input: ItemReportInput): Promise<ItemReport> {
    return this.serialize(() => this.reportItemUnserialized(input));
  }

  private async reportItemUnserialized(input: ItemReportInput): Promise<ItemReport> {
    const report: ItemReport = {
      id: input.id ?? makeId("rpt"),
      packId: input.packId,
      itemId: input.itemId,
      reason: input.reason,
      note: input.note,
      createdAt: input.createdAt ?? new Date().toISOString(),
    };
    await this.db.execute(
      `INSERT INTO item_report (id, pack_id, item_id, reason, note, created_at) VALUES ($1, $2, $3, $4, $5, $6)`,
      [report.id, report.packId, report.itemId, report.reason, report.note, report.createdAt],
    );
    return report;
  }

  async deleteItemReport(reportId: string): Promise<void> {
    return this.serialize(async () => {
      await this.db.execute(`DELETE FROM item_report WHERE id = $1`, [reportId]);
    });
  }

  async listItemReports(packId: string): Promise<ItemReport[]> {
    const rows = await this.db.select<{
      id: string;
      pack_id: string;
      item_id: string;
      reason: ItemReport["reason"];
      note: string;
      created_at: string;
    }>(`SELECT * FROM item_report WHERE pack_id = $1 ORDER BY created_at DESC`, [packId]);
    return rows.map((r) => ({
      id: r.id,
      packId: r.pack_id,
      itemId: r.item_id,
      reason: r.reason,
      note: r.note,
      createdAt: r.created_at,
    }));
  }

  async getBundledPackHash(packId: string): Promise<string | null> {
    const rows = await this.db.select<{ content_hash: string }>(
      `SELECT content_hash FROM bundled_pack_sync WHERE pack_id = $1`,
      [packId],
    );
    return rows[0]?.content_hash ?? null;
  }

  async setBundledPackHash(packId: string, version: string, contentHash: string): Promise<void> {
    return this.serialize(() => this.setBundledPackHashUnserialized(packId, version, contentHash));
  }

  private async setBundledPackHashUnserialized(packId: string, version: string, contentHash: string): Promise<void> {
    await this.db.execute(
      `INSERT INTO bundled_pack_sync (pack_id, version, content_hash, synced_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT(pack_id) DO UPDATE SET
         version = excluded.version,
         content_hash = excluded.content_hash,
         synced_at = excluded.synced_at`,
      [packId, version, contentHash, new Date().toISOString()],
    );
  }

  async getMeta(key: string): Promise<string | null> {
    const rows = await this.db.select<{ value: string }>(
      `SELECT value FROM app_meta WHERE key = $1`,
      [key],
    );
    return rows[0]?.value ?? null;
  }

  async setMeta(key: string, value: string): Promise<void> {
    return this.serialize(async () => {
      await this.db.execute(
        `INSERT INTO app_meta (key, value, updated_at)
         VALUES ($1, $2, $3)
         ON CONFLICT(key) DO UPDATE SET
           value = excluded.value,
           updated_at = excluded.updated_at`,
        [key, value, new Date().toISOString()],
      );
    });
  }

  private async readVideoMarks(scope?: [string, string]): Promise<VideoMark[]> {
    const rows = await this.db.select<Omit<VideoMark, "watched" | "saved"> & { watched: number; saved: number }>(
      `SELECT pack_id AS packId, exam_code AS examCode, objective_id AS objectiveId,
        resource_id AS resourceId, clip, saved, watched FROM video_mark` +
        (scope ? " WHERE pack_id = $1 AND exam_code = $2" : ""), scope ?? []);
    return rows.map(row => ({ ...row, saved: !!row.saved, watched: !!row.watched }));
  }

  listVideoMarks(packId: string, examCode: string): Promise<VideoMark[]> {
    return this.readVideoMarks([packId, examCode]);
  }

  private async writeVideoMark(m: VideoMark): Promise<void> {
    const key = [m.packId, m.examCode, m.objectiveId, m.resourceId];
    if (!m.saved && !m.watched) {
      await this.db.execute(`DELETE FROM video_mark WHERE pack_id=$1 AND exam_code=$2 AND objective_id=$3 AND resource_id=$4`, key);
      return;
    }
    await this.db.execute(
      `INSERT OR REPLACE INTO video_mark (pack_id, exam_code, objective_id, resource_id, clip, saved, watched)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`, [...key, m.clip, Number(m.saved), Number(m.watched)]);
  }

  setVideoMark(mark: VideoMark): Promise<void> {
    return this.serialize(() => this.writeVideoMark(mark));
  }

  clearVideoMarks(): Promise<void> {
    return this.serialize(async () => { await this.db.execute("DELETE FROM video_mark"); });
  }

  async resetStudyProgress(opts?: { packId?: string; examCode?: string }): Promise<void> {
    return this.serialize(async () => {
      if (opts?.packId && opts.examCode) {
        await this.db.execute(`DELETE FROM video_mark WHERE pack_id = $1 AND exam_code = $2`, [opts.packId, opts.examCode]);
        await this.db.execute(`DELETE FROM response WHERE pack_id = $1 AND exam_code = $2`, [opts.packId, opts.examCode]);
        await this.db.execute(`DELETE FROM mastery WHERE pack_id = $1 AND exam_code = $2`, [opts.packId, opts.examCode]);
        await this.db.execute(`DELETE FROM concept_mastery WHERE pack_id = $1 AND exam_code = $2`, [opts.packId, opts.examCode]);
        await this.db.execute(`DELETE FROM exam_session WHERE pack_id = $1 AND exam_code = $2`, [opts.packId, opts.examCode]);
      } else if (opts?.packId) {
        await this.db.execute(`DELETE FROM video_mark WHERE pack_id = $1`, [opts.packId]);
        await this.db.execute(`DELETE FROM response WHERE pack_id = $1`, [opts.packId]);
        await this.db.execute(`DELETE FROM mastery WHERE pack_id = $1`, [opts.packId]);
        await this.db.execute(`DELETE FROM concept_mastery WHERE pack_id = $1`, [opts.packId]);
        await this.db.execute(`DELETE FROM review_schedule WHERE pack_id = $1`, [opts.packId]);
        await this.db.execute(`DELETE FROM exam_session WHERE pack_id = $1`, [opts.packId]);
      } else {
        await this.db.execute(`DELETE FROM video_mark`);
        await this.db.execute(`DELETE FROM response`);
        await this.db.execute(`DELETE FROM mastery`);
        await this.db.execute(`DELETE FROM concept_mastery`);
        await this.db.execute(`DELETE FROM review_schedule`);
        await this.db.execute(`DELETE FROM exam_session`);
      }
    });
  }

  async exportSnapshot(): Promise<Record<string, unknown>> {
    const packRows = await this.db.select<{ id: string; raw_json: string; installed_at: string }>(
      `SELECT id, raw_json, installed_at FROM course_pack`,
    );
    const packs: Record<string, { pack: Pack; installedAt: string }> = {};
    for (const r of packRows) {
      try {
        packs[r.id] = { pack: Pack.parse(JSON.parse(r.raw_json)), installedAt: r.installed_at };
      } catch {
        // skip corrupt pack
      }
    }

    const respRows = await this.db.select<{
      id: string;
      pack_id: string;
      exam_code: string;
      exam_session_id: string | null;
      item_id: string;
      mode: StoredResponse["mode"];
      response_json: string;
      grade_json: string;
      score: number;
      correct: number;
      elapsed_ms: number;
      hint_used?: number;
      eliminated_count?: number;
      created_at: string;
    }>(`SELECT * FROM response ORDER BY created_at ASC, rowid ASC`);
    const responses: StoredResponse[] = [];
    for (const r of respRows) {
      try {
        responses.push({
          id: r.id,
          packId: r.pack_id,
          examCode: r.exam_code,
          examSessionId: r.exam_session_id,
          itemId: r.item_id,
          mode: r.mode,
          response: JSON.parse(r.response_json) as AnyResponse,
          grade: JSON.parse(r.grade_json) as Grade,
          score: Number(r.score),
          correct: Boolean(r.correct),
          elapsedMs: Number(r.elapsed_ms),
          hintUsed: Boolean(r.hint_used),
          eliminatedCount: r.eliminated_count != null ? Number(r.eliminated_count) : 0,
          createdAt: r.created_at,
        });
      } catch {
        // skip corrupt response
      }
    }

    const masteryRows = await this.db.select<{
      pack_id: string;
      exam_code: string;
      objective_id: string;
      score: number;
      attempts: number;
      correct_count: number;
      rating?: number | null;
      rd?: number | null;
      volatility?: number | null;
      fluency?: number | null;
      updated_at: string;
    }>(`SELECT * FROM mastery`);
    const mastery: Record<string, ObjectiveMastery> = {};
    for (const r of masteryRows) {
      const score = Number(r.score);
      const attempts = Number(r.attempts);
      mastery[`${r.pack_id}::${r.exam_code}::${r.objective_id}`] = {
        packId: r.pack_id,
        examCode: r.exam_code,
        objectiveId: r.objective_id,
        score,
        attempts,
        correctCount: Number(r.correct_count),
        rating: finiteOr(r.rating, defaultRatingFor(score, attempts)),
        rd: finiteOr(r.rd, defaultRdFor(attempts)),
        volatility: finiteOr(r.volatility, GLICKO_DEFAULT_VOLATILITY),
        fluency: finiteOr(r.fluency, 0.5),
        updatedAt: r.updated_at,
      };
    }

    const conceptRows = await this.db.select<{
      pack_id: string;
      exam_code: string;
      concept: string;
      score: number;
      attempts: number;
      correct_count: number;
      lapses?: number | null;
      rating?: number | null;
      rd?: number | null;
      volatility?: number | null;
      fluency?: number | null;
      updated_at: string;
    }>(`SELECT * FROM concept_mastery`);
    const conceptMastery: Record<string, ConceptMastery> = {};
    for (const r of conceptRows) {
      const score = Number(r.score);
      const attempts = Number(r.attempts);
      conceptMastery[`${r.pack_id}::${r.exam_code}::${r.concept}`] = {
        packId: r.pack_id,
        examCode: r.exam_code,
        concept: r.concept,
        score,
        attempts,
        correctCount: Number(r.correct_count),
        lapses: r.lapses != null ? Number(r.lapses) : 0,
        rating: finiteOr(r.rating, defaultRatingFor(score, attempts)),
        rd: finiteOr(r.rd, defaultRdFor(attempts)),
        volatility: finiteOr(r.volatility, GLICKO_DEFAULT_VOLATILITY),
        fluency: finiteOr(r.fluency, 0.5),
        updatedAt: r.updated_at,
      };
    }

    const reviewRows = await this.db.select<ReviewRow>(`SELECT * FROM review_schedule`);
    const reviews: Record<string, ReviewCard> = {};
    for (const r of reviewRows) {
      reviews[`${r.pack_id}::${r.item_id}`] = rowToReviewCard(r);
    }

    const sessionRows = await this.db.select<ExamSessionRow>(`SELECT * FROM exam_session`);
    const examSessions: Record<string, ExamSession> = {};
    for (const r of sessionRows) {
      try {
        examSessions[r.id] = rowToExamSession(r);
      } catch {
        // skip corrupt session
      }
    }

    const reportRows = await this.db.select<{
      id: string;
      pack_id: string;
      item_id: string;
      reason: ItemReport["reason"];
      note: string;
      created_at: string;
    }>(`SELECT * FROM item_report`);
    const reports: ItemReport[] = reportRows.map((r) => ({
      id: r.id,
      packId: r.pack_id,
      itemId: r.item_id,
      reason: r.reason,
      note: r.note,
      createdAt: r.created_at,
    }));

    const syncRows = await this.db.select<{ pack_id: string; version: string; content_hash: string; synced_at: string }>(
      `SELECT pack_id, version, content_hash, synced_at FROM bundled_pack_sync`,
    );
    const bundledSync: Record<string, { version: string; contentHash: string; syncedAt: string }> = {};
    for (const r of syncRows) {
      bundledSync[r.pack_id] = { version: r.version, contentHash: r.content_hash, syncedAt: r.synced_at };
    }

    return {
      format: "kenning.backup.v1",
      exportedAt: new Date().toISOString(),
      packs,
      responses,
      mastery,
      conceptMastery,
      reviews,
      examSessions,
      reports,
      bundledSync,
      videoMarks: await this.readVideoMarks(),
    };
  }

  async hasAnyData(): Promise<boolean> {
    const rows = await this.db.select<{ has_data: number }>(
      `SELECT (
         EXISTS(SELECT 1 FROM course_pack) OR
         EXISTS(SELECT 1 FROM response) OR
         EXISTS(SELECT 1 FROM mastery) OR
         EXISTS(SELECT 1 FROM concept_mastery) OR
         EXISTS(SELECT 1 FROM review_schedule) OR
         EXISTS(SELECT 1 FROM exam_session) OR
         EXISTS(SELECT 1 FROM item_report)
       ) AS has_data`,
    );
    return Boolean(rows[0]?.has_data);
  }

  /**
   * Idempotently import a raw MemoryRepository snapshot (e.g. from localStorage) into SQLite
   * without recomputing mastery or FSRS schedules. Legacy mastery entries missing Glicko-2
   * rating/rd fields are backfilled from score/attempts so adaptive scoring does not reset.
   */
  async importSnapshot(snapshot: Partial<MemorySnapshot>): Promise<SnapshotImportCounts> {
    return this.serialize(async () => {
      const counts: SnapshotImportCounts = {
        packs: 0,
        responses: 0,
        mastery: 0,
        conceptMastery: 0,
        reviews: 0,
        examSessions: 0,
        reports: 0,
      };

      const isPlainObject = (v: unknown): v is Record<string, unknown> =>
        Boolean(v && typeof v === "object" && !Array.isArray(v));
      const isNonEmptyString = (v: unknown): v is string => typeof v === "string" && v.length > 0;
      const nowIso = new Date().toISOString();

      const packEntries = isPlainObject(snapshot.packs) ? Object.values(snapshot.packs) : [];
      for (const entry of packEntries) {
        if (!isPlainObject(entry) || !entry.pack) continue;
        const parsed = Pack.safeParse(entry.pack);
        if (!parsed.success) continue;
        const installedAt = isNonEmptyString(entry.installedAt) ? entry.installedAt : nowIso;
        await this.upsertPackUnserialized(parsed.data, installedAt);
        counts.packs++;
      }

      for (const mark of validMarks(snapshot.videoMarks)) await this.writeVideoMark(mark);

      const rawResponses = Array.isArray(snapshot.responses) ? snapshot.responses : [];
      const validResponses = rawResponses.filter(
        (r): r is StoredResponse =>
          isPlainObject(r) &&
          isNonEmptyString(r.id) &&
          isNonEmptyString(r.packId) &&
          isNonEmptyString(r.examCode) &&
          isNonEmptyString(r.itemId) &&
          isNonEmptyString(r.mode) &&
          isNonEmptyString(r.createdAt) &&
          r.response != null &&
          r.grade != null,
      );
      if (validResponses.length > 0) {
        await this.insertBatch(
          `INSERT OR IGNORE INTO response (id, pack_id, exam_code, exam_session_id, item_id, mode, response_json, grade_json, score, correct, elapsed_ms, hint_used, eliminated_count, created_at) VALUES`,
          validResponses.map((r) => [
            r.id,
            r.packId,
            r.examCode,
            isNonEmptyString(r.examSessionId) ? r.examSessionId : null,
            r.itemId,
            r.mode,
            JSON.stringify(r.response),
            JSON.stringify(r.grade),
            finiteOr(r.score, r.correct ? 1 : 0),
            r.correct ? 1 : 0,
            Math.max(0, Math.floor(finiteOr(r.elapsedMs, 0))),
            r.hintUsed ? 1 : 0,
            Math.max(0, Math.floor(finiteOr(r.eliminatedCount, 0))),
            r.createdAt,
          ]),
          50,
        );
        counts.responses = validResponses.length;
      }

      const masteryEntries = isPlainObject(snapshot.mastery) ? Object.values(snapshot.mastery) : [];
      for (const m of masteryEntries) {
        if (
          !isPlainObject(m) ||
          !isNonEmptyString(m.packId) ||
          !isNonEmptyString(m.examCode) ||
          !isNonEmptyString(m.objectiveId)
        ) {
          continue;
        }
        const score = finiteOr(m.score, 0.5);
        const attempts = Math.max(0, Math.floor(finiteOr(m.attempts, 0)));
        const correctCount = Math.max(0, Math.floor(finiteOr(m.correctCount, 0)));
        await this.upsertMasteryUnserialized({
          packId: m.packId,
          examCode: m.examCode,
          objectiveId: m.objectiveId,
          score,
          attempts,
          correctCount,
          rating: finiteOr(m.rating, defaultRatingFor(score, attempts)),
          rd: finiteOr(m.rd, defaultRdFor(attempts)),
          volatility: finiteOr(m.volatility, GLICKO_DEFAULT_VOLATILITY),
          fluency: finiteOr(m.fluency, 0.5),
          updatedAt: isNonEmptyString(m.updatedAt) ? m.updatedAt : nowIso,
        });
        counts.mastery++;
      }

      const conceptEntries = isPlainObject(snapshot.conceptMastery) ? Object.values(snapshot.conceptMastery) : [];
      for (const cm of conceptEntries) {
        if (
          !isPlainObject(cm) ||
          !isNonEmptyString(cm.packId) ||
          !isNonEmptyString(cm.examCode) ||
          !isNonEmptyString(cm.concept)
        ) {
          continue;
        }
        const score = finiteOr(cm.score, 0.5);
        const attempts = Math.max(0, Math.floor(finiteOr(cm.attempts, 0)));
        const correctCount = Math.max(0, Math.floor(finiteOr(cm.correctCount, 0)));
        const lapses = Math.max(0, Math.floor(finiteOr(cm.lapses, 0)));
        await this.upsertConceptMasteryUnserialized({
          packId: cm.packId,
          examCode: cm.examCode,
          concept: cm.concept,
          score,
          attempts,
          correctCount,
          lapses,
          rating: finiteOr(cm.rating, defaultRatingFor(score, attempts)),
          rd: finiteOr(cm.rd, defaultRdFor(attempts)),
          volatility: finiteOr(cm.volatility, GLICKO_DEFAULT_VOLATILITY),
          fluency: finiteOr(cm.fluency, 0.5),
          updatedAt: isNonEmptyString(cm.updatedAt) ? cm.updatedAt : nowIso,
        });
        counts.conceptMastery++;
      }

      const reviewEntries = isPlainObject(snapshot.reviews) ? Object.values(snapshot.reviews) : [];
      for (const card of reviewEntries) {
        if (
          !isPlainObject(card) ||
          !isNonEmptyString(card.packId) ||
          !isNonEmptyString(card.itemId) ||
          !isNonEmptyString(card.dueAt)
        ) {
          continue;
        }
        await this.upsertReviewCardUnserialized({
          packId: card.packId,
          itemId: card.itemId,
          dueAt: card.dueAt,
          stability: Math.max(0, finiteOr(card.stability, 1)),
          difficulty: Math.max(1, finiteOr(card.difficulty, 5)),
          reps: Math.max(0, Math.floor(finiteOr(card.reps, 0))),
          lapses: Math.max(0, Math.floor(finiteOr(card.lapses, 0))),
          updatedAt: isNonEmptyString(card.updatedAt) ? card.updatedAt : card.dueAt,
        });
        counts.reviews++;
      }

      const validStatuses = new Set<ExamSession["status"]>(["in_progress", "completed", "abandoned"]);
      const sessionEntries = isPlainObject(snapshot.examSessions) ? Object.values(snapshot.examSessions) : [];
      for (const session of sessionEntries) {
        if (
          !isPlainObject(session) ||
          !isNonEmptyString(session.id) ||
          !isNonEmptyString(session.packId) ||
          !isNonEmptyString(session.examCode) ||
          !isNonEmptyString(session.startedAt) ||
          !validStatuses.has(session.status as ExamSession["status"])
        ) {
          continue;
        }
        await this.saveExamSessionUnserialized({
          id: session.id,
          packId: session.packId,
          examCode: session.examCode,
          status: session.status as ExamSession["status"],
          strict: Boolean(session.strict),
          durationSeconds: Math.max(0, Math.floor(finiteOr(session.durationSeconds, 0))),
          remainingSeconds: Math.max(0, Math.floor(finiteOr(session.remainingSeconds, 0))),
          itemIds: Array.isArray(session.itemIds) ? (session.itemIds as string[]) : [],
          answers: isPlainObject(session.answers) ? (session.answers as ExamSession["answers"]) : {},
          flaggedIds: Array.isArray(session.flaggedIds) ? (session.flaggedIds as string[]) : [],
          timePerItemMs: isPlainObject(session.timePerItemMs)
            ? (session.timePerItemMs as Record<string, number>)
            : {},
          currentIndex: Math.max(0, Math.floor(finiteOr(session.currentIndex, 0))),
          report: isPlainObject(session.report) ? (session.report as unknown as ExamSession["report"]) : null,
          startedAt: session.startedAt,
          completedAt: isNonEmptyString(session.completedAt) ? session.completedAt : null,
          updatedAt: isNonEmptyString(session.updatedAt) ? session.updatedAt : session.startedAt,
        });
        counts.examSessions++;
      }

      const rawReports = Array.isArray(snapshot.reports) ? snapshot.reports : [];
      const validReports = rawReports.filter(
        (r): r is ItemReport =>
          isPlainObject(r) &&
          isNonEmptyString(r.id) &&
          isNonEmptyString(r.packId) &&
          isNonEmptyString(r.itemId) &&
          isNonEmptyString(r.reason),
      );
      if (validReports.length > 0) {
        await this.insertBatch(
          `INSERT OR IGNORE INTO item_report (id, pack_id, item_id, reason, note, created_at) VALUES`,
          validReports.map((r) => [
            r.id,
            r.packId,
            r.itemId,
            r.reason,
            typeof r.note === "string" ? r.note : "",
            isNonEmptyString(r.createdAt) ? r.createdAt : nowIso,
          ]),
          100,
        );
        counts.reports = validReports.length;
      }

      if (isPlainObject(snapshot.bundledSync)) {
        for (const [packId, entry] of Object.entries(snapshot.bundledSync)) {
          if (
            !isNonEmptyString(packId) ||
            !isPlainObject(entry) ||
            !isNonEmptyString(entry.version) ||
            !isNonEmptyString(entry.contentHash)
          ) {
            continue;
          }
          await this.setBundledPackHashUnserialized(packId, entry.version, entry.contentHash);
        }
      }

      return counts;
    });
  }
}

interface ExamSessionRow {
  id: string;
  pack_id: string;
  exam_code: string;
  status: ExamSession["status"];
  strict: number;
  duration_seconds: number;
  remaining_seconds: number;
  item_ids_json: string;
  answers_json: string;
  flagged_ids_json: string;
  time_per_item_json: string;
  current_index: number;
  report_json: string | null;
  started_at: string;
  completed_at: string | null;
  updated_at: string;
}

function rowToExamSession(r: ExamSessionRow): ExamSession {
  return {
    id: r.id,
    packId: r.pack_id,
    examCode: r.exam_code,
    status: r.status,
    strict: Boolean(r.strict),
    durationSeconds: Number(r.duration_seconds),
    remainingSeconds: Number(r.remaining_seconds),
    itemIds: JSON.parse(r.item_ids_json) as string[],
    answers: JSON.parse(r.answers_json) as Record<string, AnyResponse>,
    flaggedIds: JSON.parse(r.flagged_ids_json) as string[],
    timePerItemMs: JSON.parse(r.time_per_item_json) as Record<string, number>,
    currentIndex: Number(r.current_index),
    startedAt: r.started_at,
    completedAt: r.completed_at,
    updatedAt: r.updated_at,
    report: r.report_json ? (JSON.parse(r.report_json) as ExamReport) : null,
  };
}

interface ReviewRow {
  pack_id: string;
  item_id: string;
  due_at: string;
  stability: number;
  difficulty: number;
  reps: number;
  lapses: number;
  updated_at: string;
}

function rowToReviewCard(r: ReviewRow): ReviewCard {
  return {
    packId: r.pack_id,
    itemId: r.item_id,
    dueAt: r.due_at,
    stability: Number(r.stability),
    difficulty: Number(r.difficulty),
    reps: Number(r.reps),
    lapses: Number(r.lapses),
    updatedAt: r.updated_at,
  };
}
