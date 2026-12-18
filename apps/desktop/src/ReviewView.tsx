import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { AIConfig } from "@kenning/ai";
import {
  canProduceVariant,
  createItemVariant,
  detectProbableSlip,
  formatTutorDiagnosticContext,
  gradeToRating,
  isReviewDue,
  itemPrompt,
  orderDueReviewCards,
  primaryDomainForItem,
  scheduleReview,
  TYPE_LABEL,
  type AnyResponse,
  type AttemptAssist,
  type Grade,
  type LearnerProfile,
  type Pack,
  type ReviewCard,
  type ReviewRating,
} from "@kenning/core";
import type { Repository } from "@kenning/storage";
import {
  Button,
  CelebrationBurst,
  CheckCircleIcon,
  ClipboardCheckIcon,
  ItemView,
  SparkleIcon,
  StatusBadge,
  StreakPill,
  useToast,
} from "@kenning/ui";
import { AcronymChipsBar } from "./AcronymChipsBar.tsx";
import { ReportItemBar } from "./ReportItemBar.tsx";
import { TutorActionBar } from "./tutor/TutorActionBar.tsx";
import { useActiveTimer } from "./useActiveTimer.ts";

function formatDue(iso: string): string {
  const diffMs = Date.parse(iso) - Date.now();
  if (diffMs <= 0) return "Due now";
  const mins = Math.round(diffMs / 60_000);
  if (mins < 60) return `In ${mins}m`;
  const hrs = Math.round(mins / 60);
  if (hrs < 48) return `In ${hrs}h`;
  return `In ${Math.round(hrs / 24)}d`;
}

function formatScheduledNotice(card: ReviewCard, rating: ReviewRating): string {
  const due = formatDue(card.dueAt).toLowerCase();
  if (rating === 1) return `Missed · returns ${due}`;
  if (rating === 2) return `Partial · next due ${due}`;
  return `Scheduled · next due ${due}`;
}

function describeCard(card: ReviewCard): string {
  const seen = card.reps + card.lapses;
  const missed = card.lapses === 0 ? "never missed" : `missed ${card.lapses === 1 ? "once" : `${card.lapses} times`}`;
  const gap = card.stability < 1 ? "remembered for under a day" : `remembered for about ${Math.round(card.stability)} days`;
  return `Seen ${seen === 1 ? "once" : `${seen} times`}, ${missed}, ${gap}`;
}

/** Cards due on each of the next 7 days; day 0 also holds everything overdue. */
function weekForecast(cards: ReviewCard[]): Array<{ label: string; count: number }> {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(start.getTime() + i * 86_400_000);
    return { label: i === 0 ? "Today" : d.toLocaleDateString(undefined, { weekday: "short" }), count: 0 };
  });
  for (const c of cards) {
    const idx = Math.max(0, Math.floor((Date.parse(c.dueAt) - start.getTime()) / 86_400_000));
    if (idx < 7) days[idx]!.count++;
  }
  return days;
}

const PROMPT_TRUNCATE_AT = 160;

export function ReviewView({
  pack,
  examCode,
  repo,
  schedule,
  learnerProfile = null,
  aiConfig,
  onOpenSettings,
  onReviewed,
  onStartPractice,
  onOpenAcronym,
  singleKeyShortcuts = true,
}: {
  pack: Pack;
  examCode: string;
  repo: Repository;
  schedule: ReviewCard[];
  learnerProfile?: LearnerProfile | null;
  aiConfig?: AIConfig;
  onOpenSettings?: () => void;
  onReviewed: () => Promise<void>;
  onStartPractice: () => void;
  onOpenAcronym?: (term: string) => void;
  singleKeyShortcuts?: boolean;
}) {
  const exam = pack.exams.find((e) => e.code === examCode) ?? pack.exams[0]!;
  const { pushError } = useToast();
  const itemsById = useMemo(() => new Map(pack.items.map((i) => [i.id, i])), [pack]);

  const examCards = useMemo(
    () =>
      schedule.filter((c) => {
        const item = itemsById.get(c.itemId);
        return item ? primaryDomainForItem(exam, item) !== null : false;
      }),
    [schedule, itemsById, exam],
  );

  const dueCards = useMemo(() => orderDueReviewCards(examCards, itemsById), [examCards, itemsById]);
  const [activeItemId, setActiveItemId] = useState<string | null>(dueCards[0]?.itemId ?? null);
  const [gradedCurrent, setGradedCurrent] = useState(false);
  const [lastAttempt, setLastAttempt] = useState<{ itemId: string; grade: Grade; response: AnyResponse } | null>(null);
  const [hasAdvanced, setHasAdvanced] = useState(false);
  const [reviewedCount, setReviewedCount] = useState(0);
  const [correctCount, setCorrectCount] = useState(0);
  const [reviewStreak, setReviewStreak] = useState(0);
  const [lastScheduled, setLastScheduled] = useState<{
    itemId: string;
    rating: ReviewRating;
    dueAt: string;
    text: string;
  } | null>(null);
  const [statusAnnouncement, setStatusAnnouncement] = useState("");
  const [expandedRowIds, setExpandedRowIds] = useState<Record<string, boolean>>({});
  const completeHeadingRef = useRef<HTMLHeadingElement>(null);
  const comingUpHeadingId = useId();

  const currentCard =
    dueCards.find((c) => c.itemId === activeItemId) ??
    (gradedCurrent ? examCards.find((c) => c.itemId === activeItemId) : dueCards[0]) ??
    null;
  const currentItem = currentCard ? itemsById.get(currentCard.itemId) : null;
  const activeTimer = useActiveTimer(currentCard?.itemId ?? null);

  // Grading reschedules the card (new reps/lapses). Hold on to the counts it was shown with, so the
  // answered question and its explanation stay on screen until the learner moves on.
  const [shownCard, setShownCard] = useState<{ itemId: string; reps: number; lapses: number } | null>(null);
  if (
    currentCard &&
    !gradedCurrent &&
    (shownCard?.itemId !== currentCard.itemId ||
      shownCard.reps !== currentCard.reps ||
      shownCard.lapses !== currentCard.lapses)
  ) {
    setShownCard({ itemId: currentCard.itemId, reps: currentCard.reps, lapses: currentCard.lapses });
  }
  const presented =
    currentCard && shownCard?.itemId === currentCard.itemId
      ? shownCard
      : currentCard
        ? { itemId: currentCard.itemId, reps: currentCard.reps, lapses: currentCard.lapses }
        : null;

  const isVariantRequeue = Boolean(
    presented && currentItem && presented.lapses > 0 && canProduceVariant(currentItem),
  );
  const renderedItem = useMemo(() => {
    if (!currentItem || !presented || !isVariantRequeue) return currentItem;
    const seed = presented.reps * 31 + presented.lapses * 97 + 13;
    return createItemVariant(currentItem, seed);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- presented is a fresh object each render
  }, [currentItem, presented?.reps, presented?.lapses, isVariantRequeue]);

  const tutorDiagnosticContext = useMemo(
    () => (currentItem ? formatTutorDiagnosticContext(learnerProfile, currentItem, exam) : ""),
    [learnerProfile, currentItem, exam],
  );

  const handleGraded = async (g: Grade, response: AnyResponse, assist?: AttemptAssist) => {
    if (!currentItem) return;
    // Pin the card before the schedule refresh, so a correct answer (no longer due) stays on screen.
    setActiveItemId(currentItem.id);
    setGradedCurrent(true);
    setLastAttempt({ itemId: currentItem.id, grade: g, response });
    const elapsedMs = activeTimer.getElapsedMs();
    try {
      const stored = await repo.recordResponse({
        pack,
        examCode: exam.code,
        item: currentItem,
        mode: "review",
        response,
        grade: g,
        elapsedMs,
        hintUsed: assist?.hintOpened,
        eliminatedCount: assist?.eliminatedCount,
      });
      const userMedianMs = learnerProfile?.userTypeMediansMs[currentItem.type];
      const rating = gradeToRating(g, elapsedMs, response, {
        itemType: currentItem.type,
        userTypeMedianMs: userMedianMs,
        assist,
      });
      const isSlip = detectProbableSlip(currentCard, g, elapsedMs, currentItem.type, userMedianMs, 0, {
        item: currentItem,
        response,
        assist,
      });
      const updatedCard = scheduleReview(currentCard, pack.id, currentItem.id, rating, stored.createdAt, { isSlip });
      const noticeText = formatScheduledNotice(updatedCard, rating);

      setLastScheduled({
        itemId: currentItem.id,
        rating,
        dueAt: updatedCard.dueAt,
        text: noticeText,
      });
      setStatusAnnouncement(noticeText);
      await onReviewed();
    } catch (err) {
      pushError(err, { id: "save-progress-error", action: "Saving review progress" });
    }
    setGradedCurrent(true);
    setReviewedCount((n) => n + 1);
    if (g.correct) {
      setCorrectCount((n) => n + 1);
    }
    setReviewStreak((st) => (g.correct ? st + 1 : 0));
  };

  const goNext = () => {
    const next = dueCards.find((c) => c.itemId !== currentCard?.itemId) ?? dueCards[0] ?? null;
    setActiveItemId(next?.itemId ?? null);
    setGradedCurrent(false);
    setLastAttempt(null);
    setLastScheduled(null);
    setHasAdvanced(true);
    activeTimer.reset();
  };

  const forecast = useMemo(() => weekForecast(examCards), [examCards]);
  const forecastMax = Math.max(1, ...forecast.map((d) => d.count));
  const upcoming = useMemo(
    () => [...examCards].sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt)).slice(0, 12),
    [examCards],
  );
  const nextDue = upcoming.find((c) => !isReviewDue(c));
  const sessionTotal = reviewedCount + dueCards.length;
  const missedCount = reviewedCount - correctCount;
  const sessionFinished = reviewedCount > 0 && dueCards.length === 0 && !renderedItem;
  const allClearedThisSession = sessionFinished && correctCount > 0 && missedCount === 0;

  useEffect(() => {
    if (sessionFinished) {
      completeHeadingRef.current?.focus();
    }
  }, [sessionFinished]);

  return (
    <div className="stack-page">
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {statusAnnouncement}
      </div>

      <header className="screen-head">
        <div>
          <h1 className="screen-title">Review</h1>
          <p className="screen-sub tabular">
            {examCards.length === 0
              ? "Questions you answer in Practice, Learn and Drill are scheduled here"
              : dueCards.length > 0
                ? `${dueCards.length} card${dueCards.length === 1 ? "" : "s"} due now, ${examCards.length} scheduled in all`
                : `Nothing due. ${examCards.length} cards scheduled`}
          </p>
        </div>
        <div className="head-actions">
          <StreakPill streak={reviewStreak} />
        </div>
      </header>

      {sessionTotal > 0 && (
        <div className="review-progress">
          <div
            className="review-progress-track"
            role="progressbar"
            aria-label="Cards reviewed this session"
            aria-valuemin={0}
            aria-valuemax={sessionTotal}
            aria-valuenow={reviewedCount}
          >
            <span
              className={dueCards.length === 0 && reviewedCount > 0 ? "is-complete" : undefined}
              style={{ width: `${(reviewedCount / sessionTotal) * 100}%` }}
            />
          </div>
          <span className="tabular">
            {reviewedCount} reviewed, {dueCards.length} to go
          </span>
        </div>
      )}

      {renderedItem && currentCard ? (
        <section className="stage-active">
          <div className="stage-line">
            <span>{describeCard(currentCard)}</span>
            {isVariantRequeue && (
              <StatusBadge
                status="learning"
                label="Variant"
                title="Missed applied questions come back with shuffled choices or new values"
              />
            )}
            {gradedCurrent && lastScheduled && lastScheduled.itemId === currentItem?.id && (
              <span
                className={`review-sched-pill tabular ${lastScheduled.rating === 1 ? "is-missed" : "is-scheduled"}`}
              >
                {lastScheduled.text}
              </span>
            )}
          </div>
          <ItemView
            key={`${renderedItem.id}-${presented?.reps ?? 0}-${presented?.lapses ?? 0}`}
            item={renderedItem}
            streak={reviewStreak}
            allowRetry={false}
            autoFocusStem={hasAdvanced}
            onGraded={(g, r, assist) => void handleGraded(g, r, assist)}
            hotkeys={singleKeyShortcuts}
            onNext={goNext}
            nextLabel={dueCards.length > 0 ? "Next card" : "Finish"}
          />
          {lastAttempt?.itemId === renderedItem.id && (
            <AcronymChipsBar
              pack={pack}
              examCode={exam.code}
              item={renderedItem}
              onOpenAcronym={onOpenAcronym}
            />
          )}
          {aiConfig && onOpenSettings && (
            <TutorActionBar
              item={renderedItem}
              aiConfig={aiConfig}
              lastGrade={lastAttempt?.itemId === renderedItem.id ? lastAttempt.grade : null}
              lastResponse={lastAttempt?.itemId === renderedItem.id ? lastAttempt.response : null}
              diagnosticContext={tutorDiagnosticContext}
              surfaceLabel="Review"
              onOpenSettings={onOpenSettings}
            />
          )}
          <ReportItemBar repo={repo} packId={pack.id} itemId={currentItem!.id} />
        </section>
      ) : examCards.length === 0 ? (
        <section className="sheet review-empty">
          <h2 className="sheet-title">Nothing to review yet</h2>
          <p className="k-muted-text">
            Every question you answer gets a review date. Ones you miss come back within a day; ones you know drift
            further out.
          </p>
          <Button variant="primary" icon={<ClipboardCheckIcon size={14} />} onClick={onStartPractice}>
            Answer questions in Practice
          </Button>
        </section>
      ) : (
        <section className={`sheet review-empty ${allClearedThisSession ? "sheet-celebrate" : ""}`}>
          <CelebrationBurst
            active={allClearedThisSession}
            triggerKey={reviewedCount}
            tone="emerald"
            count={28}
            spread={1.1}
          />
          {allClearedThisSession && (
            <span className="celebrate-kicker">
              <SparkleIcon size={13} />
              <span>Review session complete</span>
            </span>
          )}
          <h2 ref={completeHeadingRef} tabIndex={-1} className="sheet-title">
            <CheckCircleIcon size={19} className={allClearedThisSession ? "k-icon-draw" : undefined} />
            <span>{sessionFinished && missedCount > 0 ? "Review session finished" : "All caught up"}</span>
          </h2>
          <p className="k-muted-text tabular">
            {sessionFinished && missedCount > 0 ? (
              <>
                Session finished — {correctCount} of {reviewedCount} recalled. {missedCount} missed card
                {missedCount === 1 ? "" : "s"} return{missedCount === 1 ? "s" : ""} in 10 min.
              </>
            ) : (
              <>
                {allClearedThisSession
                  ? `You cleared ${reviewedCount} review card${reviewedCount === 1 ? "" : "s"} this session. `
                  : ""}
                {nextDue ? `The next card is due ${formatDue(nextDue.dueAt).toLowerCase()}.` : "No cards are scheduled."}
              </>
            )}
          </p>
        </section>
      )}

      {examCards.length > 0 && (
        <section className="sheet" aria-labelledby={comingUpHeadingId}>
          <div className="k-section-head">
            <h2 id={comingUpHeadingId} className="sheet-title" style={{ margin: 0 }}>
              Coming up
            </h2>
          </div>
          <div className="review-forecast" role="img" aria-label={forecast.map((d) => `${d.label} ${d.count}`).join(", ")}>
            {forecast.map((d) => (
              <div key={d.label} className="review-forecast-day">
                <span className="review-forecast-n tabular">{d.count}</span>
                <span className="review-forecast-bar">
                  <span style={{ height: `${(d.count / forecastMax) * 100}%` }} />
                </span>
                <span className="review-forecast-label">{d.label}</span>
              </div>
            ))}
          </div>
          <div className="k-table-frame">
          <table className="k-table review-table" aria-labelledby={comingUpHeadingId}>
            <thead>
              <tr>
                <th scope="col">Question</th>
                <th scope="col">Format</th>
                <th scope="col">Missed</th>
                <th scope="col">Due</th>
              </tr>
            </thead>
            <tbody>
              {upcoming.map((c) => {
                const it = itemsById.get(c.itemId);
                const due = isReviewDue(c);
                const fullPrompt = it ? itemPrompt(it) : c.itemId;
                const isLong = fullPrompt.length > PROMPT_TRUNCATE_AT;
                const isExpanded = Boolean(expandedRowIds[c.itemId]);
                return (
                  <tr key={c.itemId}>
                    <th scope="row" className="review-q-cell">
                      <span className={`review-q-text ${isLong && !isExpanded ? "is-clamped" : ""}`.trim()}>
                        {fullPrompt}
                      </span>
                      {isLong && (
                        <button
                          type="button"
                          className="review-q-toggle"
                          aria-expanded={isExpanded}
                          onClick={() =>
                            setExpandedRowIds((prev) => ({ ...prev, [c.itemId]: !prev[c.itemId] }))
                          }
                        >
                          {isExpanded ? "Show less" : "Show full prompt"}
                        </button>
                      )}
                    </th>
                    <td>{it ? TYPE_LABEL[it.type] : "–"}</td>
                    <td className="tabular">{c.lapses}</td>
                    <td>
                      {due ? (
                        <StatusBadge status="due" label="Now" />
                      ) : (
                        <span className="k-muted-text tabular">{formatDue(c.dueAt)}</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
        </section>
      )}
    </div>
  );
}
