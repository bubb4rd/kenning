import type { Item, Pack } from "@kenning/core";
import type { Repository } from "./repository.ts";

function isUserAddedItem(item: Item, bundledIds: Set<string>): boolean {
  if (bundledIds.has(item.id)) return false;
  return (
    item.provenance.origin === "personal_upload" ||
    item.provenance.method === "human" ||
    item.provenance.method === "rule_generated" ||
    item.id.startsWith("custom-") ||
    item.id.startsWith("ai-")
  );
}

/**
 * Reconcile a bundled pack against the stored copy in `repo`:
 * - Not installed yet: install `bundled`.
 * - Same version already installed: return `null` (do NOT overwrite) so user-authored
 *   items, edits, AI-generated additions, and retired items persist across launches.
 * - Newer bundled version: upgrade curated content while preserving user-added items
 *   whose IDs are not present in the new bundled pack.
 */
export function mergeBundledPack(existing: Pack | null, bundled: Pack): Pack | null {
  if (!existing) return bundled;
  if (existing.version === bundled.version) return null;

  const bundledIds = new Set(bundled.items.map((i) => i.id));
  const preserved = existing.items.filter((i) => isUserAddedItem(i, bundledIds));
  if (preserved.length === 0) return bundled;

  return {
    ...bundled,
    items: [...bundled.items, ...preserved],
  };
}

/** Sync a bundled pack into `repo` without destroying local edits or additions. */
export async function syncBundledPack(repo: Repository, bundled: Pack): Promise<Pack> {
  const existing = await repo.getPack(bundled.id);
  const next = mergeBundledPack(existing, bundled);
  if (next) {
    await repo.upsertPack(next);
    return next;
  }
  return existing!;
}
