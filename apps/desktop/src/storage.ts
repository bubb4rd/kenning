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
}

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/**
 * Open the local storage backend.
 * Uses SQLite via @tauri-apps/plugin-sql inside Tauri, and falls back to
 * localStorage-backed MemoryRepository when developing in a plain browser.
 */
export async function openRepository(): Promise<StorageHandle> {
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
      await migrateLocalStorageToSqlite(
        repo,
        typeof window !== "undefined" ? window.localStorage : undefined,
      );
      return { repo, backend: "sqlite" };
    } catch (err) {
      console.warn("SQLite unavailable, falling back to browser storage:", err);
    }
  }

  const repo = new MemoryRepository({
    store: typeof window !== "undefined" ? window.localStorage : undefined,
  });
  await repo.init();
  return { repo, backend: "localStorage" };
}
