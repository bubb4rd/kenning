#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { legacyPack, Pack, type ItemType } from "@kenning/core";
import { createKpackBundle, verifyKpackBundle } from "./bundle.ts";
import { selectCrossFamilyProviderName } from "./eval/behavioral.ts";
import { formatEvalMarkdown, formatEvalTerminal } from "./eval/report.ts";
import { runPackEval } from "./eval/run.ts";
import { createProvider, generateItems, type TextModelProvider } from "./generate.ts";
import { approveItems, formatItemForReview, listUnreviewed } from "./review.ts";
import { analyzePack, formatAnalysis } from "./validate.ts";

function commandExists(cmd: string): boolean {
  const res = spawnSync(cmd, ["--version"], { stdio: "ignore" });
  return res.status === 0;
}

const HELP = `packgen — Kenning content pack CLI

Usage:
  packgen validate <pack.json> [--json]
  packgen stats <pack.json> [--json]
  packgen eval <pack.json> [--static-only] [--check-urls] [--solve] [--judge <name>] [--fast-judge <name>] [--model <id>] [--concurrency <n>] [--json] [--strict] [--out <report.md>] [--filter <itemId|domain>] [--no-cache]
  packgen review <pack.json> [--item <id>] [--approve <id[,id...]> | --approve-all]
  packgen generate <pack.json> --objective <id> --type <itemType> [--count <n>] [--provider <name>] [--model <id>] [--verify] [--write]
  packgen bundle <pack.json> [--out <file.kpack>] [--strict] [--legacy]
  packgen verify-bundle <file.kpack>

Item types: mcq.single, mcq.multi, tf, flashcard, short_answer, matching, ordering, pbq.firewall, pbq.config, pbq.log, pbq.topology, pbq.terminal, pbq.hotspot
Providers:  anthropic, openai, google, ollama, claude-cli, codex-cli
`;

const BOOLEAN_FLAGS = new Set([
  "json",
  "strict",
  "legacy",
  "static-only",
  "check-urls",
  "solve",
  "no-cache",
  "approve-all",
  "verify",
  "write",
]);

function parseFlags(args: string[]): { positional: string[]; flags: Record<string, string | boolean> } {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = args[i + 1];
      if (!BOOLEAN_FLAGS.has(key) && next && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

function resolvePath(path: string): string {
  return resolve(process.env.INIT_CWD ?? process.cwd(), path);
}

async function readJsonFile(path: string): Promise<unknown> {
  return JSON.parse(await readFile(resolvePath(path), "utf8"));
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === "--help" || command === "-h") {
    console.log(HELP);
    return;
  }

  const { positional, flags } = parseFlags(rest);

  switch (command) {
    case "validate":
    case "stats": {
      const file = positional[0];
      if (!file) throw new Error("Missing <pack.json> path");
      const raw = await readJsonFile(file);
      const analysis = analyzePack(raw);
      if (flags.json) {
        console.log(JSON.stringify({ ...analysis, pack: undefined }, null, 2));
      } else {
        console.log(formatAnalysis(analysis));
      }
      if (!analysis.ok) process.exitCode = 1;
      return;
    }

    case "eval": {
      const file = positional[0];
      if (!file) throw new Error("Missing <pack.json> path");
      const raw = await readJsonFile(file);
      const staticOnly = Boolean(flags["static-only"]);
      const checkUrls = !staticOnly && Boolean(flags["check-urls"]);
      const solve = !staticOnly && Boolean(flags.solve);
      const concurrency =
        typeof flags.concurrency === "string" && Number.isFinite(Number(flags.concurrency))
          ? Math.max(1, Math.floor(Number(flags.concurrency)))
          : 1;

      const providerCache = new Map<string, TextModelProvider>();
      const getProvider = (name: string, model?: string) => {
        const key = `${name}:${model ?? ""}`;
        let p = providerCache.get(key);
        if (!p) {
          p = createProvider(name, model);
          providerCache.set(key, p);
        }
        return p;
      };

      const explicitJudge = typeof flags.judge === "string" ? flags.judge : undefined;
      const judgeModel = typeof flags.model === "string" ? flags.model : undefined;
      const fastJudgeName = typeof flags["fast-judge"] === "string" ? flags["fast-judge"] : undefined;
      const hasClaudeCli = solve && !explicitJudge ? commandExists("claude") : false;
      const hasCodexCli = solve && !explicitJudge ? commandExists("codex") : false;

      const report = await runPackEval(
        raw,
        {
          strict: Boolean(flags.strict),
          filter: typeof flags.filter === "string" ? flags.filter : undefined,
          checkUrls,
          solve,
          noCache: Boolean(flags["no-cache"]),
          concurrency,
        },
        solve
          ? {
              expertJudge: explicitJudge ? getProvider(explicitJudge, judgeModel) : undefined,
              fastJudge: fastJudgeName ? getProvider(fastJudgeName) : undefined,
              judgeForItem: explicitJudge
                ? undefined
                : (item) => {
                    const pick = selectCrossFamilyProviderName(item.provenance.provider, {
                      hasAnthropic: Boolean(process.env.ANTHROPIC_API_KEY),
                      hasOpenAi: Boolean(process.env.OPENAI_API_KEY),
                      hasGoogle: Boolean(process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY),
                      hasClaudeCli,
                      hasCodexCli,
                    });
                    return getProvider(pick.provider, judgeModel);
                  },
              onProgress: (completed, total, itemId, cached) => {
                if (!cached || completed === total || completed % 25 === 0) {
                  process.stderr.write(`[eval] ${completed}/${total} ${itemId}${cached ? " (cached)" : ""}\n`);
                }
              },
            }
          : {},
      );

      if (typeof flags.out === "string") {
        await writeFile(resolvePath(flags.out), `${formatEvalMarkdown(report)}\n`, "utf8");
      }
      if (flags.json) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(formatEvalTerminal(report));
        if (typeof flags.out === "string") {
          console.log(`\nWrote Markdown report to ${flags.out}`);
        }
      }
      process.exitCode = report.exitCode;
      return;
    }

    case "review": {
      const file = positional[0];
      if (!file) throw new Error("Missing <pack.json> path");
      const pack = Pack.parse(await readJsonFile(file));

      if (flags.approve || flags["approve-all"]) {
        const ids = flags["approve-all"]
          ? listUnreviewed(pack).map((i) => i.id)
          : String(flags.approve)
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean);
        const { pack: updated, approved } = approveItems(pack, ids);
        await writeFile(resolvePath(file), `${JSON.stringify(updated, null, 2)}\n`, "utf8");
        console.log(`Marked ${approved.length} item(s) as ai_generated_reviewed: ${approved.join(", ") || "(none)"}`);
        return;
      }

      if (typeof flags.item === "string") {
        const found = pack.items.find((i) => i.id === flags.item);
        if (!found) throw new Error(`Item not found: ${flags.item}`);
        console.log(formatItemForReview(found));
        return;
      }

      const pending = listUnreviewed(pack);
      console.log(`${pending.length} item(s) awaiting human review (method=ai_generated):`);
      for (const item of pending) {
        console.log(`  - ${item.id} (${item.type}, obj ${item.objectives.join(",")})`);
      }
      if (pending.length > 0) {
        console.log(`\nInspect an item: packgen review ${file} --item ${pending[0]!.id}`);
        console.log(`Approve an item: packgen review ${file} --approve ${pending[0]!.id}`);
      }
      return;
    }

    case "generate": {
      const file = positional[0];
      if (!file) throw new Error("Missing <pack.json> path");
      const examCode = typeof flags.exam === "string" ? flags.exam : undefined;
      const objectiveId = typeof flags.objective === "string" ? flags.objective : "";
      const type = (typeof flags.type === "string" ? flags.type : "mcq.single") as ItemType;
      const providerName = typeof flags.provider === "string" ? flags.provider : "claude-cli";
      const model = typeof flags.model === "string" ? flags.model : undefined;
      const count = typeof flags.count === "string" ? Math.max(1, Number(flags.count)) : 1;
      const verify = Boolean(flags.verify);
      if (!objectiveId) throw new Error("Missing --objective <id>");

      const pack = Pack.parse(await readJsonFile(file));
      const provider = createProvider(providerName, model);
      const outcome = await generateItems(pack, provider, { examCode, objectiveId, type, count, verify });

      for (const item of outcome.items) {
        console.log(formatItemForReview(item));
        console.log("");
      }
      if (outcome.rejected.length > 0) {
        console.error(`Rejected attempts (${outcome.rejected.length}):`);
        for (const r of outcome.rejected) console.error(`  attempt ${r.attempt}: ${r.reason}`);
      }
      if (flags.write && outcome.items.length > 0) {
        const updated: Pack = { ...pack, items: [...pack.items, ...outcome.items] };
        Pack.parse(updated);
        await writeFile(resolvePath(file), `${JSON.stringify(updated, null, 2)}\n`, "utf8");
        console.log(`Wrote ${outcome.items.length} new item(s) to ${file}`);
      } else if (outcome.items.length > 0) {
        console.log("Dry run — pass --write to append generated items to the pack.");
      } else {
        process.exitCode = 1;
      }
      return;
    }

    case "bundle": {
      const file = positional[0];
      if (!file) throw new Error("Missing <pack.json> path");
      const pack = Pack.parse(await readJsonFile(file));
      if (flags.legacy) console.warn("Exporting v1 without video resources.");
      const bundle = createKpackBundle(flags.legacy ? legacyPack(pack) : pack, undefined, { strict: Boolean(flags.strict) });
      const outPath =
        typeof flags.out === "string" ? flags.out : `${pack.id}-${pack.version}.kpack`;
      await writeFile(resolvePath(outPath), `${JSON.stringify(bundle, null, 2)}\n`, "utf8");
      console.log(`Built ${outPath} (${bundle.manifest.itemCount} items, sha256=${bundle.manifest.sha256.slice(0, 12)}…)`);
      return;
    }

    case "verify-bundle": {
      const file = positional[0];
      if (!file) throw new Error("Missing <file.kpack> path");
      const res = verifyKpackBundle(await readJsonFile(file));
      if (!res.ok) {
        console.error("Bundle verification FAILED:");
        for (const err of res.errors) console.error(`  ✗ ${err}`);
        process.exitCode = 1;
        return;
      }
      console.log(
        `Verified ${res.bundle.manifest.id}@${res.bundle.manifest.version} (${res.bundle.manifest.itemCount} items, sha256=${res.bundle.manifest.sha256.slice(0, 12)}…)`,
      );
      return;
    }

    default:
      throw new Error(`Unknown command: ${command}\n\n${HELP}`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
