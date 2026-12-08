import type { TutorMode } from "@kenning/ai";
import {
  IS_PBQ,
  TYPE_LABEL,
  type AnyResponse,
  type ExamReport,
  type ExamSession,
  type Grade,
  type Item,
  type Pack,
  type ResponseFor,
} from "@kenning/core";

const LETTERS = ["A", "B", "C", "D", "E", "F", "G", "H"];

export interface TutorPromptChip {
  id: string;
  /** Short pill label shown on the inline bar and starter cards. */
  label: string;
  /** Subtle secondary description shown in the panel empty state. */
  hint: string;
  /** Exact prompt sent to the Tutor when clicked. */
  prompt: string;
  /** Visual emphasis: primary chip stands out gently for the highest-value action. */
  emphasis?: "primary" | "default";
}

export interface TutorItemContext {
  kind: "item";
  /** Unique cache key for conversation persistence. */
  contextKey: string;
  /** Where the learner currently is (e.g., "Practice", "Exam Report · Q14"). */
  surfaceLabel: string;
  item: Item;
  lastGrade?: Grade | null;
  lastResponse?: AnyResponse | null;
  diagnosticContext?: string | null;
}

export interface TutorExamContext {
  kind: "exam";
  contextKey: string;
  surfaceLabel: string;
  pack: Pack;
  session: ExamSession;
  report: ExamReport;
  onJumpToItem?: (itemId: string) => void;
}

export type TutorStudyContext = TutorItemContext | TutorExamContext;

export function getTutorMode(ctx: TutorStudyContext): TutorMode {
  if (ctx.kind === "exam") return "exam_debrief";
  if (!ctx.lastGrade) return "pre_answer";
  return ctx.lastGrade.correct ? "post_correct" : "post_miss";
}

export function itemStemPreview(item: Item, maxLen = 110): string {
  const raw =
    item.type === "flashcard"
      ? item.front
      : "stem" in item
        ? item.stem
        : "statement" in item
          ? item.statement
          : "prompt" in item
            ? item.prompt
            : "scenario" in item
              ? item.scenario
              : "";
  const clean = raw.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

export function choiceLetter(choices: ReadonlyArray<{ id: string }>, choiceId: string): string {
  const idx = choices.findIndex((c) => c.id === choiceId);
  return idx >= 0 ? (LETTERS[idx] ?? String(idx + 1)) : choiceId;
}

/** Human-readable compact diff summary shown in the docked Tutor context card. */
export function buildAttemptBadge(
  item: Item,
  grade?: Grade | null,
  response?: AnyResponse | null,
): { tone: "spoiler" | "miss" | "partial" | "correct"; label: string; detail?: string } {
  if (!grade) {
    return {
      tone: "spoiler",
      label: "Spoiler-safe · Unanswered",
      detail: "Won't reveal the answer until you submit",
    };
  }

  const pct = Math.round(grade.score * 100);
  if (grade.correct) {
    return {
      tone: "correct",
      label: "Correct",
      detail: item.objectives.length > 0 ? `Objective ${item.objectives.join(", ")}` : undefined,
    };
  }

  const isPartial = grade.score > 0;
  const tone = isPartial ? "partial" : "miss";
  const label = isPartial ? `Partial · ${pct}%` : `Missed · ${pct}%`;

  if (!response) {
    return { tone, label, detail: "Unanswered" };
  }

  switch (item.type) {
    case "mcq.single": {
      const r = response as ResponseFor<"mcq.single">;
      const picked = r.choice ? choiceLetter(item.choices, r.choice) : "—";
      const right = choiceLetter(item.choices, item.answer);
      return { tone, label, detail: `Picked ${picked} · Right: ${right}` };
    }
    case "mcq.multi": {
      const r = response as ResponseFor<"mcq.multi">;
      const picked = r.choices.map((id) => choiceLetter(item.choices, id)).join(", ") || "—";
      const right = item.answers.map((id) => choiceLetter(item.choices, id)).join(", ");
      return { tone, label, detail: `Picked ${picked} · Right: ${right}` };
    }
    case "tf": {
      const r = response as ResponseFor<"tf">;
      return {
        tone,
        label,
        detail: `Picked ${r.answer ? "True" : "False"} · Right: ${item.answer ? "True" : "False"}`,
      };
    }
    case "pbq.firewall": {
      if (grade.type === "pbq.firewall") {
        if (grade.ruleErrors.length > 0) {
          return { tone, label, detail: `${grade.ruleErrors.length} rule syntax error(s)` };
        }
        const failed = grade.results.filter((x) => !x.pass).length;
        return { tone, label, detail: `${failed} of ${grade.results.length} packet tests failed` };
      }
      return { tone, label };
    }
    case "pbq.config": {
      if (grade.type === "pbq.config") {
        const vals = Object.values(grade.perField);
        const failed = vals.filter((v) => !v).length;
        return { tone, label, detail: `${failed} of ${vals.length} fields missed` };
      }
      return { tone, label };
    }
    case "pbq.log": {
      if (grade.type === "pbq.log") {
        const vals = Object.values(grade.perQuestion);
        const failed = vals.filter((v) => !v).length;
        return { tone, label, detail: `${failed} of ${vals.length} log questions missed` };
      }
      return { tone, label };
    }
    case "pbq.topology": {
      if (grade.type === "pbq.topology") {
        const vals = Object.values(grade.perSlot);
        const failed = vals.filter((v) => !v).length;
        return { tone, label, detail: `${failed} of ${vals.length} placements missed` };
      }
      return { tone, label };
    }
    case "pbq.hotspot": {
      if (grade.type === "pbq.hotspot") {
        const vals = Object.values(grade.perHotspot);
        const failed = vals.filter((v) => !v).length;
        return { tone, label, detail: `${failed} of ${vals.length} pins missed` };
      }
      return { tone, label };
    }
    case "pbq.terminal": {
      if (grade.type === "pbq.terminal") {
        const qFail = Object.values(grade.perQuestion).filter((v) => !v).length;
        const cFail = Object.values(grade.perCommand).filter((v) => !v).length;
        const parts: string[] = [];
        if (cFail > 0) parts.push(`${cFail} command${cFail === 1 ? "" : "s"}`);
        if (qFail > 0) parts.push(`${qFail} question${qFail === 1 ? "" : "s"}`);
        return { tone, label, detail: parts.length > 0 ? `Missed ${parts.join(" & ")}` : undefined };
      }
      return { tone, label };
    }
    default:
      return { tone, label };
  }
}

/** Generate state-aware one-click prompts tailored to the exact item, attempt, or exam report. */
export function buildContextPromptChips(ctx: TutorStudyContext): TutorPromptChip[] {
  if (ctx.kind === "exam") {
    const { report } = ctx;
    const missedCount = report.items.filter((r) => !r.grade.correct).length;
    const weakestObj = [...report.byObjective].sort((a, b) => a.scorePct - b.scorePct)[0];

    const chips: TutorPromptChip[] = [
      {
        id: "exam-patterns",
        label: missedCount > 0 ? `Diagnose ${missedCount} misses` : "Review exam performance",
        hint: "Find recurring traps & domain gaps",
        prompt:
          missedCount > 0
            ? `Analyze my ${missedCount} missed questions on this practice exam. What conceptual patterns or exam traps caused most of my misses?`
            : "Review my exam breakdown and point out any subtle areas where I should stay sharp.",
        emphasis: "primary",
      },
      {
        id: "exam-plan",
        label: "Build a drill plan",
        hint: "Prioritized 20-min recovery plan",
        prompt:
          "Based on my objective scores and missed questions, give me a focused 20-minute study and drill plan ordered by highest impact.",
      },
    ];

    if (weakestObj) {
      chips.push({
        id: "exam-weakest",
        label: `Explain Obj ${weakestObj.objectiveId}`,
        hint: `${weakestObj.scorePct}% · ${weakestObj.title}`,
        prompt: `My weakest objective was ${weakestObj.objectiveId} (${weakestObj.title}) at ${weakestObj.scorePct}%. Break down the core concepts I need to lock in for this objective.`,
      });
    }
    return chips;
  }

  const { item, lastGrade, lastResponse } = ctx;
  const isPbq = IS_PBQ[item.type];

  // 1. Pre-answer (spoiler-safe!)
  if (!lastGrade) {
    return [
      {
        id: "pre-clarify",
        label: isPbq ? "Break down scenario" : "Clarify question",
        hint: "Unpack clues without spoilers",
        prompt: isPbq
          ? "Break down this PBQ scenario into a clear checklist of requirements without giving away the exact solution."
          : "Clarify what this question is really asking and highlight the key constraints or clues in the stem without revealing the answer.",
        emphasis: "primary",
      },
      {
        id: "pre-terms",
        label: "Define key terms",
        hint: "Plain-English jargon glossary",
        prompt: "Define the important technical terms and acronyms in this question in plain English without telling me which answer is correct.",
      },
      {
        id: "pre-nudge",
        label: "Socratic nudge",
        hint: "One hint to reason it out",
        prompt: "Give me one Socratic hint or guiding question to help me figure out the right answer myself — do not reveal the answer.",
      },
    ];
  }

  // 2. Post-miss / partial credit
  if (!lastGrade.correct) {
    if (item.type === "mcq.single") {
      const r = lastResponse as ResponseFor<"mcq.single"> | null | undefined;
      const pickedId = r?.choice;
      const pickedLetter = pickedId ? choiceLetter(item.choices, pickedId) : null;
      const rightLetter = choiceLetter(item.choices, item.answer);
      const chips: TutorPromptChip[] = [];

      if (pickedLetter && pickedId !== item.answer) {
        chips.push({
          id: "miss-why-picked",
          label: `Why isn't ${pickedLetter} right?`,
          hint: `See what rules ${pickedLetter} out`,
          prompt: `Why is choice ${pickedLetter} wrong for this scenario, and what specific clue in the question rules it out?`,
          emphasis: "primary",
        });
        chips.push({
          id: "miss-compare",
          label: `Compare ${pickedLetter} vs ${rightLetter}`,
          hint: "When each answer applies",
          prompt: `Compare choice ${pickedLetter} against the correct answer ${rightLetter}. When would ${pickedLetter} actually be right instead?`,
        });
      } else {
        chips.push({
          id: "miss-explain",
          label: `Why is ${rightLetter} right?`,
          hint: "Walk through the correct reasoning",
          prompt: `Walk me through why choice ${rightLetter} is the best answer and why the other choices fall short.`,
          emphasis: "primary",
        });
      }

      chips.push({
        id: "miss-hook",
        label: "Memory hook",
        hint: "Quick exam-day shortcut",
        prompt: "Give me a concise memory hook or decision rule so I instantly spot the right answer if I see a similar question on the exam.",
      });
      return chips;
    }

    if (item.type === "mcq.multi" && lastGrade.type === "mcq.multi") {
      const wrongLetters = lastGrade.wrong.map((id) => choiceLetter(item.choices, id));
      const missedLetters = lastGrade.missed.map((id) => choiceLetter(item.choices, id));
      const label =
        wrongLetters.length > 0 && missedLetters.length > 0
          ? `Why ${missedLetters.join("/")} over ${wrongLetters.join("/")}`
          : missedLetters.length > 0
            ? `Why ${missedLetters.join(" & ")} belong`
            : `Why ${wrongLetters.join(" & ")} fail`;

      return [
        {
          id: "miss-multi-diff",
          label,
          hint: "Exact choices missed or extra",
          prompt: `Explain my multi-select miss: why do the required answers (${item.answers.map((id) => choiceLetter(item.choices, id)).join(", ")}) fit while my wrong/missed choices (${[...wrongLetters, ...missedLetters].join(", ")}) tripped me up?`,
          emphasis: "primary",
        },
        {
          id: "miss-multi-all",
          label: "Check every option",
          hint: "Keep-or-drop verdict per choice",
          prompt: "Give me a crisp keep-or-drop breakdown for every option in this question.",
        },
        {
          id: "miss-hook",
          label: "Memory hook",
          hint: "Quick exam-day checklist",
          prompt: "Give me a short rule of thumb to remember these exact criteria on exam day.",
        },
      ];
    }

    if (isPbq) {
      return [
        {
          id: "pbq-miss-what",
          label: "Explain what I missed",
          hint: "Failed checks, rules & fields",
          prompt: "Focus on the specific parts of my PBQ submission that failed. Why did my choices fail, and what exact fix makes them pass?",
          emphasis: "primary",
        },
        {
          id: "pbq-walkthrough",
          label: "Step-by-step solve",
          hint: "Walkthrough from top to bottom",
          prompt: "Walk me through solving this PBQ step by step from scratch so I understand the order of reasoning.",
        },
        {
          id: "pbq-checklist",
          label: "PBQ checklist",
          hint: "Common simulation pitfalls",
          prompt: "What is a quick 3-step checklist to avoid mistakes on this type of PBQ during the real exam?",
        },
      ];
    }

    return [
      {
        id: "miss-general",
        label: "Why I missed this",
        hint: "Gap between your pick & key",
        prompt: "Explain clearly why my submitted answer was incorrect and walk through the exact reasoning for the right answer.",
        emphasis: "primary",
      },
      {
        id: "miss-example",
        label: "Quick example",
        hint: "Concrete real-world scenario",
        prompt: "Give me a short real-world example of this concept in action so it clicks.",
      },
      {
        id: "miss-hook",
        label: "Memory hook",
        hint: "One-line mental shortcut",
        prompt: "Give me a memorable one-sentence rule of thumb for recognizing this on the exam.",
      },
    ];
  }

  // 3. Post-correct
  return [
    {
      id: "correct-traps",
      label: isPbq ? "Common PBQ traps" : "Why others fail",
      hint: "Spot when distractors are right",
      prompt: isPbq
        ? "What are the most common mistakes learners make on this PBQ, and how would those mistakes break the scenario?"
        : "Briefly explain why the other options are tempting distractors — and under what different scenario each of them WOULD be correct.",
      emphasis: "primary",
    },
    {
      id: "correct-realworld",
      label: "Real-world example",
      hint: "How this works on the job",
      prompt: "Give me a concise, practical real-world example of how this concept shows up on the job.",
    },
    {
      id: "correct-twist",
      label: "Quick twist",
      hint: "Test an edge-case flip",
      prompt: "Give me a quick one-question 'what if' twist on this scenario to make sure I really understand the underlying principle.",
    },
  ];
}

/** Build default clickable follow-up chips after a tutor reply when the model doesn't supply custom ones. */
export function buildDefaultFollowUps(ctx: TutorStudyContext): string[] {
  const mode = getTutorMode(ctx);
  switch (mode) {
    case "pre_answer":
      return ["Give me one more hint without spoiling", "Explain the trickiest term here"];
    case "post_miss":
      return ["Give me a real-world analogy", "Quiz me on this rule with a quick twist"];
    case "post_correct":
      return ["What edge case could flip this answer?", "Summarize this in one flashcard sentence"];
    case "exam_debrief":
      return ["Give me a 1-week study schedule", "Which missed objective is easiest to fix fast?"];
  }
}

/** Build the structured study context passed to `askTutor` — strictly spoiler-safe when unanswered. */
export function buildTutorContextSummary(ctx: TutorStudyContext): { title: string; summary: string } {
  if (ctx.kind === "exam") {
    const { pack, session, report } = ctx;
    const missedItems = report.items.filter((r) => !r.grade.correct);
    const itemsById = new Map(pack.items.map((i) => [i.id, i]));
    const lines: string[] = [
      `Exam: ${pack.title} (${session.examCode})`,
      `Result: ${report.passed ? "PASSED" : "DID NOT PASS"} · Scaled score ${report.estimatedScaledScore}/${report.scaleMax} (passing ${report.passingScore})`,
      `Accuracy: ${report.correctCount}/${report.totalItems} (${Math.round(report.rawScore * 100)}%), ${missedItems.length} missed.`,
      "",
      "Domain breakdown:",
      ...report.byDomain.map(
        (d) => `- Domain ${d.domainId} ${d.title}: ${d.correctCount}/${d.itemCount} (${d.scorePct}%)`,
      ),
      "",
      "Weakest objectives:",
      ...[...report.byObjective]
        .sort((a, b) => a.scorePct - b.scorePct)
        .slice(0, 6)
        .map((o) => `- ${o.objectiveId} ${o.title}: ${o.correctCount}/${o.itemCount} (${o.scorePct}%)`),
    ];

    if (missedItems.length > 0) {
      lines.push("", "Sample missed questions:");
      for (const r of missedItems.slice(0, 10)) {
        const item = itemsById.get(r.itemId);
        if (!item) continue;
        const qNum = report.items.findIndex((x) => x.itemId === r.itemId) + 1;
        lines.push(
          `- Q${qNum} [${TYPE_LABEL[item.type]} · Obj ${item.objectives.join(", ")}]: ${itemStemPreview(item, 140)}`,
        );
      }
    }

    return {
      title: `Exam Debrief · ${session.examCode} (${report.estimatedScaledScore}/${report.scaleMax})`,
      summary: lines.join("\n"),
    };
  }

  const { item, lastGrade, lastResponse, diagnosticContext } = ctx;
  const spoilerSafe = !lastGrade;
  const lines: string[] = [
    `Item type: ${TYPE_LABEL[item.type]}`,
    `Objectives: ${item.objectives.join(", ")}`,
    `Concepts: ${item.concepts.join(", ") || "(none)"}`,
  ];

  if (spoilerSafe) {
    lines.push("LEARNER STATUS: Has NOT submitted an answer yet (SPOILER-SAFE MODE — do NOT reveal the answer).");
  }

  switch (item.type) {
    case "mcq.single":
      lines.push(`Question: ${item.stem}`);
      lines.push(
        "Choices:\n" +
          item.choices.map((c, idx) => `- ${LETTERS[idx] ?? idx + 1} (${c.id}): ${c.text}`).join("\n"),
      );
      if (!spoilerSafe) {
        lines.push(`Correct answer: ${choiceLetter(item.choices, item.answer)} (${item.answer})`);
        lines.push(`Explanation: ${item.explanation}`);
      }
      break;
    case "mcq.multi":
      lines.push(`Question: ${item.stem}`);
      lines.push(
        "Choices:\n" +
          item.choices.map((c, idx) => `- ${LETTERS[idx] ?? idx + 1} (${c.id}): ${c.text}`).join("\n"),
      );
      if (!spoilerSafe) {
        lines.push(`Correct answers: ${item.answers.map((id) => choiceLetter(item.choices, id)).join(", ")}`);
        lines.push(`Explanation: ${item.explanation}`);
      }
      break;
    case "tf":
      lines.push(`Statement: ${item.statement}`);
      if (!spoilerSafe) {
        lines.push(`Correct answer: ${item.answer ? "True" : "False"}`);
        lines.push(`Explanation: ${item.explanation}`);
      }
      break;
    case "flashcard":
      lines.push(`Prompt: ${item.front}`);
      if (!spoilerSafe) lines.push(`Back: ${item.back}`);
      break;
    case "short_answer":
      lines.push(`Question: ${item.prompt}`);
      if (!spoilerSafe) {
        lines.push(`Accepted answers: ${item.accepted.join(" / ")}`);
        lines.push(`Explanation: ${item.explanation}`);
      }
      break;
    case "matching":
      lines.push(`Prompt: ${item.prompt}`);
      lines.push(`Left items: ${item.left.map((x) => x.text).join("; ")}`);
      lines.push(`Right items: ${item.right.map((x) => x.text).join("; ")}`);
      if (!spoilerSafe) lines.push(`Explanation: ${item.explanation}`);
      break;
    case "ordering":
      lines.push(`Prompt: ${item.prompt}`);
      lines.push(`Steps: ${item.steps.map((s) => s.text).join(" | ")}`);
      if (!spoilerSafe) lines.push(`Explanation: ${item.explanation}`);
      break;
    case "pbq.firewall":
      lines.push(`Scenario: ${item.scenario}`);
      lines.push(`Default policy: ${item.editor.defaultPolicy}, max rules: ${item.editor.maxRules}`);
      if (!spoilerSafe) {
        lines.push(
          "Packet tests:\n" +
            item.tests
              .map(
                (t, idx) =>
                  `- Test ${idx + 1}: ${t.src} -> ${t.dst}:${t.port}/${t.proto} expected ${t.expect}`,
              )
              .join("\n"),
        );
        lines.push(`Explanation: ${item.explanation}`);
      }
      break;
    case "pbq.config":
      lines.push(`Scenario: ${item.scenario}`);
      lines.push(
        `Panel "${item.panelTitle}" fields:\n` +
          item.fields
            .map((f) =>
              spoilerSafe
                ? `- ${f.label}`
                : `- ${f.label}: accepted=${f.accepted.join("/")} (${f.why})`,
            )
            .join("\n"),
      );
      if (!spoilerSafe) lines.push(`Explanation: ${item.explanation}`);
      break;
    case "pbq.log":
      lines.push(`Scenario: ${item.scenario}`);
      lines.push(`Artifact (${item.artifactTitle}):\n${item.artifact.slice(0, 1200)}`);
      if (!spoilerSafe) lines.push(`Explanation: ${item.explanation}`);
      break;
    case "pbq.topology":
      lines.push(`Scenario: ${item.scenario}`);
      lines.push(
        "Zones & slots:\n" +
          item.zones
            .flatMap((z) =>
              z.slots.map((s) =>
                spoilerSafe
                  ? `- ${z.name} / ${s.label}`
                  : `- ${z.name} / ${s.label}: accepted=${s.accepted.join("/")} (${s.why})`,
              ),
            )
            .join("\n"),
      );
      if (!spoilerSafe) lines.push(`Explanation: ${item.explanation}`);
      break;
    case "pbq.terminal":
      lines.push(`Scenario: ${item.scenario}`);
      if (!spoilerSafe) {
        lines.push(`Required commands: ${item.requiredCommands.join(", ") || "(none)"}`);
        lines.push(`Explanation: ${item.explanation}`);
      }
      break;
    case "pbq.hotspot":
      lines.push(`Scenario: ${item.scenario}`);
      lines.push(
        "Hotspots:\n" +
          item.hotspots
            .map((h) =>
              spoilerSafe
                ? `- Pin ${h.marker}`
                : `- Pin ${h.marker}: accepted=${h.accepted.join("/")} (${h.why})`,
            )
            .join("\n"),
      );
      if (!spoilerSafe) lines.push(`Explanation: ${item.explanation}`);
      break;
  }

  if (lastGrade) {
    lines.push(
      `Learner's latest attempt: ${lastGrade.correct ? "Correct" : "Incorrect"} (${Math.round(lastGrade.score * 100)}%)`,
    );
  }
  if (lastResponse && !spoilerSafe) {
    lines.push(`Learner's submitted response: ${JSON.stringify(lastResponse)}`);
  }
  if (diagnosticContext && diagnosticContext.trim().length > 0) {
    lines.push(`Learner pattern context:\n${diagnosticContext.trim()}`);
  }

  return {
    title: `${TYPE_LABEL[item.type]} · ${item.objectives.join(", ")}`,
    summary: lines.join("\n"),
  };
}

export interface TutorComparisonRow {
  badge: string;
  title: string;
  statusLabel: string;
  detail: string;
  status: "picked" | "correct" | "distractor" | "gap";
  /** 0-based choice index on the active study card for live cross-pane hover highlighting. */
  choiceIndex?: number;
  /** Optional exam question itemId for jumping straight to a missed item in that domain/objective. */
  jumpItemId?: string;
  jumpLabel?: string;
}

export interface TutorCitedQuestion {
  itemId: string;
  qNum: number;
  objectiveId: string;
  typeLabel: string;
  stemPreview: string;
  isPbq: boolean;
}

export interface TutorSlashCommand {
  command: string;
  label: string;
  hint: string;
  prompt: string;
}

export interface TutorContextMention {
  token: string;
  label: string;
  detail: string;
  /** 0-based choice index on the active study card for live cross-pane hover highlighting. */
  choiceIndex?: number;
}

/**
 * Compact grounded tag rendered inside the learner's chat bubble
 * (inspired by inline grounding confirmations in agentic chat UIs).
 */
export function buildUserContextNote(ctx: TutorStudyContext): string {
  if (ctx.kind === "exam") {
    const missed = ctx.report.items.filter((r) => !r.grade.correct).length;
    return `${ctx.session.examCode} · ${ctx.report.estimatedScaledScore}/${ctx.report.scaleMax} · ${missed} missed`;
  }
  const { item, lastGrade, lastResponse } = ctx;
  const objTag = item.objectives.length > 0 ? `Obj ${item.objectives[0]}` : TYPE_LABEL[item.type];
  if (!lastGrade) {
    return `Spoiler-safe · ${objTag}`;
  }
  if (item.type === "mcq.single" && lastResponse) {
    const r = lastResponse as ResponseFor<"mcq.single">;
    const picked = item.choices.find((c) => c.id === r.choice);
    if (picked) {
      const letter = choiceLetter(item.choices, picked.id);
      const shortText = picked.text.length > 34 ? `${picked.text.slice(0, 33).trimEnd()}…` : picked.text;
      return lastGrade.correct ? `Picked ${letter} · Correct` : `Picked ${letter} · ${shortText}`;
    }
  }
  return lastGrade.correct
    ? `Correct · ${objTag}`
    : `Missed (${Math.round(lastGrade.score * 100)}%) · ${objTag}`;
}

/**
 * Builds structured comparison cards from grounded item/exam data so miss breakdowns
 * and exam gap diagnoses render as scannable visual cards inside the chat stream.
 */
export function buildStructuredComparison(
  ctx: TutorStudyContext,
  question: string,
): TutorComparisonRow[] | undefined {
  const q = question.toLowerCase();

  if (ctx.kind === "exam") {
    const findFirstMissedForObjective = (objectiveId: string) => {
      const idx = ctx.report.items.findIndex(
        (r) => !r.grade.correct && r.objectives.some((o) => o === objectiveId || o.endsWith(`:${objectiveId}`)),
      );
      return idx >= 0 ? { itemId: ctx.report.items[idx]!.itemId, qNum: idx + 1 } : null;
    };
    const findFirstMissedForDomain = (domainId: string) => {
      const idx = ctx.report.items.findIndex(
        (r) => !r.grade.correct && r.objectives.some((o) => o.replace(/^.*:/, "").startsWith(`${domainId}.`)),
      );
      return idx >= 0 ? { itemId: ctx.report.items[idx]!.itemId, qNum: idx + 1 } : null;
    };

    if (q.includes("drill") || q.includes("plan") || q.includes("schedule")) {
      const weakestObjs = [...ctx.report.byObjective].sort((a, b) => a.scorePct - b.scorePct).slice(0, 3);
      if (weakestObjs.length === 0) return undefined;
      return weakestObjs.map((o) => {
        const hit = findFirstMissedForObjective(o.objectiveId);
        return {
          badge: o.objectiveId,
          title: o.title,
          statusLabel: `${o.scorePct}% · ${o.correctCount}/${o.itemCount}`,
          detail: `Run a focused 7-minute drill targeting Objective ${o.objectiveId} distractors.`,
          status: o.scorePct < 60 ? "gap" : "distractor",
          jumpItemId: hit?.itemId,
          jumpLabel: hit ? `Q${hit.qNum}` : undefined,
        };
      });
    }
    const weakestDomains = [...ctx.report.byDomain].sort((a, b) => a.scorePct - b.scorePct).slice(0, 3);
    if (weakestDomains.length === 0) return undefined;
    return weakestDomains.map((d) => {
      const hit = findFirstMissedForDomain(d.domainId);
      return {
        badge: `D${d.domainId}`,
        title: d.title,
        statusLabel: `${d.scorePct}% · ${d.correctCount}/${d.itemCount}`,
        detail:
          d.scorePct < 70
            ? `Below passing target · carries ${Math.round(d.weight * 100)}% exam weight.`
            : `Holding steady · ${Math.round(d.weight * 100)}% exam weight.`,
        status: d.scorePct < 60 ? "picked" : d.scorePct < 75 ? "gap" : "correct",
        jumpItemId: hit?.itemId,
        jumpLabel: hit ? `Q${hit.qNum}` : undefined,
      };
    });
  }

  const { item, lastGrade, lastResponse } = ctx;
  if (!lastGrade || lastGrade.correct) return undefined;

  if (item.type === "mcq.single") {
    const r = lastResponse as ResponseFor<"mcq.single"> | null | undefined;
    const pickedIdx = item.choices.findIndex((c) => c.id === r?.choice);
    const rightIdx = item.choices.findIndex((c) => c.id === item.answer);
    const pickedChoice = pickedIdx >= 0 ? item.choices[pickedIdx] : undefined;
    const rightChoice = rightIdx >= 0 ? item.choices[rightIdx] : undefined;
    const rows: TutorComparisonRow[] = [];

    if (pickedChoice) {
      rows.push({
        badge: choiceLetter(item.choices, pickedChoice.id),
        title: pickedChoice.text,
        statusLabel: "Your pick",
        detail:
          pickedChoice.why ??
          "Plausible concept, but it misses the deciding operational constraint in the stem.",
        status: "picked",
        choiceIndex: pickedIdx,
      });
    }
    if (rightChoice) {
      rows.push({
        badge: choiceLetter(item.choices, rightChoice.id),
        title: rightChoice.text,
        statusLabel: "Correct",
        detail: rightChoice.why ?? item.explanation,
        status: "correct",
        choiceIndex: rightIdx,
      });
    }
    return rows.length > 0 ? rows : undefined;
  }

  if (item.type === "pbq.firewall" && lastGrade.type === "pbq.firewall") {
    const failed = lastGrade.results.filter((x) => !x.pass).slice(0, 3);
    if (failed.length === 0) return undefined;
    return failed.map((t, i) => ({
      badge: `P${i + 1}`,
      title: `${t.test.src} -> ${t.test.dst}:${t.test.port}/${t.test.proto}`,
      statusLabel: `Got ${t.actual}`,
      detail: `Expected ${t.test.expect}. Check top-down rule ordering and port/protocol specificity.`,
      status: "picked",
    }));
  }

  return undefined;
}

/**
 * Selects high-leverage missed questions for clickable Q# jump chips inside Exam debrief replies.
 */
export function buildExamCitedQuestions(
  ctx: TutorStudyContext,
  question: string,
): TutorCitedQuestion[] | undefined {
  if (ctx.kind !== "exam") return undefined;
  const itemsById = new Map(ctx.pack.items.map((i) => [i.id, i]));
  const missedEntries = ctx.report.items
    .map((r, idx) => ({ r, qNum: idx + 1 }))
    .filter(({ r }) => !r.grade.correct);

  if (missedEntries.length === 0) return undefined;

  const q = question.toLowerCase();
  const objScore = new Map(ctx.report.byObjective.map((o) => [o.objectiveId, o.scorePct]));
  const objMatch = q.match(/\b(\d+\.\d+)\b/)?.[1];

  const ranked = [...missedEntries].sort((a, b) => {
    const aObj = a.r.objectives[0]?.replace(/^.*:/, "") ?? "";
    const bObj = b.r.objectives[0]?.replace(/^.*:/, "") ?? "";
    if (objMatch) {
      const aExact = aObj === objMatch ? 0 : 1;
      const bExact = bObj === objMatch ? 0 : 1;
      if (aExact !== bExact) return aExact - bExact;
    }
    const aScore = objScore.get(aObj) ?? 100;
    const bScore = objScore.get(bObj) ?? 100;
    if (aScore !== bScore) return aScore - bScore;
    return a.qNum - b.qNum;
  });

  return ranked.slice(0, 5).map(({ r, qNum }) => {
    const item = itemsById.get(r.itemId);
    const objId = r.objectives[0]?.replace(/^.*:/, "") ?? "";
    return {
      itemId: r.itemId,
      qNum,
      objectiveId: objId,
      typeLabel: TYPE_LABEL[r.type],
      stemPreview: item ? itemStemPreview(item, 68) : `Question ${qNum}`,
      isPbq: IS_PBQ[r.type],
    };
  });
}

/** Context-aware slash quick asks surfaced via `/` in the chat composer. */
export function buildSlashCommands(ctx: TutorStudyContext): TutorSlashCommand[] {
  const chips = buildContextPromptChips(ctx);
  if (ctx.kind === "exam") {
    const weakest = [...ctx.report.byObjective].sort((a, b) => a.scorePct - b.scorePct)[0];
    return [
      {
        command: "/diagnose",
        label: chips[0]?.label ?? "Diagnose misses",
        hint: "Find recurring traps & weakest domains",
        prompt: chips[0]?.prompt ?? "Analyze my missed questions and find recurring patterns.",
      },
      {
        command: "/plan",
        label: "Build drill plan",
        hint: "Prioritized 20-minute recovery plan",
        prompt:
          chips[1]?.prompt ??
          "Give me a focused 20-minute study and drill plan ordered by highest exam impact.",
      },
      ...(weakest
        ? [
            {
              command: "/weakest",
              label: `Explain Obj ${weakest.objectiveId}`,
              hint: `${weakest.scorePct}% · ${weakest.title}`,
              prompt: `My weakest objective was ${weakest.objectiveId} (${weakest.title}) at ${weakest.scorePct}%. Break down the core rules I need to lock in.`,
            },
          ]
        : []),
    ];
  }

  const mode = getTutorMode(ctx);
  if (mode === "pre_answer") {
    return [
      {
        command: "/clarify",
        label: chips[0]?.label ?? "Clarify question",
        hint: "Unpack clues without spoilers",
        prompt: chips[0]?.prompt ?? "Clarify what this question is asking without revealing the answer.",
      },
      {
        command: "/terms",
        label: "Define key terms",
        hint: "Plain-English jargon glossary",
        prompt: chips[1]?.prompt ?? "Define the key technical terms in this question without spoiling the answer.",
      },
      {
        command: "/nudge",
        label: "Socratic nudge",
        hint: "One hint to reason it out",
        prompt: chips[2]?.prompt ?? "Give me one Socratic hint without telling me the answer.",
      },
    ];
  }

  if (mode === "post_miss") {
    return [
      {
        command: "/why",
        label: chips[0]?.label ?? "Why did my answer miss?",
        hint: "Pinpoint the deciding clue",
        prompt: chips[0]?.prompt ?? "Explain why my answer was wrong and what clue in the stem rules it out.",
      },
      {
        command: "/compare",
        label: chips[1]?.label ?? "Compare pick vs key",
        hint: "Side-by-side decision rule",
        prompt: chips[1]?.prompt ?? "Compare my answer against the correct answer in plain language.",
      },
      {
        command: "/trap",
        label: "Explain the exam trap",
        hint: "Why this distractor fools people",
        prompt: "What specific exam trap or common misconception makes the wrong answer look tempting here?",
      },
      {
        command: "/mnemonic",
        label: "Memory hook",
        hint: "Fast exam-day rule of thumb",
        prompt: "Give me a short, memorable exam-day rule of thumb so I never miss this concept again.",
      },
    ];
  }

  return [
    {
      command: "/distractors",
      label: "Why others fail",
      hint: "Pressure-test every wrong option",
      prompt: chips[0]?.prompt ?? "Walk through why each other option fails.",
    },
    {
      command: "/twist",
      label: "Try a twist",
      hint: "Flip one constraint to test mastery",
      prompt: chips[1]?.prompt ?? "Change one constraint in this scenario and ask me how the answer changes.",
    },
    {
      command: "/example",
      label: "Real-world example",
      hint: "Anchor in production operations",
      prompt: chips[2]?.prompt ?? "Give me a concise real-world engineering example of this concept.",
    },
  ];
}

/** Context-aware `@` mentions pointing to exact choices, objectives, or exam sections. */
export function buildContextMentions(ctx: TutorStudyContext): TutorContextMention[] {
  if (ctx.kind === "exam") {
    const out: TutorContextMention[] = [];
    for (const d of [...ctx.report.byDomain].sort((a, b) => a.scorePct - b.scorePct).slice(0, 3)) {
      out.push({
        token: `@Domain ${d.domainId}`,
        label: `Domain ${d.domainId}`,
        detail: `${d.scorePct}% · ${d.title}`,
      });
    }
    for (const o of [...ctx.report.byObjective].sort((a, b) => a.scorePct - b.scorePct).slice(0, 3)) {
      out.push({
        token: `@Obj ${o.objectiveId}`,
        label: `Objective ${o.objectiveId}`,
        detail: `${o.scorePct}% · ${o.title}`,
      });
    }
    return out;
  }

  const { item } = ctx;
  const out: TutorContextMention[] = [];

  if (item.type === "mcq.single" || item.type === "mcq.multi") {
    item.choices.forEach((c, idx) => {
      const letter = LETTERS[idx] ?? String(idx + 1);
      out.push({
        token: `@Choice ${letter}`,
        label: `Choice ${letter}`,
        detail: c.text,
        choiceIndex: idx,
      });
    });
  }

  out.push({
    token: "@Stem",
    label: "Question stem",
    detail: itemStemPreview(item, 56),
  });

  if (item.objectives.length > 0) {
    out.push({
      token: `@Obj ${item.objectives[0]}`,
      label: `Objective ${item.objectives[0]}`,
      detail: item.concepts.slice(0, 2).join(", ") || TYPE_LABEL[item.type],
    });
  }

  return out;
}

