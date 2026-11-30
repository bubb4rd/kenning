#!/usr/bin/env node
/**
 * Checks or bumps Kenning's release version across all desktop & Tauri manifests:
 *   - apps/desktop/package.json
 *   - apps/desktop/src-tauri/tauri.conf.json
 *   - apps/desktop/src-tauri/Cargo.toml
 *
 * Usage:
 *   node scripts/release-version.mjs check [vX.Y.Z]
 *   node scripts/release-version.mjs bump <X.Y.Z>
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const FILES = {
  desktopPkg: resolve(ROOT, "apps/desktop/package.json"),
  tauriConf: resolve(ROOT, "apps/desktop/src-tauri/tauri.conf.json"),
  cargoToml: resolve(ROOT, "apps/desktop/src-tauri/Cargo.toml"),
};

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

function readVersions() {
  const pkg = JSON.parse(readFileSync(FILES.desktopPkg, "utf8"));
  const tauri = JSON.parse(readFileSync(FILES.tauriConf, "utf8"));
  const cargo = readFileSync(FILES.cargoToml, "utf8");
  const cargoMatch = cargo.match(/^\[package\][\s\S]*?^version\s*=\s*"([^"]+)"/m);
  if (!cargoMatch) {
    throw new Error(`Could not find [package] version in ${FILES.cargoToml}`);
  }
  return {
    desktopPkg: String(pkg.version ?? ""),
    tauriConf: String(tauri.version ?? ""),
    cargoToml: cargoMatch[1],
  };
}

function normalizeVersion(raw) {
  return raw.replace(/^v/, "").trim();
}

function cmdCheck(expectedTag) {
  const versions = readVersions();
  const unique = new Set(Object.values(versions));
  let failed = false;

  if (unique.size !== 1) {
    console.error("Version mismatch across release manifests:");
    for (const [name, ver] of Object.entries(versions)) {
      console.error(`  ${name}: ${ver}`);
    }
    failed = true;
  }

  const current = versions.desktopPkg;
  if (!SEMVER_RE.test(current)) {
    console.error(`Invalid semver version "${current}"`);
    failed = true;
  }

  if (expectedTag) {
    const expected = normalizeVersion(expectedTag);
    if (!SEMVER_RE.test(expected)) {
      console.error(`Invalid expected release tag/version "${expectedTag}"`);
      failed = true;
    } else if (current !== expected) {
      console.error(`Manifest version (${current}) does not match release tag (${expectedTag})`);
      failed = true;
    }
  }

  if (failed) {
    process.exit(1);
  }
  console.log(`Release manifests in sync: v${current}`);
}

function cmdBump(rawNext) {
  if (!rawNext) {
    console.error("Usage: node scripts/release-version.mjs bump <X.Y.Z>");
    process.exit(1);
  }
  const next = normalizeVersion(rawNext);
  if (!SEMVER_RE.test(next)) {
    console.error(`Invalid semver version "${rawNext}". Expected X.Y.Z (e.g. 0.2.0).`);
    process.exit(1);
  }

  const pkg = JSON.parse(readFileSync(FILES.desktopPkg, "utf8"));
  pkg.version = next;
  writeFileSync(FILES.desktopPkg, JSON.stringify(pkg, null, 2) + "\n");

  const tauri = JSON.parse(readFileSync(FILES.tauriConf, "utf8"));
  tauri.version = next;
  writeFileSync(FILES.tauriConf, JSON.stringify(tauri, null, 2) + "\n");

  const cargo = readFileSync(FILES.cargoToml, "utf8");
  const updatedCargo = cargo.replace(
    /(^\[package\][\s\S]*?^version\s*=\s*")([^"]+)(")/m,
    `$1${next}$3`,
  );
  if (updatedCargo === cargo && readVersions().cargoToml !== next) {
    throw new Error("Failed to update Cargo.toml version");
  }
  writeFileSync(FILES.cargoToml, updatedCargo);

  console.log(`Bumped desktop release version to ${next}:`);
  console.log("  - apps/desktop/package.json");
  console.log("  - apps/desktop/src-tauri/tauri.conf.json");
  console.log("  - apps/desktop/src-tauri/Cargo.toml");
  console.log(`\nNext steps:\n  1. Run: cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml (updates Cargo.lock)\n  2. Commit & tag: git tag v${next} && git push origin v${next}`);
}

const [subcmd, arg] = process.argv.slice(2);
if (subcmd === "check") {
  cmdCheck(arg);
} else if (subcmd === "bump") {
  cmdBump(arg);
} else {
  console.error("Usage: node scripts/release-version.mjs <check [vX.Y.Z] | bump <X.Y.Z>>");
  process.exit(1);
}
