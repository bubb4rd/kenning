import { z } from "zod";
import {
  checkItem,
  ConfigPbq,
  createItemVariant,
  grade,
  IS_PBQ,
  Item,
  Matching,
  McqMulti,
  McqSingle,
  Ordering,
  searchChunks,
  TrueFalse,
  type Pack,
  type SourceChunk,
} from "@kenning/core";
import { AIPolicyError, type AIProvider } from "./policy.ts";

export type RuntimeGeneratableType = "mcq.single" | "mcq.multi" | "tf" | "matching" | "ordering" | "pbq.config";

const RUNTIME_SCHEMA: Record<RuntimeGeneratableType, z.ZodType> = {
  "mcq.single": McqSingle,
  "mcq.multi": McqMulti,
  tf: TrueFalse,
  matching: Matching,
  ordering: Ordering,
  "pbq.config": ConfigPbq,
};

const SOLVE_SCHEMA: Record<RuntimeGeneratableType, z.ZodType> = {
  "mcq.single": z.object({ choice: z.string() }),
  "mcq.multi": z.object({ choices: z.array(z.string()) }),
  tf: z.object({ answer: z.boolean() }),
  matching: z.object({ pairs: z.record(z.string(), z.string()) }),
  ordering: z.object({ order: z.array(z.string()) }),
  "pbq.config": z.object({ selections: z.record(z.string(), z.string()) }),
};

export interface GenerateFromNotesInput {
  provider: AIProvider;
  pack: Pack;
  examCode: string;
  objectiveId: string;
  type: RuntimeGeneratableType;
  sourceTitle: string;
  notes: string;
  /** Optional parsed document chunks for local BM25 grounding and page/chunk provenance. */
  chunks?: SourceChunk[];
  /** Run cold independent-solve check before accepting the item (plan §9). */
  verify?: boolean;
}

export interface GenerateFromNotesResult {
  item: Item;
  verified: boolean;
}

/**
 * Generate a schema-valid, semantically checked item grounded in personal notes
 * using any connected AIProvider (plan §9 & §10a).
 */
export async function generateItemFromNotes(input: GenerateFromNotesInput): Promise<GenerateFromNotesResult> {
  if (IS_PBQ[input.type] && !input.provider.capabilities.allowPbq) {
    throw new AIPolicyError(
      `Provider "${input.provider.name}" has PBQ generation disabled. Enable it in AI Settings or choose a standard MCQ/T/F type.`,
    );
  }

  const exam = input.pack.exams.find((e) => e.code === input.examCode) ?? input.pack.exams[0]!;
  const qualifiedObj = input.pack.exams.length > 1 ? `${exam.code}:${input.objectiveId}` : input.objectiveId;
  const objMeta = exam.objectives.find((o) => o.id === input.objectiveId);
  const schema = RUNTIME_SCHEMA[input.type];
  const now = new Date().toISOString();

  const matchedChunks =
    input.chunks && input.chunks.length > 0
      ? searchChunks(input.chunks, `${input.objectiveId} ${objMeta?.title ?? ""}`, 4)
      : [];
  const contextBody =
    matchedChunks.length > 0
      ? matchedChunks.map((c) => `[Page ${c.page}${c.heading ? ` · ${c.heading}` : ""}]\n${c.text}`).join("\n\n")
      : input.notes.slice(0, 6000);

  const raw = await input.provider.generate({
    system: [
      "You generate original study items grounded strictly in the user's provided notes.",
      "Every MCQ choice must include a clear `why` explaining why it is right or wrong.",
      "Never reproduce proprietary exam dumps. Output valid JSON matching the schema.",
    ].join("\n"),
    prompt: [
      `Course: ${input.pack.title} (${exam.code})`,
      `Objective: ${input.objectiveId}${objMeta ? ` — ${objMeta.title}` : ""}`,
      `Target type: ${input.type}`,
      `Source title: ${input.sourceTitle}`,
      "",
      "User notes:",
      contextBody.slice(0, 6000),
    ].join("\n"),
    schema,
  });

  // Authoritatively stamp provenance so the model cannot forge origin/method (plan §13).
  const sourceRef =
    matchedChunks.length > 0
      ? {
          title: input.sourceTitle,
          page: matchedChunks[0]!.page,
          chunkIds: matchedChunks.map((c) => c.id),
        }
      : { title: input.sourceTitle };

  const existingIds = new Set(input.pack.items.map((i) => i.id));
  let generatedId = `ai-${input.type.replace(".", "-")}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  while (existingIds.has(generatedId)) {
    generatedId = `ai-${input.type.replace(".", "-")}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  const stamped = {
    ...(raw as Record<string, unknown>),
    id: generatedId,
    objectives: [qualifiedObj],
    provenance: {
      origin: "personal_upload" as const,
      method: "ai_generated" as const,
      sourceRef,
      provider: input.provider.id,
      packVersion: `${input.pack.id}@${input.pack.version}`,
      createdAt: now,
    },
  };

  const item = Item.parse(stamped);
  const issues = checkItem(item);
  if (issues.length > 0) {
    throw new Error(`Generated item failed semantic check: ${issues.map((i) => i.message).join("; ")}`);
  }

  let verified = false;
  if (input.verify ?? true) {
    const stripped = stripForColdSolve(item);
    const solved = await input.provider.generate({
      system: "Solve this practice question cold using only the question text. Return JSON only.",
      prompt: JSON.stringify(stripped, null, 2),
      schema: SOLVE_SCHEMA[input.type],
    });
    const g = grade(item as never, solved as never);
    if (!g.correct) {
      throw new Error(
        `Independent-solve check rejected this item (cold solve scored ${Math.round(g.score * 100)}%, disagreeing with the answer key).`,
      );
    }
    verified = true;
  }

  return { item, verified };
}

function stripForColdSolve(item: Item): Record<string, unknown> {
  switch (item.type) {
    case "mcq.single":
      return { type: item.type, stem: item.stem, choices: item.choices.map((c) => ({ id: c.id, text: c.text })) };
    case "mcq.multi":
      return {
        type: item.type,
        chooseCount: item.answers.length,
        stem: item.stem,
        choices: item.choices.map((c) => ({ id: c.id, text: c.text })),
      };
    case "tf":
      return { type: item.type, statement: item.statement };
    case "matching":
      return { type: item.type, prompt: item.prompt, left: item.left, right: item.right };
    case "ordering":
      return { type: item.type, prompt: item.prompt, steps: item.steps };
    case "pbq.config":
      return {
        type: item.type,
        scenario: item.scenario,
        panelTitle: item.panelTitle,
        fields: item.fields.map((f) => ({ id: f.id, label: f.label, options: f.options })),
      };
    default:
      return { type: item.type };
  }
}

export const ExplainItBackFeedback = z.object({
  score: z.number().min(0).max(1),
  summary: z.string().min(1),
  covered: z.array(z.string()),
  gaps: z.array(z.string()),
  followUpQuestion: z.string().min(1),
});
export type ExplainItBackFeedback = z.infer<typeof ExplainItBackFeedback>;

/**
 * Feynman-style Explain-it-Back grader (plan §5a & §6):
 * User teaches the concept in their own words; AI grades against the objective's key facts and points out gaps.
 */
export async function gradeExplainItBack(
  provider: AIProvider,
  input: {
    topicTitle: string;
    referenceFacts: string[];
    userExplanation: string;
  },
): Promise<ExplainItBackFeedback> {
  return provider.generate({
    system: [
      "You are a concise, encouraging technical tutor grading a student's Feynman-style explanation.",
      "Compare their explanation against the reference facts. Reward accurate reasoning in their own words,",
      "point out missing concepts or misconceptions in `gaps`, and ask one sharp follow-up question.",
    ].join("\n"),
    prompt: [
      `Topic: ${input.topicTitle}`,
      "Reference key facts:",
      ...input.referenceFacts.map((f, i) => `${i + 1}. ${f}`),
      "",
      "Student's explanation:",
      input.userExplanation,
    ].join("\n"),
    schema: ExplainItBackFeedback,
  });
}

export type TutorMode = "pre_answer" | "post_miss" | "post_correct" | "exam_debrief";

export const TutorReply = z.object({
  reply: z.string().min(1),
  keyTakeaway: z.string().min(1),
  examTrap: z.string().min(1).optional(),
  followUps: z.array(z.string().min(1)).max(3).optional(),
});
export type TutorReply = z.infer<typeof TutorReply>;

function tutorModeGuidance(mode?: TutorMode): string {
  switch (mode) {
    case "pre_answer":
      return [
        "SPOILER-SAFE MODE: The learner has NOT submitted an answer yet.",
        "NEVER reveal the correct choice letter, correct value, or rule out all wrong options.",
        "Instead, clarify jargon or scenario constraints, explain relevant concepts, and offer a concise Socratic nudge.",
      ].join(" ");
    case "post_miss":
      return [
        "The learner missed or partially missed this question.",
        "Pinpoint the exact conceptual gap between what they chose and the correct answer, then give a crisp rule of thumb to prevent the same mistake.",
      ].join(" ");
    case "post_correct":
      return [
        "The learner answered correctly.",
        "Reinforce why the answer works, briefly contrast tempting distractors or edge cases, and deepen practical intuition.",
      ].join(" ");
    case "exam_debrief":
      return [
        "You are debriefing a completed practice exam.",
        "Synthesize miss patterns across domains/objectives, call out high-leverage fixes, and give concrete, prioritized next study steps.",
      ].join(" ");
    default:
      return "Ground your answer in the provided study context. Be direct, clear, and explain trade-offs.";
  }
}

/**
 * Grounded Socratic Tutor helper (plan §11 Phase 3).
 * Helps explain why an answer works or clarifies a concept without leaking unrelated spoilers.
 */
export async function askTutor(
  provider: AIProvider,
  input: {
    contextTitle: string;
    contextSummary: string;
    question: string;
    mode?: TutorMode;
    history?: Array<{ role: "user" | "tutor"; text: string }>;
  },
): Promise<TutorReply> {
  const transcript = (input.history ?? [])
    .slice(-6)
    .map((m) => `${m.role === "user" ? "Student" : "Tutor"}: ${m.text}`)
    .join("\n");

  return provider.generate({
    system: [
      "You are a concise, accurate certification study tutor inside Kenning.",
      tutorModeGuidance(input.mode),
      "Write like a direct, helpful human tutor in chat: lead with a concise 1-2 sentence explanation before any details.",
      "Output valid JSON with `reply`, a one-sentence `keyTakeaway`, an optional `examTrap` warning about the most common misconception, and optionally 2-3 short `followUps` prompts the learner might ask next.",
    ].join("\n"),
    prompt: [
      `Study context: ${input.contextTitle}`,
      input.contextSummary,
      transcript ? `\nRecent conversation:\n${transcript}` : "",
      `\nStudent question: ${input.question}`,
    ]
      .filter(Boolean)
      .join("\n"),
    schema: TutorReply,
  });
}

const REPHRASABLE_TYPES = new Set<string>(Object.keys(RUNTIME_SCHEMA));

/** True when `rephraseItemForRetry` supports rewriting this item type. */
export function canRephraseItem(item: Item): boolean {
  return REPHRASABLE_TYPES.has(item.type);
}

/** Optional brand & model/version attribution stamped onto a rephrased item's provenance. */
export interface RephraseAttribution {
  brandLabel?: string;
  modelLabel?: string;
  modelId?: string;
  providerLabel?: string;
}

const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "best", "by", "can", "could", "do", "does",
  "following", "for", "from", "has", "have", "in", "into", "is", "it", "its", "most",
  "of", "on", "or", "should", "that", "the", "their", "them", "they", "this", "to",
  "was", "were", "what", "when", "where", "which", "who", "why", "will", "with", "would", "your",
]);

// Unicode-aware so non-Latin packs don't collapse every stem/choice to "" and read as identical.
function normalizeRephraseText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[`*_~]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function contentTokenSet(text: string): Set<string> {
  const norm = normalizeRephraseText(text);
  const tokens = new Set<string>();
  for (const part of norm.split(" ")) {
    if (part.length >= 2 && !STOP_WORDS.has(part)) {
      tokens.add(part);
    }
  }
  return tokens;
}

function diceSimilarity(a: string, b: string): number {
  const setA = contentTokenSet(a);
  const setB = contentTokenSet(b);
  if (setA.size === 0 && setB.size === 0) {
    return normalizeRephraseText(a) === normalizeRephraseText(b) ? 1 : 0;
  }
  if (setA.size === 0 || setB.size === 0) return 0;
  let overlap = 0;
  for (const token of setA) {
    if (setB.has(token)) overlap++;
  }
  return (2 * overlap) / (setA.size + setB.size);
}

function isNearDuplicateText(original: string, candidate: string, threshold = 0.72): boolean {
  const normOrig = normalizeRephraseText(original);
  const normCand = normalizeRephraseText(candidate);
  if (!normOrig || !normCand) return false;
  if (normOrig === normCand) return true;
  const shorterLen = Math.min(normOrig.length, normCand.length);
  const longerLen = Math.max(normOrig.length, normCand.length);
  if (shorterLen >= 10 && shorterLen / longerLen >= 0.72) {
    if (normCand.includes(normOrig) || normOrig.includes(normCand)) return true;
  }
  const origTokens = contentTokenSet(original);
  const candTokens = contentTokenSet(candidate);
  if (origTokens.size === 1 && candTokens.size <= 3) {
    const [only] = origTokens;
    if (only && candTokens.has(only)) return true;
  }
  if (origTokens.size >= 2 && candTokens.size >= 2 && diceSimilarity(original, candidate) >= threshold) {
    return true;
  }
  return false;
}

function primaryQuestionText(item: Item): string | null {
  switch (item.type) {
    case "mcq.single":
    case "mcq.multi":
      return item.stem;
    case "tf":
      return item.statement;
    case "matching":
    case "ordering":
      return item.prompt;
    case "pbq.config":
      return item.scenario;
    default:
      return null;
  }
}

/**
 * Verifies that an AI-rephrased item genuinely rewrote both the question and its answers
 * so the learner cannot simply click the same answer from short-term memory.
 * Returns human-readable violation reasons (empty array means the rewrite is sufficiently fresh).
 */
export function checkRephraseOriginality(original: Item, candidate: Item): string[] {
  const reasons: string[] = [];
  if (original.type !== candidate.type) {
    reasons.push(`Item type changed from ${original.type} to ${candidate.type}.`);
    return reasons;
  }

  const origPrompt = primaryQuestionText(original);
  const candPrompt = primaryQuestionText(candidate);
  if (origPrompt && candPrompt) {
    const normOrig = normalizeRephraseText(origPrompt);
    const normCand = normalizeRephraseText(candPrompt);
    if (normOrig && normOrig === normCand) {
      reasons.push("Question stem/prompt is identical to the original item.");
    } else {
      const origTokens = contentTokenSet(origPrompt);
      const candTokens = contentTokenSet(candPrompt);
      const promptThreshold = original.type === "tf" ? 0.62 : 0.70;
      if (origTokens.size >= 5 && candTokens.size >= 5 && diceSimilarity(origPrompt, candPrompt) >= promptThreshold) {
        reasons.push("Question wording is too close to the original item; write a genuinely new scenario and angle.");
      }
    }
  }

  if (original.type === "mcq.single" && candidate.type === "mcq.single") {
    const origChoiceNorms = new Set(original.choices.map((c) => normalizeRephraseText(c.text)));
    const origCorrect = original.choices.find((c) => c.id === original.answer);
    const candCorrect = candidate.choices.find((c) => c.id === candidate.answer);

    if (origCorrect && candCorrect) {
      const candCorrectNorm = normalizeRephraseText(candCorrect.text);
      if (isNearDuplicateText(origCorrect.text, candCorrect.text, 0.72) || origChoiceNorms.has(candCorrectNorm)) {
        reasons.push(
          "The correct answer text is identical or nearly identical to the original answer; shift the question angle and rewrite the correct answer so the learner cannot pick the same wording from memory.",
        );
      }
    }

    const verbatimMatches = candidate.choices.filter((c) => origChoiceNorms.has(normalizeRephraseText(c.text))).length;
    const nearDupMatches = candidate.choices.filter((c) =>
      original.choices.some((oc) => isNearDuplicateText(oc.text, c.text, 0.78)),
    ).length;
    if (verbatimMatches > 0) {
      reasons.push("One or more answer choices were copied verbatim from the original item; rewrite every choice.");
    } else if (nearDupMatches >= Math.ceil(candidate.choices.length / 2)) {
      reasons.push("Most answer choices remain too close to the original wording; rewrite all answer choices.");
    }
  } else if (original.type === "mcq.multi" && candidate.type === "mcq.multi") {
    const origChoiceNorms = new Set(original.choices.map((c) => normalizeRephraseText(c.text)));
    const origCorrectSet = new Set(original.answers);
    const origCorrectChoices = original.choices.filter((c) => origCorrectSet.has(c.id));
    const candCorrectSet = new Set(candidate.answers);
    const candCorrectChoices = candidate.choices.filter((c) => candCorrectSet.has(c.id));

    const reusedCorrect = candCorrectChoices.some(
      (cc) =>
        origChoiceNorms.has(normalizeRephraseText(cc.text)) ||
        origCorrectChoices.some((oc) => isNearDuplicateText(oc.text, cc.text, 0.72)),
    );
    if (reusedCorrect) {
      reasons.push(
        "One or more correct answer choices repeat the original correct wording; rewrite all correct choices from a fresh angle.",
      );
    }

    const verbatimMatches = candidate.choices.filter((c) => origChoiceNorms.has(normalizeRephraseText(c.text))).length;
    const nearDupMatches = candidate.choices.filter((c) =>
      original.choices.some((oc) => isNearDuplicateText(oc.text, c.text, 0.78)),
    ).length;
    if (verbatimMatches > 0) {
      reasons.push("One or more answer choices were copied verbatim from the original item; rewrite every choice.");
    } else if (nearDupMatches >= Math.ceil(candidate.choices.length / 2)) {
      reasons.push("Most answer choices remain too close to the original wording; rewrite all answer choices.");
    }
  } else if (original.type === "matching" && candidate.type === "matching") {
    const origTexts = [...original.left.map((x) => x.text), ...original.right.map((x) => x.text)];
    const candTexts = [...candidate.left.map((x) => x.text), ...candidate.right.map((x) => x.text)];
    const copied = candTexts.filter((t) => origTexts.some((ot) => isNearDuplicateText(ot, t, 0.8))).length;
    if (candTexts.length > 0 && copied >= Math.ceil(candTexts.length / 2)) {
      reasons.push("Matching entries are copied too closely from the original; rewrite left and right descriptions.");
    }
  } else if (original.type === "ordering" && candidate.type === "ordering") {
    const origSteps = original.steps.map((s) => s.text);
    const copied = candidate.steps.filter((s) => origSteps.some((os) => isNearDuplicateText(os, s.text, 0.8))).length;
    if (candidate.steps.length > 0 && copied >= Math.ceil(candidate.steps.length / 2)) {
      reasons.push("Ordering steps are copied too closely from the original; rewrite the steps for the new scenario.");
    }
  } else if (original.type === "pbq.config" && candidate.type === "pbq.config") {
    const fieldSig = (f: { label: string; accepted: string[] }) =>
      `${normalizeRephraseText(f.label)}::${f.accepted.map(normalizeRephraseText).sort().join("|")}`;
    const origPairs = new Set(original.fields.map(fieldSig));
    const sameFields = candidate.fields.filter((f) => origPairs.has(fieldSig(f))).length;
    if (candidate.fields.length > 0 && sameFields === candidate.fields.length) {
      reasons.push("Configuration fields and correct answers match the original verbatim; build a fresh scenario.");
    }
  }

  return reasons;
}

/**
 * After shuffling, guarantee the correct answer position(s) differ from the ORIGINAL item
 * the learner just saw (not merely from the AI's raw output order).
 */
function ensureDifferentAnswerSlots<T extends Item>(original: Item, variant: T, seed: number): T {
  if (original.type === "mcq.single" && variant.type === "mcq.single" && variant.choices.length > 1) {
    const origIdx = original.choices.findIndex((c) => c.id === original.answer);
    const nextIdx = variant.choices.findIndex((c) => c.id === variant.answer);
    if (origIdx !== -1 && nextIdx === origIdx) {
      const shift = 1 + ((seed >>> 0) % (variant.choices.length - 1));
      const rotated = variant.choices.map((_, i) => variant.choices[(i + shift) % variant.choices.length]!);
      return { ...variant, choices: rotated };
    }
  } else if (original.type === "mcq.multi" && variant.type === "mcq.multi" && variant.choices.length > 1) {
    const origSet = new Set(original.answers);
    const nextSet = new Set(variant.answers);
    const origMask = original.choices.map((c) => (origSet.has(c.id) ? "1" : "0")).join("");
    const nextMask = variant.choices.map((c) => (nextSet.has(c.id) ? "1" : "0")).join("");
    if (origMask === nextMask) {
      for (let shift = 1; shift < variant.choices.length; shift++) {
        const rotated = variant.choices.map((_, i) => variant.choices[(i + shift) % variant.choices.length]!);
        const mask = rotated.map((c) => (nextSet.has(c.id) ? "1" : "0")).join("");
        if (mask !== origMask) {
          return { ...variant, choices: rotated };
        }
      }
    }
  }
  return variant;
}

/**
 * Rewrite a missed study item into a genuinely fresh scenario and answer set testing the same
 * concept/objective so the learner must reason through the concept rather than picking the
 * same answer from short-term memory.
 */
export async function rephraseItemForRetry(
  provider: AIProvider,
  item: Item,
  seed = Date.now(),
  attribution?: RephraseAttribution,
): Promise<Item> {
  if (!canRephraseItem(item)) {
    throw new Error(`AI rephrase is not supported for ${item.type} items yet.`);
  }
  const targetType = item.type as RuntimeGeneratableType;
  if (IS_PBQ[targetType] && !provider.capabilities.allowPbq) {
    throw new AIPolicyError(
      `Provider "${provider.name}" has PBQ generation disabled. Enable it in AI Settings to rephrase ${targetType} items.`,
    );
  }

  const schema = RUNTIME_SCHEMA[targetType];
  const system = [
    "You rewrite a certification study question that a student just missed and just saw the answer key for.",
    "Your top priority is anti-memorization: the student must NOT be able to recognize the previous question or select the same answer text or slot from short-term memory.",
    "Keep the exact same `type`, exam objective, and underlying technical concept, but build a completely new scenario and test it from a fresh angle.",
    "Mandatory rules:",
    "1. Write a brand-new scenario/question stem (new context, roles, symptoms, or constraints) — never copy or lightly synonym-swap the original wording.",
    "2. Rewrite EVERY answer choice — BOTH the correct answer(s) AND every distractor. NEVER reuse any original choice string verbatim or near-verbatim.",
    "3. Do NOT leave the correct answer as the same short keyword/phrase the student just saw; reframe the question (e.g. test a consequence, troubleshooting action, configuration step, root cause, or contrasting facet of the concept) so the correct choice is substantively rewritten and requires genuine understanding.",
    "4. For true/false (`tf`), write a fresh statement testing a different facet or common misconception of the same concept.",
    "5. Every choice must remain technically accurate, unambiguous, and include a clear `why`.",
    "Output valid JSON matching the schema.",
  ].join("\n");

  const basePrompt = [
    `Target type: ${targetType}`,
    `Objectives: ${item.objectives.join(", ")}`,
    item.concepts.length > 0 ? `Concepts: ${item.concepts.join(", ")}` : "",
    "",
    "Original item that the student JUST saw (do NOT copy its wording or answer text):",
    JSON.stringify(item, null, 2),
  ]
    .filter(Boolean)
    .join("\n");

  const maxAttempts = 2;
  let correctiveFeedback = "";

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const prompt = correctiveFeedback
      ? `${basePrompt}\n\nYour previous rewrite was rejected for being too similar or invalid:\n${correctiveFeedback}\n\nGenerate a genuinely different scenario AND completely rewritten answer choices (including a fresh correct answer angle) now.`
      : basePrompt;

    const raw = await provider.generate({ system, prompt, schema });
    const now = new Date().toISOString();

    const stamped = {
      ...(raw as Record<string, unknown>),
      id: `${item.id}-rephrase-${(seed >>> 0).toString(36)}`,
      type: targetType,
      objectives: item.objectives,
      concepts: item.concepts,
      difficulty: item.difficulty,
      provenance: {
        origin: item.provenance.origin,
        method: "ai_generated" as const,
        sourceRef: item.provenance.sourceRef,
        provider: provider.id,
        rephrased: true,
        brandLabel: attribution?.brandLabel ?? null,
        modelLabel: attribution?.modelLabel ?? null,
        modelId: attribution?.modelId ?? null,
        providerLabel: attribution?.providerLabel ?? provider.name,
        packVersion: item.provenance.packVersion,
        createdAt: now,
      },
    };

    const parsed = Item.parse(stamped);
    const semanticIssues = checkItem(parsed);
    const originalityIssues = checkRephraseOriginality(item, parsed);

    if (semanticIssues.length === 0 && originalityIssues.length === 0) {
      const shuffled = createItemVariant(parsed, seed);
      return ensureDifferentAnswerSlots(item, shuffled, seed);
    }

    const combined = [
      ...semanticIssues.map((i) => `Semantic: ${i.message}`),
      ...originalityIssues.map((m) => `Originality: ${m}`),
    ];

    if (attempt + 1 < maxAttempts) {
      correctiveFeedback = combined.map((line) => `- ${line}`).join("\n");
      continue;
    }

    if (semanticIssues.length > 0) {
      throw new Error(`Rephrased item failed semantic check: ${semanticIssues.map((i) => i.message).join("; ")}`);
    }
    throw new Error(`AI rephrase was too similar to the original question: ${originalityIssues.join(" ")}`);
  }

  throw new Error("Could not produce a sufficiently distinct AI rephrase.");
}
