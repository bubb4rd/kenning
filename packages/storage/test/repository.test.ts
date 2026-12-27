import initSqlJs, { type Database } from "sql.js";
import { describe, expect, it } from "vitest";
import { buildExamSimulation, checkPack, grade, Pack, ratingFromScore, scoreExamSession } from "@kenning/core";
import raw from "../../../packs/secplus-701/pack.json";
import {
  DEFAULT_MEMORY_STORAGE_KEY,
  LOCAL_STORAGE_MIGRATION_META_KEY,
  MIGRATIONS,
  MemoryRepository,
  migrateLocalStorageToSqlite,
  SqliteRepository,
  syncBundledPack,
  type KeyValueStore,
  type Repository,
  type SqlExecutor,
} from "../src/index.ts";

const pack = Pack.parse(raw);

/** Adapts sql.js (real SQLite compiled to WASM) to SqlExecutor, matching @tauri-apps/plugin-sql's $1..$n syntax. */
class SqlJsExecutor implements SqlExecutor {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  private bindMap(params?: unknown[]): Record<string, string | number | null | Uint8Array> | undefined {
    if (!params || params.length === 0) return undefined;
    const obj: Record<string, string | number | null | Uint8Array> = {};
    params.forEach((v, i) => {
      obj[`$${i + 1}`] = v === undefined ? null : (v as string | number | null | Uint8Array);
    });
    return obj;
  }

  async execute(sql: string, params?: unknown[]): Promise<{ rowsAffected: number; lastInsertId?: number }> {
    const stmt = this.db.prepare(sql);
    try {
      const bind = this.bindMap(params);
      if (bind) stmt.bind(bind);
      stmt.step();
      return { rowsAffected: this.db.getRowsModified() };
    } finally {
      stmt.free();
    }
  }

  async select<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> {
    const stmt = this.db.prepare(sql);
    const out: T[] = [];
    try {
      const bind = this.bindMap(params);
      if (bind) stmt.bind(bind);
      while (stmt.step()) {
        out.push(stmt.getAsObject() as T);
      }
      return out;
    } finally {
      stmt.free();
    }
  }
}

function runRepositoryContract(name: string, factory: () => Promise<Repository>) {
  describe(`${name} repository contract`, () => {
    it("keeps video marks through backup and separates exams, resets and removal", async () => {
      const repo = await factory();
      await repo.init();
      const mark = { packId: "multi", examCode: "one", objectiveId: "1.1", resourceId: "video",
        clip: "clip", watched: true, saved: false };
      await repo.setVideoMark(mark);
      await repo.setVideoMark({ ...mark, examCode: "two", saved: true });
      const backup = await repo.exportSnapshot!();
      await repo.clearVideoMarks();
      expect(await repo.listVideoMarks("multi", "two")).toEqual([]);
      await repo.importSnapshot!(backup);
      expect(await repo.listVideoMarks("multi", "one")).toEqual([mark]);
      await repo.resetStudyProgress!({ packId: "multi", examCode: "one" });
      expect(await repo.listVideoMarks("multi", "one")).toEqual([]);
      expect(await repo.listVideoMarks("multi", "two")).toHaveLength(1);
      await repo.deletePack("multi");
      expect(await repo.listVideoMarks("multi", "two")).toEqual([]);
    });

    it("upserts and retrieves packs idempotently", async () => {
      const repo = await factory();
      await repo.init();
      await repo.init(); // idempotent migrations

      await repo.upsertPack(pack);
      const loaded = await repo.getPack(pack.id);
      expect(loaded?.id).toBe(pack.id);
      expect(loaded?.items).toHaveLength(pack.items.length);

      const summaries = await repo.listPacks();
      expect(summaries).toHaveLength(1);
      expect(summaries[0]).toMatchObject({ id: pack.id, itemCount: pack.items.length });
    });

    it("groups study days across exams but counts a repeated review only once for its exam", async () => {
      const repo = await factory();
      await repo.init();
      await repo.upsertPack(pack);
      const item = pack.items.find(i => i.type === "mcq.single")!;
      if (item.type !== "mcq.single") throw new Error("unreachable");
      const response = { choice: item.answer };
      const attempt = { pack, examCode: "SY0-701", item, response, grade: grade(item, response), elapsedMs: 1000 };
      const createdAt = new Date(2026, 11, 20, 12).toISOString();
      await repo.recordResponse({ ...attempt, mode: "practice", createdAt: new Date(2026, 11, 19, 12).toISOString() });
      await repo.recordResponse({ ...attempt, mode: "review", createdAt });
      await repo.recordResponse({ ...attempt, mode: "review", createdAt });
      const result = await repo.studyActivity(pack.id, "SY0-701", "2026-12-20");
      expect(result.days.sort()).toEqual(["2026-12-19", "2026-12-20"]);
      expect(result.reviewed).toEqual([item.id]);
      expect((await repo.studyActivity(pack.id, "other", "2026-12-20")).reviewed).toEqual([]);
      expect((await repo.studyActivity(pack.id, "SY0-701", "2026-12-19")).reviewed).toEqual([]);
    });

    it("records responses, returns latest grades, and updates objective mastery", async () => {
      const repo = await factory();
      await repo.init();
      await repo.upsertPack(pack);

      const mcq = pack.items.find((i) => i.type === "mcq.single")!;
      if (mcq.type !== "mcq.single") throw new Error("unreachable");

      const wrongResp = { choice: mcq.choices.find((c) => c.id !== mcq.answer)!.id };
      const wrongGrade = grade(mcq, wrongResp);
      await repo.recordResponse({
        pack,
        examCode: "SY0-701",
        item: mcq,
        mode: "practice",
        response: wrongResp,
        grade: wrongGrade,
        elapsedMs: 12000,
        createdAt: "2026-11-26T10:00:00Z",
      });

      const rightResp = { choice: mcq.answer };
      const rightGrade = grade(mcq, rightResp);
      await repo.recordResponse({
        pack,
        examCode: "SY0-701",
        item: mcq,
        mode: "practice",
        response: rightResp,
        grade: rightGrade,
        elapsedMs: 8000,
        createdAt: "2026-11-26T10:01:00Z",
      });

      const latest = await repo.getLatestGradesByItem(pack.id);
      expect(latest[mcq.id]?.correct).toBe(true);

      const history = await repo.listResponses(pack.id, { itemId: mcq.id });
      expect(history).toHaveLength(2);
      expect(history[0]?.correct).toBe(true); // newest first

      const masteries = await repo.getMastery(pack.id, "SY0-701");
      const objMastery = masteries.find((m) => m.objectiveId === mcq.objectives[0]);
      expect(objMastery).toMatchObject({ attempts: 2, correctCount: 1 });
    });

    it("persists and updates exam sessions including flagged items and reports", async () => {
      const repo = await factory();
      await repo.init();
      await repo.upsertPack(pack);

      const session = buildExamSimulation(pack, "SY0-701", { seed: 9, strict: true });
      await repo.saveExamSession(session);

      const reloaded = await repo.getExamSession(session.id);
      expect(reloaded).toEqual(session);

      // Update with answers, flag, and final report
      session.flaggedIds = [session.itemIds[0]!];
      session.remainingSeconds -= 90;
      session.status = "completed";
      session.completedAt = "2026-11-26T11:00:00Z";
      session.report = scoreExamSession(pack, session);
      await repo.saveExamSession(session);

      const listed = await repo.listExamSessions(pack.id, "SY0-701");
      expect(listed).toHaveLength(1);
      expect(listed[0]?.status).toBe("completed");
      expect(listed[0]?.flaggedIds).toEqual([session.itemIds[0]]);
      expect(listed[0]?.report?.isEstimate).toBe(true);
    });

    it("stores and lists item reports", async () => {
      const repo = await factory();
      await repo.init();
      await repo.reportItem({
        packId: pack.id,
        itemId: pack.items[0]!.id,
        reason: "ambiguous",
        note: "Clarify subnet CIDR in scenario",
      });
      const reports = await repo.listItemReports(pack.id);
      expect(reports).toHaveLength(1);
      expect(reports[0]?.reason).toBe("ambiguous");
    });

    it("schedules FSRS reviews automatically on responses and queries due cards", async () => {
      const repo = await factory();
      await repo.init();
      await repo.upsertPack(pack);

      const mcq = pack.items.find((i) => i.type === "mcq.single")!;
      if (mcq.type !== "mcq.single") throw new Error("unreachable");
      const wrongResp = { choice: mcq.choices.find((c) => c.id !== mcq.answer)!.id };
      await repo.recordResponse({
        pack,
        examCode: "SY0-701",
        item: mcq,
        mode: "practice",
        response: wrongResp,
        grade: grade(mcq, wrongResp),
        createdAt: "2026-11-26T10:00:00.000Z",
      });

      const all = await repo.listReviewSchedule(pack.id);
      expect(all).toHaveLength(1);
      expect(all[0]?.lapses).toBe(1);

      // Due 15 minutes after a miss (rating=1 sets 10 min delay)
      const due = await repo.getDueReviews(pack.id, "2026-11-26T10:15:00.000Z");
      expect(due).toHaveLength(1);
      expect(due[0]?.itemId).toBe(mcq.id);
    });

    it("deletes packs, exam sessions, and item reports, and preserves local edits via syncBundledPack", async () => {
      const { syncBundledPack } = await import("../src/sync.ts");
      const repo = await factory();
      await repo.init();

      // First sync installs bundled pack
      await syncBundledPack(repo, pack);

      // User adds a human-authored item and retires one item
      const authored = {
        ...pack.items.find((i) => i.type === "mcq.single")!,
        id: "custom-user-q1",
        provenance: { origin: "personal_upload" as const, method: "human" as const },
      };
      const edited: typeof pack = {
        ...pack,
        items: [...pack.items.slice(1), authored],
      };
      await repo.upsertPack(edited);

      // Re-syncing same bundled version preserves authored item and retirement
      const afterSameVersion = await syncBundledPack(repo, pack);
      expect(afterSameVersion.items.some((i) => i.id === "custom-user-q1")).toBe(true);
      expect(afterSameVersion.items.some((i) => i.id === pack.items[0]!.id)).toBe(false);

      // Upgrading bundled content with the SAME version still refreshes curated items while preserving user items
      const saIndex = pack.items.findIndex((i) => i.type === "short_answer");
      expect(saIndex).toBeGreaterThanOrEqual(0);
      const patchedSameVersion: typeof pack = {
        ...pack,
        items: pack.items.map((item, idx) =>
          idx === saIndex && item.type === "short_answer"
            ? { ...item, placeholder: "Enter port number (patched)" }
            : item,
        ),
      };
      // Re-sync the current edited state's base pack first, then patch without bumping version
      await repo.upsertPack({ ...pack, items: [...pack.items.slice(1), authored] });
      const afterHashUpgrade = await syncBundledPack(repo, patchedSameVersion);
      const patchedItem = afterHashUpgrade.items.find((i) => i.id === pack.items[saIndex]!.id);
      expect(patchedItem?.type === "short_answer" && patchedItem.placeholder).toBe(
        "Enter port number (patched)",
      );
      expect(afterHashUpgrade.items.some((i) => i.id === "custom-user-q1")).toBe(true);
      expect(afterHashUpgrade.items.some((i) => i.id === pack.items[0]!.id)).toBe(true);

      // Upgrading bundled version restores curated items while preserving user-authored item
      const upgraded = { ...pack, version: "9.9.9" };
      const afterUpgrade = await syncBundledPack(repo, upgraded);
      expect(afterUpgrade.version).toBe("9.9.9");
      expect(afterUpgrade.items.some((i) => i.id === "custom-user-q1")).toBe(true);
      expect(afterUpgrade.items.some((i) => i.id === pack.items[0]!.id)).toBe(true);

      // Delete report and exam session
      const rpt = await repo.reportItem({
        packId: pack.id,
        itemId: pack.items[0]!.id,
        reason: "typo",
        note: "Fix spelling",
      });
      await repo.deleteItemReport(rpt.id);
      expect(await repo.listItemReports(pack.id)).toHaveLength(0);

      const session = buildExamSimulation(pack, "SY0-701", { seed: 3, maxQuestions: 5 });
      await repo.saveExamSession(session);
      await repo.deleteExamSession(session.id);
      expect(await repo.getExamSession(session.id)).toBeNull();

      // Upsert mastery directly
      await repo.upsertMastery({
        packId: pack.id,
        examCode: "SY0-701",
        objectiveId: "1.1",
        score: 0.77,
        attempts: 4,
        correctCount: 3,
        updatedAt: "2026-12-06T00:00:00.000Z",
      });
      const masteries = await repo.getMastery(pack.id, "SY0-701");
      expect(masteries.find((m) => m.objectiveId === "1.1")?.score).toBe(0.77);

      // Delete pack removes pack and associated data
      await repo.deletePack(pack.id);
      expect(await repo.getPack(pack.id)).toBeNull();
      expect(await repo.listPacks()).toHaveLength(0);
    });

    it("persists assist telemetry, Glicko-2 mastery fields, and non-singleton concept mastery", async () => {
      const repo = await factory();
      await repo.init();

      const customPack = Pack.parse({
        ...pack,
        id: "adaptive-storage-test",
        exams: [
          {
            ...pack.exams[0]!,
            code: "ADA-101",
            acronyms: undefined,
            objectives: [
              { id: "1.1", domainId: pack.exams[0]!.blueprint.domains[0]!.id, title: "Obj A", summary: "A" },
              { id: "1.2", domainId: pack.exams[0]!.blueprint.domains[0]!.id, title: "Obj B", summary: "B" },
            ],
          },
        ],
        items: [
          {
            id: "ada-1",
            type: "mcq.single",
            objectives: ["1.1"],
            concepts: ["shared-concept", "only-once-tag"],
            difficulty: 0.5,
            provenance: { origin: "kenning_curated", method: "human" },
            stem: "Question 1",
            choices: [
              { id: "a", text: "Right", why: "Correct." },
              { id: "b", text: "Wrong", why: "Incorrect." },
              { id: "c", text: "Distractor", why: "Incorrect." },
            ],
            answer: "a",
            explanation: "Right is correct.",
          },
          {
            id: "ada-2",
            type: "mcq.single",
            objectives: ["1.2"],
            concepts: ["shared-concept"],
            difficulty: 0.5,
            provenance: { origin: "kenning_curated", method: "human" },
            stem: "Question 2",
            choices: [
              { id: "a", text: "Right", why: "Correct." },
              { id: "b", text: "Wrong", why: "Incorrect." },
              { id: "c", text: "Distractor", why: "Incorrect." },
            ],
            answer: "a",
            explanation: "Right is correct.",
          },
        ],
      });

      await repo.upsertPack(customPack);
      const q1 = customPack.items[0]!;
      const q2 = customPack.items[1]!;

      // Assisted solve on 1.1 (hint opened + 1 distractor eliminated)
      await repo.recordResponse({
        pack: customPack,
        examCode: "ADA-101",
        item: q1,
        mode: "practice",
        response: { choice: "a" },
        grade: grade(q1, { choice: "a" }),
        elapsedMs: 12_000,
        hintUsed: true,
        eliminatedCount: 1,
        createdAt: "2026-11-26T10:00:00.000Z",
      });

      // Unassisted solve on 1.2 (same difficulty & timing)
      await repo.recordResponse({
        pack: customPack,
        examCode: "ADA-101",
        item: q2,
        mode: "practice",
        response: { choice: "a" },
        grade: grade(q2, { choice: "a" }),
        elapsedMs: 12_000,
        createdAt: "2026-11-26T10:01:00.000Z",
      });

      const responses = await repo.listResponses(customPack.id);
      const r1 = responses.find((r) => r.itemId === "ada-1");
      const r2 = responses.find((r) => r.itemId === "ada-2");
      expect(r1?.hintUsed).toBe(true);
      expect(r1?.eliminatedCount).toBe(1);
      expect(r2?.hintUsed).toBe(false);
      expect(r2?.eliminatedCount).toBe(0);

      const masteries = await repo.getMastery(customPack.id, "ADA-101");
      const m11 = masteries.find((m) => m.objectiveId === "1.1")!;
      const m12 = masteries.find((m) => m.objectiveId === "1.2")!;
      expect(m11.rating).toBeTypeOf("number");
      expect(m11.rd).toBeTypeOf("number");
      expect(m11.volatility).toBeTypeOf("number");
      expect(m11.fluency).toBeTypeOf("number");
      // Unassisted solve earns more mastery gain than assisted solve
      expect(m12.rating!).toBeGreaterThan(m11.rating!);

      // Non-singleton concept tracked; singleton concept excluded
      const concepts = await repo.getConceptMastery(customPack.id, "ADA-101");
      expect(concepts.map((c) => c.concept)).toEqual(["shared-concept"]);
      expect(concepts[0]?.attempts).toBe(2);

      // deletePack cleans up concept_mastery too
      await repo.deletePack(customPack.id);
      expect(await repo.getConceptMastery(customPack.id, "ADA-101")).toEqual([]);
    });

    it("excludes flashcards, blank submissions, and assisted misses from probable slips, and ages out concept misses past 14 days", async () => {
      const repo = await factory();
      await repo.init();

      const slipPack = Pack.parse({
        ...pack,
        id: "slip-storage-test",
        exams: [
          {
            ...pack.exams[0]!,
            code: "SLP-101",
            acronyms: undefined,
            objectives: [
              { id: "1.1", domainId: pack.exams[0]!.blueprint.domains[0]!.id, title: "Obj A", summary: "A" },
            ],
          },
        ],
        items: [
          {
            id: "slp-mcq-1",
            type: "mcq.single",
            objectives: ["1.1"],
            concepts: ["dns"],
            difficulty: 0.4,
            provenance: { origin: "kenning_curated", method: "human" },
            stem: "DNS port?",
            choices: [
              { id: "a", text: "53", why: "Correct." },
              { id: "b", text: "80", why: "HTTP." },
            ],
            answer: "a",
            explanation: "DNS uses port 53.",
          },
          {
            id: "slp-mcq-2",
            type: "mcq.single",
            objectives: ["1.1"],
            concepts: ["dns"],
            difficulty: 0.4,
            provenance: { origin: "kenning_curated", method: "human" },
            stem: "DNS record for IPv4?",
            choices: [
              { id: "a", text: "A", why: "Correct." },
              { id: "b", text: "MX", why: "Mail." },
            ],
            answer: "a",
            explanation: "A records map hostnames to IPv4.",
          },
          {
            id: "slp-fc-1",
            type: "flashcard",
            objectives: ["1.1"],
            concepts: ["dns"],
            difficulty: 0.2,
            provenance: { origin: "kenning_curated", method: "human" },
            front: "Port 53?",
            back: "DNS",
            explanation: "DNS runs on port 53.",
          },
        ],
      });
      await repo.upsertPack(slipPack);

      const mcq1 = slipPack.items[0]!;
      const mcq2 = slipPack.items[1]!;
      const fc1 = slipPack.items[2]!;

      // Seed high-stability cards for all 3 items
      for (const itemId of [mcq1.id, mcq2.id, fc1.id]) {
        await repo.upsertReviewCard({
          packId: slipPack.id,
          itemId,
          dueAt: "2026-11-26T00:00:00.000Z",
          stability: 14,
          difficulty: 4.5,
          reps: 5,
          lapses: 0,
          updatedAt: "2026-11-12T00:00:00.000Z",
        });
      }

      // 1) Fast flashcard "Again" -> NOT a slip, records lapse
      await repo.recordResponse({
        pack: slipPack,
        examCode: "SLP-101",
        item: fc1,
        mode: "review",
        response: { confidence: "again" },
        grade: grade(fc1, { confidence: "again" }),
        elapsedMs: 3_000,
        createdAt: "2026-11-01T10:00:00.000Z", // >14 days before the later MCQ check
      });
      let cards = await repo.listReviewSchedule(slipPack.id);
      expect(cards.find((c) => c.itemId === fc1.id)?.lapses).toBe(1);

      // 2) Fast blank MCQ submission -> NOT a slip, records lapse
      await repo.recordResponse({
        pack: slipPack,
        examCode: "SLP-101",
        item: mcq1,
        mode: "practice",
        response: { choice: "" },
        grade: { type: "mcq.single", score: 0, correct: false },
        elapsedMs: 3_000,
        createdAt: "2026-11-02T10:00:00.000Z", // >14 days before the later MCQ check
      });
      cards = await repo.listReviewSchedule(slipPack.id);
      expect(cards.find((c) => c.itemId === mcq1.id)?.lapses).toBe(1);

      // 3) Fast assisted miss (hintUsed) -> NOT a slip, records lapse
      await repo.upsertReviewCard({
        packId: slipPack.id,
        itemId: mcq1.id,
        dueAt: "2026-11-03T00:00:00.000Z",
        stability: 14,
        difficulty: 4.5,
        reps: 5,
        lapses: 0,
        updatedAt: "2026-10-20T00:00:00.000Z",
      });
      await repo.recordResponse({
        pack: slipPack,
        examCode: "SLP-101",
        item: mcq1,
        mode: "practice",
        response: { choice: "b" },
        grade: grade(mcq1, { choice: "b" }),
        elapsedMs: 3_000,
        hintUsed: true,
        createdAt: "2026-11-03T10:00:00.000Z", // >14 days before the later MCQ check
      });
      cards = await repo.listReviewSchedule(slipPack.id);
      expect(cards.find((c) => c.itemId === mcq1.id)?.lapses).toBe(1);

      // 4) 20+ days later, concept_mastery.lapses is still >= 3 historically, but there are 0 misses in the last 14 days.
      // A clean fast answered miss on mcq2 MUST still qualify as a probable slip (lapses remains 0).
      await repo.recordResponse({
        pack: slipPack,
        examCode: "SLP-101",
        item: mcq2,
        mode: "practice",
        response: { choice: "b" },
        grade: grade(mcq2, { choice: "b" }),
        elapsedMs: 4_000,
        createdAt: "2026-11-26T10:00:00.000Z",
      });
      cards = await repo.listReviewSchedule(slipPack.id);
      expect(cards.find((c) => c.itemId === mcq2.id)?.lapses).toBe(0);
    });
  });
}

runRepositoryContract("SqliteRepository (sql.js)", async () => {
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  return new SqliteRepository(new SqlJsExecutor(db));
});

runRepositoryContract("MemoryRepository", async () => new MemoryRepository());

function createMemoryStore(): KeyValueStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

async function createSqliteRepo(): Promise<SqliteRepository> {
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  const repo = new SqliteRepository(new SqlJsExecutor(db));
  await repo.init();
  return repo;
}

describe("migrateLocalStorageToSqlite", () => {
  it("migrates legacy localStorage study data verbatim and lets syncBundledPack fix stale packs", async () => {
    const store = createMemoryStore();
    const legacy = new MemoryRepository({ store });
    await legacy.init();

    // Simulate a pre-v0.5.1 cached pack with a spoiler placeholder
    const stalePack: typeof pack = {
      ...pack,
      version: "0.5.0",
      items: pack.items.map((item) =>
        item.id === "sa-ldaps-port" && item.type === "short_answer"
          ? { ...item, placeholder: "e.g. 636" }
          : item,
      ),
    };
    expect(checkPack(stalePack).length).toBeGreaterThan(0);

    await legacy.upsertPack(stalePack);

    const mcq = stalePack.items.find((i) => i.type === "mcq.single")!;
    if (mcq.type !== "mcq.single") throw new Error("unreachable");
    const resp = await legacy.recordResponse({
      id: "resp-legacy-1",
      pack: stalePack,
      examCode: "SY0-701",
      item: mcq,
      mode: "practice",
      response: { choice: mcq.answer },
      grade: grade(mcq, { choice: mcq.answer }),
      elapsedMs: 4321,
      createdAt: "2026-12-07T20:00:00.000Z",
    });

    // Customize mastery and review card to ensure migration preserves them verbatim (no recompute)
    await legacy.upsertMastery({
      packId: stalePack.id,
      examCode: "SY0-701",
      objectiveId: "1.1",
      score: 0.88,
      attempts: 7,
      correctCount: 6,
      updatedAt: "2026-12-07T20:05:00.000Z",
    });
    await legacy.upsertReviewCard({
      packId: stalePack.id,
      itemId: mcq.id,
      dueAt: "2026-12-10T00:00:00.000Z",
      stability: 9.5,
      difficulty: 4.2,
      reps: 3,
      lapses: 1,
      updatedAt: "2026-12-07T20:05:00.000Z",
    });

    const session = buildExamSimulation(stalePack, "SY0-701", { seed: 4, maxQuestions: 5 });
    session.status = "completed";
    session.completedAt = "2026-12-07T21:00:00.000Z";
    session.report = scoreExamSession(stalePack, session);
    await legacy.saveExamSession(session);

    const report = await legacy.reportItem({
      id: "rpt-legacy-1",
      packId: stalePack.id,
      itemId: mcq.id,
      reason: "typo",
      note: "Legacy report",
      createdAt: "2026-12-07T21:10:00.000Z",
    });

    // Migrate into fresh SQLite DB
    const sqlite = await createSqliteRepo();
    const res = await migrateLocalStorageToSqlite(sqlite, store);
    expect(res.migrated).toBe(true);
    expect(res.reason).toBe("migrated");
    expect(res.counts).toMatchObject({
      packs: 1,
      responses: 1,
      examSessions: 1,
      reports: 1,
    });

    // Legacy localStorage key cleared and subsequent run is a no-op
    expect(store.getItem(DEFAULT_MEMORY_STORAGE_KEY)).toBeNull();
    const second = await migrateLocalStorageToSqlite(sqlite, store);
    expect(second).toEqual({ migrated: false, reason: "already_migrated" });

    // All study history preserved verbatim
    const responses = await sqlite.listResponses(stalePack.id);
    expect(responses).toHaveLength(1);
    expect(responses[0]).toMatchObject({
      id: resp.id,
      itemId: mcq.id,
      elapsedMs: 4321,
      createdAt: "2026-12-07T20:00:00.000Z",
    });
    const masteries = await sqlite.getMastery(stalePack.id, "SY0-701");
    expect(masteries.find((m) => m.objectiveId === "1.1")).toMatchObject({
      score: 0.88,
      attempts: 7,
      correctCount: 6,
    });
    const reviews = await sqlite.listReviewSchedule(stalePack.id);
    expect(reviews.find((r) => r.itemId === mcq.id)).toMatchObject({
      stability: 9.5,
      difficulty: 4.2,
      reps: 3,
      lapses: 1,
    });
    expect(await sqlite.getExamSession(session.id)).toEqual(session);
    expect(await sqlite.listItemReports(stalePack.id)).toEqual([report]);

    // Syncing current bundled pack (v0.5.1) upgrades the stale migrated pack and clears all pack issues
    const synced = await syncBundledPack(sqlite, pack);
    expect(synced.version).toBe(pack.version);
    expect(checkPack(synced)).toEqual([]);
  });

  it("skips migration when SQLite already has data", async () => {
    const store = createMemoryStore();
    const legacy = new MemoryRepository({ store });
    await legacy.init();
    await legacy.upsertPack({ ...pack, version: "0.4.0" });

    const sqlite = await createSqliteRepo();
    await sqlite.upsertPack(pack);

    const res = await migrateLocalStorageToSqlite(sqlite, store);
    expect(res).toEqual({ migrated: false, reason: "sqlite_non_empty" });
    expect((await sqlite.getPack(pack.id))?.version).toBe(pack.version);
    // Does not delete localStorage when skipped
    expect(store.getItem(DEFAULT_MEMORY_STORAGE_KEY)).not.toBeNull();
  });

  it("resumes cleanly if interrupted mid-migration without duplicating rows", async () => {
    const store = createMemoryStore();
    const legacy = new MemoryRepository({ store });
    await legacy.init();
    await legacy.upsertPack(pack);
    const mcq = pack.items.find((i) => i.type === "mcq.single")!;
    if (mcq.type !== "mcq.single") throw new Error("unreachable");
    await legacy.recordResponse({
      id: "resp-resume-1",
      pack,
      examCode: "SY0-701",
      item: mcq,
      mode: "practice",
      response: { choice: mcq.answer },
      grade: grade(mcq, { choice: mcq.answer }),
      createdAt: "2026-12-07T20:00:00.000Z",
    });

    // Simulate interrupted migration: meta is "in_progress" and partial data already exists
    const sqlite = await createSqliteRepo();
    await sqlite.upsertPack(pack);
    await sqlite.setMeta(LOCAL_STORAGE_MIGRATION_META_KEY, "in_progress");

    const res = await migrateLocalStorageToSqlite(sqlite, store);
    expect(res.migrated).toBe(true);
    expect(await sqlite.listResponses(pack.id)).toHaveLength(1);
    expect(await sqlite.getMeta(LOCAL_STORAGE_MIGRATION_META_KEY)).toBe("done");
    expect(store.getItem(DEFAULT_MEMORY_STORAGE_KEY)).toBeNull();
  });

  it("handles corrupt localStorage JSON safely", async () => {
    const store = createMemoryStore();
    store.setItem(DEFAULT_MEMORY_STORAGE_KEY, "{not-valid-json");

    const sqlite = await createSqliteRepo();
    const res = await migrateLocalStorageToSqlite(sqlite, store);
    expect(res).toEqual({ migrated: false, reason: "corrupt_source" });
  });

  it("backfills Glicko-2 rating/rd when migrating a legacy v0.5.5 localStorage snapshot into a v3 SQLite DB", async () => {
    const store = createMemoryStore();
    const mcq = pack.items.find((i) => i.type === "mcq.single")!;
    if (mcq.type !== "mcq.single") throw new Error("unreachable");
    const objId = mcq.objectives[0]!;
    const now = "2026-11-20T00:00:00.000Z";

    // Hand-craft a raw pre-adaptive (v0.5.5) localStorage snapshot:
    // mastery has score/attempts without rating/rd/volatility/fluency,
    // responses lack hintUsed/eliminatedCount, and no conceptMastery field exists.
    const legacySnapshot = {
      packs: {
        [pack.id]: { pack, installedAt: now },
      },
      responses: [
        {
          id: "resp-v055-1",
          packId: pack.id,
          examCode: "SY0-701",
          examSessionId: null,
          itemId: mcq.id,
          mode: "practice",
          response: { choice: mcq.answer },
          grade: grade(mcq, { choice: mcq.answer }),
          score: 1,
          correct: true,
          elapsedMs: 9_000,
          createdAt: now,
        },
      ],
      mastery: {
        [`${pack.id}:SY0-701:${objId}`]: {
          packId: pack.id,
          examCode: "SY0-701",
          objectiveId: objId,
          score: 0.92,
          attempts: 12,
          correctCount: 11,
          updatedAt: now,
        },
        [`${pack.id}:SY0-701:1.2`]: {
          packId: pack.id,
          examCode: "SY0-701",
          objectiveId: "1.2",
          score: 0.85,
          attempts: 8,
          correctCount: 7,
          rating: null,
          rd: "not-a-number",
          updatedAt: now,
        },
      },
      reviews: {},
      examSessions: {},
      reports: [],
    };
    store.setItem(DEFAULT_MEMORY_STORAGE_KEY, JSON.stringify(legacySnapshot));

    // Migrate into a fresh v3 SQLite DB (repo.init() already ran v1 -> v2 -> v3)
    const sqlite = await createSqliteRepo();
    const res = await migrateLocalStorageToSqlite(sqlite, store);
    expect(res.migrated).toBe(true);
    expect(res.counts).toMatchObject({
      packs: 1,
      responses: 1,
      mastery: 2,
      conceptMastery: 0,
    });

    // Legacy response defaults assist fields cleanly to false / 0
    const responses = await sqlite.listResponses(pack.id);
    expect(responses).toHaveLength(1);
    expect(responses[0]).toMatchObject({
      id: "resp-v055-1",
      hintUsed: false,
      eliminatedCount: 0,
    });

    // Backfilled rating & rd must reflect score=0.92 & attempts=12 (NOT default 1500 / 220)
    const masteries = await sqlite.getMastery(pack.id, "SY0-701");
    const before = masteries.find((m) => m.objectiveId === objId)!;
    expect(before.rating).toBeCloseTo(ratingFromScore(0.92), 1);
    expect(before.rd).toBeCloseTo(220 / Math.sqrt(1 + 0.45 * 12), 1);

    // Non-finite rating/rd in snapshot also backfills cleanly instead of writing NaN or 1500/220
    const badFields = masteries.find((m) => m.objectiveId === "1.2")!;
    expect(badFields.rating).toBeCloseTo(ratingFromScore(0.85), 1);
    expect(badFields.rd).toBeCloseTo(220 / Math.sqrt(1 + 0.45 * 8), 1);

    // Next correct answer must keep mastery high and increase it (never drop to ~0.68)
    await sqlite.recordResponse({
      pack,
      examCode: "SY0-701",
      item: mcq,
      mode: "practice",
      response: { choice: mcq.answer },
      grade: grade(mcq, { choice: mcq.answer }),
      elapsedMs: 10_000,
      createdAt: "2026-11-20T01:00:00.000Z",
    });
    const after = (await sqlite.getMastery(pack.id, "SY0-701")).find((m) => m.objectiveId === objId)!;
    expect(after.score).toBeGreaterThanOrEqual(0.92);
    expect(after.rating!).toBeGreaterThanOrEqual(before.rating!);
  });

  it("round-trips adaptive Glicko-2 fields, conceptMastery, and assist telemetry and handles concurrent calls", async () => {
    const store = createMemoryStore();
    const legacy = new MemoryRepository({ store });
    await legacy.init();
    await legacy.upsertPack(pack);

    const mcq = pack.items.find((i) => i.type === "mcq.single")!;
    if (mcq.type !== "mcq.single") throw new Error("unreachable");

    await legacy.recordResponse({
      id: "resp-assist-1",
      pack,
      examCode: "SY0-701",
      item: mcq,
      mode: "practice",
      response: { choice: mcq.answer },
      grade: grade(mcq, { choice: mcq.answer }),
      elapsedMs: 14_500,
      hintUsed: true,
      eliminatedCount: 2,
      createdAt: "2026-12-07T20:00:00.000Z",
    });
    await legacy.upsertMastery({
      packId: pack.id,
      examCode: "SY0-701",
      objectiveId: "1.1",
      score: 0.81,
      attempts: 9,
      correctCount: 7,
      rating: 1742.5,
      rd: 88.25,
      volatility: 0.072,
      fluency: 0.79,
      updatedAt: "2026-12-07T20:05:00.000Z",
    });
    await legacy.upsertConceptMastery({
      packId: pack.id,
      examCode: "SY0-701",
      concept: "Zero Trust",
      score: 0.76,
      attempts: 5,
      correctCount: 4,
      lapses: 1,
      rating: 1680.5,
      rd: 109.4,
      volatility: 0.068,
      fluency: 0.71,
      updatedAt: "2026-12-07T20:06:00.000Z",
    });

    const sqlite = await createSqliteRepo();
    // Concurrent calls (e.g. StrictMode double-invoke) serialize cleanly and migrate exactly once
    const [r1, r2] = await Promise.all([
      migrateLocalStorageToSqlite(sqlite, store),
      migrateLocalStorageToSqlite(sqlite, store),
    ]);
    expect([r1.migrated, r2.migrated].sort()).toEqual([false, true]);
    const migratedResult = r1.migrated ? r1 : r2;
    expect(migratedResult.counts?.conceptMastery).toBeGreaterThanOrEqual(1);

    // Assist telemetry preserved on imported response
    const responses = await sqlite.listResponses(pack.id);
    expect(responses).toHaveLength(1);
    expect(responses[0]).toMatchObject({
      id: "resp-assist-1",
      hintUsed: true,
      eliminatedCount: 2,
    });

    // Explicit Glicko-2 fields preserved verbatim
    const m11 = (await sqlite.getMastery(pack.id, "SY0-701")).find((m) => m.objectiveId === "1.1")!;
    expect(m11).toMatchObject({
      score: 0.81,
      attempts: 9,
      correctCount: 7,
      rating: 1742.5,
      rd: 88.25,
      volatility: 0.072,
      fluency: 0.79,
    });

    // Concept mastery preserved cleanly
    const concepts = await sqlite.getConceptMastery(pack.id, "SY0-701");
    expect(concepts.find((c) => c.concept === "zero trust")).toMatchObject({
      score: 0.76,
      attempts: 5,
      correctCount: 4,
      lapses: 1,
      rating: 1680.5,
      rd: 109.4,
      volatility: 0.068,
      fluency: 0.71,
    });

    // A DB with only concept_mastery counts as non-empty and skips migration
    const sqlite2 = await createSqliteRepo();
    await sqlite2.upsertConceptMastery({
      packId: pack.id,
      examCode: "SY0-701",
      concept: "tls",
      score: 0.7,
      attempts: 2,
      correctCount: 2,
      lapses: 0,
      updatedAt: "2026-12-07T20:06:00.000Z",
    });
    const store2 = createMemoryStore();
    store2.setItem(
      DEFAULT_MEMORY_STORAGE_KEY,
      JSON.stringify({
        conceptMastery: {
          [`${pack.id}:SY0-701:dns`]: {
            packId: pack.id,
            examCode: "SY0-701",
            concept: "dns",
            score: 0.6,
            attempts: 1,
            correctCount: 1,
            lapses: 0,
            updatedAt: "2026-12-07T20:06:00.000Z",
          },
        },
      }),
    );
    expect(await migrateLocalStorageToSqlite(sqlite2, store2)).toEqual({
      migrated: false,
      reason: "sqlite_non_empty",
    });
  });

  it("skips partial/corrupt snapshot entries, rejects array roots, and handles throwing store.getItem", async () => {
    const sqlite = await createSqliteRepo();

    // Throwing store.getItem returns no_store cleanly without throwing
    const throwingStore = {
      getItem: () => {
        throw new Error("SecurityError: storage disabled");
      },
      setItem: () => undefined,
    };
    expect(await migrateLocalStorageToSqlite(sqlite, throwingStore)).toEqual({
      migrated: false,
      reason: "no_store",
    });

    // JSON array root is classified as corrupt_source
    const arrayStore = createMemoryStore();
    arrayStore.setItem(DEFAULT_MEMORY_STORAGE_KEY, "[]");
    expect(await migrateLocalStorageToSqlite(sqlite, arrayStore)).toEqual({
      migrated: false,
      reason: "corrupt_source",
    });

    // Partial/corrupt entries alongside valid entries never throw NOT NULL errors
    const mixedStore = createMemoryStore();
    mixedStore.setItem(
      DEFAULT_MEMORY_STORAGE_KEY,
      JSON.stringify({
        packs: "not-an-object",
        responses: [
          { id: "bad-missing-fields", packId: pack.id },
          {
            id: "good-resp-1",
            packId: pack.id,
            examCode: "SY0-701",
            itemId: "item-1",
            mode: "practice",
            response: { choice: "a" },
            grade: { correct: true, score: 1, feedback: "ok" },
            score: null,
            correct: true,
            elapsedMs: null,
            createdAt: "2026-12-07T20:00:00.000Z",
          },
        ],
        reviews: {
          bad: { packId: pack.id, itemId: "item-bad" },
          good: {
            packId: pack.id,
            itemId: "item-1",
            dueAt: "2026-12-08T20:00:00.000Z",
            stability: null,
            difficulty: null,
            reps: null,
            lapses: null,
          },
        },
        examSessions: {
          bad: { id: "sess-bad", packId: pack.id },
          good: {
            id: "sess-good",
            packId: pack.id,
            examCode: "SY0-701",
            status: "completed",
            strict: true,
            durationSeconds: null,
            remainingSeconds: null,
            startedAt: "2026-12-07T19:00:00.000Z",
          },
        },
        reports: [
          { id: "rpt-bad", packId: pack.id },
          { id: "rpt-good", packId: pack.id, itemId: "item-1", reason: "typo" },
        ],
        bundledSync: "invalid",
      }),
    );

    const res = await migrateLocalStorageToSqlite(sqlite, mixedStore);
    expect(res.migrated).toBe(true);
    expect(res.reason).toBe("migrated");
    expect(res.counts).toMatchObject({
      packs: 0,
      responses: 1,
      reviews: 1,
      examSessions: 1,
      reports: 1,
    });
    expect(await sqlite.getMeta(LOCAL_STORAGE_MIGRATION_META_KEY)).toBe("done");
    expect(mixedStore.getItem(DEFAULT_MEMORY_STORAGE_KEY)).toBeNull();
  });
});

describe("SqliteRepository migrations", () => {
  async function createV1Executor(): Promise<SqlJsExecutor> {
    const SQL = await initSqlJs();
    const db = new SQL.Database();
    const exec = new SqlJsExecutor(db);
    await exec.execute(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      )`,
    );
    const m1 = MIGRATIONS[0]!;
    for (const stmt of m1.statements) {
      await exec.execute(stmt);
    }
    await exec.execute(`INSERT INTO schema_migrations (version, name, applied_at) VALUES ($1, $2, $3)`, [
      m1.version,
      m1.name,
      "2026-10-01T00:00:00.000Z",
    ]);
    return exec;
  }

  it("upgrades a populated v1 database cleanly, backfilling Glicko-2 rating/rd and omitting redundant concept index", async () => {
    const exec = await createV1Executor();
    const now = "2026-11-20T00:00:00.000Z";
    const mcq = pack.items.find((i) => i.type === "mcq.single")!;
    if (mcq.type !== "mcq.single") throw new Error("unreachable");
    const objId = mcq.objectives[0]!;

    // Populate v1 schema directly (before rating/rd/volatility/fluency columns exist)
    await exec.execute(
      `INSERT INTO course_pack (id, version, title, license, cert_name, cert_vendor, raw_json, installed_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [pack.id, pack.version, pack.title, pack.license, pack.certification.name, pack.certification.vendor, JSON.stringify(pack), now],
    );
    await exec.execute(
      `INSERT INTO mastery (pack_id, exam_code, objective_id, score, attempts, correct_count, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [pack.id, "SY0-701", objId, 0.92, 10, 9, now],
    );

    const repo = new SqliteRepository(exec);
    await repo.init();

    const versions = await exec.select<{ version: number }>(`SELECT version FROM schema_migrations ORDER BY version`);
    expect(versions.map((v) => v.version)).toEqual([1, 2, 3, 4]);

    // Redundant idx_concept_mastery_exam must not exist
    const indexes = await exec.select<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_concept_mastery_exam'`,
    );
    expect(indexes).toEqual([]);

    // Backfilled rating & rd must reflect legacy score=0.92 and attempts=10 (NOT default 1500/220)
    const before = (await repo.getMastery(pack.id, "SY0-701")).find((m) => m.objectiveId === objId)!;
    expect(before.rating).toBeCloseTo(ratingFromScore(0.92), 1);
    expect(before.rd).toBeCloseTo(220 / Math.sqrt(1 + 0.45 * 10), 1);

    // Recording a correct answer must keep mastery high and increase it (never drop to ~0.68)
    await repo.recordResponse({
      pack,
      examCode: "SY0-701",
      item: mcq,
      mode: "practice",
      response: { choice: mcq.answer },
      grade: grade(mcq, { choice: mcq.answer }),
      elapsedMs: 10_000,
      createdAt: "2026-11-20T01:00:00.000Z",
    });
    const after = (await repo.getMastery(pack.id, "SY0-701")).find((m) => m.objectiveId === objId)!;
    expect(after.score).toBeGreaterThanOrEqual(0.92);
    expect(after.rating!).toBeGreaterThanOrEqual(before.rating!);
  });

  it("recovers cleanly from a half-applied migration 003 and handles concurrent init() calls", async () => {
    const exec = await createV1Executor();
    // Simulate a partial crash halfway through 003_adaptive_engine before schema_migrations v3 was written
    await exec.execute(`ALTER TABLE response ADD COLUMN hint_used INTEGER NOT NULL DEFAULT 0`);
    await exec.execute(`ALTER TABLE mastery ADD COLUMN rating REAL NOT NULL DEFAULT 1500`);

    const repo = new SqliteRepository(exec);
    await Promise.all([repo.init(), repo.init()]);
    await repo.init();

    const versions = await exec.select<{ version: number }>(`SELECT version FROM schema_migrations ORDER BY version`);
    expect(versions.map((v) => v.version)).toEqual([1, 2, 3, 4]);

    // Verify full v3 schema works end-to-end
    await repo.upsertPack(pack);
    expect(await repo.getConceptMastery(pack.id, "SY0-701")).toEqual([]);
  });

  it("exports/restores study snapshots, resets progress cleanly, and prevents bundled sync downgrades or user-edit clobbering", async () => {
    const repo = await createSqliteRepo();
    await syncBundledPack(repo, pack);

    const mcq = pack.items.find((i) => i.type === "mcq.single")!;
    await repo.recordResponse({
      pack,
      examCode: "SY0-701",
      item: mcq,
      mode: "practice",
      response: { choice: mcq.answer },
      grade: grade(mcq, { choice: mcq.answer }),
      elapsedMs: 9_000,
    });

    const snap = await repo.exportSnapshot();
    expect(snap.format).toBe("kenning.backup.v1");

    await repo.resetStudyProgress();
    expect(await repo.listResponses(pack.id)).toHaveLength(0);
    expect(await repo.getMastery(pack.id, "SY0-701")).toHaveLength(0);
    expect(await repo.getPack(pack.id)).not.toBeNull();

    const imported = await repo.importSnapshot(snap);
    expect(imported.responses).toBe(1);
    expect(await repo.listResponses(pack.id)).toHaveLength(1);

    // User imports a newer .kpack (v9.9.9) over bundled -> syncBundledPack must NOT downgrade it.
    await repo.upsertPack({ ...pack, version: "9.9.9" });
    const keptNewer = await syncBundledPack(repo, pack);
    expect(keptNewer.version).toBe("9.9.9");

    // User edits an existing bundled item -> upgrading bundled version preserves the personal_upload override.
    await repo.upsertPack({
      ...pack,
      version: "0.1.0",
      items: pack.items.map((item) =>
        item.id === mcq.id && item.type === "mcq.single"
          ? {
              ...item,
              stem: "Custom edited stem by user",
              provenance: { origin: "personal_upload" as const, method: "human" as const },
            }
          : item,
      ),
    });
    const afterUpgrade = await syncBundledPack(repo, { ...pack, version: "0.5.2" });
    const edited = afterUpgrade.items.find((i) => i.id === mcq.id);
    expect(edited?.type === "mcq.single" && edited.stem).toBe("Custom edited stem by user");
  });
});
