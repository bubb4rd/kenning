import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { AIConfig } from "@kenning/ai";
import {
  createItemVariant,
  findSiblingItem,
  formatTutorDiagnosticContext,
  IS_PBQ,
  normalizeObjectiveId,
  TYPE_LABEL,
  type AnyResponse,
  type AttemptAssist,
  type Grade,
  type Item,
  type LearnerProfile,
  type ObjectiveMastery,
  type Pack,
} from "@kenning/core";
import type { Repository } from "@kenning/storage";
import {
  Button,
  CelebrationBurst,
  CheckCircleIcon,
  ChevronRightIcon,
  ItemView,
  Markdown,
  MasteryRing,
  PlayIcon,
  RefreshIcon,
  ScoreCountUp,
  SparkleIcon,
  StatusBadge,
  StreakPill,
  type RetryActions,
} from "@kenning/ui";
import { TutorDrawer } from "./TutorDrawer.tsx";
import { useActiveTimer } from "./useActiveTimer.ts";
import { useRephrase } from "./useRephrase.ts";

type LearnStage = "walkthrough" | "recall" | "applied" | "mistakes" | "done";

interface MistakeEntry {
  baseItem: Item;
  presentedItem: Item;
  mode: "sibling" | "shuffled";
  reason: string;
  seed: number;
}

const RECALL_TYPES = new Set<Item["type"]>(["flashcard", "short_answer", "tf"]);

/** Concept tags shown before the rest fold away, so the lesson itself starts above the fold. */
const CONCEPT_PREVIEW = 8;

export function LearnView({
  pack,
  examCode,
  masteries,
  learnerProfile = null,
  initialObjectiveId = null,
  aiConfig,
  repo,
  onGraded,
  onOpenSettings,
  singleKeyShortcuts = true,
}: {
  pack: Pack;
  examCode: string;
  masteries: ObjectiveMastery[];
  learnerProfile?: LearnerProfile | null;
  initialObjectiveId?: string | null;
  aiConfig: AIConfig;
  repo: Repository;
  onGraded: () => Promise<void>;
  onOpenSettings?: () => void;
  singleKeyShortcuts?: boolean;
}) {
  const exam = pack.exams.find((e) => e.code === examCode) ?? pack.exams[0]!;
  const masteryByObj = useMemo(() => new Map(masteries.map((m) => [m.objectiveId, m])), [masteries]);
  const railDomainIdPrefix = useId();

  // Open on the requested objective, or the first objective not started yet; once all are, the weakest one.
  const [objectiveId, setObjectiveId] = useState(() => {
    if (initialObjectiveId && exam.objectives.some((o) => o.id === initialObjectiveId)) {
      return initialObjectiveId;
    }
    if (exam.objectives.length === 0) return "";
    const unstarted = exam.objectives.find((o) => !(masteryByObj.get(o.id)?.attempts ?? 0));
    if (unstarted) return unstarted.id;
    const weakest = [...exam.objectives].sort(
      (a, b) => (masteryByObj.get(a.id)?.score ?? 0) - (masteryByObj.get(b.id)?.score ?? 0),
    )[0];
    return (weakest ?? exam.objectives[0]!).id;
  });
  const [stage, setStage] = useState<LearnStage>("walkthrough");
  const [recallIndex, setRecallIndex] = useState(0);
  const [gradedCurrent, setGradedCurrent] = useState(false);
  const [lastGradeCorrect, setLastGradeCorrect] = useState(false);
  const [lastAttempt, setLastAttempt] = useState<{ itemId: string; grade: Grade; response: AnyResponse } | null>(null);
  const [sessionScores, setSessionScores] = useState<number[]>([]);
  const [lessonStreak, setLessonStreak] = useState(0);
  const [completionRun, setCompletionRun] = useState(0);
  const [lessonMistakes, setLessonMistakes] = useState<Item[]>([]);
  const [mistakeQueue, setMistakeQueue] = useState<MistakeEntry[]>([]);
  const [mistakeTotal, setMistakeTotal] = useState(0);
  const [mistakeCleared, setMistakeCleared] = useState(0);
  const [navFocusToken, setNavFocusToken] = useState(0);
  const rephrase = useRephrase(aiConfig);
  const activeTimer = useActiveTimer();
  const userNavigatedRef = useRef(false);
  const lessonHeadingRef = useRef<HTMLHeadingElement>(null);
  const [showAllConcepts, setShowAllConcepts] = useState(false);

  // Keep the open lesson visible in the objective list (it often starts on a weak objective far down).
  const railRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const rail = railRef.current;
    const row = rail?.querySelector<HTMLElement>(".learn-rail-item.is-current");
    if (!rail || !row) return;
    const top = row.getBoundingClientRect().top - rail.getBoundingClientRect().top + rail.scrollTop;
    const visible = top >= rail.scrollTop && top + row.offsetHeight <= rail.scrollTop + rail.clientHeight;
    if (!visible) rail.scrollTop = Math.max(0, top - (rail.clientHeight - row.offsetHeight) / 2);
  }, [objectiveId]);

  // Transfer focus to the consistent lesson heading and reset scroll after user-initiated transitions.
  useEffect(() => {
    if (!userNavigatedRef.current) return;
    document.getElementById("main")?.scrollTo({ top: 0 });
    lessonHeadingRef.current?.focus({ preventScroll: true });
  }, [objectiveId, stage, navFocusToken]);

  const objective = exam.objectives.find((o) => o.id === objectiveId) ?? exam.objectives[0] ?? null;

  const itemCountsByObj = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of pack.items) {
      for (const ref of item.objectives) {
        const id = normalizeObjectiveId(exam, ref);
        if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
    return counts;
  }, [pack.items, exam]);

  const { concepts, takeaways, readings, recallItems, appliedItem } = useMemo(() => {
    if (!objective) {
      return { concepts: [] as string[], takeaways: [] as string[], readings: [] as string[], recallItems: [] as Item[], appliedItem: null as Item | null };
    }
    const objItems = pack.items.filter((i) =>
      i.objectives.some((ref) => normalizeObjectiveId(exam, ref) === objective.id),
    );
    const conceptList = [...new Set(objItems.flatMap((i) => i.concepts))];
    const notes = [...new Set(objItems.map((i) => i.explanation))].slice(0, 5);

    const readings = [...new Set(objItems.flatMap(({ provenance }) => {
      const ref = provenance.sourceRef;
      return ref?.page ? [`${ref.title}, p. ${ref.page}`] : [];
    }))];

    const recall = objItems
      .filter((i) => RECALL_TYPES.has(i.type))
      .sort((a, b) => a.difficulty - b.difficulty)
      .slice(0, 3);

    const pbqs = objItems.filter((i) => IS_PBQ[i.type]);
    const mcqs = objItems.filter((i) => i.type === "mcq.single" || i.type === "mcq.multi");
    const applied = pbqs[0] ?? mcqs[0] ?? objItems[0] ?? null;

    const warmup =
      recall.length > 0
        ? recall
        : objItems.filter((i) => i.id !== applied?.id).slice(0, 2);

    return { concepts: conceptList, takeaways: notes, readings, recallItems: warmup, appliedItem: applied };
  }, [pack, exam, objective]);

  // The question the current step shows; a rewrite only renders if it was made for this exact item.
  const stepItem: Item | null =
    stage === "recall"
      ? (recallItems[recallIndex] ?? null)
      : stage === "applied"
        ? appliedItem
        : stage === "mistakes"
          ? (mistakeQueue[0]?.presentedItem ?? null)
          : null;
  const rephrasedOverride = rephrase.rewriteFor(stepItem?.id);

  // Every step transition calls this, which also drops any in-flight rephrase response.
  const clearRephraseState = rephrase.reset;

  const selectObjective = (nextId: string) => {
    userNavigatedRef.current = true;
    setObjectiveId(nextId);
    setStage("walkthrough");
    setRecallIndex(0);
    setGradedCurrent(false);
    setLastGradeCorrect(false);
    setLastAttempt(null);
    setSessionScores([]);
    setLessonStreak(0);
    setLessonMistakes([]);
    setMistakeQueue([]);
    setMistakeTotal(0);
    setMistakeCleared(0);
    setNavFocusToken((t) => t + 1);
    clearRephraseState();
    setShowAllConcepts(false);
    activeTimer.reset();
  };

  useEffect(() => {
    if (!initialObjectiveId || !exam.objectives.some((o) => o.id === initialObjectiveId)) return;
    setObjectiveId(initialObjectiveId);
    setStage("walkthrough");
    setRecallIndex(0);
    setGradedCurrent(false);
    setLastGradeCorrect(false);
    setLastAttempt(null);
    setSessionScores([]);
    setLessonStreak(0);
    setLessonMistakes([]);
    setMistakeQueue([]);
    setMistakeTotal(0);
    setMistakeCleared(0);
    clearRephraseState();
    setShowAllConcepts(false);
    activeTimer.reset();
  }, [initialObjectiveId, exam.objectives, clearRephraseState, activeTimer.reset]);

  const recordItemGrade = async (item: Item, g: Grade, response: AnyResponse, assist?: AttemptAssist) => {
    const elapsedMs = activeTimer.getElapsedMs();
    await repo.recordResponse({
      pack,
      examCode: exam.code,
      item,
      mode: "practice",
      response,
      grade: g,
      elapsedMs,
      hintUsed: assist?.hintOpened,
      eliminatedCount: assist?.eliminatedCount,
    });
    setSessionScores((s) => [...s, g.score]);
    setLessonStreak((st) => (g.correct ? st + 1 : 0));
    setGradedCurrent(true);
    setLastGradeCorrect(g.correct);
    setLastAttempt({ itemId: (rephrasedOverride ?? stepItem ?? item).id, grade: g, response });
    if (stage === "recall" || stage === "applied") {
      setLessonMistakes((prev) => {
        if (g.correct) return prev.filter((m) => m.id !== item.id);
        return prev.some((m) => m.id === item.id) ? prev : [...prev, item];
      });
    }
    await onGraded();
  };

  const finishLesson = () => {
    userNavigatedRef.current = true;
    clearRephraseState();
    setLastAttempt(null);
    setCompletionRun((n) => n + 1);
    setStage("done");
  };

  const enterMistakesOrFinish = () => {
    userNavigatedRef.current = true;
    clearRephraseState();
    setGradedCurrent(false);
    setLastGradeCorrect(false);
    setLastAttempt(null);
    activeTimer.reset();
    if (lessonMistakes.length === 0) {
      finishLesson();
      return;
    }

    const usedIds = new Set<string>([
      ...recallItems.map((i) => i.id),
      ...(appliedItem ? [appliedItem.id] : []),
    ]);
    const baseSeed = Date.now();
    const queue: MistakeEntry[] = lessonMistakes.map((missed, idx) => {
      const sibling = findSiblingItem(missed, pack.items, { exam, excludeIds: usedIds });
      const seed = baseSeed + (idx + 1) * 131;
      if (sibling) {
        usedIds.add(sibling.item.id);
        return {
          baseItem: missed,
          presentedItem: createItemVariant(sibling.item, seed),
          mode: "sibling",
          reason: sibling.reason,
          seed,
        };
      }
      return {
        baseItem: missed,
        presentedItem: createItemVariant(missed, seed),
        mode: "shuffled",
        reason: "Shuffled retry",
        seed,
      };
    });

    setMistakeQueue(queue);
    setMistakeTotal(queue.length);
    setMistakeCleared(0);
    setStage("mistakes");
  };

  const advanceFromWalkthrough = () => {
    userNavigatedRef.current = true;
    clearRephraseState();
    setGradedCurrent(false);
    setLastGradeCorrect(false);
    setLastAttempt(null);
    activeTimer.reset();
    if (recallItems.length > 0) {
      setRecallIndex(0);
      setStage("recall");
    } else if (appliedItem) {
      setStage("applied");
    } else {
      finishLesson();
    }
  };

  const advanceFromRecall = () => {
    userNavigatedRef.current = true;
    clearRephraseState();
    setGradedCurrent(false);
    setLastGradeCorrect(false);
    setLastAttempt(null);
    activeTimer.reset();
    if (recallIndex + 1 < recallItems.length) {
      setRecallIndex(recallIndex + 1);
    } else if (appliedItem) {
      setStage("applied");
    } else {
      enterMistakesOrFinish();
    }
  };

  const advanceFromMistake = () => {
    userNavigatedRef.current = true;
    clearRephraseState();
    setGradedCurrent(false);
    setLastAttempt(null);
    activeTimer.reset();
    const current = mistakeQueue[0];
    if (!current) {
      finishLesson();
      return;
    }
    const rest = mistakeQueue.slice(1);
    if (lastGradeCorrect) {
      setMistakeCleared((c) => c + 1);
      setMistakeQueue(rest);
      if (rest.length === 0) {
        finishLesson();
      }
    } else {
      const nextSeed = current.seed + 197;
      const rotated: MistakeEntry = {
        ...current,
        presentedItem: createItemVariant(current.presentedItem, nextSeed),
        seed: nextSeed,
        reason:
          current.mode === "sibling"
            ? current.reason.endsWith(" · shuffled")
              ? current.reason
              : `${current.reason} · shuffled`
            : "Shuffled retry",
      };
      setMistakeQueue([...rest, rotated]);
    }
    setLastGradeCorrect(false);
  };

  const handleRephrase = (target: Item) => {
    void rephrase.request(target, () => {
      setGradedCurrent(false);
      setLastAttempt(null);
      activeTimer.reset();
    });
  };

  const buildRetryActions = (target: Item): RetryActions | undefined => {
    if (!rephrase.canRephrase(target)) return undefined;
    return {
      onRephrase: () => handleRephrase(target),
      rephrasing: rephrase.isPending(target.id),
      rephraseError: rephrase.errorFor(target.id),
    };
  };

  const avgScore =
    sessionScores.length > 0
      ? Math.round((sessionScores.reduce((a, b) => a + b, 0) / sessionScores.length) * 100)
      : null;

  const nextObjective = useMemo(() => {
    if (!objective || exam.objectives.length === 0) return undefined;
    const idx = exam.objectives.findIndex((o) => o.id === objective.id);
    return exam.objectives[(idx + 1) % exam.objectives.length];
  }, [exam.objectives, objective]);

  const nextObjectiveWithItems = useMemo(() => {
    if (!objective || exam.objectives.length <= 1) return null;
    const startIdx = exam.objectives.findIndex((o) => o.id === objective.id);
    for (let offset = 1; offset < exam.objectives.length; offset++) {
      const candidate = exam.objectives[(startIdx + offset) % exam.objectives.length]!;
      if ((itemCountsByObj.get(candidate.id) ?? 0) > 0) return candidate;
    }
    return null;
  }, [exam.objectives, objective, itemCountsByObj]);

  const showMistakesStep = lessonMistakes.length > 0 || stage === "mistakes" || mistakeTotal > 0;
  const walkthroughDone = stage !== "walkthrough";
  const recallDone = stage === "applied" || stage === "mistakes" || stage === "done";
  const appliedDone = stage === "mistakes" || stage === "done";
  const mistakesDone = stage === "done" && mistakeTotal > 0;

  const baseSteps = 1 + recallItems.length + (appliedItem ? 1 : 0);
  const totalSteps = baseSteps + (stage === "mistakes" || mistakeTotal > 0 ? mistakeTotal : lessonMistakes.length);
  const completedSteps =
    stage === "done"
      ? totalSteps
      : stage === "walkthrough"
        ? 0
        : stage === "recall"
          ? 1 + recallIndex + (gradedCurrent ? 1 : 0)
          : stage === "applied"
            ? 1 + recallItems.length + (gradedCurrent ? 1 : 0)
            : baseSteps + mistakeCleared + (gradedCurrent && lastGradeCorrect ? 1 : 0);
  const progressPct = totalSteps > 0 ? Math.min(100, Math.round((completedSteps / totalSteps) * 100)) : 100;

  const startedCount = exam.objectives.filter((o) => (masteryByObj.get(o.id)?.attempts ?? 0) > 0).length;
  const stepClass = (active: boolean, done: boolean) => (active ? "step-active" : done ? "step-done" : "");

  if (!objective) {
    return (
      <div className="stack-page">
        <header className="screen-head">
          <div>
            <h1 className="screen-title">Learn</h1>
            <p className="screen-sub">No objectives are defined for {exam.code} yet.</p>
          </div>
        </header>
        <section className="sheet">
          <p className="k-muted-text">This exam does not have any objectives configured for guided lessons.</p>
        </section>
      </div>
    );
  }

  return (
    <div className="stack-page">
      <header className="screen-head">
        <div>
          <h1 className="screen-title">Learn</h1>
          <p className="screen-sub tabular">
            {startedCount} of {exam.objectives.length} objectives started
          </p>
        </div>
        <div className="head-actions">
          <StreakPill streak={lessonStreak} />
        </div>
      </header>

      <div className="learn-layout">
        <nav className="learn-rail" aria-label="Objectives" ref={railRef}>
          {exam.blueprint.domains.map((d) => {
            const domainHeadId = `${railDomainIdPrefix}-domain-${d.id}`;
            return (
              <div key={d.id} className="learn-rail-group">
                <p id={domainHeadId} className="learn-rail-domain">
                  <span className="tabular">{d.id}.0</span> {d.title}
                </p>
                <ul aria-labelledby={domainHeadId}>
                  {exam.objectives
                    .filter((o) => o.domainId === d.id)
                    .map((o) => {
                      const m = masteryByObj.get(o.id);
                      const pct = m && m.attempts > 0 ? Math.round(m.score * 100) : null;
                      const current = o.id === objective.id;
                      return (
                        <li key={o.id}>
                          <button
                            type="button"
                            className={`learn-rail-item ${current ? "is-current" : ""}`}
                            aria-current={current ? "true" : undefined}
                            onClick={() => selectObjective(o.id)}
                          >
                            <span className="learn-rail-id tabular">{o.id}</span>
                            <span className="learn-rail-title">{o.title}</span>
                            <span className={`learn-rail-pct tabular ${pct === null ? "is-new" : meterTone(pct)}`}>
                              <span className="learn-rail-meter" aria-hidden="true">
                                <span style={{ width: `${pct ?? 0}%` }} />
                              </span>
                              <span aria-hidden="true">{pct === null ? "New" : `${pct}%`}</span>
                              <span className="sr-only">{pct === null ? ", not started" : `, ${pct}% mastery`}</span>
                            </span>
                          </button>
                        </li>
                      );
                    })}
                </ul>
              </div>
            );
          })}
        </nav>

        <div className="learn-main">
          <div className="learn-progress-wrap">
            <div
              className="review-progress-track learn-progress-track"
              role="progressbar"
              aria-label="Lesson progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progressPct}
            >
              <span
                className={stage === "done" ? "is-complete" : undefined}
                style={{ width: `${progressPct}%` }}
              />
            </div>
            <ol className="learn-steps" aria-label="Lesson steps">
              <li
                className={stepClass(stage === "walkthrough", walkthroughDone)}
                aria-current={stage === "walkthrough" ? "step" : undefined}
              >
                {walkthroughDone ? (
                  <CheckCircleIcon size={15} className="learn-step-check" />
                ) : (
                  <span className="learn-step-n">1</span>
                )}
                <span>
                  Read{walkthroughDone && <span className="sr-only"> (completed)</span>}
                </span>
              </li>
              <li
                className={stepClass(stage === "recall", recallDone)}
                aria-current={stage === "recall" ? "step" : undefined}
              >
                {recallDone ? (
                  <CheckCircleIcon size={15} className="learn-step-check" />
                ) : (
                  <span className="learn-step-n">2</span>
                )}
                <span className="tabular">
                  Recall{recallItems.length > 0 ? ` (${recallItems.length})` : ""}
                  {recallDone && <span className="sr-only"> (completed)</span>}
                </span>
              </li>
              <li
                className={stepClass(stage === "applied", appliedDone)}
                aria-current={stage === "applied" ? "step" : undefined}
              >
                {appliedDone ? (
                  <CheckCircleIcon size={15} className="learn-step-check" />
                ) : (
                  <span className="learn-step-n">3</span>
                )}
                <span>
                  Apply{appliedDone && <span className="sr-only"> (completed)</span>}
                </span>
              </li>
              {showMistakesStep && (
                <li
                  className={`${stepClass(stage === "mistakes", mistakesDone)} step-mistakes`}
                  aria-current={stage === "mistakes" ? "step" : undefined}
                >
                  {mistakesDone ? (
                    <CheckCircleIcon size={15} className="learn-step-check" />
                  ) : (
                    <span className="learn-step-n">4</span>
                  )}
                  <span className="tabular">
                    Fix mistakes ({stage === "mistakes" ? mistakeQueue.length : lessonMistakes.length})
                    {mistakesDone && <span className="sr-only"> (completed)</span>}
                  </span>
                </li>
              )}
            </ol>
          </div>

          {stage === "walkthrough" && (
            <section key={`walk-${objective.id}`} className="sheet sheet-enter">
              <h2 ref={lessonHeadingRef} tabIndex={-1} className="sheet-title">
                <span className="tabular">{objective.id}</span> {objective.title}
              </h2>
              {concepts.length > 0 && (
                <div className="concept-row">
                  {(showAllConcepts ? concepts : concepts.slice(0, CONCEPT_PREVIEW)).map((c) => (
                    <span key={c} className="concept-tag">
                      {c}
                    </span>
                  ))}
                  {concepts.length > CONCEPT_PREVIEW && (
                    <button
                      type="button"
                      className="concept-more tabular"
                      aria-expanded={showAllConcepts}
                      onClick={() => setShowAllConcepts((v) => !v)}
                    >
                      {showAllConcepts ? "Show fewer" : `${concepts.length - CONCEPT_PREVIEW} more concepts`}
                    </button>
                  )}
                </div>
              )}
              {objective.lesson && (
                <div className="learn-notes learn-lesson">
                  <h3 className="learn-subhead">Lesson</h3>
                  <Markdown content={objective.lesson} baseHeadingLevel={4} />
                </div>
              )}
              <div className="learn-notes">
                <h3 className="learn-subhead">{objective.lesson ? "Key takeaways" : "What to know"}</h3>
                {takeaways.length > 0 ? (
                  <ul className="learn-notes-list">
                    {takeaways.map((t, i) => (
                      <li key={i}>{t}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="k-muted-text">No study items are mapped to this objective yet.</p>
                )}
              </div>
              {readings.length > 0 && (
                <details className="learn-notes">
                  <summary>Course reading</summary>
                  <ul className="learn-notes-list">
                    {readings.map((reading) => <li key={reading}>{reading}</li>)}
                  </ul>
                </details>
              )}
              {recallItems.length === 0 && !appliedItem ? (
                <div className="learn-empty-actions">
                  <p className="k-muted-text">
                    No recall or applied questions are available for this objective yet.
                  </p>
                  {nextObjectiveWithItems && (
                    <Button
                      variant="primary"
                      icon={<ChevronRightIcon size={14} />}
                      onClick={() => selectObjective(nextObjectiveWithItems.id)}
                    >
                      Skip to next objective ({nextObjectiveWithItems.id})
                    </Button>
                  )}
                </div>
              ) : (
                <Button variant="primary" icon={<PlayIcon size={14} />} onClick={advanceFromWalkthrough}>
                  {recallItems.length > 0 ? "Check what you recall" : "Try the applied question"}
                </Button>
              )}
            </section>
          )}

          {stage === "recall" && recallItems[recallIndex] && (
            <section className="stage-active">
              <h2 ref={lessonHeadingRef} tabIndex={-1} className="learn-stage-heading">
                <span className="tabular">{objective.id}</span> {objective.title}{" "}
                <span className="k-muted-text tabular">
                  · Recall {recallIndex + 1} of {recallItems.length}
                </span>
              </h2>
              <div className="stage-meta-bar">
                <span className="tabular">
                  Recall {recallIndex + 1} of {recallItems.length},{" "}
                  <strong>{TYPE_LABEL[recallItems[recallIndex]!.type]}</strong>
                </span>
                <div className="stage-meta-actions">
                  {rephrasedOverride && <StatusBadge status="info" label="AI rephrased" />}
                </div>
              </div>
              <ItemView
                key={`learn-recall-${recallItems[recallIndex]!.id}-${rephrasedOverride?.id ?? "base"}`}
                item={rephrasedOverride ?? recallItems[recallIndex]!}
                streak={lessonStreak}
                retryActions={buildRetryActions(recallItems[recallIndex]!)}
                onGraded={(g, r, assist) => void recordItemGrade(recallItems[recallIndex]!, g, r, assist)}
                hotkeys={singleKeyShortcuts}
                onNext={advanceFromRecall}
                nextLabel={
                  recallIndex + 1 < recallItems.length
                    ? "Next recall item"
                    : appliedItem
                      ? "Move to applied check"
                      : lessonMistakes.length > 0
                        ? "Fix mistakes"
                        : "Finish lesson"
                }
              />
            </section>
          )}

          {stage === "applied" && appliedItem && (
            <section className="stage-active">
              <h2 ref={lessonHeadingRef} tabIndex={-1} className="learn-stage-heading">
                <span className="tabular">{objective.id}</span> {objective.title}{" "}
                <span className="k-muted-text">· Applied</span>
              </h2>
              <div className="stage-meta-bar">
                <span>
                  Applied question, <strong>{TYPE_LABEL[appliedItem.type]}</strong>
                </span>
                <div className="stage-meta-actions">
                  {rephrasedOverride && <StatusBadge status="info" label="AI rephrased" />}
                </div>
              </div>
              <ItemView
                key={`learn-applied-${appliedItem.id}-${rephrasedOverride?.id ?? "base"}`}
                item={rephrasedOverride ?? appliedItem}
                streak={lessonStreak}
                retryActions={buildRetryActions(appliedItem)}
                onGraded={(g, r, assist) => void recordItemGrade(appliedItem, g, r, assist)}
                hotkeys={singleKeyShortcuts}
                onNext={enterMistakesOrFinish}
                nextLabel={
                  lessonMistakes.length > 0
                    ? `Fix ${lessonMistakes.length} mistake${lessonMistakes.length === 1 ? "" : "s"}`
                    : "Finish lesson"
                }
              />
            </section>
          )}

          {stage === "mistakes" && mistakeQueue[0] && (
            <section className="stage-active">
              <h2 ref={lessonHeadingRef} tabIndex={-1} className="learn-stage-heading">
                <span className="tabular">{objective.id}</span> {objective.title}{" "}
                <span className="k-muted-text">· Fix mistakes</span>
              </h2>
              <div className="stage-meta-bar stage-meta-mistakes">
                <span className="tabular">
                  <strong>Fix mistakes</strong> · {mistakeQueue.length} remaining
                </span>
                <div className="stage-meta-actions">
                  <StatusBadge
                    status={mistakeQueue[0].mode === "sibling" ? "info" : "learning"}
                    label={mistakeQueue[0].reason}
                  />
                  {rephrasedOverride && <StatusBadge status="info" label="AI rephrased" />}
                  {!gradedCurrent && (
                    <Button variant="quiet" size="sm" onClick={finishLesson}>
                      Skip to summary
                    </Button>
                  )}
                </div>
              </div>
              <ItemView
                key={`learn-mistake-${mistakeQueue[0].presentedItem.id}-${mistakeQueue[0].seed}-${rephrasedOverride?.id ?? "base"}`}
                item={rephrasedOverride ?? mistakeQueue[0].presentedItem}
                streak={lessonStreak}
                retryActions={buildRetryActions(mistakeQueue[0].presentedItem)}
                onGraded={(g, r, assist) =>
                  void recordItemGrade(
                    mistakeQueue[0]!.mode === "sibling" ? mistakeQueue[0]!.presentedItem : mistakeQueue[0]!.baseItem,
                    g,
                    r,
                    assist,
                  )
                }
                hotkeys={singleKeyShortcuts}
                onNext={advanceFromMistake}
                nextLabel={
                  lastGradeCorrect ? (mistakeQueue.length === 1 ? "Finish lesson" : "Next mistake") : "Re-queue & continue"
                }
              />
            </section>
          )}

          {stepItem && onOpenSettings && (
            <TutorDrawer
              item={rephrasedOverride ?? stepItem}
              aiConfig={aiConfig}
              lastGrade={lastAttempt?.itemId === (rephrasedOverride ?? stepItem).id ? lastAttempt.grade : null}
              lastResponse={lastAttempt?.itemId === (rephrasedOverride ?? stepItem).id ? lastAttempt.response : null}
              diagnosticContext={formatTutorDiagnosticContext(learnerProfile, stepItem, exam)}
              onOpenSettings={onOpenSettings}
            />
          )}

          {stage === "done" && (
            <section key={`done-${objective.id}-${completionRun}`} className="sheet sheet-celebrate">
              <CelebrationBurst
                active
                triggerKey={`${objective.id}-${completionRun}`}
                tone={avgScore !== null && avgScore >= 75 ? "emerald" : "cobalt"}
                count={30}
                spread={1.15}
              />
              <div className="celebrate-head">
                <MasteryRing
                  value={(avgScore ?? 100) / 100}
                  size={56}
                  stroke={5}
                  tone={avgScore === null || avgScore >= 75 ? "emerald" : avgScore >= 50 ? "amber" : "cobalt"}
                  ariaLabel={`Lesson score ${avgScore ?? 100} percent`}
                />
                <div>
                  <span className="celebrate-kicker">
                    <SparkleIcon size={13} />
                    <span>Lesson complete</span>
                  </span>
                  <h2 ref={lessonHeadingRef} tabIndex={-1} className="sheet-title" style={{ margin: "2px 0 0" }}>
                    <span className="tabular">{objective.id}</span> {objective.title}
                  </h2>
                </div>
              </div>
              <p className="k-muted-text" style={{ marginBottom: 18 }}>
                <span className="tabular">{sessionScores.length}</span> check{sessionScores.length === 1 ? "" : "s"} answered
                {avgScore !== null ? (
                  <>
                    , <strong className="tabular"><ScoreCountUp value={avgScore} suffix="%" /></strong> average
                  </>
                ) : (
                  ""
                )}
                . Missed items are queued for Review.
              </p>
              <div className="form-actions">
                <Button variant="secondary" icon={<RefreshIcon size={14} />} onClick={() => selectObjective(objective.id)}>
                  Repeat lesson
                </Button>
                {nextObjective && (
                  <Button
                    variant="primary"
                    icon={<ChevronRightIcon size={14} />}
                    onClick={() => selectObjective(nextObjective.id)}
                  >
                    Next: {nextObjective.id} {nextObjective.title}
                  </Button>
                )}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

function meterTone(pct: number): string {
  return pct >= 75 ? "is-good" : pct >= 55 ? "is-mid" : "is-low";
}
