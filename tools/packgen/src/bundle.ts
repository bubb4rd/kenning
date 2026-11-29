import { createHash } from "node:crypto";
import { z } from "zod";
import { checkPack, Pack } from "@kenning/core";
import { evaluatePackStatic } from "./eval/static.ts";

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
  format: z.literal("kenning.kpack.v1"),
  manifest: KpackManifest,
  pack: Pack,
});

export type KpackBundle = z.infer<typeof KpackBundle>;

function sha256Pack(pack: Pack): string {
  return createHash("sha256").update(JSON.stringify(pack)).digest("hex");
}

/** Build a verified `.kpack` bundle ready for distribution (plan §10, Tier 1 gate). */
export function createKpackBundle(
  packInput: Pack,
  builtAt = new Date().toISOString(),
  opts: { strict?: boolean } = {},
): KpackBundle {
  const pack = Pack.parse(packInput);
  const evalReport = evaluatePackStatic(pack, { strict: opts.strict });
  if (!evalReport.passed) {
    const blocking = evalReport.findings.filter((f) => f.severity === "error" || opts.strict);
    throw new Error(
      `Cannot bundle pack with kenning-eval Tier 1 failures:\n${blocking
        .slice(0, 15)
        .map((f) => `- [${f.ruleId}] ${f.itemId ?? "(pack)"}: ${f.message}`)
        .join("\n")}`,
    );
  }
  return {
    format: "kenning.kpack.v1",
    manifest: {
      id: pack.id,
      version: pack.version,
      title: pack.title,
      license: pack.license,
      itemCount: pack.items.length,
      sha256: sha256Pack(pack),
      builtAt,
    },
    pack,
  };
}

/** Verify bundle format, SHA-256 integrity, pack schema, and semantic checks. */
export function verifyKpackBundle(raw: unknown): { ok: true; bundle: KpackBundle } | { ok: false; errors: string[] } {
  const parsed = KpackBundle.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`),
    };
  }
  const bundle = parsed.data;
  const errors: string[] = [];
  const actualHash = sha256Pack(bundle.pack);
  if (actualHash !== bundle.manifest.sha256) {
    errors.push(`sha256 mismatch: manifest=${bundle.manifest.sha256}, actual=${actualHash}`);
  }
  if (bundle.manifest.itemCount !== bundle.pack.items.length) {
    errors.push(`itemCount mismatch: manifest=${bundle.manifest.itemCount}, actual=${bundle.pack.items.length}`);
  }
  const issues = checkPack(bundle.pack);
  for (const iss of issues) errors.push(`${iss.itemId}: ${iss.message}`);

  return errors.length === 0 ? { ok: true, bundle } : { ok: false, errors };
}
