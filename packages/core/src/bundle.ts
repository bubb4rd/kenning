import { z } from "zod";
import { Pack } from "./pack.ts";

export const KpackManifest = z.object({
  id: z.string().min(1),
  version: z.string().min(1),
  title: z.string().min(1),
  license: z.string().min(1),
  itemCount: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  builtAt: z.iso.datetime(),
});

export const KpackBundle = z.object({
  format: z.enum(["kenning.kpack.v1", "kenning.kpack.v2"]),
  manifest: KpackManifest,
  pack: Pack,
});

export type KpackBundle = z.infer<typeof KpackBundle>;

export function bundleFormat(pack: Pack): KpackBundle["format"] {
  return pack.exams.some((exam) => exam.objectives.some((o) => o.resources !== undefined))
    ? "kenning.kpack.v2"
    : "kenning.kpack.v1";
}

export function legacyPack(pack: Pack): Pack {
  return {
    ...pack,
    exams: pack.exams.map((exam) => ({
      ...exam,
      objectives: exam.objectives.map(({ resources: _, ...objective }) => objective),
    })),
  };
}

// Hash the original JSON payload on each platform, before Zod strips unknown fields.
export function readBundle(
  raw: unknown,
  digest: string,
): { ok: true; bundle: KpackBundle } | { ok: false; errors: string[] } {
  const envelope = KpackBundle.omit({ pack: true }).safeParse(raw);
  if (!envelope.success) return { ok: false, errors: ["Unsupported bundle version or invalid manifest"] };
  const { manifest, format } = envelope.data;
  if (manifest.sha256 !== digest) return { ok: false, errors: ["Bundle integrity check failed: sha256 mismatch"] };
  const parsed = KpackBundle.safeParse(raw);
  if (!parsed.success)
    return { ok: false, errors: parsed.error.issues.map((i) => i.path.join(".") + ": " + i.message) };
  const { pack } = parsed.data;
  if (format === "kenning.kpack.v1" && bundleFormat(pack) !== format)
    return { ok: false, errors: ["Video resources require a v2 bundle"] };
  if (
    manifest.id !== pack.id ||
    manifest.version !== pack.version ||
    manifest.title !== pack.title ||
    manifest.license !== pack.license ||
    manifest.itemCount !== pack.items.length
  )
    return { ok: false, errors: ["Manifest does not match pack"] };
  return { ok: true, bundle: parsed.data };
}
