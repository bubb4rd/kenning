import { useEffect, useMemo } from "react";
import type { AIConfig } from "@kenning/ai";
import type { AnyResponse, ExamReport, ExamSession, Grade, Item, Pack } from "@kenning/core";
import { ChevronRightIcon, MessageIcon, ShieldCheckIcon, SparkleIcon } from "@kenning/ui";
import { useTutorOptional } from "./TutorContext.tsx";
import {
  buildContextPromptChips,
  type TutorExamContext,
  type TutorItemContext,
  type TutorPromptChip,
} from "./tutorPrompts.ts";

function TutorActionGrid({
  chips,
  ariaLabel,
  onPick,
}: {
  chips: TutorPromptChip[];
  ariaLabel: string;
  onPick: (chip: TutorPromptChip) => void;
}) {
  return (
    <div className="tutor-card-grid" role="group" aria-label={ariaLabel}>
      {chips.map((chip) => (
        <button
          key={chip.id}
          type="button"
          className={`tutor-tile ${chip.emphasis === "primary" ? "is-primary" : ""}`.trim()}
          onClick={() => onPick(chip)}
        >
          <span className="tutor-tile-top">
            <span className="tutor-tile-title">{chip.label}</span>
            <ChevronRightIcon size={13} className="tutor-tile-arrow" />
          </span>
          <span className="tutor-tile-hint">{chip.hint}</span>
        </button>
      ))}
    </div>
  );
}

/**
 * Structured two-row AI Tutor launch card for an active study question (Practice, Drill, Review,
 * Learn, or Exam Report question review).
 * - When closed: crisp 1-line header + symmetrical 3-column equal-width action grid (zero jagged pill wrapping).
 * - When the docked right panel is already open for this item: collapses to a slim single-line status bar.
 */
export function TutorActionBar({
  item,
  aiConfig,
  lastGrade,
  lastResponse,
  diagnosticContext,
  surfaceLabel = "Practice",
  contextKey,
}: {
  item: Item;
  aiConfig: AIConfig;
  lastGrade?: Grade | null;
  lastResponse?: AnyResponse | null;
  diagnosticContext?: string | null;
  surfaceLabel?: string;
  contextKey?: string;
  onOpenSettings?: () => void;
}) {
  const tutor = useTutorOptional();
  const resolvedKey = contextKey ?? `item:${item.id}`;

  const itemCtx = useMemo<TutorItemContext>(
    () => ({
      kind: "item",
      contextKey: resolvedKey,
      surfaceLabel,
      item,
      lastGrade,
      lastResponse,
      diagnosticContext,
    }),
    [resolvedKey, surfaceLabel, item, lastGrade, lastResponse, diagnosticContext],
  );

  const registerItemContext = tutor?.registerItemContext;
  useEffect(() => {
    if (!registerItemContext) return;
    registerItemContext(itemCtx);
    return () => {
      registerItemContext(null, itemCtx.contextKey);
    };
  }, [registerItemContext, itemCtx]);

  if (aiConfig.noAiMode || !tutor) {
    return null;
  }

  const chips = buildContextPromptChips(itemCtx);
  const threadCount = tutor.messageCountForKey(resolvedKey, !lastGrade);
  const isPanelShowingThis =
    tutor.open && tutor.activeContext?.contextKey === resolvedKey;

  const toneClass = !lastGrade
    ? "is-pre"
    : lastGrade.correct
      ? "is-correct"
      : "is-miss";

  const heading = !lastGrade
    ? "Need clarity?"
    : lastGrade.correct
      ? "Go deeper"
      : "Unpack this miss";

  if (isPanelShowingThis) {
    return (
      <section
        className={`tutor-docked-strip ${toneClass}`.trim()}
        aria-label="AI Tutor status"
      >
        <span className="tutor-docked-lead">
          <SparkleIcon size={13} />
          <span>AI Tutor is open beside this question</span>
        </span>
        <button
          type="button"
          className="tutor-head-trigger"
          aria-expanded={true}
          onClick={() => tutor.setOpen(false)}
        >
          Hide panel
        </button>
      </section>
    );
  }

  return (
    <section
      className={`tutor-card ${toneClass}`.trim()}
      aria-label="AI Tutor quick actions"
    >
      <div className="tutor-card-head">
        <div className="tutor-card-lead">
          <span className="tutor-bar-icon" aria-hidden="true">
            <SparkleIcon size={13} />
          </span>
          <span className="tutor-bar-label">{heading}</span>
          {!lastGrade && (
            <span className="tutor-bar-meta" title="Tutor won't reveal the answer before you submit">
              <ShieldCheckIcon size={11} />
              <span>Spoiler-safe</span>
            </span>
          )}
        </div>

        <button
          type="button"
          className="tutor-head-trigger"
          aria-expanded={false}
          onClick={() => tutor.openWithPrompt({ scope: "item", context: itemCtx })}
        >
          <MessageIcon size={13} />
          <span>{threadCount > 0 ? `Resume chat (${threadCount})` : "Ask tutor"}</span>
          <ChevronRightIcon size={13} />
        </button>
      </div>

      <TutorActionGrid
        chips={chips}
        ariaLabel="Suggested tutor questions"
        onPick={(chip) =>
          tutor.openWithPrompt({
            scope: "item",
            prompt: chip.prompt,
            context: itemCtx,
          })
        }
      />
    </section>
  );
}

/**
 * Exam-level debrief card mounted inside `ExamReportView`.
 * Uses the same clean 2-row architectural card (header + 3-column grid), collapsing to a slim
 * single-line status bar when the docked Tutor panel is already showing the exam debrief.
 */
export function TutorExamBar({
  pack,
  session,
  report,
  aiConfig,
  onJumpToItem,
}: {
  pack: Pack;
  session: ExamSession;
  report: ExamReport;
  aiConfig: AIConfig;
  onJumpToItem?: (itemId: string) => void;
}) {
  const tutor = useTutorOptional();
  const contextKey = `exam:${session.id}`;

  const examCtx = useMemo<TutorExamContext>(
    () => ({
      kind: "exam",
      contextKey,
      surfaceLabel: `Exam Report · ${session.examCode}`,
      pack,
      session,
      report,
      onJumpToItem,
    }),
    [contextKey, pack, session, report, onJumpToItem],
  );

  const registerExamContext = tutor?.registerExamContext;
  useEffect(() => {
    if (!registerExamContext) return;
    registerExamContext(examCtx);
    return () => {
      registerExamContext(null, examCtx.contextKey);
    };
  }, [registerExamContext, examCtx]);

  if (aiConfig.noAiMode || !tutor) {
    return null;
  }

  const chips = buildContextPromptChips(examCtx);
  const missedCount = report.items.filter((r) => !r.grade.correct).length;
  const threadCount = tutor.messageCountForKey(contextKey);
  const isPanelShowingExam =
    tutor.open && tutor.activeContext?.contextKey === contextKey;

  if (isPanelShowingExam) {
    return (
      <section
        className="tutor-docked-strip tutor-card-exam"
        aria-label="AI Tutor exam debrief status"
      >
        <span className="tutor-docked-lead">
          <SparkleIcon size={13} />
          <span>Exam debrief is open in the AI Tutor panel</span>
        </span>
        <button
          type="button"
          className="tutor-head-trigger"
          aria-expanded={true}
          onClick={() => tutor.setOpen(false)}
        >
          Hide panel
        </button>
      </section>
    );
  }

  return (
    <section
      className={`tutor-card tutor-card-exam ${missedCount > 0 ? "is-miss" : "is-correct"}`.trim()}
      aria-label="AI Tutor exam debrief"
    >
      <div className="tutor-card-head">
        <div className="tutor-card-lead">
          <span className="tutor-bar-icon" aria-hidden="true">
            <SparkleIcon size={13} />
          </span>
          <span className="tutor-bar-label">
            {missedCount > 0 ? "Debrief your misses" : "Debrief this exam"}
          </span>
          <span className="tutor-bar-meta tabular">
            {missedCount > 0 ? `${missedCount} missed` : "All correct"}
          </span>
        </div>

        <button
          type="button"
          className="tutor-head-trigger"
          aria-expanded={false}
          onClick={() => tutor.openWithPrompt({ scope: "exam", context: examCtx })}
        >
          <MessageIcon size={13} />
          <span>{threadCount > 0 ? `Resume debrief (${threadCount})` : "Open debrief"}</span>
          <ChevronRightIcon size={13} />
        </button>
      </div>

      <TutorActionGrid
        chips={chips}
        ariaLabel="Exam debrief prompts"
        onPick={(chip) =>
          tutor.openWithPrompt({
            scope: "exam",
            prompt: chip.prompt,
            context: examCtx,
          })
        }
      />
    </section>
  );
}
