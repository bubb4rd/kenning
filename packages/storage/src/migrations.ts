import {
  GLICKO_DEFAULT_RD,
  GLICKO_MAX_RD,
  GLICKO_MIN_RD,
  ratingFromScore,
} from "@kenning/core";
import type { SqlExecutor } from "./repository.ts";

export interface Migration {
  version: number;
  name: string;
  statements: string[];
  /** Optional post-DDL JS migration step (avoids non-portable SQL functions like ln()). */
  migrate?: (db: SqlExecutor) => Promise<void>;
}

/**
 * Core SQLite schema (plan §10).
 * Each statement is executed individually so every SQLite driver (sqlx, sql.js) handles it identically.
 */
export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: "001_initial",
    statements: [
      `CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS course_pack (
        id TEXT PRIMARY KEY,
        version TEXT NOT NULL,
        title TEXT NOT NULL,
        license TEXT NOT NULL,
        cert_name TEXT NOT NULL,
        cert_vendor TEXT NOT NULL,
        raw_json TEXT NOT NULL,
        installed_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS blueprint (
        pack_id TEXT NOT NULL,
        exam_code TEXT NOT NULL,
        title TEXT NOT NULL,
        max_questions INTEGER NOT NULL,
        minutes INTEGER NOT NULL,
        scale_min REAL NOT NULL,
        scale_max REAL NOT NULL,
        passing_score REAL NOT NULL,
        pbq_first INTEGER NOT NULL,
        PRIMARY KEY (pack_id, exam_code)
      )`,
      `CREATE TABLE IF NOT EXISTS domain (
        pack_id TEXT NOT NULL,
        exam_code TEXT NOT NULL,
        domain_id TEXT NOT NULL,
        title TEXT NOT NULL,
        weight REAL NOT NULL,
        PRIMARY KEY (pack_id, exam_code, domain_id)
      )`,
      `CREATE TABLE IF NOT EXISTS objective (
        pack_id TEXT NOT NULL,
        exam_code TEXT NOT NULL,
        objective_id TEXT NOT NULL,
        domain_id TEXT NOT NULL,
        title TEXT NOT NULL,
        PRIMARY KEY (pack_id, exam_code, objective_id)
      )`,
      `CREATE TABLE IF NOT EXISTS item (
        pack_id TEXT NOT NULL,
        id TEXT NOT NULL,
        type TEXT NOT NULL,
        difficulty REAL NOT NULL,
        exam_eligible INTEGER NOT NULL,
        is_pbq INTEGER NOT NULL,
        provenance_json TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        PRIMARY KEY (pack_id, id)
      )`,
      `CREATE TABLE IF NOT EXISTS item_objective (
        pack_id TEXT NOT NULL,
        item_id TEXT NOT NULL,
        objective_id TEXT NOT NULL,
        PRIMARY KEY (pack_id, item_id, objective_id)
      )`,
      `CREATE TABLE IF NOT EXISTS response (
        id TEXT PRIMARY KEY,
        pack_id TEXT NOT NULL,
        exam_code TEXT NOT NULL,
        exam_session_id TEXT,
        item_id TEXT NOT NULL,
        mode TEXT NOT NULL,
        response_json TEXT NOT NULL,
        grade_json TEXT NOT NULL,
        score REAL NOT NULL,
        correct INTEGER NOT NULL,
        elapsed_ms INTEGER NOT NULL,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_response_pack_item ON response (pack_id, item_id, created_at DESC)`,
      `CREATE TABLE IF NOT EXISTS mastery (
        pack_id TEXT NOT NULL,
        exam_code TEXT NOT NULL,
        objective_id TEXT NOT NULL,
        score REAL NOT NULL,
        attempts INTEGER NOT NULL,
        correct_count INTEGER NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (pack_id, exam_code, objective_id)
      )`,
      `CREATE TABLE IF NOT EXISTS exam_session (
        id TEXT PRIMARY KEY,
        pack_id TEXT NOT NULL,
        exam_code TEXT NOT NULL,
        status TEXT NOT NULL,
        strict INTEGER NOT NULL,
        duration_seconds INTEGER NOT NULL,
        remaining_seconds INTEGER NOT NULL,
        item_ids_json TEXT NOT NULL,
        answers_json TEXT NOT NULL,
        flagged_ids_json TEXT NOT NULL,
        time_per_item_json TEXT NOT NULL,
        current_index INTEGER NOT NULL,
        report_json TEXT,
        started_at TEXT NOT NULL,
        completed_at TEXT,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_exam_session_pack ON exam_session (pack_id, updated_at DESC)`,
      `CREATE TABLE IF NOT EXISTS review_schedule (
        pack_id TEXT NOT NULL,
        item_id TEXT NOT NULL,
        due_at TEXT NOT NULL,
        stability REAL NOT NULL,
        difficulty REAL NOT NULL,
        reps INTEGER NOT NULL,
        lapses INTEGER NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (pack_id, item_id)
      )`,
      `CREATE TABLE IF NOT EXISTS item_report (
        id TEXT PRIMARY KEY,
        pack_id TEXT NOT NULL,
        item_id TEXT NOT NULL,
        reason TEXT NOT NULL,
        note TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`,
    ],
  },
  {
    version: 2,
    name: "002_meta_and_bundled_sync",
    statements: [
      `CREATE TABLE IF NOT EXISTS app_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS bundled_pack_sync (
        pack_id TEXT PRIMARY KEY,
        version TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        synced_at TEXT NOT NULL
      )`,
    ],
  },
  {
    version: 3,
    name: "003_adaptive_engine",
    statements: [
      `ALTER TABLE response ADD COLUMN hint_used INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE response ADD COLUMN eliminated_count INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE mastery ADD COLUMN rating REAL NOT NULL DEFAULT 1500`,
      `ALTER TABLE mastery ADD COLUMN rd REAL NOT NULL DEFAULT 220`,
      `ALTER TABLE mastery ADD COLUMN volatility REAL NOT NULL DEFAULT 0.06`,
      `ALTER TABLE mastery ADD COLUMN fluency REAL NOT NULL DEFAULT 0.5`,
      `CREATE TABLE IF NOT EXISTS concept_mastery (
        pack_id TEXT NOT NULL,
        exam_code TEXT NOT NULL,
        concept TEXT NOT NULL,
        score REAL NOT NULL,
        attempts INTEGER NOT NULL,
        correct_count INTEGER NOT NULL,
        lapses INTEGER NOT NULL DEFAULT 0,
        rating REAL NOT NULL DEFAULT 1500,
        rd REAL NOT NULL DEFAULT 220,
        volatility REAL NOT NULL DEFAULT 0.06,
        fluency REAL NOT NULL DEFAULT 0.5,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (pack_id, exam_code, concept)
      )`,
    ],
    async migrate(db) {
      const rows = await db.select<{
        pack_id: string;
        exam_code: string;
        objective_id: string;
        score: number;
        attempts: number;
      }>(`SELECT pack_id, exam_code, objective_id, score, attempts FROM mastery WHERE attempts > 0`);

      for (const row of rows) {
        const score = Number(row.score);
        const attempts = Math.max(1, Number(row.attempts));
        const rating = Number(ratingFromScore(score).toFixed(2));
        const rd = Number(
          Math.min(GLICKO_MAX_RD, Math.max(GLICKO_MIN_RD, GLICKO_DEFAULT_RD / Math.sqrt(1 + 0.45 * attempts))).toFixed(
            2,
          ),
        );
        await db.execute(
          `UPDATE mastery SET rating = $1, rd = $2 WHERE pack_id = $3 AND exam_code = $4 AND objective_id = $5`,
          [rating, rd, row.pack_id, row.exam_code, row.objective_id],
        );
      }
    },
  },
  {
    version: 4,
    name: "video_marks",
    statements: [
      `CREATE TABLE IF NOT EXISTS video_mark (
        pack_id TEXT NOT NULL, exam_code TEXT NOT NULL, objective_id TEXT NOT NULL,
        resource_id TEXT NOT NULL, clip TEXT NOT NULL, saved INTEGER NOT NULL, watched INTEGER NOT NULL,
        PRIMARY KEY (pack_id, exam_code, objective_id, resource_id)
      )`,
    ],
  },
];
