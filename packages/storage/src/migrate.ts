import {
  DEFAULT_MEMORY_STORAGE_KEY,
  type KeyValueStore,
  type MemorySnapshot,
} from "./memory.ts";
import type { SnapshotImportCounts, SqliteRepository } from "./sqlite.ts";

export const LOCAL_STORAGE_MIGRATION_META_KEY = "migrated_local_storage_v1";

export interface LocalStorageMigrationResult {
  migrated: boolean;
  reason:
    | "migrated"
    | "no_store"
    | "already_migrated"
    | "empty_source"
    | "corrupt_source"
    | "empty_snapshot"
    | "sqlite_non_empty";
  counts?: SnapshotImportCounts;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function hasSnapshotData(snapshot: Partial<MemorySnapshot>): boolean {
  return (
    (isPlainObject(snapshot.packs) && Object.keys(snapshot.packs).length > 0) ||
    (Array.isArray(snapshot.responses) && snapshot.responses.length > 0) ||
    (isPlainObject(snapshot.mastery) && Object.keys(snapshot.mastery).length > 0) ||
    (isPlainObject(snapshot.conceptMastery) && Object.keys(snapshot.conceptMastery).length > 0) ||
    (isPlainObject(snapshot.reviews) && Object.keys(snapshot.reviews).length > 0) ||
    (isPlainObject(snapshot.examSessions) && Object.keys(snapshot.examSessions).length > 0) ||
    (Array.isArray(snapshot.reports) && snapshot.reports.length > 0)
  );
}

const migrationChains = new WeakMap<SqliteRepository, Promise<unknown>>();

function serializeMigration<T>(repo: SqliteRepository, fn: () => Promise<T>): Promise<T> {
  const prev = migrationChains.get(repo) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  migrationChains.set(
    repo,
    next.then(
      () => undefined,
      () => undefined,
    ),
  );
  return next;
}

/**
 * One-time, crash-safe migration from the localStorage fallback (`kenning.storage.v1`)
 * into `SqliteRepository`.
 *
 * - Runs only when SQLite is empty (or resuming an interrupted `"in_progress"` migration).
 * - Never overwrites an already-populated SQLite database.
 * - Imports responses, mastery, concept mastery, review cards, exam sessions, reports, and packs.
 * - Clears the legacy `localStorage` key only after SQLite writes succeed and the `"done"`
 *   marker is persisted.
 */
export async function migrateLocalStorageToSqlite(
  repo: SqliteRepository,
  store?: KeyValueStore,
  storageKey = DEFAULT_MEMORY_STORAGE_KEY,
): Promise<LocalStorageMigrationResult> {
  return serializeMigration(repo, async () => {
    if (!store) {
      return { migrated: false, reason: "no_store" };
    }

    const state = await repo.getMeta(LOCAL_STORAGE_MIGRATION_META_KEY);
    if (state === "done" || state === "skipped_non_empty") {
      return { migrated: false, reason: "already_migrated" };
    }

    let raw: string | null;
    try {
      raw = store.getItem(storageKey);
    } catch {
      return { migrated: false, reason: "no_store" };
    }
    if (!raw) {
      return { migrated: false, reason: "empty_source" };
    }

    let parsed: Partial<MemorySnapshot>;
    try {
      const value: unknown = JSON.parse(raw);
      if (!isPlainObject(value)) {
        return { migrated: false, reason: "corrupt_source" };
      }
      parsed = value as Partial<MemorySnapshot>;
    } catch {
      return { migrated: false, reason: "corrupt_source" };
    }

    if (!hasSnapshotData(parsed)) {
      return { migrated: false, reason: "empty_snapshot" };
    }

    if (state !== "in_progress" && (await repo.hasAnyData())) {
      await repo.setMeta(LOCAL_STORAGE_MIGRATION_META_KEY, "skipped_non_empty");
      return { migrated: false, reason: "sqlite_non_empty" };
    }

    await repo.setMeta(LOCAL_STORAGE_MIGRATION_META_KEY, "in_progress");
    const counts = await repo.importSnapshot(parsed);
    await repo.setMeta(LOCAL_STORAGE_MIGRATION_META_KEY, "done");
    try {
      store.removeItem?.(storageKey);
    } catch {
      // Non-fatal: migration is already recorded as done in SQLite.
    }

    return { migrated: true, reason: "migrated", counts };
  });
}
