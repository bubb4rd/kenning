import { useEffect, useMemo, useRef, useState } from "react";
import {
  buildExamSimulation,
  EXAM_ELIGIBLE,
  IS_PBQ,
  isResponseAnswered,
  primaryDomainForItem,
  provenanceLabel,
  scoreExamSession,
  TYPE_LABEL,
  type AnyResponse,
  type ExamSession,
  type Origin,
  type Pack,
} from "@kenning/core";
import type { Repository } from "@kenning/storage";
import {
  Button,
  ChevronLeftIcon,
  ExamReportView,
  FlagIcon,
  ItemView,
  PauseIcon,
  PlayIcon,
  Segmented,
  Select,
  StatusBadge,
  Switch,
  TimerIcon,
} from "@kenning/ui";
import { ORIGIN_SHORT } from "./pickerOptions.tsx";

type ReviewScreenFilter = "all" | "flagged" | "unanswered";

function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

export function ExamMode({
  pack,
  examCode,
  repo,
  sessions,
  onSessionsChanged,
}: {
  pack: Pack;
  examCode: string;
  repo: Repository;
  sessions: ExamSession[];
  onSessionsChanged: () => Promise<void>;
}) {
  const exam = pack.exams.find((e) => e.code === examCode) ?? pack.exams[0]!;
  const itemsById = useMemo(() => new Map(pack.items.map((i) => [i.id, i])), [pack]);
  const eligibleItems = useMemo(
    () => pack.items.filter((i) => EXAM_ELIGIBLE[i.type] && primaryDomainForItem(exam, i) !== null),
    [pack, exam],
  );
  const origins = useMemo(() => [...new Set(eligibleItems.map((i) => i.provenance.origin))], [eligibleItems]);

  const [activeSession, setActiveSession] = useState<ExamSession | null>(null);
  const [view, setView] = useState<"lobby" | "exam" | "review_screen" | "report">("lobby");
  const [paused, setPaused] = useState(false);
  const [reviewFilter, setReviewFilter] = useState<ReviewScreenFilter>("all");
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [confirmDiscardId, setConfirmDiscardId] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);

  const [questionPreset, setQuestionPreset] = useState<"full" | "20" | "10">("full");
  const [strict, setStrict] = useState(false);
  const [sourceFilter, setSourceFilter] = useState<"all" | Origin>("all");

  const sessionRef = useRef<ExamSession | null>(activeSession);
  sessionRef.current = activeSession;
  const submittingRef = useRef(false);
  /** Live handlers for the question keys; null whenever no question is on screen. */
  const keyActionsRef = useRef<{ next: () => void; prev: () => void; flag: () => void } | null>(null);
  keyActionsRef.current = null;
  const navRef = useRef<HTMLElement | null>(null);

  const persistSession = async (next: ExamSession) => {
    setActiveSession(next);
    sessionRef.current = next;
    await repo.saveExamSession(next);
  };

  // Flush any in-progress timer/time-per-item updates if the learner switches tabs mid-exam.
  useEffect(() => {
    return () => {
      const cur = sessionRef.current;
      if (cur && cur.status === "in_progress") {
        void repo.saveExamSession(cur);
      }
    };
  }, [repo]);

  const discardSession = async (sessionId: string) => {
    await repo.deleteExamSession(sessionId);
    if (sessionRef.current?.id === sessionId) {
      sessionRef.current = null;
      setActiveSession(null);
      setPaused(false);
      setConfirmSubmit(false);
      setView("lobby");
    }
    setConfirmDiscardId(null);
    await onSessionsChanged();
  };

  const finishExam = async (sessionToScore: ExamSession) => {
    if (submittingRef.current || sessionToScore.status === "completed") return;
    submittingRef.current = true;
    try {
      const now = new Date().toISOString();
      const report = scoreExamSession(pack, sessionToScore);
      const completed: ExamSession = {
        ...sessionToScore,
        status: "completed",
        completedAt: now,
        updatedAt: now,
        report,
      };
      await persistSession(completed);

      // Only record responses that were actually answered so early submission does not poison
      // FSRS review schedules or objective mastery with dozens of synthetic 0% failures.
      for (const itemResult of report.items) {
        if (!itemResult.answered) continue;
        const item = itemsById.get(itemResult.itemId);
        if (!item) continue;
        const resp = completed.answers[item.id] ?? ({} as AnyResponse);
        await repo.recordResponse({
          pack,
          examCode: completed.examCode,
          item,
          mode: "exam",
          examSessionId: completed.id,
          response: resp,
          grade: itemResult.grade,
          elapsedMs: itemResult.elapsedMs,
          createdAt: now,
        });
      }

      await onSessionsChanged();
      setConfirmSubmit(false);
      setConfirmDiscardId(null);
      setPaused(false);
      setView("report");
    } finally {
      submittingRef.current = false;
    }
  };

  useEffect(() => {
    if ((view !== "exam" && view !== "review_screen") || paused || !activeSession || activeSession.status !== "in_progress") {
      return;
    }
    let ticks = 0;
    const id = window.setInterval(() => {
      const cur = sessionRef.current;
      if (!cur || cur.status !== "in_progress") return;
      ticks++;
      const nextRemaining = Math.max(0, cur.remainingSeconds - 1);
      const currentItemId = cur.itemIds[cur.currentIndex];
      const nextTimePerItem = { ...cur.timePerItemMs };
      if (view === "exam" && currentItemId) {
        nextTimePerItem[currentItemId] = (nextTimePerItem[currentItemId] ?? 0) + 1000;
      }
      const next: ExamSession = {
        ...cur,
        remainingSeconds: nextRemaining,
        timePerItemMs: nextTimePerItem,
        updatedAt: new Date().toISOString(),
      };
      setActiveSession(next);
      sessionRef.current = next;

      if (nextRemaining === 0) {
        void finishExam(next);
      } else if (ticks % 10 === 0) {
        void repo.saveExamSession(next);
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [view, paused, activeSession?.id, activeSession?.status]);

  // N or Enter moves on, P goes back, M flags. Answer keys live in ItemView.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const actions = keyActionsRef.current;
      if (!actions || e.defaultPrevented || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      if (document.querySelector('[aria-modal="true"], [data-k-popover]')) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      const tag = target?.tagName ?? "";
      const isChoiceInput =
        target instanceof HTMLInputElement && (target.type === "radio" || target.type === "checkbox");
      if (!isChoiceInput && (target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(tag))) return;
      if (target?.getAttribute("role") === "combobox") return;
      const key = e.key.length === 1 ? e.key.toUpperCase() : e.key;
      if (key === "Enter" && /^(BUTTON|A|SUMMARY)$/.test(tag)) return;
      const action =
        key === "Enter" || key === "N" ? actions.next : key === "P" ? actions.prev : key === "M" ? actions.flag : null;
      if (!action) return;
      e.preventDefault();
      action();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Keep the current question's tile in view inside the navigator without moving the page.
  const navIndex = view === "exam" && !paused ? (activeSession?.currentIndex ?? -1) : -1;
  useEffect(() => {
    const nav = navRef.current;
    const tile = nav?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!nav || !tile) return;
    const offset = tile.getBoundingClientRect().top - nav.getBoundingClientRect().top;
    nav.scrollTop += offset - (nav.clientHeight - tile.offsetHeight) / 2;
  }, [navIndex]);

  const startNewExam = async (effectivePreset: "full" | "20" | "10") => {
    if (starting) return;
    setStarting(true);
    setStartError(null);
    try {
      const maxQuestions =
        effectivePreset === "full"
          ? exam.blueprint.maxQuestions
          : Math.min(Number(effectivePreset), exam.blueprint.maxQuestions);
      const session = buildExamSimulation(pack, exam.code, {
        maxQuestions,
        strict,
        sourceFilter: sourceFilter === "all" ? undefined : [sourceFilter],
      });
      await persistSession(session);
      await onSessionsChanged();
      setPaused(false);
      setConfirmSubmit(false);
      setConfirmDiscardId(null);
      setView("exam");
    } catch (err) {
      setStartError(err instanceof Error ? err.message : String(err));
    } finally {
      setStarting(false);
    }
  };

  const openSession = (session: ExamSession) => {
    setActiveSession(session);
    sessionRef.current = session;
    setPaused(false);
    setConfirmSubmit(false);
    setConfirmDiscardId(null);
    setView(session.status === "completed" ? "report" : "exam");
  };

  const inProgressSessions = sessions.filter((s) => s.status === "in_progress");

  if (view === "lobby" || !activeSession) {
    const availableCount = eligibleItems.filter(
      (i) => sourceFilter === "all" || i.provenance.origin === sourceFilter,
    ).length;
    const lengthOptions: Array<{ value: "full" | "20" | "10"; label: string }> = [
      { value: "full", label: "Full" },
      ...(availableCount >= 20 ? [{ value: "20" as const, label: "20" }] : []),
      ...(availableCount >= 10 ? [{ value: "10" as const, label: "10" }] : []),
    ];
    // A preset the current source can't fill shows (and starts) as full length.
    const preset = lengthOptions.some((o) => o.value === questionPreset) ? questionPreset : "full";
    const fullCount = Math.min(availableCount, exam.blueprint.maxQuestions);
    const presetCount = preset === "full" ? fullCount : Math.min(Number(preset), fullCount);
    const presetMinutes =
      preset === "full"
        ? exam.blueprint.minutes
        : Math.max(1, Math.round((presetCount / exam.blueprint.maxQuestions) * exam.blueprint.minutes));
    const pbqCount = eligibleItems.filter(
      (i) => IS_PBQ[i.type] && (sourceFilter === "all" || i.provenance.origin === sourceFilter),
    ).length;

    return (
      <div className="stack-page">
        <header className="screen-head">
          <div>
            <h1 className="screen-title">Exam simulation</h1>
            <p className="screen-sub tabular">
              {exam.blueprint.maxQuestions} questions in {exam.blueprint.minutes} minutes, pass at{" "}
              {exam.blueprint.passingScore} of {exam.blueprint.scale.max}. PBQs first, graded when you submit.
            </p>
          </div>
        </header>

        {inProgressSessions.length > 0 && (
          <section className="sheet exam-resume">
            <div>
              <strong>Exam in progress</strong>
              <p className="k-muted-text tabular">
                Started {formatDate(inProgressSessions[0]!.startedAt)}, {inProgressSessions[0]!.itemIds.length} questions,{" "}
                {formatClock(inProgressSessions[0]!.remainingSeconds)} left
              </p>
            </div>
            <div className="form-actions">
              {confirmDiscardId === inProgressSessions[0]!.id ? (
                <>
                  <Button variant="secondary" size="sm" onClick={() => setConfirmDiscardId(null)}>
                    Keep
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    onClick={() => void discardSession(inProgressSessions[0]!.id)}
                  >
                    Confirm discard
                  </Button>
                </>
              ) : (
                <Button
                  variant="quiet"
                  size="sm"
                  onClick={() => setConfirmDiscardId(inProgressSessions[0]!.id)}
                >
                  Discard
                </Button>
              )}
              <Button variant="primary" icon={<PlayIcon size={14} />} onClick={() => openSession(inProgressSessions[0]!)}>
                Resume exam
              </Button>
            </div>
          </section>
        )}

        <section className="sheet">
          <h2 className="sheet-title">New simulation</h2>

          <div className="exam-options">
            <div className="form-grid-2">
              <div className="field-label">
                <span>Length</span>
                <Segmented
                  size="sm"
                  label="Length"
                  value={preset}
                  onChange={setQuestionPreset}
                  options={lengthOptions}
                />
                <span className="field-meta tabular">
                  {presetCount} questions, {presetMinutes} min
                </span>
              </div>

              {/* One origin means "All" and that origin are the same draw, so there is nothing to switch. */}
              {origins.length > 1 && (
                <div className="field-label">
                  <span>Source</span>
                  {origins.length <= 3 ? (
                    <Segmented
                      size="sm"
                      label="Source"
                      value={sourceFilter}
                      onChange={setSourceFilter}
                      options={[
                        { value: "all" as "all" | Origin, label: "All" },
                        ...origins.map((o) => ({ value: o as "all" | Origin, label: ORIGIN_SHORT[o] })),
                      ]}
                    />
                  ) : (
                    <Select
                      size="sm"
                      aria-label="Source"
                      value={sourceFilter}
                      onChange={setSourceFilter}
                      options={[
                        { value: "all" as "all" | Origin, label: "All sources" },
                        ...origins.map((o) => ({
                          value: o as "all" | Origin,
                          label: provenanceLabel({ origin: o, method: "human" }).badge,
                        })),
                      ]}
                    />
                  )}
                </div>
              )}
            </div>
            <p className="k-muted-text tabular exam-bank-note">
              Drawn from {availableCount} eligible questions, {pbqCount} of them PBQs, weighted by the exam&apos;s domain
              blueprint.
            </p>

            <div className="switch-row" onClick={() => setStrict((v) => !v)}>
              <Switch checked={strict} onChange={setStrict} label="Strict mode" />
              <span>
                <strong>Strict mode</strong>: no pausing, as at a testing center
              </span>
            </div>
          </div>

          {startError && (
            <div className="pack-issues" role="alert" style={{ marginBottom: 12 }}>
              {startError}
            </div>
          )}

          <Button
            variant="primary"
            icon={<PlayIcon size={14} />}
            disabled={availableCount === 0 || starting}
            onClick={() => void startNewExam(preset)}
          >
            {starting ? "Starting…" : "Start exam simulation"}
          </Button>
        </section>

        <section className="sheet">
          <h2 className="sheet-title">Past simulations</h2>
          {sessions.length === 0 ? (
            <p className="k-muted-text">None yet. Each finished simulation shows its score by domain here.</p>
          ) : (
            <table className="k-table exam-history">
              <thead>
                <tr>
                  <th scope="col">Taken</th>
                  <th scope="col">Questions</th>
                  <th scope="col">
                    Estimated score <span className="k-muted-text">(pass {exam.blueprint.passingScore})</span>
                  </th>
                  <th scope="col">
                    <span className="sr-only">Action</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {sessions.map((s) => {
                  const min = exam.blueprint.scale.min;
                  const span = exam.blueprint.scale.max - min;
                  const pos = (v: number) => `${Math.max(0, Math.min(100, ((v - min) / span) * 100))}%`;
                  return (
                    <tr key={s.id}>
                      <td className="tabular">{formatDate(s.startedAt)}</td>
                      <td className="tabular">{s.itemIds.length}</td>
                      <td>
                        {s.report ? (
                          <div className="exam-score-cell">
                            <span
                              className="exam-score-track"
                              role="meter"
                              aria-label="Estimated score"
                              aria-valuemin={exam.blueprint.scale.min}
                              aria-valuemax={exam.blueprint.scale.max}
                              aria-valuenow={s.report.estimatedScaledScore}
                              aria-valuetext={`${s.report.estimatedScaledScore}, pass mark ${exam.blueprint.passingScore}`}
                            >
                              <span
                                className={`exam-score-fill ${s.report.passed ? "is-pass" : "is-below"}`}
                                style={{ width: pos(s.report.estimatedScaledScore) }}
                              />
                              <span className="exam-score-pass" style={{ left: pos(exam.blueprint.passingScore) }} />
                            </span>
                            <strong className="tabular">{s.report.estimatedScaledScore}</strong>
                            <span className={`exam-score-delta tabular ${s.report.passed ? "is-good" : "is-low"}`}>
                              {s.report.passed
                                ? "Pass"
                                : `${exam.blueprint.passingScore - s.report.estimatedScaledScore} short`}
                            </span>
                          </div>
                        ) : (
                          <StatusBadge status="learning" label={`In progress, ${formatClock(s.remainingSeconds)} left`} />
                        )}
                      </td>
                      <td className="exam-history-action">
                        <div className="form-actions" style={{ justifyContent: "flex-end" }}>
                          {s.status === "in_progress" &&
                            (confirmDiscardId === s.id ? (
                              <>
                                <Button variant="quiet" size="sm" onClick={() => setConfirmDiscardId(null)}>
                                  Cancel
                                </Button>
                                <Button variant="danger" size="sm" onClick={() => void discardSession(s.id)}>
                                  Discard
                                </Button>
                              </>
                            ) : (
                              <Button variant="quiet" size="sm" onClick={() => setConfirmDiscardId(s.id)}>
                                Discard
                              </Button>
                            ))}
                          <Button variant="secondary" size="sm" onClick={() => openSession(s)}>
                            {s.status === "completed" ? "View report" : "Resume"}
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </section>
      </div>
    );
  }

  if (view === "report" && activeSession.status === "completed") {
    return (
      <div className="stack-page">
        <header className="screen-head">
          <div>
            <h1 className="screen-title">Exam report</h1>
            <p className="screen-sub">
              {activeSession.examCode} · Completed {activeSession.completedAt ? formatDate(activeSession.completedAt) : ""}
            </p>
          </div>
        </header>
        <ExamReportView
          pack={pack}
          session={activeSession}
          onBack={() => {
            setActiveSession(null);
            setView("lobby");
          }}
          onStartNew={() => {
            setActiveSession(null);
            setView("lobby");
          }}
        />
      </div>
    );
  }

  const totalQuestions = activeSession.itemIds.length;
  const currentItemId = activeSession.itemIds[activeSession.currentIndex]!;
  const currentItem = itemsById.get(currentItemId);
  const flaggedSet = new Set(activeSession.flaggedIds);

  const answeredCount = activeSession.itemIds.filter((id) => {
    const it = itemsById.get(id);
    return it ? isResponseAnswered(it, activeSession.answers[id]) : false;
  }).length;

  const updateAnswer = (itemId: string, response: AnyResponse) => {
    const next: ExamSession = {
      ...activeSession,
      answers: { ...activeSession.answers, [itemId]: response },
      updatedAt: new Date().toISOString(),
    };
    void persistSession(next);
  };

  const toggleFlag = (itemId: string) => {
    const has = flaggedSet.has(itemId);
    const nextFlags = has
      ? activeSession.flaggedIds.filter((x) => x !== itemId)
      : [...activeSession.flaggedIds, itemId];
    const next: ExamSession = {
      ...activeSession,
      flaggedIds: nextFlags,
      updatedAt: new Date().toISOString(),
    };
    void persistSession(next);
  };

  const goToIndex = (index: number) => {
    const clamped = Math.max(0, Math.min(totalQuestions - 1, index));
    const next: ExamSession = {
      ...activeSession,
      currentIndex: clamped,
      updatedAt: new Date().toISOString(),
    };
    void persistSession(next);
    setView("exam");
  };

  // Last tenth of the clock, capped at ten minutes, so a short simulation doesn't open in the red.
  const lowTime = activeSession.remainingSeconds <= Math.min(600, Math.round(activeSession.durationSeconds / 10));

  const topBar = (
    <header className="exam-topbar">
      <div className="exam-topbar-left">
        <h1 className="sheet-title" style={{ margin: 0 }}>
          {activeSession.examCode}
          {activeSession.strict ? " · Strict mode" : " · Exam simulation"}
        </h1>
        <span className="k-muted-text tabular">
          {view === "review_screen"
            ? "Review before submit"
            : `Question ${activeSession.currentIndex + 1} of ${totalQuestions}`}{" "}
          · {answeredCount}/{totalQuestions} answered · {activeSession.flaggedIds.length} flagged
        </span>
      </div>
      <div className="exam-topbar-right">
        <span className={`exam-timer tabular ${lowTime ? "exam-timer-warn" : ""}`} aria-live="off">
          <TimerIcon size={14} />
          <span>{formatClock(activeSession.remainingSeconds)}</span>
        </span>
        {!activeSession.strict && (
          <Button
            variant="secondary"
            size="sm"
            icon={paused ? <PlayIcon size={13} /> : <PauseIcon size={13} />}
            onClick={() => {
              setPaused((p) => !p);
              void repo.saveExamSession(activeSession);
            }}
          >
            {paused ? "Resume" : "Pause"}
          </Button>
        )}
        <Button
          variant={view === "review_screen" ? "primary" : "secondary"}
          size="sm"
          disabled={paused}
          onClick={() => setView(view === "review_screen" ? "exam" : "review_screen")}
        >
          {view === "review_screen" ? "Back to question" : "Review screen"}
        </Button>
        {activeSession.strict ? (
          confirmDiscardId === activeSession.id ? (
            <>
              <Button variant="secondary" size="sm" onClick={() => setConfirmDiscardId(null)}>
                Stay
              </Button>
              <Button variant="danger" size="sm" onClick={() => void discardSession(activeSession.id)}>
                Abandon exam
              </Button>
            </>
          ) : (
            <Button variant="quiet" size="sm" onClick={() => setConfirmDiscardId(activeSession.id)}>
              Abandon
            </Button>
          )
        ) : (
          <Button
            variant="quiet"
            size="sm"
            onClick={() => {
              void repo.saveExamSession(activeSession);
              setView("lobby");
            }}
          >
            Save & exit
          </Button>
        )}
      </div>
    </header>
  );

  if (view === "review_screen") {
    const unansweredCount = totalQuestions - answeredCount;
    const rows = activeSession.itemIds
      .map((id, idx) => {
        const it = itemsById.get(id);
        const answered = it ? isResponseAnswered(it, activeSession.answers[id]) : false;
        const flagged = flaggedSet.has(id);
        return { id, idx, item: it, answered, flagged };
      })
      .filter((r) => {
        if (reviewFilter === "flagged") return r.flagged;
        if (reviewFilter === "unanswered") return !r.answered;
        return true;
      });

    return (
      <div className="stack-page">
        {topBar}
        <section className="sheet">
          <div className="k-section-head">
            <div>
              <h2 className="sheet-title" style={{ margin: 0 }}>
                Review before submit
              </h2>
              <p className="k-muted-text">
                Select any question to revisit before final scoring.
              </p>
            </div>
            <Segmented
              size="sm"
              label="Filter questions"
              value={reviewFilter}
              onChange={setReviewFilter}
              options={[
                { value: "all", label: `All (${totalQuestions})` },
                { value: "flagged", label: `Flagged (${activeSession.flaggedIds.length})` },
                { value: "unanswered", label: `Unanswered (${unansweredCount})` },
              ]}
            />
          </div>

          {unansweredCount > 0 && (
            <p className="exam-warning tabular" role="status">
              {unansweredCount} question{unansweredCount === 1 ? " is" : "s are"} unanswered and will score 0 if submitted
              now.
            </p>
          )}

          {rows.length === 0 ? (
            <p className="k-muted-text" style={{ margin: "18px 0" }}>
              {reviewFilter === "flagged"
                ? "No flagged questions."
                : reviewFilter === "unanswered"
                  ? "All questions answered."
                  : "No questions in this session."}
            </p>
          ) : (
            <div className="exam-review-grid">
              {rows.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  className={`exam-tile ${r.answered ? "exam-tile-answered" : ""} ${r.flagged ? "exam-tile-flagged" : ""}`}
                  onClick={() => goToIndex(r.idx)}
                >
                  <span className="exam-tile-num tabular">
                    Q{r.idx + 1}
                    {r.item && IS_PBQ[r.item.type] && <small>PBQ</small>}
                  </span>
                  <span className="exam-tile-state">
                    <span>{r.answered ? "Answered" : "Unanswered"}</span>
                    {r.flagged && <FlagIcon size={12} />}
                  </span>
                </button>
              ))}
            </div>
          )}

          <footer className="exam-submit-bar">
            <div className="form-actions">
              <Button variant="secondary" onClick={() => setView("exam")}>
                Continue exam
              </Button>
              {confirmDiscardId === activeSession.id ? (
                <>
                  <Button variant="quiet" size="sm" onClick={() => setConfirmDiscardId(null)}>
                    Keep exam
                  </Button>
                  <Button variant="danger" size="sm" onClick={() => void discardSession(activeSession.id)}>
                    Confirm discard
                  </Button>
                </>
              ) : (
                <Button variant="quiet" size="sm" onClick={() => setConfirmDiscardId(activeSession.id)}>
                  Discard exam
                </Button>
              )}
            </div>
            {!confirmSubmit ? (
              <Button variant="primary" onClick={() => setConfirmSubmit(true)}>
                End exam & score
              </Button>
            ) : (
              <div className="exam-confirm">
                <span className="k-muted-text">Submit for final scoring?</span>
                <Button variant="secondary" size="sm" onClick={() => setConfirmSubmit(false)}>
                  Cancel
                </Button>
                <Button variant="primary" size="sm" onClick={() => void finishExam(activeSession)}>
                  Confirm submit
                </Button>
              </div>
            )}
          </footer>
        </section>
      </div>
    );
  }

  const isLast = activeSession.currentIndex >= totalQuestions - 1;
  const goNext = () => (isLast ? setView("review_screen") : goToIndex(activeSession.currentIndex + 1));
  if (!paused) {
    keyActionsRef.current = {
      next: goNext,
      prev: () => {
        if (activeSession.currentIndex > 0) goToIndex(activeSession.currentIndex - 1);
      },
      flag: () => toggleFlag(currentItemId),
    };
  }

  return (
    <div className="stack-page">
      {topBar}

      {paused ? (
        <section className="sheet exam-paused">
          <h2 className="sheet-title" style={{ margin: 0 }}>
            Exam paused
          </h2>
          <p className="k-muted-text tabular">
            Timer stopped at {formatClock(activeSession.remainingSeconds)}. Question hidden.
          </p>
          <Button variant="primary" icon={<PlayIcon size={14} />} onClick={() => setPaused(false)}>
            Resume exam
          </Button>
        </section>
      ) : (
        <div className="exam-workspace">
          <aside className="exam-nav" aria-label="Question navigator" ref={navRef}>
            {activeSession.itemIds.map((id, idx) => {
              const it = itemsById.get(id);
              const answered = it ? isResponseAnswered(it, activeSession.answers[id]) : false;
              const flagged = flaggedSet.has(id);
              const current = idx === activeSession.currentIndex;
              return (
                <button
                  key={id}
                  type="button"
                  aria-current={current ? "true" : undefined}
                  className={`exam-nav-btn tabular ${answered ? "is-answered" : ""} ${flagged ? "is-flagged" : ""}`}
                  onClick={() => goToIndex(idx)}
                  title={`Q${idx + 1}${it ? ` · ${TYPE_LABEL[it.type]}` : ""}${flagged ? " (flagged)" : ""}`}
                >
                  <span>{idx + 1}</span>
                  {it && IS_PBQ[it.type] && <small>PBQ</small>}
                  {flagged && (
                    <span className="exam-flag-dot" aria-hidden="true">
                      <FlagIcon size={10} />
                    </span>
                  )}
                </button>
              );
            })}
          </aside>

          <div className="exam-question-pane">
            {currentItem ? (
              <ItemView
                key={currentItem.id}
                item={currentItem}
                mode="exam"
                hotkeys
                response={activeSession.answers[currentItem.id]}
                onResponseChange={(resp) => updateAnswer(currentItem.id, resp)}
              />
            ) : (
              <section className="sheet">
                <p className="k-muted-text">Item not found in pack.</p>
              </section>
            )}

            {/* tells-ok: fake-shortcut P, M, N and Enter are bound in the keydown listener above */}
            <footer className="exam-footer">
              <Button
                variant="secondary"
                icon={<ChevronLeftIcon size={14} />}
                kbd="P"
                disabled={activeSession.currentIndex === 0}
                onClick={() => goToIndex(activeSession.currentIndex - 1)}
              >
                Previous
              </Button>

              <Button
                variant="secondary"
                className={flaggedSet.has(currentItemId) ? "exam-flag-active" : undefined}
                icon={<FlagIcon size={14} />}
                kbd="M"
                aria-pressed={flaggedSet.has(currentItemId)}
                onClick={() => toggleFlag(currentItemId)}
              >
                {flaggedSet.has(currentItemId) ? "Flagged" : "Flag for review"}
              </Button>

              <Button variant="primary" kbd="↵" onClick={goNext}>
                {isLast ? "Review and submit" : "Next"}
              </Button>
            </footer>
          </div>
        </div>
      )}
    </div>
  );
}
