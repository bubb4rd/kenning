import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Item } from "@kenning/core";

/** Recursively sort object keys so identical items always hash to the same sha256. */
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = canonicalize(v);
    }
    return out;
  }
  return value;
}

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

/** Content-addressed SHA-256 of a canonicalized item (used to cache Tier 2 verdicts). */
export function canonicalItemHash(item: Item): string {
  return sha256Hex(JSON.stringify(canonicalize(item)));
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "default";
}

export interface EvalCache {
  getItemVerdict<T>(itemHash: string, judgeKey: string): Promise<T | null>;
  setItemVerdict<T>(itemHash: string, judgeKey: string, data: T): Promise<void>;
  getUrlResult<T>(url: string, maxAgeMs?: number): Promise<T | null>;
  setUrlResult<T>(url: string, data: T): Promise<void>;
}

const DEFAULT_URL_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function createFileEvalCache(cacheDir: string, disabled = false): EvalCache {
  const readJson = async <T>(filePath: string): Promise<T | null> => {
    if (disabled) return null;
    try {
      const raw = await readFile(filePath, "utf8");
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  };

  const writeJson = async (filePath: string, data: unknown): Promise<void> => {
    if (disabled) return;
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  };

  return {
    async getItemVerdict<T>(itemHash: string, judgeKey: string): Promise<T | null> {
      const file = join(cacheDir, `${itemHash}-${slug(judgeKey)}.json`);
      return readJson<T>(file);
    },
    async setItemVerdict<T>(itemHash: string, judgeKey: string, data: T): Promise<void> {
      const file = join(cacheDir, `${itemHash}-${slug(judgeKey)}.json`);
      await writeJson(file, data);
    },
    async getUrlResult<T>(url: string, maxAgeMs = DEFAULT_URL_TTL_MS): Promise<T | null> {
      const file = join(cacheDir, "urls", `${sha256Hex(url)}.json`);
      const entry = await readJson<{ checkedAt?: string; data: T }>(file);
      if (!entry) return null;
      if (entry.checkedAt && Date.now() - Date.parse(entry.checkedAt) > maxAgeMs) return null;
      return entry.data;
    },
    async setUrlResult<T>(url: string, data: T): Promise<void> {
      const file = join(cacheDir, "urls", `${sha256Hex(url)}.json`);
      await writeJson(file, { url, checkedAt: new Date().toISOString(), data });
    },
  };
}
