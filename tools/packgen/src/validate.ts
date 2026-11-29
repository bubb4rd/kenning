import {
  checkPack,
  EXAM_ELIGIBLE,
  IS_PBQ,
  normalizeObjectiveId,
  Pack,
  primaryDomainForItem,
  type Issue,
  type Item,
  type ItemType,
  type Method,
  type Origin,
} from "@kenning/core";

export interface DomainCoverage {
  domainId: string;
  title: string;
  weight: number;
  itemCount: number;
  examEligibleCount: number;
  actualShare: number;
}

export interface ExamCoverage {
  examCode: string;
  title: string;
  domains: DomainCoverage[];
  uncoveredObjectives: string[];
}

export interface PackAnalysis {
  ok: boolean;
  schemaErrors: string[];
  semanticIssues: Issue[];
  warnings: string[];
  pack: Pack | null;
  summary: {
    totalItems: number;
    examEligibleItems: number;
    pbqItems: number;
    byType: Partial<Record<ItemType, number>>;
    byOrigin: Partial<Record<Origin, number>>;
    byMethod: Partial<Record<Method, number>>;
    domains: DomainCoverage[];
    uncoveredObjectives: string[];
    exams: ExamCoverage[];
  } | null;
}

function promptTextOf(item: Item): string {
  switch (item.type) {
    case "mcq.single":
    case "mcq.multi":
      return item.stem;
    case "tf":
      return item.statement;
    case "flashcard":
      return item.front;
    case "short_answer":
    case "matching":
    case "ordering":
      return item.prompt;
    case "pbq.firewall":
    case "pbq.config":
    case "pbq.log":
    case "pbq.topology":
    case "pbq.terminal":
    case "pbq.hotspot":
      return item.scenario;
  }
}

export function analyzePack(raw: unknown): PackAnalysis {
  const parsed = Pack.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      schemaErrors: parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`),
      semanticIssues: [],
      warnings: [],
      pack: null,
      summary: null,
    };
  }

  const pack = parsed.data;
  const semanticIssues = checkPack(pack);
  const warnings: string[] = [];

  // Duplicate prompt check
  const seenPrompts = new Map<string, string>();
  for (const item of pack.items) {
    const norm = promptTextOf(item).trim().toLowerCase();
    const prev = seenPrompts.get(norm);
    if (prev) {
      warnings.push(`duplicate prompt text shared by ${prev} and ${item.id}`);
    } else {
      seenPrompts.set(norm, item.id);
    }
  }

  const byType: Partial<Record<ItemType, number>> = {};
  const byOrigin: Partial<Record<Origin, number>> = {};
  const byMethod: Partial<Record<Method, number>> = {};
  let examEligibleItems = 0;
  let pbqItems = 0;

  for (const item of pack.items) {
    byType[item.type] = (byType[item.type] ?? 0) + 1;
    byOrigin[item.provenance.origin] = (byOrigin[item.provenance.origin] ?? 0) + 1;
    byMethod[item.provenance.method] = (byMethod[item.provenance.method] ?? 0) + 1;
    if (EXAM_ELIGIBLE[item.type]) examEligibleItems++;
    if (IS_PBQ[item.type]) pbqItems++;
  }

  const exams: ExamCoverage[] = pack.exams.map((exam) => {
    const coveredObjectives = new Set<string>();
    for (const item of pack.items) {
      for (const ref of item.objectives) {
        const objId = normalizeObjectiveId(exam, ref);
        if (objId) coveredObjectives.add(objId);
      }
    }
    const uncovered = exam.objectives.filter((o) => !coveredObjectives.has(o.id)).map((o) => o.id);
    if (uncovered.length > 0) {
      warnings.push(`${exam.code}: ${uncovered.length} objective(s) have no items: ${uncovered.join(", ")}`);
    }

    const examEligibleForExam = pack.items.filter(
      (i) => EXAM_ELIGIBLE[i.type] && primaryDomainForItem(exam, i) !== null,
    ).length;

    const examDomains: DomainCoverage[] = exam.blueprint.domains.map((d) => {
      const group = pack.items.filter((i) => primaryDomainForItem(exam, i) === d.id);
      const eligible = group.filter((i) => EXAM_ELIGIBLE[i.type]).length;
      return {
        domainId: d.id,
        title: d.title,
        weight: d.weight,
        itemCount: group.length,
        examEligibleCount: eligible,
        actualShare: examEligibleForExam === 0 ? 0 : eligible / examEligibleForExam,
      };
    });

    return {
      examCode: exam.code,
      title: exam.title,
      domains: examDomains,
      uncoveredObjectives: uncovered,
    };
  });

  const unreviewedCount = byMethod.ai_generated ?? 0;
  if (unreviewedCount > 0) {
    warnings.push(`${unreviewedCount} AI-generated item(s) still awaiting human review`);
  }

  // Psychometric & source-grounding quality checks
  const singleMcqs = pack.items.filter((i) => i.type === "mcq.single");
  if (singleMcqs.length >= 12) {
    const counts = new Map<string, number>();
    for (const m of singleMcqs) {
      counts.set(m.answer, (counts.get(m.answer) ?? 0) + 1);
    }
    for (const [letter, count] of counts) {
      const pct = Math.round((count / singleMcqs.length) * 100);
      if (pct > 40) {
        warnings.push(
          `answer-position skew: choice "${letter}" is correct on ${count}/${singleMcqs.length} (${pct}%) of single-choice MCQs`,
        );
      }
    }
  }

  const lengthBiased: string[] = [];
  for (const m of singleMcqs) {
    const correct = m.choices.find((c) => c.id === m.answer);
    const others = m.choices.filter((c) => c.id !== m.answer);
    if (!correct || others.length === 0) continue;
    const avgOther = others.reduce((s, c) => s + c.text.length, 0) / others.length;
    if (avgOther > 0 && correct.text.length > avgOther * 1.65) {
      lengthBiased.push(m.id);
    }
  }
  if (lengthBiased.length > 0) {
    warnings.push(
      `${lengthBiased.length} MCQ(s) have a correct choice >1.65x longer than distractors: ${lengthBiased.slice(0, 6).join(", ")}${lengthBiased.length > 6 ? "…" : ""}`,
    );
  }

  const curatedWithoutSource = pack.items.filter(
    (i) => i.provenance.origin === "kenning_curated" && !i.provenance.sourceRef,
  ).length;
  if (curatedWithoutSource > 0) {
    warnings.push(`${curatedWithoutSource} curated item(s) missing authoritative provenance.sourceRef citation`);
  }

  return {
    ok: semanticIssues.length === 0,
    schemaErrors: [],
    semanticIssues,
    warnings,
    pack,
    summary: {
      totalItems: pack.items.length,
      examEligibleItems,
      pbqItems,
      byType,
      byOrigin,
      byMethod,
      domains: exams[0]?.domains ?? [],
      uncoveredObjectives: exams.flatMap((e) =>
        pack.exams.length > 1 ? e.uncoveredObjectives.map((o) => `${e.examCode}:${o}`) : e.uncoveredObjectives,
      ),
      exams,
    },
  };
}

export function formatAnalysis(analysis: PackAnalysis): string {
  const lines: string[] = [];
  if (analysis.schemaErrors.length > 0) {
    lines.push("Schema validation FAILED:");
    for (const err of analysis.schemaErrors) lines.push(`  - ${err}`);
    return lines.join("\n");
  }

  const { pack, summary } = analysis;
  if (!pack || !summary) return "No pack data.";

  lines.push(`${pack.title} (${pack.id}@${pack.version}) — ${analysis.ok ? "VALID" : "FAILED"}`);
  lines.push(
    `Items: ${summary.totalItems} total (${summary.examEligibleItems} exam-eligible, ${summary.pbqItems} PBQs)`,
  );
  lines.push(
    `Types: ${Object.entries(summary.byType)
      .map(([k, v]) => `${k}=${v}`)
      .join(", ")}`,
  );
  lines.push(
    `Methods: ${Object.entries(summary.byMethod)
      .map(([k, v]) => `${k}=${v}`)
      .join(", ")}`,
  );
  for (const ex of summary.exams) {
    lines.push("");
    lines.push(`Domain coverage · ${ex.examCode} (exam-eligible vs blueprint weight):`);
    for (const d of ex.domains) {
      const target = `${Math.round(d.weight * 100)}%`.padStart(4);
      const actual = `${Math.round(d.actualShare * 100)}%`.padStart(4);
      lines.push(
        `  ${d.domainId}.0 ${d.title.padEnd(42)} items=${String(d.itemCount).padStart(2)} (sim=${String(d.examEligibleCount).padStart(2)}, actual=${actual}, target=${target})`,
      );
    }
  }

  if (analysis.semanticIssues.length > 0) {
    lines.push("");
    lines.push(`Semantic check issues (${analysis.semanticIssues.length}):`);
    for (const iss of analysis.semanticIssues) lines.push(`  ✗ ${iss.itemId}: ${iss.message}`);
  }
  if (analysis.warnings.length > 0) {
    lines.push("");
    lines.push(`Warnings (${analysis.warnings.length}):`);
    for (const w of analysis.warnings) lines.push(`  ! ${w}`);
  }
  return lines.join("\n");
}
