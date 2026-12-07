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

export const TutorReply = z.object({
  reply: z.string().min(1),
  keyTakeaway: z.string().min(1),
});
export type TutorReply = z.infer<typeof TutorReply>;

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
      "Ground your answer in the provided study context. Be direct, clear, and explain trade-offs.",
      "Output valid JSON with `reply` and a one-sentence `keyTakeaway`.",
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

/**
 * Rewrite a missed study item into a fresh scenario testing the exact same concept/objective
 * so the learner must reason through the concept rather than recognizing the original wording.
 */
export async function rephraseItemForRetry(
  provider: AIProvider,
  item: Item,
  seed = Date.now(),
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
  const now = new Date().toISOString();

  const raw = await provider.generate({
    system: [
      "You rewrite a missed certification study question into a fresh scenario so the student cannot rely on rote memorization.",
      "Keep the exact same `type`, exam objective, and underlying technical concept, but change the scenario details, phrasing, and distractor wording.",
      "Do NOT reuse the same opening sentence or identical distractor strings. Every choice must keep a clear `why`.",
      "Output valid JSON matching the schema.",
    ].join("\n"),
    prompt: [
      `Target type: ${targetType}`,
      `Objectives: ${item.objectives.join(", ")}`,
      item.concepts.length > 0 ? `Concepts: ${item.concepts.join(", ")}` : "",
      "",
      "Original item to rephrase (do not copy verbatim):",
      JSON.stringify(item, null, 2),
    ]
      .filter(Boolean)
      .join("\n"),
    schema,
  });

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
      packVersion: item.provenance.packVersion,
      createdAt: now,
    },
  };

  const parsed = Item.parse(stamped);
  const issues = checkItem(parsed);
  if (issues.length > 0) {
    throw new Error(`Rephrased item failed semantic check: ${issues.map((i) => i.message).join("; ")}`);
  }

  return createItemVariant(parsed, seed);
}
