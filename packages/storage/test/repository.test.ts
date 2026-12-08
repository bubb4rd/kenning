import initSqlJs, { type Database } from "sql.js";
import { describe, expect, it } from "vitest";
import { buildExamSimulation, checkPack, grade, Pack, scoreExamSession } from "@kenning/core";
import raw from "../../../packs/secplus-701/pack.json";
import {
  DEFAULT_MEMORY_STORAGE_KEY,
  LOCAL_STORAGE_MIGRATION_META_KEY,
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
});
