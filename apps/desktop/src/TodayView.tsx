import { GoalRing, StreakCalendar, type StudyProgress } from "./StudyProgress.tsx";
import React, { useEffect, useMemo, useState } from "react";
import {
  computeReadiness,
  summarizeDomainMastery,
  type Exam,
  type ExamSession,
  type LearnerProfile,
  type ObjectiveMastery,
  type Pack,
} from "@kenning/core";
import type { Repository, StoredResponse } from "@kenning/storage";
import {
  BookOpenIcon,
  Button,
  CardsIcon,
  ChevronRightIcon,
  ClipboardCheckIcon,
  TargetIcon,
  TimerIcon,
  Tooltip,
} from "@kenning/ui";
import { LearningPatternsStrip } from "./LearningPatternsStrip.tsx";
import { countItemsByObjective, findFixFirst, recentActivity } from "./studyPlan.ts";

type Destination = "learn" | "practice" | "review" | "exam" | "mastery";

interface PlanStep {
  id: string;
  Icon: React.FC<{ size?: number }>;
  mode: string;
  title: string;
  detail: string;
  cta: string;
  run: () => void;
}

const ACTIVITY_DAYS = 14;

function shouldIgnoreGlobalEnter(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT|BUTTON|A|SUMMARY)$/.test(target.tagName)) {
    return true;
  }
  if (target.tabIndex >= 0) return true;
  if (
    target.closest(
      'header.toolbar, aside.sidebar, aside.tutor-panel, button, a, input, textarea, select, [role="button"], [role="link"], [role="menuitem"], [role="tab"]',
    )
  ) {
    return true;
  }
  return false;
}

export function TodayView({
  pack,
  exam,
  masteries,
  learnerProfile = null,
  sessions,
  dueCount,
  progress,
  solvedCount,
  questionCount,
  repo,
  onNavigate,
  onPracticeObjective,
}: {
  pack: Pack;
  exam: Exam;
  masteries: ObjectiveMastery[];
  learnerProfile?: LearnerProfile | null;
  sessions: ExamSession[];
  dueCount: number;
  progress: StudyProgress;
  solvedCount: number;
  questionCount: number;
  repo: Repository;
  onNavigate: (tab: Destination) => void;
  onPracticeObjective: (objectiveId: string) => void;
}) {
  const [responses, setResponses] = useState<StoredResponse[]>([]);
  const [loadingResponses, setLoadingResponses] = useState(true);
  const [responsesError, setResponsesError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoadingResponses(true);
    setResponsesError(false);
    void repo
      .listResponses(pack.id, { examCode: exam.code, limit: 4000 })
      .then((rows) => {
        if (!cancelled) setResponses(rows);
      })
      .catch(() => {
        if (!cancelled) {
          setResponses([]);
          setResponsesError(true);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingResponses(false);
      });
    return () => {
      cancelled = true;
    };
  }, [repo, pack.id, exam.code]);

  const domainSummaries = useMemo(() => summarizeDomainMastery(exam, masteries), [exam, masteries]);
  const readiness = useMemo(
    () => computeReadiness(exam, masteries, sessions, pack.id),
    [exam, masteries, sessions, pack.id],
  );
  const itemCounts = useMemo(() => countItemsByObjective(pack, exam), [pack, exam]);
  const fixFirst = useMemo(
    () => findFixFirst(exam, masteries, itemCounts, domainSummaries),
    [exam, masteries, itemCounts, domainSummaries],
  );

  const activity = useMemo(() => recentActivity(responses, ACTIVITY_DAYS), [responses]);
  const remaining = progress.target - progress.count;
  const week = activity.slice(-7);
  const weekAnswers = week.reduce((s, d) => s + d.answers, 0);
  const weekCorrect = week.reduce((s, d) => s + d.correct, 0);
  const totalAnswers14 = activity.reduce((s, d) => s + d.answers, 0);
  const activeDays14 = activity.filter((d) => d.answers > 0).length;
  const activityMax = Math.max(1, ...activity.map((d) => d.answers));
  const peakDay = useMemo(
    () => activity.reduce((best, d) => (d.answers > best.answers ? d : best), activity[0]!),
    [activity],
  );
  const todayCount = activity[activity.length - 1]?.answers ?? 0;

  const activityChartSummary = useMemo(() => {
    if (activity.length === 0) return "No activity data";
    const startLabel = activity[0]!.date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    const endLabel = activity[activity.length - 1]!.date.toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
    });
    if (totalAnswers14 === 0) {
      return `Last 14 days (${startLabel} to ${endLabel}): 0 answers recorded.`;
    }
    const peakLabel = peakDay.date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    return `Last 14 days (${startLabel} to ${endLabel}): ${totalAnswers14} answer${totalAnswers14 === 1 ? "" : "s"} across ${activeDays14} active day${activeDays14 === 1 ? "" : "s"}, peak ${peakDay.answers} on ${peakLabel}, ${todayCount} today.`;
  }, [activity, totalAnswers14, activeDays14, peakDay, todayCount]);

  // Time per card comes from this learner's own recent pace, not a guess.
  const secondsPerAnswer = useMemo(() => {
    const recent = responses
      .slice(0, 120)
      .map((r) => r.elapsedMs / 1000)
      .filter((sec) => sec >= 2 && sec <= 300)
      .sort((a, b) => a - b);
    if (recent.length < 5) return 30;
    return Math.min(90, Math.max(10, recent[Math.floor(recent.length / 2)]!));
  }, [responses]);

  const startedObjectives = masteries.filter((m) => m.attempts > 0).length;
  const totalAttempts = masteries.reduce((s, m) => s + m.attempts, 0);
  const inProgressSim = useMemo(
    () =>
      sessions
        .filter((s) => s.examCode === exam.code && s.status === "in_progress")
        .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0] ?? null,
    [sessions, exam.code],
  );
  const completedSims = sessions
    .filter((s) => s.examCode === exam.code && s.status === "completed" && s.report)
    .sort((a, b) => Date.parse(b.completedAt ?? b.startedAt) - Date.parse(a.completedAt ?? a.startedAt));
  const lastSim = completedSims[0];

  const steps = useMemo<PlanStep[]>(() => {
    const list: PlanStep[] = [];
    if (inProgressSim) {
      const answered = Object.keys(inProgressSim.answers).length;
      const minsLeft = Math.max(0, Math.ceil(inProgressSim.remainingSeconds / 60));
      list.push({
        id: "resume-exam",
        Icon: TimerIcon,
        mode: "Exam",
        title: "Resume exam simulation",
        detail: `${answered} of ${inProgressSim.itemIds.length} answered, ${minsLeft} min remaining.`,
        cta: "Resume simulation",
        run: () => onNavigate("exam"),
      });
    }
    if (dueCount > 0) {
      const minutes = Math.max(1, Math.round(((remaining || dueCount) * secondsPerAnswer) / 60));
      list.push({
        id: "review",
        Icon: CardsIcon,
        mode: "Review",
        title: progress.complete ? "Goal complete" : `${remaining} review${remaining === 1 ? "" : "s"} to go`,
        detail: progress.complete ? `You reviewed ${progress.target} cards. ${dueCount} more due.` : `About ${minutes} min to reach your goal. ${dueCount} due.`,
        cta: progress.count ? "Continue review" : "Start review",
        run: () => onNavigate("review"),
      });
    }
    if (totalAttempts === 0) {
      const first = exam.objectives[0];
      list.push({
        id: "learn-first",
        Icon: BookOpenIcon,
        mode: "Learn",
        title: first ? `Start with ${first.id} ${first.title}` : "Start the first objective",
        detail: "Read the short lesson, recall it, then apply it to exam-style questions.",
        cta: "Open the lesson",
        run: () => onNavigate("learn"),
      });
      list.push({
        id: "practice-first",
        Icon: ClipboardCheckIcon,
        mode: "Practice",
        title: "Or go straight to questions",
        detail: `${questionCount} questions with a reason for every choice, performance-based ones first.`,
        cta: "Open practice",
        run: () => onNavigate("practice"),
      });
      return list;
    }
    if (fixFirst?.objective) {
      const d = fixFirst.domain;
      const objective = fixFirst.objective;
      list.push({
        id: "fix",
        Icon: TargetIcon,
        mode: "Practice",
        title: `Practice ${objective.id} ${objective.title}`,
        detail:
          d.averageScore === null
            ? `${d.title} is ${Math.round(d.weight * 100)}% of the exam and you haven't started it.`
            : `${d.title} is ${Math.round(d.weight * 100)}% of the exam and you're at ${Math.round(d.averageScore * 100)}%.`,
        cta: `Practice ${objective.id}`,
        run: () => onPracticeObjective(objective.id),
      });
    }
    if (startedObjectives < exam.objectives.length) {
      list.push({
        id: "learn",
        Icon: BookOpenIcon,
        mode: "Learn",
        title: "Start a new objective",
        detail: `${startedObjectives} of ${exam.objectives.length} objectives started.`,
        cta: "Open lessons",
        run: () => onNavigate("learn"),
      });
    }
    if (!inProgressSim) {
      if (!lastSim) {
        list.push({
          id: "exam",
          Icon: TimerIcon,
          mode: "Exam",
          title: "Sit a first simulation",
          detail: "A timed run tightens your estimated score more than anything else.",
          cta: "Set up a simulation",
          run: () => onNavigate("exam"),
        });
      } else {
        const when = new Date(lastSim.completedAt ?? lastSim.startedAt).toLocaleDateString(undefined, {
          month: "short",
          day: "numeric",
        });
        list.push({
          id: "exam",
          Icon: TimerIcon,
          mode: "Exam",
          title: "Sit another simulation",
          detail: `Your last one scored ${lastSim.report!.estimatedScaledScore} on ${when}. Pass is ${exam.blueprint.passingScore}.`,
          cta: "Set up a simulation",
          run: () => onNavigate("exam"),
        });
      }
    }
    if (list.length === 0) {
      list.push({
        id: "practice",
        Icon: ClipboardCheckIcon,
        mode: "Practice",
        title: "Keep answering questions",
        detail: `${solvedCount} of ${questionCount} solved.`,
        cta: "Open practice",
        run: () => onNavigate("practice"),
      });
    }
    return list;
  }, [
    inProgressSim,
    dueCount,
    secondsPerAnswer,
    progress,
    remaining,
    totalAttempts,
    exam,
    fixFirst,
    startedObjectives,
    lastSim,
    solvedCount,
    questionCount,
    onNavigate,
    onPracticeObjective,
  ]);

  const hero = steps[0]!;
  const later = steps.slice(1, 4);

  // Enter starts the top step, as long as focus isn't on a control, toolbar, or sidebar.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      if (shouldIgnoreGlobalEnter(e.target) || document.querySelector('[aria-modal="true"], [data-k-popover]')) return;
      e.preventDefault();
      hero.run();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hero]);

  const calibrated = readiness.calibrated && readiness.estimatedScore !== null;
  const hasRange = readiness.lowScore !== null && readiness.highScore !== null;
  const span = Math.max(1, readiness.scaleMax - readiness.scaleMin);
  const pos = (score: number) => `${Math.min(100, Math.max(0, ((score - readiness.scaleMin) / span) * 100))}%`;
  const gap = calibrated ? readiness.passingScore - readiness.estimatedScore! : null;
  const coverage = exam.objectives.length > 0 ? startedObjectives / exam.objectives.length : 0;

  const today = new Date();
  const cleared = progress.complete && dueCount === 0 && !inProgressSim;
  const showGoal = hero.id === "review" || cleared;
  const dateLine = today.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });

  return (
    <div className="stack-page today-screen">
      <header className="screen-head">
        <div>
          <h1 className="screen-title">Today</h1>
          <p className="screen-sub tabular">
            {dateLine}. {exam.code}, {solvedCount} of {questionCount} questions solved.
          </p>
        </div>
      </header>

      <div className="today-grid">
        <section className="sheet today-plan" aria-labelledby="today-next-title">
          <div className={showGoal ? "today-hero with-goal" : "today-hero"}>
            {showGoal && <><strong>Daily goal</strong><GoalRing progress={progress}/></>}
            <h2 className="today-hero-title" id="today-next-title">
              {cleared ? "Goal complete" : hero.title}
            </h2>
            <p className="today-hero-detail tabular">{cleared ? "All caught up. " + hero.title : hero.detail}</p>
            {/* tells-ok: fake-shortcut Enter starts this step via the keydown listener above */}
            <Button
              variant="primary"
              size="lg"
              kbd="↵"
              aria-keyshortcuts="Enter"
              className="today-hero-cta"
              onClick={hero.run}
            >
              {hero.cta}
            </Button>
          </div>

          {later.length > 0 && (
            <div className="today-later">
              <h3 className="today-later-title">After that</h3>
              <ol className="today-steps">
                {later.map((step) => (
                  <li key={step.id}>
                    <button type="button" className="today-step" onClick={step.run}>
                      <span className="today-step-icon">
                        <step.Icon size={16} />
                      </span>
                      <span className="today-step-body">
                        <span className="today-step-title">{step.title}</span>
                        <span className="today-step-detail tabular">{step.detail}</span>
                      </span>
                      <span className="today-step-mode">{step.mode}</span>
                      <span className="today-step-chevron">
                        <ChevronRightIcon size={15} />
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </section>
          <section className="sheet today-activity" aria-labelledby="today-activity-title">
            <h2 className="sheet-title" id="today-activity-title">Last two weeks</h2>
            <div className="today-bars" role="group" aria-label={activityChartSummary}>
              {activity.map((d, idx) => {
                const isToday = idx === activity.length - 1;
                const fullDate = d.date.toLocaleDateString(undefined, {
                  weekday: "short",
                  month: "short",
                  day: "numeric",
                });
                const tooltipText = `${fullDate}: ${d.answers} answer${d.answers === 1 ? "" : "s"}`;
                return (
                  <Tooltip key={d.key} content={tooltipText} placement="top">
                    <button
                      type="button"
                      className={`today-bar today-bar-btn ${isToday ? "is-today" : ""} ${d.answers === 0 ? "is-empty" : ""}`}
                      aria-label={isToday ? `Today, ${fullDate}` : fullDate}
                    >
                      <span className="today-bar-col" aria-hidden="true">
                        <span style={{ height: `${(d.answers / activityMax) * 100}%` }} />
                      </span>
                      <span className="today-bar-label" aria-hidden="true">
                        {d.date.toLocaleDateString(undefined, { weekday: "narrow" })}
                      </span>
                    </button>
                  </Tooltip>
                );
              })}
            </div>
            <div className="today-bars-meta tabular">
              <span>14 days ago</span>
              <span>Peak: {totalAnswers14 > 0 ? activityMax : 0}</span>
              <span>Today</span>
            </div>
            <p className="today-activity-foot tabular" role={responsesError ? "alert" : undefined}>
              {loadingResponses
                ? "Loading recent activity…"
                : responsesError
                  ? "Could not load recent activity from local storage."
                  : weekAnswers === 0
                    ? "No answers in the last 7 days."
                    : `${weekAnswers} answer${weekAnswers === 1 ? "" : "s"} in the last 7 days, ${Math.round((weekCorrect / weekAnswers) * 100)}% correct.`}
            </p>
          </section>
        <div className="today-side">
          <section className="today-ready" aria-labelledby="today-ready-title">
            <h2 className="today-ready-title" id="today-ready-title">
              Readiness <span className="tabular">{exam.code}</span>
            </h2>

            {calibrated ? (
              <>
                <p className="today-ready-score tabular">
                  <strong>{readiness.estimatedScore}</strong>
                  <span>
                    {hasRange
                      ? `est. ${readiness.lowScore}–${readiness.highScore} · pass ${readiness.passingScore}`
                      : `estimated · pass ${readiness.passingScore}`}
                  </span>
                </p>
                <div
                  className="today-ready-meter"
                  role="meter"
                  aria-label="Estimated exam score"
                  aria-valuemin={readiness.scaleMin}
                  aria-valuemax={readiness.scaleMax}
                  aria-valuenow={readiness.estimatedScore!}
                  aria-valuetext={
                    hasRange
                      ? `${readiness.estimatedScore}, range ${readiness.lowScore} to ${readiness.highScore}, pass mark ${readiness.passingScore}`
                      : `${readiness.estimatedScore}, pass mark ${readiness.passingScore}`
                  }
                >
                  <span className="today-ready-fill" style={{ width: pos(readiness.estimatedScore!) }} />
                  {hasRange && (
                    <span
                      className="today-ready-range"
                      style={{
                        left: pos(readiness.lowScore!),
                        width: `calc(${pos(readiness.highScore!)} - ${pos(readiness.lowScore!)})`,
                      }}
                    />
                  )}
                  <span className="today-ready-pass" style={{ left: pos(readiness.passingScore) }} />
                </div>
                <p className="today-ready-foot tabular">
                  {gap! > 0
                    ? `${gap} points short of the pass mark.`
                    : "At or above the pass mark. Confirm it with a simulation."}
                </p>
              </>
            ) : (
              <>
                <p className="today-ready-score tabular">
                  <strong>
                    <span aria-hidden="true">–</span>
                    <span className="sr-only">No score estimate yet</span>
                  </strong>
                  <span>of {readiness.scaleMax}, pass {readiness.passingScore}</span>
                </p>
                <div
                  className="today-ready-meter"
                  role="meter"
                  aria-label="Objectives started"
                  aria-valuemin={0}
                  aria-valuemax={exam.objectives.length}
                  aria-valuenow={startedObjectives}
                  aria-valuetext={`${startedObjectives} of ${exam.objectives.length} objectives started`}
                >
                  <span className="today-ready-fill" style={{ width: `${coverage * 100}%` }} />
                </div>
                <p className="today-ready-foot tabular">
                  {startedObjectives} of {exam.objectives.length} objectives started. An estimate appears once there
                  are enough answers.
                </p>
              </>
            )}

            <button type="button" className="today-ready-link" onClick={() => onNavigate("mastery")}>
              <span>See it by domain</span>
              <ChevronRightIcon size={14} />
            </button>
          </section>

          <StreakCalendar progress={progress} />
        </div>
      </div>

      <LearningPatternsStrip
        profile={learnerProfile}
        onPracticeObjective={onPracticeObjective}
        onOpenPractice={() => onNavigate("practice")}
      />
    </div>
  );
}
