import React, { useEffect, useMemo, useState } from "react";
import {
  computeReadiness,
  summarizeDomainMastery,
  type Exam,
  type ExamSession,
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
  FlameIcon,
  TargetIcon,
  TimerIcon,
} from "@kenning/ui";
import { countItemsByObjective, findFixFirst, recentActivity, studyStreak } from "./studyPlan.ts";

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

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || /^(INPUT|TEXTAREA|SELECT|BUTTON|A|SUMMARY)$/.test(target.tagName);
}

export function TodayView({
  pack,
  exam,
  masteries,
  sessions,
  dueCount,
  solvedCount,
  questionCount,
  repo,
  onNavigate,
  onPracticeObjective,
}: {
  pack: Pack;
  exam: Exam;
  masteries: ObjectiveMastery[];
  sessions: ExamSession[];
  dueCount: number;
  solvedCount: number;
  questionCount: number;
  repo: Repository;
  onNavigate: (tab: Destination) => void;
  onPracticeObjective: (objectiveId: string) => void;
}) {
  const [responses, setResponses] = useState<StoredResponse[]>([]);

  useEffect(() => {
    let cancelled = false;
    void repo.listResponses(pack.id, { examCode: exam.code, limit: 4000 }).then((rows) => {
      if (!cancelled) setResponses(rows);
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
  const streak = useMemo(() => studyStreak(recentActivity(responses, 120)), [responses]);
  const week = activity.slice(-7);
  const weekAnswers = week.reduce((s, d) => s + d.answers, 0);
  const weekCorrect = week.reduce((s, d) => s + d.correct, 0);
  const activityMax = Math.max(1, ...activity.map((d) => d.answers));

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
      const minutes = Math.max(1, Math.round((dueCount * secondsPerAnswer) / 60));
      list.push({
        id: "review",
        Icon: CardsIcon,
        mode: "Review",
        title: `Clear ${dueCount} due card${dueCount === 1 ? "" : "s"}`,
        detail: `Questions you missed come back first, then the ones about to fade. About ${minutes} min.`,
        cta: "Start review",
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

  // Enter starts the top step, as long as focus isn't on a control of its own.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      if (isTypingTarget(e.target) || document.querySelector('[aria-modal="true"], [data-k-popover]')) return;
      e.preventDefault();
      hero.run();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hero]);

  const calibrated = readiness.calibrated && readiness.estimatedScore !== null;
  const span = Math.max(1, readiness.scaleMax - readiness.scaleMin);
  const pos = (score: number) => `${Math.min(100, Math.max(0, ((score - readiness.scaleMin) / span) * 100))}%`;
  const gap = calibrated ? readiness.passingScore - readiness.estimatedScore! : null;
  const coverage = exam.objectives.length > 0 ? startedObjectives / exam.objectives.length : 0;

  const today = new Date();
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
          <div className="today-hero">
            <h2 className="today-hero-title" id="today-next-title">
              {hero.title}
            </h2>
            <p className="today-hero-detail tabular">{hero.detail}</p>
            {/* tells-ok: fake-shortcut Enter starts this step via the keydown listener above */}
            <Button variant="primary" size="lg" kbd="↵" className="today-hero-cta" onClick={hero.run}>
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

        <div className="today-side">
          <section className="today-ready" aria-labelledby="today-ready-title">
            <h2 className="today-ready-title" id="today-ready-title">
              Readiness <span className="tabular">{exam.code}</span>
            </h2>

            {calibrated ? (
              <>
                <p className="today-ready-score tabular">
                  <strong>{readiness.estimatedScore}</strong>
                  <span>estimated, pass {readiness.passingScore}</span>
                </p>
                <div
                  className="today-ready-meter"
                  role="meter"
                  aria-label="Estimated exam score"
                  aria-valuemin={readiness.scaleMin}
                  aria-valuemax={readiness.scaleMax}
                  aria-valuenow={readiness.estimatedScore!}
                  aria-valuetext={`${readiness.estimatedScore}, pass mark ${readiness.passingScore}`}
                >
                  <span className="today-ready-fill" style={{ width: pos(readiness.estimatedScore!) }} />
                  {readiness.lowScore !== null && readiness.highScore !== null && (
                    <span
                      className="today-ready-range"
                      style={{
                        left: pos(readiness.lowScore),
                        width: `calc(${pos(readiness.highScore)} - ${pos(readiness.lowScore)})`,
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
                  <strong>–</strong>
                  <span>of {readiness.scaleMax}, pass {readiness.passingScore}</span>
                </p>
                <div
                  className="today-ready-meter"
                  role="meter"
                  aria-label="Objectives started"
                  aria-valuemin={0}
                  aria-valuemax={exam.objectives.length}
                  aria-valuenow={startedObjectives}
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

          <section className="sheet today-activity" aria-labelledby="today-activity-title">
            <div className="today-activity-head">
              <h2 className="sheet-title" id="today-activity-title">
                Last two weeks
              </h2>
              {streak > 1 && (
                <span className="today-streak tabular">
                  <FlameIcon size={13} />
                  <span>{streak} days running</span>
                </span>
              )}
            </div>
            <div
              className="today-bars"
              role="img"
              aria-label={`Answers per day: ${activity.map((d) => d.answers).join(", ")}`}
            >
              {activity.map((d, idx) => {
                const isToday = idx === activity.length - 1;
                return (
                  <span
                    key={d.key}
                    className={`today-bar ${isToday ? "is-today" : ""} ${d.answers === 0 ? "is-empty" : ""}`}
                    title={`${d.date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}: ${d.answers} answer${d.answers === 1 ? "" : "s"}`}
                  >
                    <span className="today-bar-col">
                      <span style={{ height: `${(d.answers / activityMax) * 100}%` }} />
                    </span>
                    <span className="today-bar-label">
                      {d.date.toLocaleDateString(undefined, { weekday: "narrow" })}
                    </span>
                  </span>
                );
              })}
            </div>
            <p className="today-activity-foot tabular">
              {weekAnswers === 0
                ? "No answers in the last 7 days."
                : `${weekAnswers} answer${weekAnswers === 1 ? "" : "s"} in the last 7 days, ${Math.round((weekCorrect / weekAnswers) * 100)}% correct.`}
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}
