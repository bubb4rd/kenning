import {
  MemoryRepository,
  migrateLocalStorageToSqlite,
  SqliteRepository,
  type Repository,
  type SqlExecutor,
} from "@kenning/storage";

export interface StorageHandle {
  repo: Repository;
  backend: "sqlite" | "localStorage";
  /** Present when desktop SQLite failed to open and Kenning fell back to browser storage. */
  fallbackReason?: string;
}

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

let pendingOpen: Promise<StorageHandle> | null = null;

async function openRepositoryOnce(): Promise<StorageHandle> {
  let fallbackReason: string | undefined;
  if (isTauriRuntime()) {
    try {
      const { default: Database } = await import("@tauri-apps/plugin-sql");
      const db = await Database.load("sqlite:kenning.db");
      const executor: SqlExecutor = {
        execute: (sql, params) => db.execute(sql, params),
        select: <T>(sql: string, params?: unknown[]) => db.select<T>(sql, params),
      };
      const repo = new SqliteRepository(executor);
      await repo.init();
      try {
        const store = typeof window !== "undefined" ? window.localStorage : undefined;
        await migrateLocalStorageToSqlite(repo, store);
      } catch (migrationErr) {
        console.warn("Legacy localStorage migration failed; continuing with SQLite:", migrationErr);
      }
      return { repo, backend: "sqlite" };
    } catch (err) {
      fallbackReason = err instanceof Error ? err.message : String(err);
      console.warn("SQLite unavailable, falling back to browser storage:", err);
    }
  }

  let fallbackStore: Storage | undefined;
  try {
    fallbackStore = typeof window !== "undefined" ? window.localStorage : undefined;
  } catch {
    fallbackStore = undefined;
  }
  const repo = new MemoryRepository({ store: fallbackStore });
  await repo.init();
  return { repo, backend: "localStorage", fallbackReason };
}

/**
 * Open the local storage backend.
 * Uses SQLite via @tauri-apps/plugin-sql inside Tauri, and falls back to
 * localStorage-backed MemoryRepository when developing in a plain browser.
 * Coalesces concurrent/repeated calls (e.g. React StrictMode double-mount)
 * so initialization, migrations, and serialized writes share one instance.
 */
export function openRepository(): Promise<StorageHandle> {
  if (!pendingOpen) {
    pendingOpen = openRepositoryOnce().catch((err) => {
      pendingOpen = null;
      throw err;
    });
  }
  return pendingOpen;
}
