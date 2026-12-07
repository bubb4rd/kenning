import initSqlJs, { type Database } from "sql.js";
import { describe, expect, it } from "vitest";
import { buildExamSimulation, grade, Pack, scoreExamSession } from "@kenning/core";
import raw from "../../../packs/secplus-701/pack.json";
import { MemoryRepository, SqliteRepository, type Repository, type SqlExecutor } from "../src/index.ts";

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
  });
}

runRepositoryContract("SqliteRepository (sql.js)", async () => {
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  return new SqliteRepository(new SqlJsExecutor(db));
});

runRepositoryContract("MemoryRepository", async () => new MemoryRepository());
