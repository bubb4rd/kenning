import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  buildExamSimulation,
  EXAM_ELIGIBLE,
  IS_PBQ,
  isResponseAnswered,
  primaryDomainForItem,
  provenanceLabel,
  scoreExamSession,
  summarizeExamExposure,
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
  useToast,
} from "@kenning/ui";
import type { AIConfig } from "@kenning/ai";
import { ORIGIN_SHORT } from "./pickerOptions.tsx";
import { ReportItemBar } from "./ReportItemBar.tsx";
import { TutorActionBar, TutorExamBar } from "./tutor/TutorActionBar.tsx";

type ReviewScreenFilter = "all" | "flagged" | "unanswered";
type TimeScale = "1" | "1.5" | "2";

const TIMER_MILESTONES: Array<{ seconds: number; message: string; assertive: boolean }> = [
  { seconds: 600, message: "10 minutes remaining.", assertive: false },
  { seconds: 300, message: "5 minutes remaining.", assertive: false },
  { seconds: 60, message: "1 minute remaining.", assertive: true },
  { seconds: 30, message: "30 seconds remaining.", assertive: true },
  { seconds: 0, message: "Time expired. Submitting exam.", assertive: true },
];

const PBQ_WIDGET_SELECTOR = ".k-fw, .k-term, .k-terminal, .k-matching, .k-ordering, .k-topo, .k-hotspot, .k-config, .k-log";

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

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((el) => el.offsetParent !== null);
}

function ExamAlertDialog({
  open,
  title,
  description,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  description: React.ReactNode;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const titleId = useId();
  const descId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => {
      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusables = getFocusableElements(dialog);
      (focusables[0] ?? dialog).focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [open]);

  if (!open) return null;

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key === "Tab" && dialogRef.current) {
      const focusables = getFocusableElements(dialogRef.current);
      if (focusables.length === 0) {
        e.preventDefault();
        return;
      }
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  return (
    <div
      className="k-modal-scrim"
      data-k-popover=""
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="k-modal-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <h2 id={titleId} className="k-modal-title">
          {title}
        </h2>
        <div id={descId} className="k-modal-body">
          {description}
        </div>
        <div className="k-modal-actions">{children}</div>
      </div>
    </div>
  );
}

export function ExamMode({
  pack,
  examCode,
  repo,
  sessions,
  onSessionsChanged,
  singleKeyShortcuts = true,
  onActiveExamChange,
  aiConfig,
}: {
  pack: Pack;
  examCode: string;
  repo: Repository;
  sessions: ExamSession[];
  onSessionsChanged: () => Promise<void>;
  singleKeyShortcuts?: boolean;
  onActiveExamChange?: (active: boolean) => void;
  aiConfig?: AIConfig;
}) {
  const exam = pack.exams.find((e) => e.code === examCode) ?? pack.exams[0]!;
  const { pushError } = useToast();
  const itemsById = useMemo(() => new Map(pack.items.map((i) => [i.id, i])), [pack]);
  const eligibleItems = useMemo(
    () => pack.items.filter((i) => EXAM_ELIGIBLE[i.type] && primaryDomainForItem(exam, i) !== null),
    [pack, exam],
  );
  const origins = useMemo(() => [...new Set(eligibleItems.map((i) => i.provenance.origin))], [eligibleItems]);

  const strictId = useId();
  const strictLabelId = useId();
  const strictDescId = useId();
  const pastSimHeadingId = useId();

  const [activeSession, setActiveSession] = useState<ExamSession | null>(null);
  const [view, setView] = useState<"lobby" | "exam" | "review_screen" | "report">("lobby");
  const [paused, setPaused] = useState(false);
  const [reviewFilter, setReviewFilter] = useState<ReviewScreenFilter>("all");
  const [confirmDiscardId, setConfirmDiscardId] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [modal, setModal] = useState<null | "submit" | "exit">(null);
  const [navFocusIdx, setNavFocusIdx] = useState(0);

  const [timerAnnouncement, setTimerAnnouncement] = useState("");
  const [timerUrgent, setTimerUrgent] = useState(false);

  const [questionPreset, setQuestionPreset] = useState<"full" | "20" | "10">("full");
  const [timeScale, setTimeScale] = useState<TimeScale>("1");
  const [strict, setStrict] = useState(false);
  const [sourceFilter, setSourceFilter] = useState<"all" | Origin>("all");

  const sessionRef = useRef<ExamSession | null>(activeSession);
  sessionRef.current = activeSession;
  const submittingRef = useRef(false);
  const announcedMilestonesRef = useRef<Set<number>>(new Set());
  const singleKeyRef = useRef(singleKeyShortcuts);
  singleKeyRef.current = singleKeyShortcuts;
  const onActiveExamChangeRef = useRef(onActiveExamChange);
  onActiveExamChangeRef.current = onActiveExamChange;

  /** Live handlers for the question keys; null whenever no question is on screen. */
  const keyActionsRef = useRef<{ next: () => void; prev: () => void; flag: () => void } | null>(null);
  keyActionsRef.current = null;

  const navRef = useRef<HTMLElement | null>(null);
  const navBtnRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const questionHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const reviewHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const pausedHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const newSimHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const pastSimHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const lobbyFocusTargetRef = useRef<"new" | "past" | null>(null);
  const modalTriggerRef = useRef<HTMLElement | null>(null);

  const isExamActive = Boolean(
    activeSession && activeSession.status === "in_progress" && (view === "exam" || view === "review_screen"),
  );

  useEffect(() => {
    onActiveExamChange?.(isExamActive);
  }, [isExamActive, onActiveExamChange]);

  useEffect(() => {
    return () => {
      onActiveExamChangeRef.current?.(false);
      const latest = sessionRef.current;
      if (latest && latest.status === "in_progress") {
        // Leaving a strict exam abandons it rather than creating a paused resumable session.
        if (latest.strict) {
          void repo.deleteExamSession(latest.id).catch(() => {});
        } else {
          void repo.saveExamSession(latest).catch(() => {});
        }
      }
    };
  }, [repo]);

  // Guard accidental window close / reload during an active exam simulation.
  useEffect(() => {
    if (!isExamActive) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      const latest = sessionRef.current;
      if (latest && latest.status === "in_progress" && !latest.strict) {
        void repo.saveExamSession(latest).catch(() => {});
      }
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [isExamActive, repo]);

  const openModal = useCallback((kind: "submit" | "exit") => {
    modalTriggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setModal(kind);
  }, []);

  const closeModal = useCallback((restoreFocus = true) => {
    if (submittingRef.current) return;
    setModal(null);
    if (restoreFocus) {
      const trigger = modalTriggerRef.current;
      modalTriggerRef.current = null;
      requestAnimationFrame(() => trigger?.focus());
    } else {
      modalTriggerRef.current = null;
    }
  }, []);

  const persistSession = async (next: ExamSession) => {
    setActiveSession(next);
    sessionRef.current = next;
    try {
      await repo.saveExamSession(next);
    } catch (err) {
      pushError(err, { id: "exam-save-error", action: "Saving exam progress" });
    }
  };

  const discardSession = async (sessionId: string) => {
    try {
      await repo.deleteExamSession(sessionId);
      if (sessionRef.current?.id === sessionId) {
        sessionRef.current = null;
        setActiveSession(null);
        setPaused(false);
        setModal(null);
        setView("lobby");
      }
      setConfirmDiscardId(null);
      await onSessionsChanged();
    } catch (err) {
      pushError(err, { id: "exam-discard-error", action: "Discarding exam session" });
    }
  };

  const finishExam = async (sessionToScore: ExamSession) => {
    if (submittingRef.current || sessionToScore.status === "completed") return;
    submittingRef.current = true;
    setSubmitting(true);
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
      setActiveSession(completed);
      sessionRef.current = completed;
      await repo.saveExamSession(completed);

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
      setConfirmDiscardId(null);
      setModal(null);
      setPaused(false);
      setView("report");
    } catch (err) {
      pushError(err, { id: "exam-submit-error", action: "Scoring and saving exam" });
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const confirmSaveAndExit = async () => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    try {
      const latest = sessionRef.current;
      if (latest && latest.status === "in_progress") {
        await repo.saveExamSession(latest);
      }
      await onSessionsChanged();
      modalTriggerRef.current = null;
      setModal(null);
      setPaused(false);
      setView("lobby");
    } catch (err) {
      pushError(err, { id: "exam-exit-error", action: "Saving exam progress" });
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  // Reset countdown milestone tracker when a new or resumed session loads.
  useEffect(() => {
    announcedMilestonesRef.current = new Set();
    setTimerAnnouncement("");
    setTimerUrgent(false);
  }, [activeSession?.id]);

  useEffect(() => {
    if ((view !== "exam" && view !== "review_screen") || paused || !activeSession || activeSession.status !== "in_progress") {
      return;
    }
    let ticks = 0;
    const id = window.setInterval(() => {
      const cur = sessionRef.current;
      if (!cur || cur.status !== "in_progress") return;
      ticks++;
      const prevRemaining = cur.remainingSeconds;
      const nextRemaining = Math.max(0, prevRemaining - 1);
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

      for (const m of TIMER_MILESTONES) {
        if (prevRemaining > m.seconds && nextRemaining <= m.seconds && !announcedMilestonesRef.current.has(m.seconds)) {
          announcedMilestonesRef.current.add(m.seconds);
          setTimerUrgent(m.assertive);
          setTimerAnnouncement(m.message);
          break;
        }
      }

      if (nextRemaining === 0) {
        void finishExam(next);
      } else if (ticks % 10 === 0) {
        void repo.saveExamSession(next).catch(() => {});
      }
    }, 1000);
    return () => {
      window.clearInterval(id);
      const latest = sessionRef.current;
      if (latest && latest.status === "in_progress") {
        void repo.saveExamSession(latest).catch(() => {});
      }
    };
  }, [view, paused, activeSession?.id, activeSession?.status, repo]);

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

      // Never hijack keys while focus is inside a PBQ interactive widget or outside the exam workspace.
      if (target?.closest(PBQ_WIDGET_SELECTOR)) return;
      if (target && target !== document.body && target.id !== "main" && !target.closest(".exam-workspace")) return;

      const key = e.key.length === 1 ? e.key.toUpperCase() : e.key;
      if (/^(BUTTON|A|SUMMARY)$/.test(tag)) return;
      if (!singleKeyRef.current && (key === "N" || key === "P" || key === "M")) return;

      const action =
        key === "Enter" || key === "N" ? actions.next : key === "P" ? actions.prev : key === "M" ? actions.flag : null;
      if (!action) return;
      e.preventDefault();
      action();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Keep roving tabIndex synced and active tile visible in the navigator without moving the page.
  const navIndex = view === "exam" && !paused ? (activeSession?.currentIndex ?? -1) : -1;
  useEffect(() => {
    if (navIndex >= 0) {
      setNavFocusIdx(navIndex);
    }
    const nav = navRef.current;
    const tile = nav?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!nav || !tile) return;
    const offset = tile.getBoundingClientRect().top - nav.getBoundingClientRect().top;
    nav.scrollTop += offset - (nav.clientHeight - tile.offsetHeight) / 2;
  }, [navIndex]);

  // Move focus to the active question heading when question changes, or to review/paused heading on view change.
  useEffect(() => {
    if (view === "exam" && !paused && activeSession) {
      const raf = requestAnimationFrame(() => {
        questionHeadingRef.current?.focus({ preventScroll: true });
      });
      return () => cancelAnimationFrame(raf);
    }
    if (view === "exam" && paused) {
      const raf = requestAnimationFrame(() => {
        pausedHeadingRef.current?.focus();
      });
      return () => cancelAnimationFrame(raf);
    }
    if (view === "review_screen") {
      const raf = requestAnimationFrame(() => {
        reviewHeadingRef.current?.focus();
      });
      return () => cancelAnimationFrame(raf);
    }
  }, [view, paused, activeSession?.id, activeSession?.currentIndex]);

  // Restore focus to "New simulation" or "Past simulations" heading when returning from ExamReportView.
  useEffect(() => {
    if (view !== "lobby" || !lobbyFocusTargetRef.current) return;
    const target = lobbyFocusTargetRef.current;
    lobbyFocusTargetRef.current = null;
    const raf = requestAnimationFrame(() => {
      const el = target === "new" ? newSimHeadingRef.current : pastSimHeadingRef.current;
      el?.focus();
      el?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(raf);
  }, [view]);

  const examSessions = useMemo(
    () => sessions.filter((s) => s.examCode === exam.code),
    [sessions, exam.code],
  );
  const priorExposure = useMemo(() => summarizeExamExposure(examSessions), [examSessions]);

  const filteredEligible = useMemo(
    () => eligibleItems.filter((i) => sourceFilter === "all" || i.provenance.origin === sourceFilter),
    [eligibleItems, sourceFilter],
  );
  const availableCount = filteredEligible.length;
  const unseenCount = useMemo(
    () => filteredEligible.filter((i) => !priorExposure[i.id]).length,
    [filteredEligible, priorExposure],
  );

  const startNewExam = async (effectivePreset: "full" | "20" | "10") => {
    if (starting) return;
    setStarting(true);
    setStartError(null);
    try {
      const maxQuestions =
        effectivePreset === "full"
          ? exam.blueprint.maxQuestions
          : Math.min(Number(effectivePreset), exam.blueprint.maxQuestions);
      const scale = strict ? 1 : Number(timeScale);
      const actualCount = Math.min(availableCount, maxQuestions);
      const baseSeconds =
        actualCount < exam.blueprint.maxQuestions
          ? Math.max(60, Math.round((actualCount / exam.blueprint.maxQuestions) * exam.blueprint.minutes * 60))
          : exam.blueprint.minutes * 60;
      const durationSeconds = scale === 1 ? undefined : Math.round(baseSeconds * scale);

      const session = buildExamSimulation(pack, exam.code, {
        maxQuestions,
        durationSeconds,
        strict,
        sourceFilter: sourceFilter === "all" ? undefined : [sourceFilter],
        priorExposure,
      });
      await persistSession(session);
      await onSessionsChanged();
      setPaused(false);
      setConfirmDiscardId(null);
      setModal(null);
      setView("exam");
    } catch (err) {
      setStartError(err instanceof Error ? err.message : String(err));
    } finally {
      setStarting(false);
    }
  };

  const openSession = (session: ExamSession) => {
    let nextSession = session;
    if (session.status === "in_progress" && session.strict) {
      // Strict clocks continue elapsing on wall-clock time even across reloads.
      const elapsedSec = Math.max(0, Math.floor((Date.now() - Date.parse(session.updatedAt)) / 1000));
      const adjustedRemaining = Math.max(0, session.remainingSeconds - (Number.isFinite(elapsedSec) ? elapsedSec : 0));
      nextSession = { ...session, remainingSeconds: adjustedRemaining, updatedAt: new Date().toISOString() };
      if (adjustedRemaining === 0) {
        setActiveSession(nextSession);
        sessionRef.current = nextSession;
        void finishExam(nextSession);
        return;
      }
    }
    setActiveSession(nextSession);
    sessionRef.current = nextSession;
    setPaused(false);
    setConfirmDiscardId(null);
    setModal(null);
    setView(nextSession.status === "completed" ? "report" : "exam");
  };

  const inProgressSessions = examSessions.filter((s) => s.status === "in_progress");

  const timerLiveRegion = (
    <div className="sr-only" aria-live={timerUrgent ? "assertive" : "polite"} aria-atomic="true">
      {timerAnnouncement}
    </div>
  );

  if (view === "lobby" || !activeSession) {
    const lengthOptions: Array<{ value: "full" | "20" | "10"; label: string }> = [
      { value: "full", label: "Full" },
      ...(availableCount >= 20 ? [{ value: "20" as const, label: "20" }] : []),
      ...(availableCount >= 10 ? [{ value: "10" as const, label: "10" }] : []),
    ];
    // A preset the current source can't fill shows (and starts) as full length.
    const preset = lengthOptions.some((o) => o.value === questionPreset) ? questionPreset : "full";
    const fullCount = Math.min(availableCount, exam.blueprint.maxQuestions);
    const presetCount = preset === "full" ? fullCount : Math.min(Number(preset), fullCount);
    const baseMinutes =
      preset === "full"
        ? exam.blueprint.minutes
        : Math.max(1, Math.round((presetCount / exam.blueprint.maxQuestions) * exam.blueprint.minutes));
    const effectiveScale = strict ? 1 : Number(timeScale);
    const presetMinutes = Math.max(1, Math.round(baseMinutes * effectiveScale));
    const pbqCount = eligibleItems.filter(
      (i) => IS_PBQ[i.type] && (sourceFilter === "all" || i.provenance.origin === sourceFilter),
    ).length;

    return (
      <div className="stack-page">
        {timerLiveRegion}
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
              <h2 className="sheet-title" style={{ margin: "0 0 2px" }}>
                Exam in progress
              </h2>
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
          <h2 ref={newSimHeadingRef} tabIndex={-1} className="sheet-title">
            New simulation
          </h2>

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
                  {effectiveScale > 1 ? ` (${timeScale}× time)` : ""}
                </span>
              </div>

              {!strict && (
                <div className="field-label">
                  <span>Timing accommodation</span>
                  <Segmented
                    size="sm"
                    label="Timing accommodation"
                    value={timeScale}
                    onChange={setTimeScale}
                    options={[
                      { value: "1", label: "Standard (1×)" },
                      { value: "1.5", label: "1.5×" },
                      { value: "2", label: "2×" },
                    ]}
                  />
                  <span className="field-meta">
                    {timeScale === "1" ? "Standard exam clock" : `Extended time (${timeScale}× duration)`}
                  </span>
                </div>
              )}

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
              Drawn from {availableCount} eligible questions
              {examSessions.length > 0 ? ` (${unseenCount} unseen in exams)` : ""}, {pbqCount} of them PBQs, weighted by
              the exam&apos;s domain blueprint.
            </p>

            <label className="switch-row" htmlFor={strictId}>
              <Switch
                id={strictId}
                checked={strict}
                onChange={setStrict}
                aria-labelledby={strictLabelId}
                aria-describedby={strictDescId}
              />
              <span>
                <strong id={strictLabelId}>Strict mode</strong>
                <span id={strictDescId}>: no pausing or extended time, as at a testing center</span>
              </span>
            </label>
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
          {availableCount === 0 && (
            <p className="k-muted-text" style={{ marginTop: 8 }}>
              No exam-eligible questions match the current source filter. Switch Source to All or add questions in Packs or Author.
            </p>
          )}
        </section>

        <section className="sheet">
          <h2 id={pastSimHeadingId} ref={pastSimHeadingRef} tabIndex={-1} className="sheet-title">
            Past simulations
          </h2>
          {examSessions.length === 0 ? (
            <p className="k-muted-text">None yet. Each finished simulation shows its score by domain here.</p>
          ) : (
            <div className="k-table-frame">
            <table className="k-table exam-history" aria-labelledby={pastSimHeadingId}>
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
                {examSessions.map((s) => {
                  const min = exam.blueprint.scale.min;
                  const span = exam.blueprint.scale.max - min;
                  const pos = (v: number) => `${Math.max(0, Math.min(100, ((v - min) / span) * 100))}%`;
                  const takenLabel = formatDate(s.startedAt);
                  return (
                    <tr key={s.id}>
                      <th scope="row" className="tabular">
                        {takenLabel}
                      </th>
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
                          <Button
                            variant="secondary"
                            size="sm"
                            aria-label={
                              s.status === "completed"
                                ? `View report for simulation taken ${takenLabel}`
                                : `Resume simulation started ${takenLabel}`
                            }
                            onClick={() => openSession(s)}
                          >
                            {s.status === "completed" ? "View report" : "Resume"}
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            </div>
          )}
        </section>
      </div>
    );
  }

  if (view === "report" && activeSession.status === "completed") {
    return (
      <div className="stack-page">
        {timerLiveRegion}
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
          renderReportTutor={
            aiConfig
              ? (report, { jumpToItem }) => (
                  <TutorExamBar
                    pack={pack}
                    session={activeSession}
                    report={report}
                    aiConfig={aiConfig}
                    onJumpToItem={jumpToItem}
                  />
                )
              : undefined
          }
          renderItemTutor={({ item, result, questionNumber }) => (
            <>
              {aiConfig && (
                <TutorActionBar
                  item={item}
                  aiConfig={aiConfig}
                  lastGrade={result.grade}
                  lastResponse={activeSession.answers[item.id] ?? null}
                  surfaceLabel={`Exam Report · Q${questionNumber}`}
                  contextKey={`exam:${activeSession.id}:item:${item.id}`}
                />
              )}
              <ReportItemBar repo={repo} packId={pack.id} itemId={item.id} />
            </>
          )}
          onBack={() => {
            lobbyFocusTargetRef.current = "past";
            setActiveSession(null);
            setView("lobby");
          }}
          onStartNew={() => {
            lobbyFocusTargetRef.current = "new";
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
  const unansweredCount = totalQuestions - answeredCount;
  const flaggedCount = activeSession.flaggedIds.length;

  const updateAnswer = (itemId: string, response: AnyResponse) => {
    const base = sessionRef.current ?? activeSession;
    const next: ExamSession = {
      ...base,
      answers: { ...base.answers, [itemId]: response },
      updatedAt: new Date().toISOString(),
    };
    void persistSession(next);
  };

  const toggleFlag = (itemId: string) => {
    const base = sessionRef.current ?? activeSession;
    const has = base.flaggedIds.includes(itemId);
    const nextFlags = has
      ? base.flaggedIds.filter((x) => x !== itemId)
      : [...base.flaggedIds, itemId];
    const next: ExamSession = {
      ...base,
      flaggedIds: nextFlags,
      updatedAt: new Date().toISOString(),
    };
    void persistSession(next);
  };

  const goToIndex = (index: number) => {
    const base = sessionRef.current ?? activeSession;
    const clamped = Math.max(0, Math.min(totalQuestions - 1, index));
    const next: ExamSession = {
      ...base,
      currentIndex: clamped,
      updatedAt: new Date().toISOString(),
    };
    void persistSession(next);
    setView("exam");
  };

  const handleNavKeyDown = (e: React.KeyboardEvent, idx: number) => {
    let cols = 3;
    if (navRef.current) {
      const template = getComputedStyle(navRef.current).gridTemplateColumns;
      const count = template ? template.trim().split(/\s+/).length : 3;
      if (count > 0) cols = count;
    }
    let nextIdx = -1;
    if (e.key === "ArrowRight") nextIdx = Math.min(totalQuestions - 1, idx + 1);
    else if (e.key === "ArrowLeft") nextIdx = Math.max(0, idx - 1);
    else if (e.key === "ArrowDown") nextIdx = Math.min(totalQuestions - 1, idx + cols);
    else if (e.key === "ArrowUp") nextIdx = Math.max(0, idx - cols);
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = totalQuestions - 1;
    if (nextIdx < 0) return;
    e.preventDefault();
    setNavFocusIdx(nextIdx);
    navBtnRefs.current[nextIdx]?.focus();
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
          · {answeredCount}/{totalQuestions} answered · {flaggedCount} flagged
        </span>
      </div>
      <div className="exam-topbar-right">
        <span
          className={`exam-timer tabular ${lowTime ? "exam-timer-warn" : ""}`}
          role="timer"
          aria-label="Time remaining"
          aria-live="off"
        >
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
              if (sessionRef.current) void repo.saveExamSession(sessionRef.current).catch(() => {});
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
          <Button variant="quiet" size="sm" onClick={() => openModal("exit")}>
            Save &amp; exit
          </Button>
        )}
      </div>
    </header>
  );

  const dialogs = (
    <>
      <ExamAlertDialog
        open={modal === "submit"}
        title="Submit exam for final scoring?"
        description={
          <>
            <p className="tabular">
              You have answered <strong>{answeredCount}</strong> of <strong>{totalQuestions}</strong> questions (
              {unansweredCount} unanswered, {flaggedCount} flagged).
            </p>
            {unansweredCount > 0 && (
              <p>
                {unansweredCount} unanswered question{unansweredCount === 1 ? "" : "s"} will score 0. Once submitted,
                you cannot change your answers.
              </p>
            )}
          </>
        }
        onClose={() => closeModal(true)}
      >
        <Button variant="secondary" disabled={submitting} onClick={() => closeModal(true)}>
          Cancel
        </Button>
        <Button variant="primary" disabled={submitting} onClick={() => void finishExam(sessionRef.current ?? activeSession)}>
          {submitting ? "Scoring…" : "Confirm submit"}
        </Button>
      </ExamAlertDialog>

      <ExamAlertDialog
        open={modal === "exit"}
        title={activeSession.strict ? "Leave strict exam simulation?" : "Save progress and exit exam?"}
        description={
          activeSession.strict ? (
            <>
              <p>
                Strict mode simulates uninterrupted testing-center conditions. Exiting now stops the clock and breaks
                strict testing conditions.
              </p>
              <p className="tabular">
                Progress: {answeredCount}/{totalQuestions} answered · {formatClock(activeSession.remainingSeconds)} left.
              </p>
            </>
          ) : (
            <p className="tabular">
              Your answers ({answeredCount}/{totalQuestions}) and remaining time (
              {formatClock(activeSession.remainingSeconds)}) will be saved so you can resume from the exam lobby.
            </p>
          )
        }
        onClose={() => closeModal(true)}
      >
        <Button variant="secondary" disabled={submitting} onClick={() => closeModal(true)}>
          Continue exam
        </Button>
        {activeSession.strict ? (
          <>
            <Button variant="danger" disabled={submitting} onClick={() => void confirmSaveAndExit()}>
              Exit anyway
            </Button>
            <Button variant="primary" disabled={submitting} onClick={() => void finishExam(sessionRef.current ?? activeSession)}>
              {submitting ? "Scoring…" : "End exam & score"}
            </Button>
          </>
        ) : (
          <Button variant="primary" disabled={submitting} onClick={() => void confirmSaveAndExit()}>
            {submitting ? "Saving…" : "Save & exit"}
          </Button>
        )}
      </ExamAlertDialog>
    </>
  );

  if (view === "review_screen") {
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
        {timerLiveRegion}
        {topBar}
        <section className="sheet">
          <div className="k-section-head">
            <div>
              <h2 ref={reviewHeadingRef} tabIndex={-1} className="sheet-title" style={{ margin: 0 }}>
                Review before submit
              </h2>
              <p className="k-muted-text">Select any question to revisit before final scoring.</p>
            </div>
            <Segmented
              size="sm"
              label="Filter questions"
              value={reviewFilter}
              onChange={setReviewFilter}
              options={[
                { value: "all", label: `All (${totalQuestions})` },
                { value: "flagged", label: `Flagged (${flaggedCount})` },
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
            <p className="k-muted-text exam-review-empty" role="status">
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
                    {r.flagged && (
                      <>
                        <FlagIcon size={12} />
                        <span className="sr-only">Flagged</span>
                      </>
                    )}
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
            <Button variant="primary" onClick={() => openModal("submit")}>
              End exam &amp; score
            </Button>
          </footer>
        </section>
        {dialogs}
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
      {timerLiveRegion}
      {topBar}

      {paused ? (
        <section className="sheet exam-paused">
          <h2 ref={pausedHeadingRef} tabIndex={-1} className="sheet-title" style={{ margin: 0 }}>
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
          <nav className="exam-nav" aria-label="Question navigator" ref={navRef}>
            {activeSession.itemIds.map((id, idx) => {
              const it = itemsById.get(id);
              const answered = it ? isResponseAnswered(it, activeSession.answers[id]) : false;
              const flagged = flaggedSet.has(id);
              const current = idx === activeSession.currentIndex;
              const tileParts = [`Question ${idx + 1}`];
              if (it && IS_PBQ[it.type]) tileParts.push("PBQ");
              tileParts.push(answered ? "answered" : "unanswered");
              if (flagged) tileParts.push("flagged");
              if (current) tileParts.push("current");
              return (
                <button
                  key={id}
                  ref={(el) => {
                    navBtnRefs.current[idx] = el;
                  }}
                  type="button"
                  tabIndex={idx === navFocusIdx ? 0 : -1}
                  aria-current={current ? "true" : undefined}
                  aria-label={tileParts.join(", ")}
                  className={`exam-nav-btn tabular ${answered ? "is-answered" : ""} ${flagged ? "is-flagged" : ""}`}
                  onClick={() => goToIndex(idx)}
                  onKeyDown={(e) => handleNavKeyDown(e, idx)}
                  title={`Q${idx + 1}${it ? ` · ${TYPE_LABEL[it.type]}` : ""}${answered ? " · answered" : ""}${flagged ? " · flagged" : ""}`}
                >
                  {answered && <span className="exam-ans-dot" aria-hidden="true" />}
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
          </nav>

          <div className="exam-question-pane">
            <h2 ref={questionHeadingRef} tabIndex={-1} className="sr-only">
              Question {activeSession.currentIndex + 1} of {totalQuestions}
            </h2>
            {currentItem ? (
              <ItemView
                key={currentItem.id}
                item={currentItem}
                mode="exam"
                hotkeys={singleKeyShortcuts}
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
                kbd={singleKeyShortcuts ? "P" : undefined}
                aria-keyshortcuts={singleKeyShortcuts ? "P" : undefined}
                disabled={activeSession.currentIndex === 0}
                onClick={() => goToIndex(activeSession.currentIndex - 1)}
              >
                Previous
              </Button>

              <Button
                variant="secondary"
                className={flaggedSet.has(currentItemId) ? "exam-flag-active" : undefined}
                icon={<FlagIcon size={14} />}
                kbd={singleKeyShortcuts ? "M" : undefined}
                aria-keyshortcuts={singleKeyShortcuts ? "M" : undefined}
                aria-pressed={flaggedSet.has(currentItemId)}
                onClick={() => toggleFlag(currentItemId)}
              >
                {flaggedSet.has(currentItemId) ? "Flagged" : "Flag for review"}
              </Button>

              <Button
                variant="primary"
                kbd="↵"
                aria-keyshortcuts={singleKeyShortcuts ? "Enter N" : "Enter"}
                onClick={goNext}
              >
                {isLast ? "Review and submit" : "Next"}
              </Button>
            </footer>
          </div>
        </div>
      )}
      {dialogs}
    </div>
  );
}

