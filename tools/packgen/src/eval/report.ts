import type { EvalReport } from "./types.ts";

/** Concise terminal summary modeled on `tells`. */
export function formatEvalTerminal(report: EvalReport): string {
  const lines: string[] = [];
  const verdict =
    report.exitCode === 0 ? "PASS" : report.exitCode === 1 ? "FAIL (errors)" : "FAIL (strict warnings)";

  lines.push(`kenning-eval · ${report.packTitle} (${report.packId}@${report.packVersion}) — ${verdict}`);
  lines.push(
    `Scope: ${report.evaluatedItems}/${report.totalItems} items | Errors: ${report.errorCount} | Warnings: ${report.warningCount} | Unreviewed AI: ${report.unreviewedAiCount}`,
  );
  if (report.choiceOnlyStats && report.choiceOnlyStats.evaluated > 0) {
    const c = report.choiceOnlyStats;
    lines.push(
      `Choice-only blind guess: ${c.correct}/${c.evaluated} (${c.accuracyPct}%, high-conf: ${c.highConfidenceCorrect})`,
    );
  }
  if (report.cacheStats) {
    lines.push(`Cache: ${report.cacheStats.hits} hit(s), ${report.cacheStats.misses} miss(es)`);
  }

  const ruleEntries = Object.entries(report.byRule).sort(
    (a, b) => (a[1].severity === "error" ? -1 : 1) - (b[1].severity === "error" ? -1 : 1) || b[1].count - a[1].count,
  );
  if (ruleEntries.length > 0) {
    lines.push("");
    lines.push("Rules triggered:");
    for (const [ruleId, info] of ruleEntries) {
      const tag = info.severity === "error" ? "ERR " : "WARN";
      lines.push(`  [${tag}] ${ruleId.padEnd(28)} ${info.count}`);
    }
  }

  const packLevel = report.findings.filter((f) => f.itemId === null);
  if (packLevel.length > 0) {
    lines.push("");
    lines.push("Pack-level findings:");
    for (const f of packLevel) {
      const icon = f.severity === "error" ? "✗" : "!";
      lines.push(`  ${icon} (${f.ruleId}) ${f.message}`);
    }
  }

  if (report.worstItems.length > 0) {
    lines.push("");
    lines.push(`Flagged items (worst first, showing ${Math.min(25, report.worstItems.length)}/${report.worstItems.length}):`);
    for (const item of report.worstItems.slice(0, 25)) {
      lines.push(`  ${item.itemId} [${item.type}, obj ${item.objectives.join(",")}] — ${item.errors} err, ${item.warnings} warn`);
      for (const f of item.findings) {
        const icon = f.severity === "error" ? "✗" : "!";
        lines.push(`    ${icon} ${f.ruleId}: ${f.message}`);
      }
    }
  }

  return lines.join("\n");
}

/** Markdown report ranking the worst items first (`--out <report.md>`). */
export function formatEvalMarkdown(report: EvalReport): string {
  const lines: string[] = [];
  lines.push(`# kenning-eval Report — ${report.packTitle} (\`${report.packId}@${report.packVersion}\`)`);
  lines.push("");
  lines.push(`- **Mode:** \`${report.mode}\``);
  lines.push(`- **Status:** ${report.passed ? "PASS" : `FAIL (exit ${report.exitCode})`}`);
  lines.push(`- **Evaluated:** ${report.evaluatedItems} / ${report.totalItems} items`);
  lines.push(`- **Errors:** ${report.errorCount} | **Warnings:** ${report.warningCount} | **Unreviewed AI:** ${report.unreviewedAiCount}`);
  if (report.choiceOnlyStats && report.choiceOnlyStats.evaluated > 0) {
    const c = report.choiceOnlyStats;
    lines.push(
      `- **Choice-only blind guessing:** ${c.correct}/${c.evaluated} (${c.accuracyPct}%, high-confidence: ${c.highConfidenceCorrect})`,
    );
  }
  if (report.cacheStats) {
    lines.push(`- **Cache:** ${report.cacheStats.hits} hits, ${report.cacheStats.misses} misses`);
  }
  lines.push("");

  const ruleEntries = Object.entries(report.byRule).sort((a, b) => b[1].count - a[1].count);
  if (ruleEntries.length > 0) {
    lines.push("## Rule Summary");
    lines.push("");
    lines.push("| Rule ID | Severity | Count |");
    lines.push("|---|---|---:|");
    for (const [ruleId, info] of ruleEntries) {
      lines.push(`| \`${ruleId}\` | ${info.severity} | ${info.count} |`);
    }
    lines.push("");
  }

  const packLevel = report.findings.filter((f) => f.itemId === null);
  if (packLevel.length > 0) {
    lines.push("## Pack-Level Findings");
    lines.push("");
    for (const f of packLevel) {
      lines.push(`- **${f.severity.toUpperCase()}** \`${f.ruleId}\`: ${f.message}`);
    }
    lines.push("");
  }

  if (report.worstItems.length > 0) {
    lines.push("## Flagged Items (Ranked Worst First)");
    lines.push("");
    for (const item of report.worstItems) {
      lines.push(`### \`${item.itemId}\` (${item.type} · Obj ${item.objectives.join(", ")}) — ${item.errors} err, ${item.warnings} warn`);
      for (const f of item.findings) {
        lines.push(`- **${f.severity.toUpperCase()}** \`${f.ruleId}\`: ${f.message}`);
      }
      lines.push("");
    }
  } else if (packLevel.length === 0) {
    lines.push("## Result");
    lines.push("");
    lines.push("Zero Tier 1 findings. All deterministic solvability, mutation, distractor, balance, and primary-source rules passed.");
    lines.push("");
  }

  return lines.join("\n");
}
