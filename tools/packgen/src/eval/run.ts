import { resolve } from "node:path";
import { Pack, primaryDomainForItem, type Item } from "@kenning/core";
import type { TextModelProvider } from "../generate.ts";
import { runBehavioralEval } from "./behavioral.ts";
import { createFileEvalCache, type EvalCache } from "./cache.ts";
import { evaluatePackStatic } from "./static.ts";
import type { ChoiceOnlyStats, EvalFinding, EvalItemScore, EvalOptions, EvalReport } from "./types.ts";
import { checkItemSourceUrls, type UrlCheckRecord } from "./urls.ts";

function matchesFilter(pack: Pack, item: Item, filter?: string): boolean {
  if (!filter || !filter.trim()) return true;
  const f = filter.trim().toLowerCase();
  if (item.id.toLowerCase() === f) return true;
  if (item.objectives.some((o) => o.toLowerCase() === f || o.toLowerCase().startsWith(`${f}.`))) return true;
  const domainTarget = f.replace(/\.0$/, "");
  for (const exam of pack.exams) {
    const dom = primaryDomainForItem(exam, item);
    if (dom && dom.toLowerCase() === domainTarget) return true;
  }
  return false;
}

export interface RunPackEvalDeps {
  fetchImpl?: typeof fetch;
  cache?: EvalCache;
  expertJudge?: TextModelProvider;
  fastJudge?: TextModelProvider;
  judgeForItem?: (item: Item) => TextModelProvider;
  onProgress?: (completed: number, total: number, itemId: string, cached: boolean) => void;
}

/**
 * Full kenning-eval runner combining Tier 1 deterministic checks, optional URL verification
 * (`--check-urls`), and optional Tier 2 behavioral/adversarial LLM graders (`--solve`) with sha256 caching.
 */
export async function runPackEval(
  raw: unknown,
  options: EvalOptions = {},
  deps: RunPackEvalDeps = {},
): Promise<EvalReport> {
  const staticReport = evaluatePackStatic(raw, options);
  if (!options.checkUrls && !options.solve) {
    return staticReport;
  }

  const parsed = Pack.safeParse(raw);
  if (!parsed.success) {
    return staticReport;
  }

  const pack = parsed.data;
  const targetItems = pack.items.filter((i) => matchesFilter(pack, i, options.filter));
  const cacheDir = options.cacheDir ?? resolve(process.env.INIT_CWD ?? process.cwd(), ".cache/kenning-eval");
  const cache = deps.cache ?? createFileEvalCache(cacheDir, Boolean(options.noCache));

  const extraFindings: EvalFinding[] = [];
  let urlRecords: Map<string, UrlCheckRecord> | undefined;
  let totalHits = 0;
  let totalMisses = 0;
  let choiceOnlyStats: ChoiceOnlyStats | undefined;

  if (options.checkUrls) {
    const urlRes = await checkItemSourceUrls(targetItems, cache, { fetchImpl: deps.fetchImpl });
    extraFindings.push(...urlRes.findings);
    urlRecords = urlRes.recordsByUrl;
    totalHits += urlRes.cacheHits;
    totalMisses += urlRes.cacheMisses;
  }

  if (options.solve) {
    if (!deps.expertJudge && !deps.judgeForItem) {
      throw new Error("--solve requires an expert judge provider (--judge anthropic|openai|google|ollama|claude-cli|codex-cli)");
    }
    const behRes = await runBehavioralEval(targetItems, {
      expertJudge: deps.expertJudge!,
      fastJudge: deps.fastJudge,
      judgeForItem: deps.judgeForItem,
      urlRecords,
      cache,
      concurrency: options.concurrency,
      onProgress: deps.onProgress,
    });
    extraFindings.push(...behRes.findings);
    choiceOnlyStats = behRes.choiceOnlyStats;
    totalHits += behRes.cacheHits;
    totalMisses += behRes.cacheMisses;
  }

  const allFindings = [...staticReport.findings, ...extraFindings];
  const byRule: Record<string, { severity: "error" | "warning"; count: number }> = {};
  let errorCount = 0;
  let warningCount = 0;
  for (const f of allFindings) {
    if (f.severity === "error") errorCount++;
    else warningCount++;
    const cur = byRule[f.ruleId];
    if (!cur) byRule[f.ruleId] = { severity: f.severity, count: 1 };
    else {
      cur.count++;
      if (f.severity === "error") cur.severity = "error";
    }
  }

  const itemsById = new Map(pack.items.map((i) => [i.id, i]));
  const perItem = new Map<string, EvalItemScore>();
  for (const f of allFindings) {
    if (!f.itemId) continue;
    let entry = perItem.get(f.itemId);
    if (!entry) {
      const it = itemsById.get(f.itemId);
      entry = {
        itemId: f.itemId,
        type: it?.type ?? "unknown",
        objectives: it?.objectives ?? [],
        errors: 0,
        warnings: 0,
        findings: [],
      };
      perItem.set(f.itemId, entry);
    }
    if (f.severity === "error") entry.errors++;
    else entry.warnings++;
    entry.findings.push(f);
  }

  const worstItems = [...perItem.values()].sort(
    (a, b) => b.errors - a.errors || b.warnings - a.warnings || a.itemId.localeCompare(b.itemId),
  );
  const exitCode: 0 | 1 | 2 = errorCount > 0 ? 1 : options.strict && warningCount > 0 ? 2 : 0;

  return {
    ...staticReport,
    mode: options.solve ? "full" : "urls",
    errorCount,
    warningCount,
    passed: exitCode === 0,
    exitCode,
    cacheStats: { hits: totalHits, misses: totalMisses },
    choiceOnlyStats,
    byRule,
    findings: allFindings,
    worstItems,
  };
}
