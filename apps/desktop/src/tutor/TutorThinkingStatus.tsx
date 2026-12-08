import { useEffect, useMemo, useState } from "react";
import type { ModelBrandId, TutorMode } from "@kenning/ai";
import { IS_PBQ, TYPE_LABEL } from "@kenning/core";
import { CheckIcon, KenningMark, ShieldCheckIcon } from "@kenning/ui";
import { BrandGlyph } from "../ProviderBrandLogos.tsx";
import { buildAttemptBadge, type TutorStudyContext } from "./tutorPrompts.ts";

export type ThinkingTone = "brand" | "violet" | "sky" | "amber" | "emerald" | "rose";

export type ThinkingVerb =
  | "Reading"
  | "Inspecting"
  | "Filtering"
  | "Analyzing"
  | "Tracing"
  | "Reasoning"
  | "Drafting"
  | "Polishing";

export interface ThinkingStage {
  id: string;
  verb: ThinkingVerb;
  label: string;
  doneLabel: string;
  tone: ThinkingTone;
  /** Elapsed milliseconds when this phase becomes active. */
  atMs: number;
}

export interface ThinkingContextChip {
  id: string;
  label: string;
  tone: "spoiler" | "correct" | "miss" | "partial" | "neutral";
}

export interface ThinkingPlan {
  stages: ThinkingStage[];
  deepCycleLabels: string[];
  contextChips: ThinkingContextChip[];
}

interface PromptIntent {
  mistakes: boolean;
  compare: boolean;
  mnemonic: boolean;
  terms: boolean;
  hint: boolean;
  plan: boolean;
  twist: boolean;
}

function detectIntent(question?: string): PromptIntent {
  const q = (question ?? "").toLowerCase();
  return {
    mistakes: /mistake|pitfall|trap|wrong|break|fail|error|misconception|slip/.test(q),
    compare: /compare|\bvs\.?\b|versus|difference|between|distractor|other choice|option/.test(q),
    mnemonic: /hook|memory|mnemonic|remember|rule of thumb|shortcut/.test(q),
    terms: /term|define|jargon|acronym|glossary|what is|what does|meaning/.test(q),
    hint: /hint|nudge|socratic|clue|without/.test(q),
    plan: /plan|drill|schedule|20-min|study|priorit/.test(q),
    twist: /twist|scenario|what if|variant|example|real-world|analogy/.test(q),
  };
}

function shortTypeName(ctx: TutorStudyContext | null): string {
  if (!ctx || ctx.kind !== "item") return "question";
  if (IS_PBQ[ctx.item.type]) return "PBQ scenario";
  if (ctx.item.type === "flashcard") return "flashcard";
  return "question";
}

function buildContextChips(ctx: TutorStudyContext | null): ThinkingContextChip[] {
  if (!ctx) return [];
  const chips: ThinkingContextChip[] = [];

  if (ctx.kind === "exam") {
    chips.push({ id: "exam-code", label: ctx.session.examCode, tone: "neutral" });
    const missedCount = ctx.report.items.filter((r) => !r.grade.correct).length;
    chips.push({
      id: "exam-missed",
      label: missedCount > 0 ? `${missedCount} missed` : "All correct",
      tone: missedCount > 0 ? "miss" : "correct",
    });
    const weakestObj = [...ctx.report.byObjective].sort((a, b) => a.scorePct - b.scorePct)[0];
    if (weakestObj) {
      chips.push({
        id: "exam-weak-obj",
        label: `Obj ${weakestObj.objectiveId} (${weakestObj.scorePct}%)`,
        tone: "neutral",
      });
    }
    return chips;
  }

  chips.push({
    id: "item-type",
    label: TYPE_LABEL[ctx.item.type],
    tone: "neutral",
  });

  if (ctx.item.objectives.length > 0) {
    chips.push({
      id: "item-obj",
      label: `Obj ${ctx.item.objectives.slice(0, 2).join(", ")}`,
      tone: "neutral",
    });
  }

  const badge = buildAttemptBadge(ctx.item, ctx.lastGrade, ctx.lastResponse);
  if (badge.tone === "spoiler") {
    chips.push({ id: "item-state", label: "Spoiler-safe", tone: "spoiler" });
  } else if (badge.tone === "correct") {
    chips.push({ id: "item-state", label: "Correct", tone: "correct" });
  } else {
    chips.push({
      id: "item-state",
      label: badge.detail ?? badge.label,
      tone: badge.tone,
    });
  }

  return chips;
}

/**
 * Builds a deterministic, context- and intent-aware multi-stage thinking plan
 * so the Tutor drawer communicates meaningful progress across modes and item types.
 */
export function buildThinkingPlan(
  mode: TutorMode | null,
  context: TutorStudyContext | null,
  latestQuestion?: string,
): ThinkingPlan {
  const intent = detectIntent(latestQuestion);
  const subject = shortTypeName(context);
  const isPbq = Boolean(context?.kind === "item" && IS_PBQ[context.item.type]);
  const contextChips = buildContextChips(context);

  const deepCycleLabels = [
    "Synthesizing a clear, grounded answer",
    "Double-checking technical accuracy",
    "Formatting explanation & exam cues",
  ];

  if (mode === "pre_answer") {
    const reasoningLabel = intent.terms
      ? "Mapping technical terms to this scenario"
      : intent.hint
        ? "Choosing one Socratic guiding clue"
        : `Isolating key constraints in the ${subject}`;

    return {
      contextChips,
      deepCycleLabels: [
        "Double-checking no answer spoilers leak",
        "Refining the guiding clue",
        "Formatting spoiler-safe follow-ups",
      ],
      stages: [
        {
          id: "read",
          verb: "Reading",
          label: `Reading ${subject} & constraints`,
          doneLabel: `Read ${subject} & constraints`,
          tone: "violet",
          atMs: 0,
        },
        {
          id: "guard",
          verb: "Filtering",
          label: "Holding back the answer key (spoiler-safe)",
          doneLabel: "Locked spoiler-safe guardrails",
          tone: "sky",
          atMs: 1100,
        },
        {
          id: "reason",
          verb: "Reasoning",
          label: reasoningLabel,
          doneLabel: "Isolated deciding clues",
          tone: "brand",
          atMs: 2500,
        },
        {
          id: "draft",
          verb: "Drafting",
          label: "Writing a concise spoiler-free reply",
          doneLabel: "Drafted spoiler-free reply",
          tone: "emerald",
          atMs: 4400,
        },
        {
          id: "polish",
          verb: "Polishing",
          label: "Shaping takeaway & follow-up prompts",
          doneLabel: "Shaped takeaway & follow-ups",
          tone: "violet",
          atMs: 7200,
        },
      ],
    };
  }

  if (mode === "post_miss") {
    const traceLabel = intent.compare
      ? "Contrasting why each option fits or fails"
      : intent.mnemonic
        ? "Distilling a fast exam-day memory hook"
        : "Pinpointing the distractor trap";

    return {
      contextChips,
      deepCycleLabels,
      stages: [
        {
          id: "inspect",
          verb: "Inspecting",
          label: "Comparing your attempt against the key",
          doneLabel: "Compared attempt against key",
          tone: "rose",
          atMs: 0,
        },
        {
          id: "trace",
          verb: "Tracing",
          label: traceLabel,
          doneLabel: intent.compare ? "Contrasted options" : "Pinpointed distractor trap",
          tone: "amber",
          atMs: 1150,
        },
        {
          id: "reason",
          verb: "Reasoning",
          label: "Connecting the gap to the core objective",
          doneLabel: "Mapped gap to core objective",
          tone: "brand",
          atMs: 2650,
        },
        {
          id: "draft",
          verb: "Drafting",
          label: "Structuring explanation & exam trap",
          doneLabel: "Structured explanation & trap",
          tone: "emerald",
          atMs: 4600,
        },
        {
          id: "polish",
          verb: "Polishing",
          label: "Locking in key takeaway & next asks",
          doneLabel: "Locked in takeaway & follow-ups",
          tone: "violet",
          atMs: 7400,
        },
      ],
    };
  }

  if (mode === "exam_debrief") {
    const reasonLabel = intent.plan
      ? "Prioritizing highest-impact study gaps"
      : "Weighting weakest domains & objectives";

    return {
      contextChips,
      deepCycleLabels,
      stages: [
        {
          id: "scan",
          verb: "Reading",
          label: "Scanning missed questions & objectives",
          doneLabel: "Scanned missed questions",
          tone: "sky",
          atMs: 0,
        },
        {
          id: "cluster",
          verb: "Analyzing",
          label: "Clustering recurring exam traps",
          doneLabel: "Clustered recurring traps",
          tone: "amber",
          atMs: 1200,
        },
        {
          id: "weight",
          verb: "Reasoning",
          label: reasonLabel,
          doneLabel: "Weighted high-impact gaps",
          tone: "brand",
          atMs: 2800,
        },
        {
          id: "draft",
          verb: "Drafting",
          label: "Building your targeted debrief",
          doneLabel: "Built targeted debrief",
          tone: "emerald",
          atMs: 4800,
        },
        {
          id: "polish",
          verb: "Polishing",
          label: "Linking Q# jumps & next study steps",
          doneLabel: "Linked Q# jumps & next steps",
          tone: "violet",
          atMs: 7600,
        },
      ],
    };
  }

  // post_correct or default study conversation
  const analyzeLabel = intent.mistakes
    ? "Reviewing common learner mistakes"
    : intent.compare
      ? "Stress-testing why the distractors fail"
      : intent.twist
        ? "Designing a realistic scenario twist"
        : intent.mnemonic
          ? "Distilling a crisp exam-day rule"
          : "Evaluating edge cases & exam traps";

  const reasonLabel =
    intent.mistakes && isPbq
      ? "Tracing how each mistake breaks the setup"
      : intent.mistakes
        ? "Tracing where each misconception breaks down"
        : intent.twist
          ? "Checking which constraint flips the answer"
          : "Sharpening the exam decision rule";

  return {
    contextChips,
    deepCycleLabels,
    stages: [
      {
        id: "read",
        verb: "Reading",
        label: `Reading ${subject} & solution`,
        doneLabel: `Read ${subject} & solution`,
        tone: "emerald",
        atMs: 0,
      },
      {
        id: "analyze",
        verb: "Analyzing",
        label: analyzeLabel,
        doneLabel: intent.mistakes ? "Reviewed common mistakes" : "Analyzed edge cases",
        tone: "amber",
        atMs: 1100,
      },
      {
        id: "reason",
        verb: "Reasoning",
        label: reasonLabel,
        doneLabel: "Mapped reasoning & decision rule",
        tone: "brand",
        atMs: 2600,
      },
      {
        id: "draft",
        verb: "Drafting",
        label: "Composing breakdown & exam trap",
        doneLabel: "Composed breakdown & trap",
        tone: "sky",
        atMs: 4500,
      },
      {
        id: "polish",
        verb: "Polishing",
        label: "Finalizing key takeaway & follow-ups",
        doneLabel: "Finalized takeaway & follow-ups",
        tone: "violet",
        atMs: 7300,
      },
    ],
  };
}

function formatElapsedSeconds(ms: number): string {
  const sec = Math.max(0.1, ms / 1000);
  return `${sec.toFixed(1)}s`;
}

/** Compact kinetic constellation spinner inspired by OMP / Claude status indicators. */
function KineticOrbitGlyph() {
  return (
    <svg
      className="tp-think-orbit-svg"
      width="12"
      height="12"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="8" cy="2.6" r="1.65" fill="currentColor" opacity="1" />
      <circle cx="13.4" cy="8" r="1.45" fill="currentColor" opacity="0.68" />
      <circle cx="8" cy="13.4" r="1.3" fill="currentColor" opacity="0.42" />
      <circle cx="2.6" cy="8" r="1.15" fill="currentColor" opacity="0.22" />
    </svg>
  );
}

export interface TutorThinkingStatusProps {
  brand: ModelBrandId | null;
  modelLabel: string;
  mode: TutorMode | null;
  context: TutorStudyContext | null;
  latestQuestion?: string;
  onHeightChange?: () => void;
}

/**
 * Multi-stage, brand-colored AI thinking indicator modeled after modern AI study & chat
 * surfaces (Perplexity step rail, Claude brand halo + shimmer, OMP kinetic verb badge & timer).
 */
export function TutorThinkingStatus({
  brand,
  modelLabel,
  mode,
  context,
  latestQuestion,
  onHeightChange,
}: TutorThinkingStatusProps) {
  const plan = useMemo(
    () => buildThinkingPlan(mode, context, latestQuestion),
    [mode, context, latestQuestion],
  );

  const [elapsedMs, setElapsedMs] = useState(0);

  useEffect(() => {
    const startedAt = Date.now();
    setElapsedMs(0);
    const id = window.setInterval(() => {
      setElapsedMs(Date.now() - startedAt);
    }, 100);
    return () => window.clearInterval(id);
  }, [context?.contextKey, latestQuestion, mode]);

  let activeIndex = 0;
  for (let i = 0; i < plan.stages.length; i++) {
    if (elapsedMs >= plan.stages[i]!.atMs) {
      activeIndex = i;
    }
  }

  const activeStage = plan.stages[activeIndex] ?? plan.stages[0]!;
  const completedStages = plan.stages.slice(0, activeIndex);

  // For longer reasoning responses (>10.5s), smoothly cycle calm deep-reasoning headlines
  const deepCycleIdx =
    elapsedMs >= 10500
      ? Math.floor((elapsedMs - 10500) / 3200) % plan.deepCycleLabels.length
      : -1;
  const activeHeadline =
    deepCycleIdx >= 0 ? (plan.deepCycleLabels[deepCycleIdx] ?? activeStage.label) : activeStage.label;

  useEffect(() => {
    onHeightChange?.();
  }, [activeIndex, onHeightChange]);

  const brandAttr = brand ?? "kenning";

  return (
    <div
      className={`tp-thinking-turn is-tone-${activeStage.tone}`}
      data-brand={brandAttr}
      data-stage={activeStage.id}
      role="status"
      aria-live="polite"
      aria-atomic="false"
    >
      <header className="tp-think-head">
        <div className="tp-turn-sender">
          <span className="tp-think-avatar" data-brand={brandAttr} aria-hidden="true">
            <span className="tp-think-avatar-core">
              {brand ? <BrandGlyph brand={brand} size={13} /> : <KenningMark size={13} />}
            </span>
          </span>
          <span className="tp-turn-model">{modelLabel}</span>
          <span key={activeStage.verb} className={`tp-think-verb is-${activeStage.tone}`}>
            <KineticOrbitGlyph />
            <span>{activeStage.verb}</span>
          </span>
        </div>

        <span className="tp-think-timer tabular" aria-hidden="true">
          {formatElapsedSeconds(elapsedMs)}
        </span>
      </header>

      <div className={`tp-think-body is-${activeStage.tone}`}>
        <div className="tp-think-rail">
          {completedStages.map((step) => (
            <div key={step.id} className="tp-think-step is-done">
              <span className="tp-think-node is-done" aria-hidden="true">
                <CheckIcon size={9} />
              </span>
              <span className="tp-think-step-done">{step.doneLabel}</span>
            </div>
          ))}

          <div
            key={`${activeStage.id}-${deepCycleIdx}`}
            className={`tp-think-step is-active is-${activeStage.tone}`}
          >
            <span className={`tp-think-node is-active is-${activeStage.tone}`} aria-hidden="true">
              <span className="tp-think-node-pulse" />
              <span className="tp-think-node-core" />
            </span>
            <span className="tp-think-active-label">{activeHeadline}</span>
            <span className="tp-think-bars" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
          </div>
        </div>

        {plan.contextChips.length > 0 && (
          <div className="tp-think-sources" aria-label="Grounded study context">
            {plan.contextChips.map((chip) => (
              <span key={chip.id} className={`tp-think-chip is-${chip.tone} tabular`}>
                {chip.tone === "spoiler" && <ShieldCheckIcon size={10} />}
                <span>{chip.label}</span>
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
