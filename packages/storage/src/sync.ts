import type { Item, Pack } from "@kenning/core";
import type { Repository } from "./repository.ts";

function isUserEditedBundledItem(item: Item): boolean {
  return item.provenance.origin === "personal_upload";
}

function isUserAddedItem(item: Item, bundledIds: Set<string>): boolean {
  if (bundledIds.has(item.id)) return false;
  return (
    item.provenance.origin === "personal_upload" ||
    (item.provenance.origin !== "kenning_curated" && item.provenance.method === "human") ||
    item.provenance.method === "rule_generated" ||
    item.id.startsWith("custom-") ||
    item.id.startsWith("ai-")
  );
}

/** Compare two dot-separated semver strings (returns >0 if a > b, <0 if a < b, 0 if equal). */
export function compareSemver(a: string, b: string): number {
  const parse = (v: string) =>
    v
      .replace(/^v/i, "")
      .split("-")[0]!
      .split(".")
      .map((n) => Number.parseInt(n, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export interface MergeBundledPackOptions {
  /** Fingerprint of the bundled pack last synced into storage, if known. */
  previousBundledHash?: string | null;
  /** Fingerprint of the current bundled pack being synced. */
  currentBundledHash?: string;
}

/** Fast deterministic 64-bit content fingerprint for a bundled pack. */
export function hashPack(pack: Pack): string {
  const json = JSON.stringify(pack);
  let h1 = 0x811c9dc5;
  let h2 = 0x050c5d1f;
  for (let i = 0; i < json.length; i++) {
    const c = json.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b);
  }
  return `h64:${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

/**
 * Reconcile a bundled pack against the stored copy in `repo`:
 * - Not installed yet: install `bundled`.
 * - Installed version is NEWER than `bundled` (e.g. user imported a newer `.kpack`): return `null` (never downgrade).
 * - Same version AND unchanged bundled content hash: return `null` (do NOT overwrite)
 *   so user-authored items, edits, AI-generated additions, and retired items persist across launches.
 * - Newer bundled version OR updated bundled content hash: upgrade curated content while
 *   preserving user-edited bundled items (`origin: "personal_upload"`) and user-added items.
 */
export function mergeBundledPack(
  existing: Pack | null,
  bundled: Pack,
  opts?: MergeBundledPackOptions,
): Pack | null {
  if (!existing) return bundled;

  const semverDiff = compareSemver(existing.version, bundled.version);
  // Never downgrade a newer user-imported .kpack back to an older bundled version.
  if (semverDiff > 0) return null;

  const versionChanged = existing.version !== bundled.version;
  const hashChanged = Boolean(
    opts?.previousBundledHash &&
      opts?.currentBundledHash &&
      opts.previousBundledHash !== opts.currentBundledHash,
  );
  if (!versionChanged && !hashChanged) return null;

  const bundledIds = new Set(bundled.items.map((i) => i.id));
  const userOverridesById = new Map<string, Item>();
  for (const item of existing.items) {
    if (bundledIds.has(item.id) && isUserEditedBundledItem(item)) {
      userOverridesById.set(item.id, item);
    }
  }
  const mergedBundled =
    userOverridesById.size > 0
      ? bundled.items.map((item) => userOverridesById.get(item.id) ?? item)
      : bundled.items;
  const preserved = existing.items.filter((i) => isUserAddedItem(i, bundledIds));
  if (preserved.length === 0 && userOverridesById.size === 0) return bundled;

  return {
    ...bundled,
    items: [...mergedBundled, ...preserved],
  };
}

/** Sync a bundled pack into `repo` without destroying local edits or additions. */
export async function syncBundledPack(repo: Repository, bundled: Pack): Promise<Pack> {
  const existing = await repo.getPack(bundled.id);
  const currentBundledHash = hashPack(bundled);
  const previousBundledHash = (await repo.getBundledPackHash?.(bundled.id)) ?? null;
  const next = mergeBundledPack(existing, bundled, {
    previousBundledHash,
    currentBundledHash,
  });
  if (next) {
    await repo.upsertPack(next);
    await repo.setBundledPackHash?.(bundled.id, bundled.version, currentBundledHash);
    return next;
  }
  if (!previousBundledHash) {
    await repo.setBundledPackHash?.(bundled.id, bundled.version, currentBundledHash);
  }
  return existing!;
}
