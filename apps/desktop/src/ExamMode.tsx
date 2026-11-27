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
import { ExamReportView, ItemView } from "@kenning/ui";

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

  // Lobby options
  const [questionPreset, setQuestionPreset] = useState<"full" | "20" | "10">("full");
  const [strict, setStrict] = useState(false);
  const [sourceFilter, setSourceFilter] = useState<"all" | Origin>("all");

  // Keep latest session in a ref so timer & unmount/save logic never uses stale state.
  const sessionRef = useRef<ExamSession | null>(activeSession);
  sessionRef.current = activeSession;
  const submittingRef = useRef(false);

  const persistSession = async (next: ExamSession) => {
    setActiveSession(next);
    sessionRef.current = next;
    await repo.saveExamSession(next);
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

      // Record each graded item into storage so mastery reflects exam performance.
      for (const itemResult of report.items) {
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
      setPaused(false);
      setView("report");
    } finally {
      submittingRef.current = false;
    }
  };

  // Countdown timer & per-item time tracking while an exam is active and unpaused.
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

  const startNewExam = async () => {
    const maxQuestions =
      questionPreset === "full"
        ? exam.blueprint.maxQuestions
        : Math.min(Number(questionPreset), exam.blueprint.maxQuestions);
    const session = buildExamSimulation(pack, exam.code, {
      maxQuestions,
      strict,
      sourceFilter: sourceFilter === "all" ? undefined : [sourceFilter],
    });
    await persistSession(session);
    await onSessionsChanged();
    setPaused(false);
    setConfirmSubmit(false);
    setView("exam");
  };

  const openSession = (session: ExamSession) => {
    setActiveSession(session);
    sessionRef.current = session;
    setPaused(false);
    setConfirmSubmit(false);
    setView(session.status === "completed" ? "report" : "exam");
  };

  const inProgressSessions = sessions.filter((s) => s.status === "in_progress");

  // ── Lobby ──────────────────────────────────────────────────────────────────
  if (view === "lobby" || !activeSession) {
    const availableCount = eligibleItems.filter(
      (i) => sourceFilter === "all" || i.provenance.origin === sourceFilter,
    ).length;
    const pbqCount = eligibleItems.filter(
      (i) => IS_PBQ[i.type] && (sourceFilter === "all" || i.provenance.origin === sourceFilter),
    ).length;

    return (
      <div className="exam-lobby">
        <header className="exam-lobby-head">
          <h2>Exam Simulation · {exam.title}</h2>
          <p className="k-muted-text">
            Mirrors the {exam.code} blueprint: PBQs presented first, no true/false items, no feedback until submit, and a full
            score breakdown by domain and objective.
          </p>
        </header>

        {inProgressSessions.length > 0 && (
          <section className="exam-card exam-resume">
            <div>
              <strong>Exam in progress</strong>
              <p className="k-muted-text">
                Started {formatDate(inProgressSessions[0]!.startedAt)} · {inProgressSessions[0]!.itemIds.length} questions ·{" "}
                {formatClock(inProgressSessions[0]!.remainingSeconds)} remaining
              </p>
            </div>
            <button type="button" className="k-primary k-inline-btn" onClick={() => openSession(inProgressSessions[0]!)}>
              Resume exam
            </button>
          </section>
        )}

        <section className="exam-card">
          <h3>Start a new simulation</h3>
          <dl className="exam-blueprint-meta">
            <div>
              <dt>Exam-eligible bank</dt>
              <dd>
                {availableCount} items ({pbqCount} PBQs)
              </dd>
            </div>
            <div>
              <dt>Blueprint format</dt>
              <dd>
                Up to {exam.blueprint.maxQuestions} Qs · {exam.blueprint.minutes} min
              </dd>
            </div>
            <div>
              <dt>Passing score</dt>
              <dd>
                {exam.blueprint.passingScore} / {exam.blueprint.scale.max} (est.)
              </dd>
            </div>
          </dl>

          <div className="exam-options">
            <label>
              Length
              <select value={questionPreset} onChange={(e) => setQuestionPreset(e.target.value as "full" | "20" | "10")}>
                <option value="full">
                  Full available ({Math.min(availableCount, exam.blueprint.maxQuestions)} questions · {exam.blueprint.minutes}{" "}
                  min)
                </option>
                {availableCount >= 20 && <option value="20">20-question mini sim</option>}
                {availableCount >= 10 && <option value="10">10-question quick sim</option>}
              </select>
            </label>

            <label>
              Source
              <select value={sourceFilter} onChange={(e) => setSourceFilter(e.target.value as "all" | Origin)}>
                <option value="all">All sources</option>
                {origins.map((o) => (
                  <option key={o} value={o}>
                    {provenanceLabel({ origin: o, method: "human" }).badge}
                  </option>
                ))}
              </select>
            </label>

            <label className="exam-checkbox">
              <input type="checkbox" checked={strict} onChange={(e) => setStrict(e.target.checked)} />
              <span>
                <strong>Strict mode</strong> — disables pausing to match testing-center conditions
              </span>
            </label>
          </div>

          <button type="button" className="k-primary" disabled={availableCount === 0} onClick={() => void startNewExam()}>
            Start exam simulation
          </button>
        </section>

        <section className="exam-card">
          <h3>Past simulations</h3>
          {sessions.length === 0 ? (
            <p className="k-muted-text">No simulations yet. Complete one to see domain scores and history.</p>
          ) : (
            <table className="k-table">
              <thead>
                <tr>
                  <th scope="col">Started</th>
                  <th scope="col">Status</th>
                  <th scope="col">Questions</th>
                  <th scope="col">Est. score</th>
                  <th scope="col">Action</th>
                </tr>
              </thead>
              <tbody>
                {sessions.map((s) => (
                  <tr key={s.id}>
                    <td>{formatDate(s.startedAt)}</td>
                    <td>
                      {s.status === "completed" ? (
                        <span className={`k-status-pill ${s.report?.passed ? "k-pass" : "k-fail"}`}>
                          {s.report?.passed ? "Pass (est.)" : "Below pass"}
                        </span>
                      ) : (
                        <span>In progress ({formatClock(s.remainingSeconds)})</span>
                      )}
                    </td>
                    <td>{s.itemIds.length}</td>
                    <td>
                      {s.report ? (
                        <strong>
                          {s.report.estimatedScaledScore} / {s.report.scaleMax}
                        </strong>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td>
                      <button type="button" onClick={() => openSession(s)}>
                        {s.status === "completed" ? "View report" : "Resume"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
    );
  }

  // ── Completed Score Report ──────────────────────────────────────────────────
  if (view === "report" && activeSession.status === "completed") {
    return (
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

  const lowTime = activeSession.remainingSeconds <= 600;

  // ── Active Exam Header ─────────────────────────────────────────────────────
  const topBar = (
    <header className="exam-topbar">
      <div className="exam-topbar-left">
        <strong>
          {activeSession.examCode}
          {activeSession.strict ? " · Strict Mode" : " · Exam Simulation"}
        </strong>
        <span className="k-muted-text">
          {view === "review_screen"
            ? "Review before submit"
            : `Question ${activeSession.currentIndex + 1} of ${totalQuestions}`}{" "}
          · {answeredCount}/{totalQuestions} answered · {activeSession.flaggedIds.length} flagged
        </span>
      </div>
      <div className="exam-topbar-right">
        <span className={`exam-timer ${lowTime ? "exam-timer-warn" : ""}`} aria-live="off">
          ⏱ {formatClock(activeSession.remainingSeconds)}
        </span>
        {!activeSession.strict && (
          <button
            type="button"
            onClick={() => {
              setPaused((p) => !p);
              void repo.saveExamSession(activeSession);
            }}
          >
            {paused ? "Resume" : "Pause"}
          </button>
        )}
        <button
          type="button"
          className={view === "review_screen" ? "k-pill-active" : undefined}
          onClick={() => setView(view === "review_screen" ? "exam" : "review_screen")}
        >
          {view === "review_screen" ? "Back to question" : "Review screen"}
        </button>
        <button
          type="button"
          onClick={() => {
            void repo.saveExamSession(activeSession);
            setView("lobby");
          }}
        >
          Save & exit
        </button>
      </div>
    </header>
  );

  // ── Pre-Submit Review Screen ───────────────────────────────────────────────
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
      <div className="exam-runner">
        {topBar}
        <section className="exam-review-screen">
          <div className="k-section-head">
            <div>
              <h2>Exam Review Screen</h2>
              <p className="k-muted-text">
                Click any question to revisit it before submitting. Once submitted, your score report will be generated.
              </p>
            </div>
            <div className="k-pill-group">
              {(
                [
                  ["all", `All (${totalQuestions})`],
                  ["flagged", `Flagged (${activeSession.flaggedIds.length})`],
                  ["unanswered", `Unanswered (${unansweredCount})`],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  className={reviewFilter === k ? "k-pill k-pill-active" : "k-pill"}
                  onClick={() => setReviewFilter(k)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {unansweredCount > 0 && (
            <p className="exam-warning" role="status">
              {unansweredCount} question{unansweredCount === 1 ? " is" : "s are"} unanswered and will score 0 if submitted
              now.
            </p>
          )}

          <div className="exam-review-grid">
            {rows.map((r) => (
              <button
                key={r.id}
                type="button"
                className={`exam-tile ${r.answered ? "exam-tile-answered" : "exam-tile-blank"} ${r.flagged ? "exam-tile-flagged" : ""}`}
                onClick={() => goToIndex(r.idx)}
              >
                <span className="exam-tile-num">
                  Q{r.idx + 1}
                  {r.item && IS_PBQ[r.item.type] && <small>PBQ</small>}
                </span>
                <span className="exam-tile-state">
                  {r.answered ? "Answered" : "Unanswered"}
                  {r.flagged ? " · ⚑" : ""}
                </span>
              </button>
            ))}
          </div>

          <footer className="exam-submit-bar">
            <button type="button" onClick={() => setView("exam")}>
              Continue exam
            </button>
            {!confirmSubmit ? (
              <button type="button" className="k-primary k-inline-btn" onClick={() => setConfirmSubmit(true)}>
                End exam & score
              </button>
            ) : (
              <div className="exam-confirm">
                <span>Submit exam for final scoring?</span>
                <button type="button" onClick={() => setConfirmSubmit(false)}>
                  Cancel
                </button>
                <button type="button" className="k-primary k-inline-btn" onClick={() => void finishExam(activeSession)}>
                  Confirm submit
                </button>
              </div>
            )}
          </footer>
        </section>
      </div>
    );
  }

  // ── Active Question View ───────────────────────────────────────────────────
  return (
    <div className="exam-runner">
      {topBar}

      {paused ? (
        <section className="exam-paused">
          <h2>Exam Paused</h2>
          <p className="k-muted-text">Timer stopped at {formatClock(activeSession.remainingSeconds)}. Question hidden.</p>
          <button type="button" className="k-primary" onClick={() => setPaused(false)}>
            Resume exam
          </button>
        </section>
      ) : (
        <div className="exam-workspace">
          <aside className="exam-nav" aria-label="Question navigator">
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
                  className={`exam-nav-btn ${answered ? "is-answered" : ""} ${flagged ? "is-flagged" : ""}`}
                  onClick={() => goToIndex(idx)}
                  title={`Q${idx + 1}${it ? ` · ${TYPE_LABEL[it.type]}` : ""}${flagged ? " (flagged)" : ""}`}
                >
                  <span>{idx + 1}</span>
                  {it && IS_PBQ[it.type] && <small>P</small>}
                  {flagged && <span className="exam-flag-dot">⚑</span>}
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
                response={activeSession.answers[currentItem.id]}
                onResponseChange={(resp) => updateAnswer(currentItem.id, resp)}
              />
            ) : (
              <p>Item not found in pack.</p>
            )}

            <footer className="exam-footer">
              <button
                type="button"
                disabled={activeSession.currentIndex === 0}
                onClick={() => goToIndex(activeSession.currentIndex - 1)}
              >
                ← Previous
              </button>

              <button
                type="button"
                className={flaggedSet.has(currentItemId) ? "exam-flag-active" : undefined}
                onClick={() => toggleFlag(currentItemId)}
              >
                {flaggedSet.has(currentItemId) ? "⚑ Flagged for review" : "⚐ Flag for review"}
              </button>

              {activeSession.currentIndex < totalQuestions - 1 ? (
                <button
                  type="button"
                  className="k-primary k-inline-btn"
                  onClick={() => goToIndex(activeSession.currentIndex + 1)}
                >
                  Next →
                </button>
              ) : (
                <button type="button" className="k-primary k-inline-btn" onClick={() => setView("review_screen")}>
                  Review & submit →
                </button>
              )}
            </footer>
          </div>
        </div>
      )}
    </div>
  );
}
