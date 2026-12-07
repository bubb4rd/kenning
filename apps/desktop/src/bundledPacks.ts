import { Pack } from "@kenning/core";

export const BUNDLED_PACK_IDS = [
  "secplus-sy0-701",
  "aplus-1201-1202",
  "netplus-n10-009",
] as const;

const PACK_LOADERS: Array<() => Promise<{ default: unknown }>> = [
  () => import("../../../packs/secplus-701/pack.json"),
  () => import("../../../packs/aplus/pack.json"),
  () => import("../../../packs/netplus-009/pack.json"),
];

/**
 * Dynamically imports and validates the bundled starter packs so their JSON
 * payloads live in separate async chunks instead of bloating the initial entry bundle.
 */
export async function loadBundledPacks(): Promise<Pack[]> {
  const modules = await Promise.all(PACK_LOADERS.map((load) => load()));
  const packs: Pack[] = [];
  for (const mod of modules) {
    const parsed = Pack.safeParse(mod.default);
    if (parsed.success) {
      packs.push(parsed.data);
    }
  }
  return packs;
}
