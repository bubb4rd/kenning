import { z } from "zod";
import {
  checkItem,
  ConfigPbq,
  grade,
  IS_PBQ,
  Item,
  Matching,
  McqMulti,
  McqSingle,
  Ordering,
  searchChunks,
  TrueFalse,
  type ItemType,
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

  const stamped = {
    ...(raw as Record<string, unknown>),
    id: `ai-${input.type.replace(".", "-")}-${Date.now().toString(36)}`,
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
  if (input.verify) {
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
