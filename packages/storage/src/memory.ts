import { validMarks, sameResource, type VideoMark } from "./videoMarks.ts";
import {
  detectProbableSlip,
  extractMultiItemConcepts,
  GLICKO_DEFAULT_RATING,
  gradeToRating,
  isReviewDue,
  normalizeConceptKey,
  normalizeFluency,
  normalizeObjectiveId,
  scheduleReview,
  updateMastery,
  type ConceptMastery,
  type ExamSession,
  type Grade,
  type ObjectiveMastery,
  Pack,
  type ReviewCard,
} from "@kenning/core";
import type {
  ItemReport,
  ItemReportInput,
  PackSummary,
  RecordResponseInput,
  Repository,
  StoredResponse,
} from "./repository.ts";

export const DEFAULT_MEMORY_STORAGE_KEY = "kenning.storage.v1";

export interface BundledSyncEntry {
  version: string;
  contentHash: string;
  syncedAt: string;
}

export interface MemorySnapshot {
  packs: Record<string, { pack: Pack; installedAt: string }>;
  responses: StoredResponse[];
  mastery: Record<string, ObjectiveMastery>;
  conceptMastery?: Record<string, ConceptMastery>;
  reviews: Record<string, ReviewCard>;
  examSessions: Record<string, ExamSession>;
  reports: ItemReport[];
  videoMarks?: VideoMark[];
  bundledSync?: Record<string, BundledSyncEntry>;
}

interface MemoryState extends MemorySnapshot {
  videoMarks: VideoMark[];
  conceptMastery: Record<string, ConceptMastery>;
}

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * In-memory Repository with optional key-value persistence (e.g. window.localStorage).
 * Used in browser dev mode (`pnpm dev`) when Tauri's SQLite plugin isn't present.
 */
export class MemoryRepository implements Repository {
  private state: MemoryState = {
    packs: {},
    responses: [],
    mastery: {},
    conceptMastery: {},
    reviews: {},
    examSessions: {},
    reports: [],
    videoMarks: [],
    bundledSync: {},
  };
  private readonly store?: KeyValueStore;
  private readonly storageKey: string;

  constructor(opts?: { store?: KeyValueStore; storageKey?: string }) {
    this.store = opts?.store;
    this.storageKey = opts?.storageKey ?? DEFAULT_MEMORY_STORAGE_KEY;
  }

  async init(): Promise<void> {
    if (!this.store) return;
    const raw = this.store.getItem(this.storageKey);
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as Partial<MemorySnapshot>;
      this.state = {
        packs: parsed.packs ?? {},
        responses: (parsed.responses ?? []).map((r) => {
          const elim = Number(r.eliminatedCount ?? 0);
          return {
            ...r,
            hintUsed: Boolean(r.hintUsed),
            eliminatedCount: Number.isFinite(elim) ? Math.max(0, Math.floor(elim)) : 0,
          };
        }),
        mastery: parsed.mastery ?? {},
        conceptMastery: parsed.conceptMastery ?? {},
        reviews: parsed.reviews ?? {},
        examSessions: parsed.examSessions ?? {},
        reports: parsed.reports ?? [],
        videoMarks: validMarks(parsed.videoMarks),
        bundledSync: parsed.bundledSync ?? {},
      };
    } catch {
      // Corrupt browser storage: start fresh rather than crashing the UI.
    }
  }

  private persist(): void {
    if (!this.store) return;
    try {
      this.store.setItem(this.storageKey, JSON.stringify(this.state));
    } catch {
      // Quota exceeded or disabled storage.
    }
  }

  async upsertPack(pack: Pack): Promise<void> {
    this.state.packs[pack.id] = { pack: structuredClone(pack), installedAt: new Date().toISOString() };
    this.persist();
  }

  async deletePack(packId: string): Promise<void> {
    delete this.state.packs[packId];
    this.state.videoMarks = this.state.videoMarks.filter(m => m.packId !== packId);
    if (this.state.bundledSync) {
      delete this.state.bundledSync[packId];
    }
    this.state.responses = this.state.responses.filter((r) => r.packId !== packId);
    for (const key of Object.keys(this.state.mastery)) {
      if (this.state.mastery[key]?.packId === packId) delete this.state.mastery[key];
    }
    for (const key of Object.keys(this.state.conceptMastery)) {
      if (this.state.conceptMastery[key]?.packId === packId) delete this.state.conceptMastery[key];
    }
    for (const key of Object.keys(this.state.reviews)) {
      if (this.state.reviews[key]?.packId === packId) delete this.state.reviews[key];
    }
    for (const key of Object.keys(this.state.examSessions)) {
      if (this.state.examSessions[key]?.packId === packId) delete this.state.examSessions[key];
    }
    this.state.reports = this.state.reports.filter((r) => r.packId !== packId);
    this.persist();
  }

  async getPack(packId: string): Promise<Pack | null> {
    const entry = this.state.packs[packId];
    return entry ? structuredClone(entry.pack) : null;
  }

  async listPacks(): Promise<PackSummary[]> {
    return Object.values(this.state.packs)
      .sort((a, b) => b.installedAt.localeCompare(a.installedAt))
      .map(({ pack, installedAt }) => ({
        id: pack.id,
        version: pack.version,
        title: pack.title,
        license: pack.license,
        certName: pack.certification.name,
        certVendor: pack.certification.vendor,
        itemCount: pack.items.length,
        installedAt,
      }));
  }

  async recordResponse(input: RecordResponseInput): Promise<StoredResponse> {
    const createdAt = input.createdAt ?? new Date().toISOString();
    const elapsedMs = input.elapsedMs ?? 0;
    const hintUsed = Boolean(input.hintUsed);
    const eliminatedCount = Math.max(0, Math.floor(input.eliminatedCount ?? 0));
    const assist = hintUsed || eliminatedCount > 0 ? { hintOpened: hintUsed, eliminatedCount } : undefined;

    const stored: StoredResponse = {
      id: input.id ?? makeId("resp"),
      packId: input.pack.id,
      examCode: input.examCode,
      examSessionId: input.examSessionId ?? null,
      itemId: input.item.id,
      mode: input.mode,
      response: structuredClone(input.response),
      grade: structuredClone(input.grade),
      score: input.grade.score,
      correct: input.grade.correct,
      elapsedMs,
      hintUsed,
      eliminatedCount,
      createdAt,
    };
    this.state.responses.push(stored);

    const reviewKey = `${input.pack.id}:${input.item.id}`;
    const prevCard = this.state.reviews[reviewKey] ?? null;
    const fluency = elapsedMs > 0 ? normalizeFluency(input.item.type, elapsedMs).fluency : undefined;

    const exam = input.pack.exams.find((e) => e.code === input.examCode) ?? input.pack.exams[0];
    const multiConcepts = exam ? extractMultiItemConcepts(exam, input.pack.items, 2) : new Set<string>();
    const itemConceptKeys = [...new Set(input.item.concepts.map(normalizeConceptKey).filter((k) => multiConcepts.has(k)))];
    let recentConceptMisses = 0;
    if (exam && !input.grade.correct && itemConceptKeys.length > 0) {
      const conceptSet = new Set(itemConceptKeys);
      const matchingItemIds = new Set(
        input.pack.items
          .filter((it) => it.concepts.some((c) => conceptSet.has(normalizeConceptKey(c))))
          .map((it) => it.id),
      );
      const nowMs = Date.parse(createdAt);
      const cutoffMs = Number.isFinite(nowMs) ? nowMs - 14 * 86_400_000 : -Infinity;
      for (const r of this.state.responses) {
        if (r.id === stored.id || r.packId !== input.pack.id || r.examCode !== exam.code || r.correct) continue;
        if (!matchingItemIds.has(r.itemId)) continue;
        const ts = Date.parse(r.createdAt);
        if (Number.isFinite(ts) && ts >= cutoffMs) recentConceptMisses += 1;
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
        const key = `${input.pack.id}:${exam.code}:${objId}`;
        const existing = this.state.mastery[key] ?? null;
        const next = updateMastery(existing, input.item.difficulty, input.grade.score, input.grade.correct, {
          nowIso: createdAt,
          prevUpdatedAt: existing?.updatedAt,
          assist,
          fluency,
          isSlip,
        });
        objRatings.push(next.rating);
        this.state.mastery[key] = {
          packId: input.pack.id,
          examCode: exam.code,
          objectiveId: objId,
          score: next.score,
          attempts: next.attempts,
          correctCount: next.correctCount,
          rating: next.rating,
          rd: next.rd,
          volatility: next.volatility,
          fluency: next.fluency,
          updatedAt: createdAt,
        };
      }
      if (objRatings.length > 0) {
        parentPriorRating = objRatings.reduce((a, b) => a + b, 0) / objRatings.length;
      }

      // Update non-singleton concept mastery (>= 2 items in exam) using parent objective as hierarchical prior.
      for (const concept of itemConceptKeys) {
        const cKey = `${input.pack.id}:${exam.code}:${concept}`;
        const existing = this.state.conceptMastery[cKey] ?? null;
        const next = updateMastery(existing, input.item.difficulty, input.grade.score, input.grade.correct, {
          nowIso: createdAt,
          prevUpdatedAt: existing?.updatedAt,
          assist,
          fluency,
          isSlip,
          priorRating: parentPriorRating,
        });
        this.state.conceptMastery[cKey] = {
          packId: input.pack.id,
          examCode: exam.code,
          concept,
          score: next.score,
          attempts: next.attempts,
          correctCount: next.correctCount,
          lapses: (existing?.lapses ?? 0) + (!input.grade.correct && !isSlip ? 1 : 0),
          rating: next.rating,
          rd: next.rd,
          volatility: next.volatility,
          fluency: next.fluency,
          updatedAt: createdAt,
        };
      }
    }

    const rating = gradeToRating(input.grade, elapsedMs, input.response, {
      itemType: input.item.type,
      assist,
    });
    this.state.reviews[reviewKey] = scheduleReview(prevCard, input.pack.id, input.item.id, rating, createdAt, {
      isSlip,
    });

    this.persist();
    return structuredClone(stored);
  }

  async studyActivity(packId: string, examCode: string, today: string) {
    const days = new Set<string>();
    const reviewed = new Set<string>();
    for (const r of this.state.responses) {
      const date = new Date(r.createdAt);
      if (!Number.isFinite(date.getTime())) continue;
      const day = new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
      days.add(day);
      if (r.mode === "review" && r.packId === packId && r.examCode === examCode && day === today) {
        reviewed.add(r.itemId);
      }
    }
    return { days: [...days], reviewed: [...reviewed] };
  }

  async listResponses(
    packId: string,
    opts: { examCode?: string; itemId?: string; mode?: string; limit?: number } = {},
  ): Promise<StoredResponse[]> {
    let list = this.state.responses.filter((r) => r.packId === packId);
    if (opts.examCode) list = list.filter((r) => r.examCode === opts.examCode);
    if (opts.itemId) list = list.filter((r) => r.itemId === opts.itemId);
    if (opts.mode) list = list.filter((r) => r.mode === opts.mode);
    list = [...list].reverse();
    if (opts.limit) list = list.slice(0, opts.limit);
    return structuredClone(list);
  }

  async getLatestGradesByItem(packId: string, examCode?: string): Promise<Record<string, Grade>> {
    const out: Record<string, Grade> = {};
    for (const r of this.state.responses) {
      if (r.packId !== packId) continue;
      if (examCode && r.examCode !== examCode) continue;
      out[r.itemId] = structuredClone(r.grade);
    }
    return out;
  }

  async getMastery(packId: string, examCode: string): Promise<ObjectiveMastery[]> {
    return Object.values(this.state.mastery)
      .filter((m) => m.packId === packId && m.examCode === examCode)
      .sort((a, b) => a.objectiveId.localeCompare(b.objectiveId))
      .map((m) => structuredClone(m));
  }

  async upsertMastery(mastery: ObjectiveMastery): Promise<void> {
    const key = `${mastery.packId}:${mastery.examCode}:${mastery.objectiveId}`;
    this.state.mastery[key] = structuredClone(mastery);
    this.persist();
  }

  async getConceptMastery(packId: string, examCode: string): Promise<ConceptMastery[]> {
    return Object.values(this.state.conceptMastery)
      .filter((m) => m.packId === packId && m.examCode === examCode)
      .sort((a, b) => a.concept.localeCompare(b.concept))
      .map((m) => structuredClone(m));
  }

  async upsertConceptMastery(mastery: ConceptMastery): Promise<void> {
    const concept = normalizeConceptKey(mastery.concept);
    const key = `${mastery.packId}:${mastery.examCode}:${concept}`;
    this.state.conceptMastery[key] = structuredClone({ ...mastery, concept });
    this.persist();
  }

  async listReviewSchedule(packId: string): Promise<ReviewCard[]> {
    return Object.values(this.state.reviews)
      .filter((c) => c.packId === packId)
      .sort((a, b) => a.dueAt.localeCompare(b.dueAt))
      .map((c) => structuredClone(c));
  }

  async getDueReviews(packId: string, nowIso = new Date().toISOString()): Promise<ReviewCard[]> {
    return Object.values(this.state.reviews)
      .filter((c) => c.packId === packId && isReviewDue(c, nowIso))
      .sort((a, b) => a.dueAt.localeCompare(b.dueAt))
      .map((c) => structuredClone(c));
  }

  async upsertReviewCard(card: ReviewCard): Promise<void> {
    this.state.reviews[`${card.packId}:${card.itemId}`] = structuredClone(card);
    this.persist();
  }

  async saveExamSession(session: ExamSession): Promise<void> {
    this.state.examSessions[session.id] = structuredClone(session);
    this.persist();
  }

  async deleteExamSession(sessionId: string): Promise<void> {
    delete this.state.examSessions[sessionId];
    this.persist();
  }

  async getExamSession(sessionId: string): Promise<ExamSession | null> {
    const s = this.state.examSessions[sessionId];
    return s ? structuredClone(s) : null;
  }

  async listExamSessions(packId: string, examCode?: string): Promise<ExamSession[]> {
    return Object.values(this.state.examSessions)
      .filter((s) => s.packId === packId && (!examCode || s.examCode === examCode))
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .map((s) => structuredClone(s));
  }

  async reportItem(input: ItemReportInput): Promise<ItemReport> {
    const report: ItemReport = {
      id: input.id ?? makeId("rpt"),
      packId: input.packId,
      itemId: input.itemId,
      reason: input.reason,
      note: input.note,
      createdAt: input.createdAt ?? new Date().toISOString(),
    };
    this.state.reports.push(report);
    this.persist();
    return structuredClone(report);
  }

  async deleteItemReport(reportId: string): Promise<void> {
    this.state.reports = this.state.reports.filter((r) => r.id !== reportId);
    this.persist();
  }

  async listItemReports(packId: string): Promise<ItemReport[]> {
    return this.state.reports
      .filter((r) => r.packId === packId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((r) => structuredClone(r));
  }

  async getBundledPackHash(packId: string): Promise<string | null> {
    return this.state.bundledSync?.[packId]?.contentHash ?? null;
  }

  async setBundledPackHash(packId: string, version: string, contentHash: string): Promise<void> {
    if (!this.state.bundledSync) this.state.bundledSync = {};
    this.state.bundledSync[packId] = {
      version,
      contentHash,
      syncedAt: new Date().toISOString(),
    };
    this.persist();
  }

  async exportSnapshot(): Promise<Record<string, unknown>> {
    return {
      format: "kenning.backup.v1",
      exportedAt: new Date().toISOString(),
      ...structuredClone(this.state),
    };
  }

  async importSnapshot(snapshot: Record<string, unknown>): Promise<{
    packs: number;
    responses: number;
    mastery: number;
    conceptMastery: number;
    reviews: number;
    examSessions: number;
    reports: number;
  }> {
    const partial = snapshot as Partial<MemorySnapshot>;
    let packs = 0;
    let responses = 0;
    let mastery = 0;
    let conceptMastery = 0;
    let reviews = 0;
    let examSessions = 0;
    let reports = 0;

    if (partial.packs && typeof partial.packs === "object") {
      for (const [id, entry] of Object.entries(partial.packs)) {
        if (!entry?.pack) continue;
        const parsed = Pack.safeParse(entry.pack);
        if (!parsed.success || parsed.data.id !== id) continue;
        this.state.packs[id] = { ...entry, pack: parsed.data };
        packs++;
      }
    }
    for (const mark of validMarks(partial.videoMarks)) {
      this.state.videoMarks = this.state.videoMarks.filter(m => !sameResource(m, mark));
      this.state.videoMarks.push({ ...mark });
    }
    if (Array.isArray(partial.responses)) {
      const existingIds = new Set(this.state.responses.map((r) => r.id));
      for (const r of partial.responses) {
        if (!r?.id || existingIds.has(r.id)) continue;
        this.state.responses.push(structuredClone(r));
        existingIds.add(r.id);
        responses++;
      }
    }
    if (partial.mastery && typeof partial.mastery === "object") {
      for (const [k, m] of Object.entries(partial.mastery)) {
        if (!m?.packId) continue;
        this.state.mastery[k] = structuredClone(m);
        mastery++;
      }
    }
    if (partial.conceptMastery && typeof partial.conceptMastery === "object") {
      for (const [k, m] of Object.entries(partial.conceptMastery)) {
        if (!m?.packId) continue;
        this.state.conceptMastery[k] = structuredClone(m);
        conceptMastery++;
      }
    }
    if (partial.reviews && typeof partial.reviews === "object") {
      for (const [k, c] of Object.entries(partial.reviews)) {
        if (!c?.packId) continue;
        this.state.reviews[k] = structuredClone(c);
        reviews++;
      }
    }
    if (partial.examSessions && typeof partial.examSessions === "object") {
      for (const [k, s] of Object.entries(partial.examSessions)) {
        if (!s?.id) continue;
        this.state.examSessions[k] = structuredClone(s);
        examSessions++;
      }
    }
    if (Array.isArray(partial.reports)) {
      const existingIds = new Set(this.state.reports.map((r) => r.id));
      for (const r of partial.reports) {
        if (!r?.id || existingIds.has(r.id)) continue;
        this.state.reports.push(structuredClone(r));
        existingIds.add(r.id);
        reports++;
      }
    }
    if (partial.bundledSync && typeof partial.bundledSync === "object") {
      this.state.bundledSync = { ...(this.state.bundledSync ?? {}), ...structuredClone(partial.bundledSync) };
    }
    this.persist();
    return { packs, responses, mastery, conceptMastery, reviews, examSessions, reports };
  }

  async listVideoMarks(packId: string, examCode: string): Promise<VideoMark[]> {
    return this.state.videoMarks.filter(m => m.packId === packId && m.examCode === examCode).map(m => ({ ...m }));
  }

  private commitMarks(videoMarks: VideoMark[]): void {
    const next = { ...this.state, videoMarks };
    this.store?.setItem(this.storageKey, JSON.stringify(next));
    this.state = next;
  }

  async setVideoMark(mark: VideoMark): Promise<void> {
    const marks = this.state.videoMarks.filter(m => !sameResource(m, mark));
    if (mark.saved || mark.watched) marks.push({ ...mark });
    this.commitMarks(marks);
  }

  async clearVideoMarks(): Promise<void> {
    this.commitMarks([]);
  }

  async resetStudyProgress(opts?: { packId?: string; examCode?: string }): Promise<void> {
    this.state.videoMarks = this.state.videoMarks.filter(m =>
      opts?.packId && (m.packId !== opts.packId || (opts.examCode && m.examCode !== opts.examCode)));
    if (opts?.packId && opts.examCode) {
      this.state.responses = this.state.responses.filter(
        (r) => !(r.packId === opts.packId && r.examCode === opts.examCode),
      );
      for (const k of Object.keys(this.state.mastery)) {
        const m = this.state.mastery[k];
        if (m?.packId === opts.packId && m.examCode === opts.examCode) delete this.state.mastery[k];
      }
      for (const k of Object.keys(this.state.conceptMastery)) {
        const m = this.state.conceptMastery[k];
        if (m?.packId === opts.packId && m.examCode === opts.examCode) delete this.state.conceptMastery[k];
      }
      for (const k of Object.keys(this.state.examSessions)) {
        const s = this.state.examSessions[k];
        if (s?.packId === opts.packId && s.examCode === opts.examCode) delete this.state.examSessions[k];
      }
    } else if (opts?.packId) {
      this.state.responses = this.state.responses.filter((r) => r.packId !== opts.packId);
      for (const k of Object.keys(this.state.mastery)) {
        if (this.state.mastery[k]?.packId === opts.packId) delete this.state.mastery[k];
      }
      for (const k of Object.keys(this.state.conceptMastery)) {
        if (this.state.conceptMastery[k]?.packId === opts.packId) delete this.state.conceptMastery[k];
      }
      for (const k of Object.keys(this.state.reviews)) {
        if (this.state.reviews[k]?.packId === opts.packId) delete this.state.reviews[k];
      }
      for (const k of Object.keys(this.state.examSessions)) {
        if (this.state.examSessions[k]?.packId === opts.packId) delete this.state.examSessions[k];
      }
    } else {
      this.state.responses = [];
      this.state.mastery = {};
      this.state.conceptMastery = {};
      this.state.reviews = {};
      this.state.examSessions = {};
    }
    this.persist();
  }
}
