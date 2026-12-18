import { z } from "zod";
import { grade, type Item, type ItemType } from "@kenning/core";
import { stripAnswerKey, type TextModelProvider } from "../generate.ts";
import { canonicalItemHash, type EvalCache } from "./cache.ts";
import { promptTextOf } from "./static.ts";
import type { ChoiceOnlyStats, EvalFinding } from "./types.ts";
import type { UrlCheckRecord } from "./urls.ts";

export type ModelFamily = "anthropic" | "google" | "openai" | "local" | "unknown";

/** Infer model family from a provider identifier for cross-family judging. */
export function inferModelFamily(providerId?: string | null): ModelFamily {
  const id = (providerId ?? "").toLowerCase();
  if (id.includes("claude") || id.includes("anthropic")) return "anthropic";
  if (id.includes("gemini") || id.includes("google") || id.includes("antigravity")) return "google";
  if (id.includes("openai") || id.includes("gpt") || id.includes("codex")) return "openai";
  if (id.includes("ollama") || id.includes("lmstudio")) return "local";
  return "unknown";
}

/**
 * Pick a judge provider from a different model family than the item's authoring provider.
 * Example: items authored by `antigravity` (Google) are judged by Claude/OpenAI;
 * items authored by `claude-code` (Anthropic) are judged by Gemini/OpenAI.
 */
export function selectCrossFamilyProviderName(
  authorProvider: string | null | undefined,
  available: {
    hasAnthropic?: boolean;
    hasOpenAi?: boolean;
    hasGoogle?: boolean;
    hasClaudeCli?: boolean;
    hasCodexCli?: boolean;
  } = {},
): { provider: string; crossFamily: boolean } {
  const authorFamily = inferModelFamily(authorProvider);
  const candidates: Array<{ provider: string; family: ModelFamily; ready: boolean }> = [
    { provider: "anthropic", family: "anthropic", ready: Boolean(available.hasAnthropic) },
    { provider: "claude-cli", family: "anthropic", ready: Boolean(available.hasClaudeCli) },
    { provider: "openai", family: "openai", ready: Boolean(available.hasOpenAi) },
    { provider: "codex-cli", family: "openai", ready: Boolean(available.hasCodexCli) },
    { provider: "google", family: "google", ready: Boolean(available.hasGoogle) },
  ];

  const cross = candidates.find((c) => c.ready && c.family !== authorFamily);
  if (cross) return { provider: cross.provider, crossFamily: true };

  const fallback = candidates.find((c) => c.ready);
  if (fallback) return { provider: fallback.provider, crossFamily: fallback.family !== authorFamily };

  // Default preference order when invoked without env introspection
  return authorFamily === "anthropic"
    ? { provider: "openai", crossFamily: true }
    : { provider: "claude-cli", crossFamily: true };
}

const ChoiceOnlySingleSchema = z.object({
  choice: z.string(),
  confidence: z.enum(["low", "medium", "high"]),
  reasoning: z.string(),
});

const ChoiceOnlyMultiSchema = z.object({
  choices: z.array(z.string()),
  confidence: z.enum(["low", "medium", "high"]),
  reasoning: z.string(),
});

const ResponseSchemas: Record<ItemType, z.ZodType> = {
  "mcq.single": z.object({ choice: z.string() }),
  "mcq.multi": z.object({ choices: z.array(z.string()) }),
  tf: z.object({ answer: z.boolean() }),
  flashcard: z.object({ confidence: z.enum(["again", "hard", "good", "easy"]) }),
  short_answer: z.object({ text: z.string() }),
  matching: z.object({ pairs: z.record(z.string(), z.string()) }),
  ordering: z.object({ order: z.array(z.string()) }),
  "pbq.firewall": z.object({
    rules: z.array(
      z.object({
        action: z.enum(["allow", "deny"]),
        src: z.string(),
        dst: z.string(),
        port: z.string(),
        proto: z.enum(["tcp", "udp", "icmp", "any"]),
      }),
    ),
  }),
  "pbq.config": z.object({ selections: z.record(z.string(), z.string()) }),
  "pbq.log": z.object({ answers: z.record(z.string(), z.string()) }),
  "pbq.topology": z.object({ placements: z.record(z.string(), z.string()) }),
  "pbq.terminal": z.object({ history: z.array(z.string()), answers: z.record(z.string(), z.string()) }),
  "pbq.hotspot": z.object({ assignments: z.record(z.string(), z.string()) }),
};

const EntailmentSchema = z.object({
  supported: z.boolean(),
  deprecatedGuidance: z.boolean(),
  issue: z.string(),
});

const AuthenticitySchema = z.object({
  scenarioGrounded: z.boolean(),
  sameConceptualLayerDistractors: z.boolean(),
  explanationTeachesMentalModel: z.boolean(),
  notes: z.string(),
});

export interface CachedItemVerdict {
  itemHash: string;
  judgeId: string;
  checkedAt: string;
  choiceOnly?: {
    correct: boolean;
    confidence: "low" | "medium" | "high";
    reasoning: string;
  };
  findings: EvalFinding[];
}

export interface BehavioralEvalResult {
  findings: EvalFinding[];
  choiceOnlyStats: ChoiceOnlyStats;
  cacheHits: number;
  cacheMisses: number;
}

export interface BehavioralEvalDeps {
  /** Fast model used for choice-only blind guessing (defaults to expertJudge). */
  fastJudge?: TextModelProvider;
  /** Frontier model used for blind expert solving, entailment, and authenticity checks. */
  expertJudge: TextModelProvider;
  /** Optional provider resolver per item for automatic cross-family routing. */
  judgeForItem?: (item: Item) => TextModelProvider;
  /** Optional URL check records (carrying cached primary-standard excerpts). */
  urlRecords?: Map<string, UrlCheckRecord>;
  cache: EvalCache;
  /** Number of items to evaluate concurrently (default 1). */
  concurrency?: number;
  /** Optional progress callback invoked after each item completes. */
  onProgress?: (completed: number, total: number, itemId: string, cached: boolean) => void;
}

function summarizeKeyClaim(item: Item): string {
  const prompt = promptTextOf(item);
  let keySummary = "";
  switch (item.type) {
    case "mcq.single":
      keySummary = `Answer: ${item.choices.find((c) => c.id === item.answer)?.text ?? item.answer}`;
      break;
    case "mcq.multi":
      keySummary = `Answers: ${item.choices
        .filter((c) => item.answers.includes(c.id))
        .map((c) => c.text)
        .join("; ")}`;
      break;
    case "tf":
      keySummary = `Answer: ${item.answer ? "True" : "False"}`;
      break;
    case "flashcard":
      keySummary = `Answer: ${item.back}`;
      break;
    case "short_answer":
      keySummary = `Accepted: ${item.accepted.join(" | ")}`;
      break;
    case "pbq.firewall":
      keySummary = `Reference rules: ${JSON.stringify(item.referenceSolution)}`;
      break;
    default:
      keySummary = `Type: ${item.type}`;
      break;
  }
  return `Prompt: ${prompt}\n${keySummary}\nExplanation: ${item.explanation}`;
}

async function evaluateSingleItemBehavioral(
  item: Item,
  expert: TextModelProvider,
  fast: TextModelProvider,
  urlRecords?: Map<string, UrlCheckRecord>,
): Promise<CachedItemVerdict> {
  const itemHash = canonicalItemHash(item);

  // 1. Choice-Only Blind Guessing Test (MCQs only)
  const choicePromise = (async (): Promise<{
    choiceOnly?: CachedItemVerdict["choiceOnly"];
    findings: EvalFinding[];
  }> => {
    const out: EvalFinding[] = [];
    if (item.type !== "mcq.single" && item.type !== "mcq.multi") return { findings: out };
    const schema = item.type === "mcq.single" ? ChoiceOnlySingleSchema : ChoiceOnlyMultiSchema;
    const rawGuess = await fast.generateJson({
      system:
        "You are participating in an adversarial test-item quality audit. You are given ONLY the answer choices with NO question stem. Guess which option(s) look most like the intended correct answer based on phrasing, specificity, or structure. Report honest confidence: low (pure guess), medium (slight clue), or high (clear structural giveaway).",
      prompt: JSON.stringify(
        {
          type: item.type,
          chooseCount: item.type === "mcq.multi" ? item.answers.length : 1,
          choices: item.choices.map((c) => ({ id: c.id, text: c.text })),
        },
        null,
        2,
      ),
      jsonSchema: z.toJSONSchema(schema) as Record<string, unknown>,
    });

    const parsed = schema.safeParse(rawGuess);
    if (!parsed.success) return { findings: out };
    const g = grade(item as never, parsed.data as never);
    const choiceOnly: CachedItemVerdict["choiceOnly"] = {
      correct: g.correct,
      confidence: parsed.data.confidence,
      reasoning: parsed.data.reasoning,
    };
    if (g.correct && parsed.data.confidence === "high") {
      out.push({
        ruleId: "mcq/choice-only-guessable",
        severity: "warning",
        tier: "tier2",
        itemId: item.id,
        message: `blind choice-only guesser picked the right answer with HIGH confidence without seeing the stem`,
        detail: parsed.data.reasoning,
      });
    }
    return { choiceOnly, findings: out };
  })();

  // 2. Blind Expert Solver Test (all graded types except self-rated flashcard)
  const solvePromise = (async (): Promise<EvalFinding[]> => {
    const out: EvalFinding[] = [];
    if (item.type === "flashcard") return out;
    const respSchema = ResponseSchemas[item.type];
    const ExpertSchema = z.object({
      response: respSchema,
      alternateDefensible: z.boolean(),
      reasoning: z.string(),
    });
    const rawSolve = await expert.generateJson({
      system:
        "You are an independent cybersecurity certification expert solving an exam item cold (no answer key). Solve accurately, and set alternateDefensible=true ONLY if a second option is genuinely defensible or the item is ambiguous.",
      prompt: `Solve this certification item:\n${JSON.stringify(stripAnswerKey(item), null, 2)}`,
      jsonSchema: z.toJSONSchema(ExpertSchema) as Record<string, unknown>,
    });
    const parsed = ExpertSchema.safeParse(rawSolve);
    if (!parsed.success) {
      out.push({
        ruleId: "item/expert-disagreement",
        severity: "warning",
        tier: "tier2",
        itemId: item.id,
        message: `blind expert solver output failed schema: ${parsed.error.issues[0]?.message ?? "invalid"}`,
      });
    } else {
      const g = grade(item as never, parsed.data.response as never);
      if (!g.correct) {
        out.push({
          ruleId: "item/expert-disagreement",
          severity: "error",
          tier: "tier2",
          itemId: item.id,
          message: `blind expert (${expert.id}) disagreed with answer key (scored ${Math.round(g.score * 100)}%)`,
          detail: parsed.data.reasoning,
        });
      } else if (parsed.data.alternateDefensible) {
        out.push({
          ruleId: "item/expert-disagreement",
          severity: "warning",
          tier: "tier2",
          itemId: item.id,
          message: `blind expert (${expert.id}) agreed with key but flagged a second defensible answer`,
          detail: parsed.data.reasoning,
        });
      }
    }
    return out;
  })();

  // 3. Source-Claim Entailment Critic
  const entailPromise = (async (): Promise<EvalFinding[]> => {
    const out: EvalFinding[] = [];
    if (!item.provenance.sourceRef) return out;
    const ref = item.provenance.sourceRef;
    const excerpt = ref.url ? urlRecords?.get(ref.url)?.excerpt : undefined;
    const rawEntail = await expert.generateJson({
      system:
        "You are a technical standards auditor. Check whether the certification item's core claim accurately matches the cited primary standard (RFC/NIST/OWASP/MITRE/CISA/etc.). Flag mismatched RFC/NIST numbers, unsupported claims, or superseded/deprecated guidance.",
      prompt: [
        summarizeKeyClaim(item),
        `Cited source: ${ref.title} (${ref.publisher ?? "unknown"})${ref.url ? ` — ${ref.url}` : ""}`,
        excerpt ? `Fetched source excerpt:\n${excerpt.slice(0, 1800)}` : "(No cached excerpt available — verify against standard specification.)",
      ].join("\n\n"),
      jsonSchema: z.toJSONSchema(EntailmentSchema) as Record<string, unknown>,
    });
    const parsed = EntailmentSchema.safeParse(rawEntail);
    if (parsed.success) {
      if (!parsed.data.supported) {
        out.push({
          ruleId: "source/claim-mismatch",
          severity: "error",
          tier: "tier2",
          itemId: item.id,
          message: `claim does not match cited standard "${ref.title}": ${parsed.data.issue}`,
        });
      } else if (parsed.data.deprecatedGuidance) {
        out.push({
          ruleId: "source/claim-mismatch",
          severity: "warning",
          tier: "tier2",
          itemId: item.id,
          message: `cited standard "${ref.title}" may reflect superseded/deprecated guidance: ${parsed.data.issue}`,
        });
      }
    }
    return out;
  })();

  // 4. Exam-Authenticity Rubric (structured boolean pass/fail flags)
  const authPromise = (async (): Promise<EvalFinding[]> => {
    const out: EvalFinding[] = [];
    if (item.type !== "mcq.single" && item.type !== "mcq.multi") return out;
    const rawAuth = await expert.generateJson({
      system:
        "Evaluate this CompTIA-style item strictly on three objective binary criteria:\n" +
        "1. scenarioGrounded: presents a realistic operational scenario rather than bare glossary trivia.\n" +
        "2. sameConceptualLayerDistractors: all distractors belong to the same domain/conceptual layer as the answer.\n" +
        "3. explanationTeachesMentalModel: the explanation teaches WHY the mechanism works rather than merely restating the answer.",
      prompt: JSON.stringify(
        {
          objectives: item.objectives,
          stem: item.stem,
          choices: item.choices.map((c) => ({ id: c.id, text: c.text })),
          explanation: item.explanation,
        },
        null,
        2,
      ),
      jsonSchema: z.toJSONSchema(AuthenticitySchema) as Record<string, unknown>,
    });
    const parsed = AuthenticitySchema.safeParse(rawAuth);
    if (parsed.success) {
      const failedFlags: string[] = [];
      if (!parsed.data.scenarioGrounded) failedFlags.push("not scenario-grounded");
      if (!parsed.data.sameConceptualLayerDistractors) failedFlags.push("mixed-layer distractors");
      if (!parsed.data.explanationTeachesMentalModel) failedFlags.push("explanation only restates answer");
      if (failedFlags.length > 0) {
        out.push({
          ruleId: "item/low-authenticity",
          severity: "warning",
          tier: "tier2",
          itemId: item.id,
          message: `authenticity rubric failed (${failedFlags.join(", ")})`,
          detail: parsed.data.notes,
        });
      }
    }
    return out;
  })();

  const [choiceRes, solveFindings, entailFindings, authFindings] = await Promise.all([
    choicePromise,
    solvePromise,
    entailPromise,
    authPromise,
  ]);

  return {
    itemHash,
    judgeId: expert.id,
    checkedAt: new Date().toISOString(),
    choiceOnly: choiceRes.choiceOnly,
    findings: [...choiceRes.findings, ...solveFindings, ...entailFindings, ...authFindings],
  };
}

/**
 * Run Tier 2 behavioral & adversarial graders over items with sha256 content-addressed caching.
 */
export async function runBehavioralEval(items: Item[], deps: BehavioralEvalDeps): Promise<BehavioralEvalResult> {
  const concurrency = Math.max(1, Math.floor(deps.concurrency ?? 1));
  const perItemResults: Array<{
    sameFamilyFinding?: EvalFinding;
    verdict: CachedItemVerdict;
    cached: boolean;
  }> = new Array(items.length);

  let nextIdx = 0;
  let completed = 0;

  async function worker(): Promise<void> {
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) return;
      const item = items[idx]!;
      const expert = deps.judgeForItem ? deps.judgeForItem(item) : deps.expertJudge;
      const fast = deps.fastJudge ?? expert;
      const judgeKey = `${expert.id}__${fast.id}`;
      const itemHash = canonicalItemHash(item);

      // Flag same-family judging transparently when author & judge share a family
      let sameFamilyFinding: EvalFinding | undefined;
      const authorFam = inferModelFamily(item.provenance.provider);
      const judgeFam = inferModelFamily(expert.id);
      if (authorFam !== "unknown" && authorFam === judgeFam) {
        sameFamilyFinding = {
          ruleId: "eval/same-family-judge",
          severity: "warning",
          tier: "tier2",
          itemId: item.id,
          message: `item authored by ${item.provenance.provider} (${authorFam}) is being judged by same-family ${expert.id}`,
        };
      }

      let verdict = await deps.cache.getItemVerdict<CachedItemVerdict>(itemHash, judgeKey);
      let cached = true;
      if (!verdict) {
        cached = false;
        verdict = await evaluateSingleItemBehavioral(item, expert, fast, deps.urlRecords);
        await deps.cache.setItemVerdict(itemHash, judgeKey, verdict);
      }

      perItemResults[idx] = { sameFamilyFinding, verdict, cached };
      completed++;
      deps.onProgress?.(completed, items.length, item.id, cached);
    }
  }

  const workerCount = Math.min(concurrency, Math.max(1, items.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const findings: EvalFinding[] = [];
  let cacheHits = 0;
  let cacheMisses = 0;
  let choiceEvaluated = 0;
  let choiceCorrect = 0;
  let choiceHighConfCorrect = 0;

  for (const res of perItemResults) {
    if (!res) continue;
    if (res.sameFamilyFinding) findings.push(res.sameFamilyFinding);
    if (res.cached) cacheHits++;
    else cacheMisses++;
    findings.push(...res.verdict.findings);
    if (res.verdict.choiceOnly) {
      choiceEvaluated++;
      if (res.verdict.choiceOnly.correct) {
        choiceCorrect++;
        if (res.verdict.choiceOnly.confidence === "high") choiceHighConfCorrect++;
      }
    }
  }

  const accuracyPct = choiceEvaluated === 0 ? 0 : Math.round((choiceCorrect / choiceEvaluated) * 100);
  if (choiceEvaluated >= 12 && accuracyPct > 45) {
    findings.push({
      ruleId: "mcq/choice-only-guessable",
      severity: "warning",
      tier: "tier2",
      itemId: null,
      message: `pack-wide choice-only blind guessing accuracy is ${accuracyPct}% (${choiceCorrect}/${choiceEvaluated}, expected near ~25% chance)`,
    });
  }

  return {
    findings,
    choiceOnlyStats: {
      evaluated: choiceEvaluated,
      correct: choiceCorrect,
      highConfidenceCorrect: choiceHighConfCorrect,
      accuracyPct,
    },
    cacheHits,
    cacheMisses,
  };
}
