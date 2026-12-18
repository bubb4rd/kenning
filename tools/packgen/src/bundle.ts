import { createHash } from "node:crypto";
import { checkPack, Pack, KpackBundle, bundleFormat, readBundle } from "@kenning/core";
export { KpackManifest, KpackBundle } from "@kenning/core";
import { evaluatePackStatic } from "./eval/static.ts";

function sha256Pack(pack: unknown): string {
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
    format: bundleFormat(pack),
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
  const digest = raw && typeof raw === "object" && "pack" in raw && raw.pack !== undefined
    ? sha256Pack(raw.pack) : "";
  const parsed = readBundle(raw, digest);
  if (!parsed.ok) return parsed;
  const { bundle } = parsed;
  const errors: string[] = [];
  const issues = checkPack(bundle.pack);
  for (const iss of issues) errors.push(`${iss.itemId}: ${iss.message}`);

  return errors.length === 0 ? { ok: true, bundle } : { ok: false, errors };
}
