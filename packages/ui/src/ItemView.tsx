import { AnswerArt, answerHeadline, type AnswerMoment } from "./AnswerArt.tsx";
import { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  canProduceVariant,
  createItemVariant,
  grade as gradeItem,
  isResponseAnswered,
  runTerminalCommand,
  safePlaceholder,
  TYPE_LABEL,
  type AnyResponse,
  type AttemptAssist,
  type FirewallRule,
  type Grade,
  type Item,
  type ItemOf,
  type ResponseFor,
} from "@kenning/core";
import { EMPTY_RULE, FirewallEditor } from "./FirewallEditor.tsx";
import { inlineCode, plainText } from "./inline.tsx";
import {
  AlertCircleIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  CheckCircleIcon,
  CheckIcon,
  ChevronRightIcon,
  FlameIcon,
  GripIcon,
  LightbulbIcon,
  RefreshIcon,
  SparkleIcon,
  TargetIcon,
  TerminalIcon,
  TimerIcon,
  XCircleIcon,
} from "./Icons.tsx";
import { ProvenanceBadge } from "./ProvenanceBadge.tsx";
import { RephraseStage } from "./RephraseStage.tsx";
import { Select } from "./Select.tsx";

export type ItemViewMode = "practice" | "exam" | "review";

export interface RetryActions {
  /** Button label for jumping to a related question (defaults to "Try another on this concept"). */
  siblingLabel?: string;
  /** Human-readable match reason, e.g. "Same concept: TLS 1.3". */
  siblingReason?: string;
  onTrySibling?: () => void;
  /** True once this item has been queued in the session's delayed mistake queue. */
  retestQueued?: boolean;
  onRetestLater?: () => void;
  /** Optional AI rephrase action (only passed when AI is connected and No-AI mode is off). */
  onRephrase?: () => void;
  rephrasing?: boolean;
  rephraseError?: string | null;
  /** Cancel an in-flight AI rephrase and return to the graded question. */
  onCancelRephrase?: () => void;
  /** Human-readable model title shown during rephrasing (e.g. "Gemini 4 Neon (High)"). */
  rephraseModelLabel?: string;
  /** Raw model version / identifier slug (e.g. "gemini-4-neon-high"). */
  rephraseModelId?: string;
  /** Short provider label shown as subtle context (e.g. "Antigravity CLI"). */
  rephraseProviderLabel?: string;
  /** Short provider route label (e.g. "Signed-in CLI", "Cloud API", "Local"). */
  rephraseProviderKind?: string;
  /** Optional brand icon for the active model during loading (falls back to SparkleIcon). */
  rephraseModelIcon?: ReactNode;
  /** Optional compact brand icon shown on the question header badge after AI rephrasing completes. */
  rephrasedModelIcon?: ReactNode;
}

export interface ItemViewProps {
  item: Item;
  mode?: ItemViewMode;
  /** Controlled response for exam/review modes, or initial restored response in practice mode. */
  response?: AnyResponse;
  /** Called whenever the user changes their response in exam mode. */
  onResponseChange?: (response: AnyResponse) => void;
  /** External grade for review mode, or initial restored grade in practice mode. */
  grade?: Grade | null;
  /** Called in practice mode when the user submits an answer. */
  onGraded?: (g: Grade, response: AnyResponse, assist?: AttemptAssist, gradedItem?: Item) => void;
  /** Called in practice mode when the user clicks Retry shuffled / Try again. */
  onRetry?: () => void;
  /** Optional current study streak for celebratory correct callouts. */
  streak?: number;
  illustrated?: boolean;
  moment?: AnswerMoment;
  /** Enable progressive hint toggle in practice mode (never shown in exam/review). */
  showHint?: boolean;
  /** Allow retrying the item in practice mode feedback (defaults to true). */
  allowRetry?: boolean;
  /** Focus the question article on mount/reset without scrolling (defaults to false). */
  autoFocusStem?: boolean;
  /** Smart anti-memorization actions shown after a miss in practice mode. */
  retryActions?: RetryActions;
  /**
   * Practice-mode keyboard flow: A–H or 1–8 pick a choice, T/F answer true/false, Space reveals a
   * flashcard, Enter checks the answer and then moves on. Only one ItemView on screen should enable it.
   */
  hotkeys?: boolean;
  /** Shown in the feedback once graded (and bound to Enter when hotkeys are on). */
  onNext?: () => void;
  nextLabel?: string;
  nextPending?: boolean;
}

/** Lets the answer footer show its key hint only when the keyboard flow is live. */
const HotkeysContext = createContext(false);

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

function scrollParentOf(el: HTMLElement): HTMLElement | null {
  for (let node = el.parentElement; node; node = node.parentElement) {
    const overflowY = getComputedStyle(node).overflowY;
    if ((overflowY === "auto" || overflowY === "scroll") && node.scrollHeight > node.clientHeight) return node;
  }
  return null;
}

type BodyProps<T extends Item["type"]> = {
  item: ItemOf<T>;
  mode: ItemViewMode;
  value: ResponseFor<T> | undefined;
  onChange: (r: ResponseFor<T>) => void;
  grade: Extract<Grade, { type: T }> | null;
  submit: (r: ResponseFor<T>) => void;
  illustrated?: boolean;
  eliminatedIds?: ReadonlySet<string>;
  announce: (message: string) => void;
};

const PRAISE_LINES = ["Nailed it", "Spot on", "Clean solve", "Sharp recall"];

function safeHttpUrl(url?: string): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : null;
}

function correctCallout(streak: number, attempt: number, idSeed: string): { text: string; tag?: string } {
  if (streak >= 10) return { text: `${streak} in a row`, tag: "Unstoppable" };
  if (streak >= 5) return { text: `${streak} in a row`, tag: "On fire" };
  if (streak >= 2) return { text: `${streak} in a row` };
  const idx = (idSeed.length + attempt) % PRAISE_LINES.length;
  return { text: PRAISE_LINES[idx]! };
}

/**
 * Renders any item in practice (immediate feedback), exam (no feedback until submit),
 * or review (locked with grade + explanations) mode.
 */
export function ItemView({
  item,
  mode = "practice",
  response,
  onResponseChange,
  grade: externalGrade,
  onGraded,
  onRetry,
  streak = 0,
  illustrated = false,
  moment,
  showHint = true,
  allowRetry = true,
  autoFocusStem = false,
  retryActions,
  hotkeys = false,
  onNext,
  nextLabel = "Next question",
  nextPending = false,
}: ItemViewProps) {
  const articleRef = useRef<HTMLElement>(null);
  const feedbackRef = useRef<HTMLElement>(null);
  const pendingElimFocusRef = useRef(false);
  const [prevPropItem, setPrevPropItem] = useState(item);
  const [retryItem, setRetryItem] = useState<Item | null>(null);
  const [practiceGrade, setPracticeGrade] = useState<Grade | null>(() =>
    mode === "practice" ? (externalGrade ?? null) : null,
  );
  const [practiceResponse, setPracticeResponse] = useState<AnyResponse | undefined>(() =>
    mode === "practice" ? response : undefined,
  );
  const [justSubmitted, setJustSubmitted] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [hintOpen, setHintOpen] = useState(false);
  const [hintEverOpened, setHintEverOpened] = useState(false);
  const [eliminatedIds, setEliminatedIds] = useState<string[]>([]);
  const [liveMessage, setLiveMessage] = useState("");

  if (item !== prevPropItem) {
    setPrevPropItem(item);
    if (item !== retryItem) {
      setRetryItem(null);
      setPracticeGrade(mode === "practice" ? (externalGrade ?? null) : null);
      setPracticeResponse(mode === "practice" ? response : undefined);
      setJustSubmitted(false);
      setAttempt(0);
      setHintOpen(false);
      setHintEverOpened(false);
      setEliminatedIds([]);
      setLiveMessage("");
    }
  }

  const announce = (msg: string) => {
    setLiveMessage(msg);
  };

  const activeItem = retryItem ?? item;
  const supportsVariant = canProduceVariant(activeItem);

  const activeGrade = mode === "practice" ? practiceGrade : mode === "review" ? (externalGrade ?? null) : null;
  const activeResponse = mode === "practice" ? practiceResponse : response;

  const eliminatedSet = useMemo(() => new Set(eliminatedIds), [eliminatedIds]);

  const remainingDistractors = useMemo(() => {
    if (activeItem.type === "mcq.single") {
      const wrong = activeItem.choices.filter((c) => c.id !== activeItem.answer && !eliminatedSet.has(c.id));
      // Always keep at least 1 distractor visible so the user still has to decide.
      return wrong.length > 1 ? wrong : [];
    }
    if (activeItem.type === "mcq.multi") {
      const wrong = activeItem.choices.filter((c) => !activeItem.answers.includes(c.id) && !eliminatedSet.has(c.id));
      return wrong.length > 1 ? wrong : [];
    }
    return [];
  }, [activeItem, eliminatedSet]);

  const canShowHint =
    mode === "practice" &&
    showHint &&
    !activeGrade &&
    (activeItem.concepts.length > 0 || remainingDistractors.length > 0 || activeItem.objectives.length > 0);

  const handleChange = (next: AnyResponse) => {
    if (mode === "practice") {
      setPracticeResponse(next);
      onResponseChange?.(next);
    } else if (mode === "exam") {
      onResponseChange?.(next);
    }
  };

  const handleSubmit = (r: AnyResponse) => {
    const g = gradeItem(activeItem as never, r as never);
    setPracticeResponse(r);
    setPracticeGrade(g);
    setJustSubmitted(true);
    const pct = Math.round(g.score * 100);
    const verdict = g.correct
      ? "Correct."
      : g.score > 0
        ? `Partially correct, ${pct}%.`
        : `Not quite, ${pct}%.`;
    const firstSentence = plainText(activeItem.explanation).split(/(?<=[.!?])\s+/)[0] ?? "";
    announce(firstSentence ? `${verdict} ${firstSentence}` : verdict);
    onGraded?.(
      g,
      r,
      {
        hintOpened: hintEverOpened,
        eliminatedCount: eliminatedIds.length,
      },
      activeItem,
    );
  };

  const retry = () => {
    const nextAttempt = attempt + 1;
    if (supportsVariant) {
      setRetryItem(createItemVariant(activeItem, Date.now() + nextAttempt * 97));
    }
    setPracticeGrade(null);
    setPracticeResponse(undefined);
    setJustSubmitted(false);
    setHintOpen(false);
    setHintEverOpened(false);
    setEliminatedIds([]);
    setLiveMessage("");
    setAttempt(nextAttempt);
    onRetry?.();
  };

  const eliminateOneDistractor = () => {
    const target = remainingDistractors[0];
    if (!target) return;
    if (remainingDistractors.length <= 2) {
      pendingElimFocusRef.current = true;
    }
    setEliminatedIds((prev) => [...prev, target.id]);
    // Clear selection if the eliminated choice was picked.
    if (activeItem.type === "mcq.single") {
      const idx = activeItem.choices.findIndex((c) => c.id === target.id);
      const letter = idx >= 0 ? (LETTERS[idx] ?? String(idx + 1)) : target.id;
      announce(`Ruled out choice ${letter}.`);
      if ((practiceResponse as ResponseFor<"mcq.single"> | undefined)?.choice === target.id) {
        setPracticeResponse(undefined);
        onResponseChange?.({ choice: "" });
      }
    } else if (activeItem.type === "mcq.multi") {
      const idx = activeItem.choices.findIndex((c) => c.id === target.id);
      const letter = idx >= 0 ? (LETTERS[idx] ?? String(idx + 1)) : target.id;
      announce(`Ruled out choice ${letter}.`);
      const picked = (practiceResponse as ResponseFor<"mcq.multi"> | undefined)?.choices ?? [];
      if (picked.includes(target.id)) {
        const next = { choices: picked.filter((x) => x !== target.id) };
        setPracticeResponse(next);
        onResponseChange?.(next);
      }
    }
  };

  // When eliminating the last distractor unmounts the button, move focus cleanly to a remaining choice or the article.
  useLayoutEffect(() => {
    if (!pendingElimFocusRef.current) return;
    pendingElimFocusRef.current = false;
    const firstEnabled = articleRef.current?.querySelector<HTMLInputElement>(
      ".k-choice-list input:not(:disabled)",
    );
    if (firstEnabled) firstEnabled.focus({ preventScroll: true });
    else articleRef.current?.focus({ preventScroll: true });
  }, [eliminatedIds.length]);

  // Opt-in focus transfer on mount/reset so keyboard users land on the new question cleanly.
  useEffect(() => {
    if (!autoFocusStem) return;
    articleRef.current?.focus({ preventScroll: true });
  }, [activeItem.id, attempt, autoFocusStem]);

  const unansweredInReview = mode === "review" && !isResponseAnswered(activeItem, activeResponse);
  const isPartial = Boolean(activeGrade && !activeGrade.correct && activeGrade.score > 0);
  const feedbackToneClass = activeGrade
    ? activeGrade.correct
      ? "k-correct"
      : isPartial
        ? "k-partial"
        : "k-incorrect"
    : "";

  const choiceNotes = illustrated && activeGrade && (activeItem.type === "mcq.single" || activeItem.type === "mcq.multi")
    ? activeItem.choices.filter(c => c.why)
    : [];
  const pickedReason = activeGrade && !activeGrade.correct && activeItem.type === "mcq.single"
    ? choiceNotes.find(c => c.id === (activeResponse as ResponseFor<"mcq.single"> | undefined)?.choice)?.why
    : undefined;
  const hasSmartRetryBar = Boolean(
    mode === "practice" &&
      activeGrade &&
      !activeGrade.correct &&
      (retryActions?.onTrySibling || retryActions?.onRetestLater || retryActions?.onRephrase),
  );

  const retryBtnLabel = supportsVariant ? "Retry shuffled" : "Try again";
  const isRephrasing = Boolean(mode === "practice" && retryActions?.rephrasing);
  const keysLive = hotkeys && mode !== "review" && !isRephrasing;

  // A new question or AI rephrase stage that starts while the page is scrolled down snaps back into view.
  useLayoutEffect(() => {
    const el = articleRef.current;
    if (!el || mode === "review") return;
    const scroller = scrollParentOf(el);
    if (!scroller) return;
    const above = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    if (above >= 0) return;
    const target = scroller.scrollTop + above - 132;
    scroller.scrollTop = target < 160 ? 0 : target;
  }, [activeItem.id, attempt, mode, isRephrasing]);

  // Once freshly graded, bring the verdict and explanation into view.
  const isGraded = practiceGrade !== null;
  useEffect(() => {
    if (!isGraded || !justSubmitted || isRephrasing) return;
    feedbackRef.current?.scrollIntoView({ block: "nearest", behavior: prefersReducedMotion() ? "auto" : "smooth" });
  }, [isGraded, justSubmitted, isRephrasing]);

  useEffect(() => {
    if (!keysLive || nextPending || !isGraded || !justSubmitted || isRephrasing) return;
    // Grading disables the answer controls; move focus to the next action so the keyboard keeps working.
    const next = feedbackRef.current?.querySelector<HTMLButtonElement>(".k-next-btn");
    if (next) next.focus({ preventScroll: true });
    else if (document.activeElement instanceof HTMLElement && articleRef.current?.contains(document.activeElement)) {
      document.activeElement.blur();
    }
  }, [isGraded, justSubmitted, isRephrasing, keysLive, nextPending]);

  // The Rephrase button (or Cancel) unmounts when the stage swaps in or out; keep focus on the question
  // instead of dropping it to <body>. Layout effect, so it runs before the graded effect may move it to Next.
  const wasRephrasingRef = useRef(isRephrasing);
  useLayoutEffect(() => {
    if (wasRephrasingRef.current === isRephrasing) return;
    wasRephrasingRef.current = isRephrasing;
    const article = articleRef.current;
    const active = document.activeElement;
    if (!article || (active && active !== document.body && !article.contains(active))) return;
    article.focus({ preventScroll: true });
  }, [isRephrasing]);

  // A finished rewrite remounts ItemView; land keyboard focus on it if nothing else holds focus.
  const isRephrasedItem = Boolean(activeItem.provenance.rephrased);
  useEffect(() => {
    if (!isRephrasedItem || mode !== "practice") return;
    if (document.activeElement && document.activeElement !== document.body) return;
    articleRef.current?.focus({ preventScroll: true });
  }, [isRephrasedItem, mode]);

  useEffect(() => {
    if (!keysLive) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      // An open dialog or select list owns the keyboard.
      if (document.querySelector('[aria-modal="true"], [data-k-popover]')) return;
      const root = articleRef.current;
      if (!root) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      const tag = target?.tagName ?? "";
      const isChoiceInput =
        target instanceof HTMLInputElement && (target.type === "radio" || target.type === "checkbox");
      const isChoiceButton = Boolean(
        target?.classList.contains("k-choice") || target?.classList.contains("k-grade-key"),
      );
      if (!isChoiceInput && (target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(tag))) return;
      if (target?.getAttribute("role") === "combobox") return;
      const onControl = /^(BUTTON|A|SUMMARY)$/.test(tag);
      const onNonChoiceControl = onControl && !isChoiceButton;
      const inItemScope =
        !target || root.contains(target) || target === document.body || target.id === "main";
      const graded = root.querySelector(".k-feedback") !== null;

      if (e.key === "Enter") {
        if (e.repeat || onControl || !inItemScope) return;
        if (graded) {
          if (!onNext || nextPending) return;
          e.preventDefault();
          onNext();
          return;
        }
        const primary = root.querySelector<HTMLButtonElement>(".k-item-foot .k-btn-primary:not(:disabled)");
        if (!primary) return;
        e.preventDefault();
        primary.click();
        return;
      }
      if (graded || e.repeat) return;

      if (e.key === " " && !onControl && !isChoiceInput && inItemScope) {
        const reveal = root.querySelector<HTMLButtonElement>(".k-flashcard .k-item-foot .k-btn-primary");
        if (!reveal) return;
        e.preventDefault();
        reveal.click();
        return;
      }

      // WCAG 2.1.4: scope single-character shortcuts to the active item surface and ignore non-choice controls.
      if (!inItemScope || onNonChoiceControl) return;

      const key = e.key.toUpperCase();
      const tfButtons = root.querySelectorAll<HTMLButtonElement>(".k-tf-buttons .k-choice");
      if (tfButtons.length === 2) {
        const hit = key === "T" ? tfButtons[0] : key === "F" ? tfButtons[1] : undefined;
        if (hit && !hit.disabled) {
          e.preventDefault();
          hit.click();
        }
        return;
      }
      const ratings = root.querySelectorAll<HTMLButtonElement>(".k-rating-row .k-grade-key");
      if (ratings.length > 0) {
        const hit = /^[1-9]$/.test(key) ? ratings[Number(key) - 1] : undefined;
        if (hit) {
          e.preventDefault();
          hit.click();
        }
        return;
      }
      const idx = /^[1-9]$/.test(key) ? Number(key) - 1 : key.length === 1 ? LETTERS.indexOf(key) : -1;
      if (idx < 0) return;
      const input = root
        .querySelectorAll<HTMLElement>(".k-choice-list > .k-choice")
        [idx]?.querySelector<HTMLInputElement>("input");
      if (!input || input.disabled) return;
      e.preventDefault();
      input.click();
      input.focus({ preventScroll: true });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [keysLive, nextPending, onNext]);

  const itemStateClass = [
    "k-item",
    illustrated ? "k-illustrated" : "",
    attempt > 0 ? "k-item-retry" : "k-item-enter",
    isRephrasing ? "is-rephrasing" : "",
    !isRephrasing && activeGrade?.correct ? "is-graded-right" : "",
    !isRephrasing && activeGrade && !activeGrade.correct && !isPartial ? "is-graded-wrong" : "",
    !isRephrasing && isPartial ? "is-graded-partial" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <HotkeysContext.Provider value={keysLive}>
      <div className="k-sr" role="status" aria-live="polite" aria-atomic="true">
        {liveMessage}
      </div>
      <article
        ref={articleRef}
        key={`article-${attempt}`}
        tabIndex={-1}
        className={itemStateClass}
        data-restored={illustrated && activeGrade && !justSubmitted ? true : undefined}
        aria-labelledby={isRephrasing ? undefined : `item-${activeItem.id}-type`}
        aria-label={isRephrasing ? "Rephrasing question" : undefined}
        aria-busy={isRephrasing || undefined}
      >
        {isRephrasing ? (
          <RephraseStage
            item={activeItem}
            modelLabel={retryActions?.rephraseModelLabel}
            modelId={retryActions?.rephraseModelId}
            providerLabel={retryActions?.rephraseProviderLabel}
            providerKind={retryActions?.rephraseProviderKind}
            modelIcon={retryActions?.rephraseModelIcon}
            onCancel={retryActions?.onCancelRephrase}
          />
        ) : (
          <>
        <header className="k-item-head">
          <span id={`item-${activeItem.id}-type`} className="k-type">
            {TYPE_LABEL[activeItem.type]}
          </span>
          {mode !== "exam" && (
            <span
              className="k-objectives tabular"
              title={`Objective ${activeItem.objectives.join(", ")}`}
            >
              {activeItem.objectives.join(", ")}
            </span>
          )}
          {retryItem && (
            <span className="k-retry-badge" title="Choices or values were reshuffled for this retry">
              Shuffled
            </span>
          )}
          {canShowHint && (
            <button
              type="button"
              className={`k-hint-toggle ${hintOpen ? "is-open" : ""}`}
              aria-expanded={hintOpen}
              onClick={() => {
                if (!hintOpen) setHintEverOpened(true);
                setHintOpen((o) => !o);
              }}
            >
              <LightbulbIcon size={13} />
              <span>{hintOpen ? "Hide hint" : "Hint"}</span>
            </button>
          )}
          <ProvenanceBadge
            provenance={activeItem.provenance}
            icon={
              activeItem.provenance.rephrased
                ? (retryActions?.rephrasedModelIcon ?? retryActions?.rephraseModelIcon)
                : undefined
            }
          />
        </header>

        {hintOpen && mode === "practice" && !activeGrade && (
          <aside className="k-hint-box" role="note" aria-label="Study hint">
            <div className="k-hint-box-head">
              <span className="k-hint-box-title">
                <LightbulbIcon size={14} className="k-hint-bulb" />
                <span>Focus cue</span>
              </span>
              {remainingDistractors.length > 0 && (
                <button type="button" className="k-hint-narrow-btn" onClick={eliminateOneDistractor}>
                  Eliminate 1 distractor
                </button>
              )}
            </div>
            {activeItem.concepts.length > 0 ? (
              <div className="k-hint-concepts">
                <span className="k-hint-label">Key concepts:</span>
                {activeItem.concepts.map((c) => (
                  <span key={c} className="k-hint-chip">
                    {c}
                  </span>
                ))}
              </div>
            ) : (
              <p className="k-hint-copy">
                Focus on <strong className="tabular">{activeItem.objectives.join(", ")}</strong> and check each requirement carefully.
              </p>
            )}
            {eliminatedIds.length > 0 && (
              <p className="k-hint-meta tabular">
                {eliminatedIds.length} distractor{eliminatedIds.length === 1 ? "" : "s"} crossed out.
              </p>
            )}
          </aside>
        )}

        <Body
          key={`${activeItem.id}-${attempt}`}
          item={activeItem}
          mode={mode}
          value={activeResponse}
          onChange={handleChange}
          grade={activeGrade}
          submit={handleSubmit}
          illustrated={illustrated}
          eliminatedIds={eliminatedSet}
          announce={announce}
        />

        {activeGrade && (
          <section
            ref={feedbackRef}
            key={`fb-${activeItem.id}-${attempt}`}
            className={`k-feedback ${feedbackToneClass} ${illustrated ? "k-art-panel" : ""}`}
            data-moment={illustrated && activeGrade.correct ? moment?.kind : undefined}
            data-live={justSubmitted || undefined}
          >
            {illustrated && <AnswerArt
              kind={isPartial ? "partial" : !activeGrade.correct ? "miss" : moment?.kind ?? "correct"}
              streak={moment?.streak ?? 0}
              animate={justSubmitted}
              concepts={activeItem.concepts}
            />}
            <div className="k-feedback-head">
              <span className="k-feedback-title">
                {!illustrated && (activeGrade.correct ? (
                  <CheckCircleIcon size={17} className="k-icon-draw" />
                ) : isPartial ? (
                  <AlertCircleIcon size={17} className="k-icon-warn" />
                ) : (
                  <XCircleIcon size={17} className="k-icon-wrong" />
                ))}
                <span>
                  {activeGrade.correct
                    ? answerHeadline(moment)
                    : isPartial
                      ? `Partial credit · ${Math.round(activeGrade.score * 100)}%`
                      : unansweredInReview
                        ? "Unanswered · 0%"
                        : illustrated ? "Not quite" : `Not quite · ${Math.round(activeGrade.score * 100)}%`}
                </span>
                {!illustrated && activeGrade.correct && mode === "practice" && justSubmitted && (() => {
                  const callout = correctCallout(streak, attempt, activeItem.id);
                  return (
                    <span
                      key={`streak-${streak}-${attempt}`}
                      className={`k-float-callout ${streak >= 3 ? "is-streak" : ""} ${streak >= 5 ? "is-hot" : ""}`}
                    >
                      {streak >= 2 ? <FlameIcon size={12} className="k-float-flame" /> : <SparkleIcon size={12} />}
                      <span>{callout.text}</span>
                      {callout.tag && <span className="k-float-tag">{callout.tag}</span>}
                    </span>
                  );
                })()}
              </span>
              {mode === "practice" && ((!hasSmartRetryBar && allowRetry) || onNext) && (
                <span className="k-feedback-actions">
                  {!hasSmartRetryBar && allowRetry && (
                    <button
                      type="button"
                      className={`k-btn k-btn-sm ${onNext ? "k-btn-quiet" : "k-btn-secondary"}`}
                      onClick={retry}
                    >
                      <RefreshIcon size={13} />
                      <span>{retryBtnLabel}</span>
                    </button>
                  )}
                  {onNext && (
                    <button
                      type="button"
                      className={`k-btn k-btn-sm k-next-btn ${illustrated || activeGrade.correct || !hasSmartRetryBar ? "k-btn-primary" : "k-btn-secondary"}`}
                      aria-keyshortcuts={keysLive ? "Enter" : undefined}
                      disabled={nextPending}
                      onClick={onNext}
                    >
                      <span>{nextLabel}</span>
                      {/* tells-ok: fake-shortcut Enter advances via the keydown listener above when hotkeys are on */}
                      {keysLive ? (
                        <kbd className="k-btn-kbd" aria-hidden="true">
                          ↵
                        </kbd>
                      ) : (
                        <ChevronRightIcon size={13} />
                      )}
                    </button>
                  )}
                </span>
              )}
            </div>
            <p className="k-feedback-copy">
              {moment?.kind === "record" && <strong>{moment.streak} correct in a row, up from {moment.previousBest}. </strong>}
              {moment?.kind === "run" && moment.streak === moment.previousBest && <strong>You tied your best. </strong>}
              {inlineCode(pickedReason || activeItem.explanation)}
            </p>
            {choiceNotes.length > 0 && (
              <details className="k-answer-notes">
                <summary>Why each choice</summary>
                {pickedReason && <p>{inlineCode(activeItem.explanation)}</p>}
                {choiceNotes.map(c => (
                  <p key={c.id}><strong>{inlineCode(c.text)}</strong> {inlineCode(c.why!)}</p>
                ))}
              </details>
            )}
            {hasSmartRetryBar && (
              <div className="k-retry-bar" role="group" aria-label="Next step after a miss">
                <div className="k-retry-bar-actions">
                  {retryActions?.onTrySibling && (
                    <button
                      type="button"
                      className="k-btn k-btn-secondary k-btn-sm"
                      title={retryActions.siblingReason}
                      onClick={retryActions.onTrySibling}
                    >
                      <TargetIcon size={13} />
                      <span>{retryActions.siblingLabel ?? "Try another on this concept"}</span>
                    </button>
                  )}
                  {retryActions?.onRetestLater && (
                    <button
                      type="button"
                      className={`k-btn k-btn-sm ${retryActions.retestQueued ? "k-retry-queued-btn" : "k-btn-secondary"}`}
                      disabled={retryActions.retestQueued}
                      onClick={retryActions.onRetestLater}
                    >
                      {retryActions.retestQueued ? <CheckIcon size={13} /> : <TimerIcon size={13} />}
                      <span>{retryActions.retestQueued ? "Queued for later" : "Re-test me later"}</span>
                    </button>
                  )}
                  {retryActions?.onRephrase && (
                    <button
                      type="button"
                      className="k-btn k-btn-secondary k-btn-sm"
                      disabled={retryActions.rephrasing}
                      onClick={retryActions.onRephrase}
                    >
                      <SparkleIcon size={13} />
                      <span>{retryActions.rephrasing ? "Rephrasing…" : "Rephrase (AI)"}</span>
                    </button>
                  )}
                  {allowRetry && (
                    <button type="button" className="k-btn k-btn-quiet k-btn-sm" onClick={retry}>
                      <RefreshIcon size={13} />
                      <span>{retryBtnLabel}</span>
                    </button>
                  )}
                </div>
                {retryActions?.siblingReason && (
                  <p className="k-retry-bar-note">{retryActions.siblingReason}</p>
                )}
                {retryActions?.rephraseError && (
                  <p className="k-retry-bar-error" role="alert">
                    {retryActions.rephraseError}
                  </p>
                )}
              </div>
            )}
            {activeItem.provenance.sourceRef && (() => {
              const safeUrl = safeHttpUrl(activeItem.provenance.sourceRef.url);
              return (
                <p className="k-feedback-source">
                  <span className="k-feedback-source-label">Reference:</span>{" "}
                  {safeUrl ? (
                    <a href={safeUrl} target="_blank" rel="noreferrer">
                      {activeItem.provenance.sourceRef.title}
                    </a>
                  ) : (
                    <span>{activeItem.provenance.sourceRef.title}</span>
                  )}
                  {activeItem.provenance.sourceRef.publisher && (
                    <span className="k-feedback-source-pub"> · {activeItem.provenance.sourceRef.publisher}</span>
                  )}
                </p>
              );
            })()}
          </section>
        )}
        {!activeGrade && retryActions?.rephraseError && (
          <p className="k-retry-bar-error" role="alert">
            {retryActions.rephraseError}
          </p>
        )}
          </>
        )}
      </article>
    </HotkeysContext.Provider>
  );
}

function Body({
  item,
  mode,
  value,
  onChange,
  grade,
  submit,
  eliminatedIds,
  illustrated,
  announce,
}: {
  item: Item;
  mode: ItemViewMode;
  value: AnyResponse | undefined;
  onChange: (r: AnyResponse) => void;
  grade: Grade | null;
  submit: (r: AnyResponse) => void;
  illustrated?: boolean;
  eliminatedIds?: ReadonlySet<string>;
  announce: (message: string) => void;
}) {
  switch (item.type) {
    case "mcq.single":
      return (
        <McqSingleBody
          item={item}
          mode={mode}
          value={value as ResponseFor<"mcq.single"> | undefined}
          onChange={onChange}
          grade={grade as BodyProps<"mcq.single">["grade"]}
          submit={submit}
          illustrated={illustrated}
          eliminatedIds={eliminatedIds}
          announce={announce}
        />
      );
    case "mcq.multi":
      return (
        <McqMultiBody
          item={item}
          mode={mode}
          value={value as ResponseFor<"mcq.multi"> | undefined}
          onChange={onChange}
          grade={grade as BodyProps<"mcq.multi">["grade"]}
          submit={submit}
          illustrated={illustrated}
          eliminatedIds={eliminatedIds}
          announce={announce}
        />
      );
    case "tf":
      return (
        <TrueFalseBody
          item={item}
          mode={mode}
          value={value as ResponseFor<"tf"> | undefined}
          onChange={onChange}
          grade={grade as BodyProps<"tf">["grade"]}
          submit={submit}
          announce={announce}
        />
      );
    case "flashcard":
      return (
        <FlashcardBody
          item={item}
          mode={mode}
          value={value as ResponseFor<"flashcard"> | undefined}
          onChange={onChange}
          grade={grade as BodyProps<"flashcard">["grade"]}
          submit={submit}
          announce={announce}
        />
      );
    case "short_answer":
      return (
        <ShortAnswerBody
          item={item}
          mode={mode}
          value={value as ResponseFor<"short_answer"> | undefined}
          onChange={onChange}
          grade={grade as BodyProps<"short_answer">["grade"]}
          submit={submit}
          announce={announce}
        />
      );
    case "matching":
      return (
        <MatchingBody
          item={item}
          mode={mode}
          value={value as ResponseFor<"matching"> | undefined}
          onChange={onChange}
          grade={grade as BodyProps<"matching">["grade"]}
          submit={submit}
          announce={announce}
        />
      );
    case "ordering":
      return (
        <OrderingBody
          item={item}
          mode={mode}
          value={value as ResponseFor<"ordering"> | undefined}
          onChange={onChange}
          grade={grade as BodyProps<"ordering">["grade"]}
          submit={submit}
          announce={announce}
        />
      );
    case "pbq.firewall":
      return (
        <FirewallBody
          item={item}
          mode={mode}
          value={value as ResponseFor<"pbq.firewall"> | undefined}
          onChange={onChange}
          grade={grade as BodyProps<"pbq.firewall">["grade"]}
          submit={submit}
          announce={announce}
        />
      );
    case "pbq.config":
      return (
        <ConfigBody
          item={item}
          mode={mode}
          value={value as ResponseFor<"pbq.config"> | undefined}
          onChange={onChange}
          grade={grade as BodyProps<"pbq.config">["grade"]}
          submit={submit}
          announce={announce}
        />
      );
    case "pbq.log":
      return (
        <LogBody
          item={item}
          mode={mode}
          value={value as ResponseFor<"pbq.log"> | undefined}
          onChange={onChange}
          grade={grade as BodyProps<"pbq.log">["grade"]}
          submit={submit}
          announce={announce}
        />
      );
    case "pbq.topology":
      return (
        <TopologyBody
          item={item}
          mode={mode}
          value={value as ResponseFor<"pbq.topology"> | undefined}
          onChange={onChange}
          grade={grade as BodyProps<"pbq.topology">["grade"]}
          submit={submit}
          announce={announce}
        />
      );
    case "pbq.terminal":
      return (
        <TerminalBody
          item={item}
          mode={mode}
          value={value as ResponseFor<"pbq.terminal"> | undefined}
          onChange={onChange}
          grade={grade as BodyProps<"pbq.terminal">["grade"]}
          submit={submit}
          announce={announce}
        />
      );
    case "pbq.hotspot":
      return (
        <HotspotBody
          item={item}
          mode={mode}
          value={value as ResponseFor<"pbq.hotspot"> | undefined}
          onChange={onChange}
          grade={grade as BodyProps<"pbq.hotspot">["grade"]}
          submit={submit}
          announce={announce}
        />
      );
  }
}

function RowStatus({ ok }: { ok: boolean }) {
  return (
    <span className={`k-row-status ${ok ? "is-pass" : "is-fail"}`}>
      {ok ? <CheckCircleIcon size={13} /> : <XCircleIcon size={13} />}
      <span>{ok ? "Correct" : "Incorrect"}</span>
    </span>
  );
}

function CheckFooter({ disabled, onClick, hint }: { disabled: boolean; onClick: () => void; hint?: string }) {
  const keysLive = useContext(HotkeysContext);
  return (
    <div className="k-item-foot">
      {hint ? <span className="k-muted-text">{hint}</span> : <span />}
      <button
        type="button"
        className="k-btn k-btn-primary"
        disabled={disabled}
        aria-keyshortcuts={keysLive ? "Enter" : undefined}
        onClick={onClick}
      >
        <span>Check answer</span>
        {/* tells-ok: fake-shortcut Enter checks the answer via ItemView's keydown listener when hotkeys are on */}
        {keysLive && (
          <kbd className="k-btn-kbd" aria-hidden="true">
            ↵
          </kbd>
        )}
      </button>
    </div>
  );
}

const LETTERS = ["A", "B", "C", "D", "E", "F", "G", "H"];

function McqSingleBody({ item, mode, value, onChange, grade, submit, eliminatedIds, illustrated }: BodyProps<"mcq.single">) {
  const choice = value?.choice ?? null;
  const locked = mode === "review" || !!grade;
  return (
    <fieldset className="k-choices" disabled={locked}>
      <legend className="k-stem">{inlineCode(item.stem)}</legend>
      <div className="k-choice-list">
        {item.choices.map((c, idx) => {
          const isAnswer = c.id === item.answer;
          const isPicked = c.id === choice;
          const isEliminated = !grade && Boolean(eliminatedIds?.has(c.id));
          const cls = `${choiceClass(grade, isAnswer, isPicked)}${isEliminated ? " k-opt-eliminated" : ""}`;
          const keyLabel = LETTERS[idx] ?? String(idx + 1);
          return (
            <label key={c.id} className={cls} style={{ ["--i" as string]: idx }}>
              <input
                type="radio"
                className="k-sr"
                name={`${mode}-${item.id}`}
                checked={isPicked}
                disabled={locked || isEliminated}
                onChange={() => onChange({ choice: c.id })}
              />
              <span className="k-choice-key tabular" aria-hidden="true">
                {grade && isAnswer && !illustrated ? <CheckIcon size={13} /> : keyLabel}
              </span>
              <span className="k-choice-body">
                <span className="k-choice-text">{inlineCode(c.text)}</span>
                {grade && !illustrated && c.why && <small className="k-why">{inlineCode(c.why)}</small>}
              </span>
              {grade && isAnswer && <span className="k-choice-verdict is-right">{illustrated ? <><CheckCircleIcon size={18}/><span className="k-sr">Correct</span></> : "Correct"}</span>}
              {grade && isPicked && !isAnswer && <span className="k-choice-verdict is-wrong">{illustrated ? <><XCircleIcon size={18}/><span className="k-sr">Your pick</span></> : "Your pick"}</span>}
              {isEliminated && <span className="k-choice-verdict is-elim">Ruled out</span>}
            </label>
          );
        })}
      </div>
      {mode === "practice" && !grade && (
        <CheckFooter disabled={!choice} onClick={() => submit({ choice: choice! })} />
      )}
    </fieldset>
  );
}

function McqMultiBody({ item, mode, value, onChange, grade, submit, eliminatedIds, illustrated }: BodyProps<"mcq.multi">) {
  const picked = value?.choices ?? [];
  const locked = mode === "review" || !!grade;
  const toggle = (id: string) => {
    const next = picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id];
    onChange({ choices: next });
  };
  return (
    <fieldset className="k-choices" disabled={locked}>
      <legend className="k-stem">{inlineCode(item.stem)}</legend>
      <p className="k-stem-hint">Select all that apply.</p>
      <div className="k-choice-list">
        {item.choices.map((c, idx) => {
          const isAnswer = item.answers.includes(c.id);
          const isPicked = picked.includes(c.id);
          const isEliminated = !grade && Boolean(eliminatedIds?.has(c.id));
          const cls = `${choiceClass(grade, isAnswer, isPicked)} is-multi${isEliminated ? " k-opt-eliminated" : ""}`;
          return (
            <label key={c.id} className={cls} style={{ ["--i" as string]: idx }}>
              <input
                type="checkbox"
                className="k-sr"
                checked={isPicked}
                disabled={locked || isEliminated}
                onChange={() => toggle(c.id)}
              />
              <span className="k-choice-key" aria-hidden="true">
                {isPicked || (grade && isAnswer) ? <CheckIcon size={13} /> : LETTERS[idx] ?? idx + 1}
              </span>
              <span className="k-choice-body">
                <span className="k-choice-text">{inlineCode(c.text)}</span>
                {grade && !illustrated && c.why && <small className="k-why">{inlineCode(c.why)}</small>}
              </span>
              {grade && isAnswer && isPicked && <span className="k-choice-verdict is-right">Correct</span>}
              {grade && isAnswer && !isPicked && <span className="k-choice-verdict is-right">Missed</span>}
              {grade && !isAnswer && isPicked && <span className="k-choice-verdict is-wrong">Wrong</span>}
              {isEliminated && <span className="k-choice-verdict is-elim">Ruled out</span>}
            </label>
          );
        })}
      </div>
      {mode === "practice" && !grade && (
        <CheckFooter disabled={picked.length === 0} onClick={() => submit({ choices: picked })} />
      )}
    </fieldset>
  );
}

function TrueFalseBody({ item, mode, value, onChange, grade, submit }: BodyProps<"tf">) {
  const locked = mode === "review" || !!grade;
  const picked = value?.answer;
  return (
    <div className="k-tf">
      <p className="k-stem">{inlineCode(item.statement)}</p>
      <div className="k-tf-buttons">
        {[true, false].map((v, idx) => {
          const isAnswer = v === item.answer;
          const isPicked = picked === v;
          let cls = "k-choice k-tf-opt";
          if (grade) {
            if (isAnswer) cls += " k-opt-right";
            else if (isPicked) cls += " k-opt-wrong";
          } else if (isPicked) {
            cls += " k-opt-selected";
          }
          return (
            <button
              key={String(v)}
              type="button"
              className={cls}
              style={{ ["--i" as string]: idx }}
              aria-pressed={isPicked}
              disabled={locked}
              onClick={() => {
                if (mode === "practice") submit({ answer: v });
                else onChange({ answer: v });
              }}
            >
              <span className="k-choice-key" aria-hidden="true">
                {grade && isAnswer ? <CheckIcon size={13} /> : v ? "T" : "F"}
              </span>
              <span className="k-choice-text">{v ? "True" : "False"}</span>
              {grade && isAnswer && <span className="k-choice-verdict is-right">Correct</span>}
              {grade && isPicked && !isAnswer && <span className="k-choice-verdict is-wrong">Your pick</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function FlashcardBody({ item, mode, value, grade, submit, announce }: BodyProps<"flashcard">) {
  const keysLive = useContext(HotkeysContext);
  const [revealed, setRevealed] = useState(mode === "review" || !!grade);
  const locked = mode === "review" || !!grade;
  const picked = value?.confidence;
  const backRef = useRef<HTMLDivElement>(null);
  const firstRatingRef = useRef<HTMLButtonElement>(null);
  const justRevealedRef = useRef(false);
  const ratings: Array<{ id: ResponseFor<"flashcard">["confidence"]; label: string; kbd: string; tone: string }> = [
    { id: "again", label: "Again", kbd: "1", tone: "rose" },
    { id: "hard", label: "Hard", kbd: "2", tone: "amber" },
    { id: "good", label: "Good", kbd: "3", tone: "cobalt" },
    { id: "easy", label: "Easy", kbd: "4", tone: "emerald" },
  ];

  useEffect(() => {
    if (!revealed || !justRevealedRef.current) return;
    justRevealedRef.current = false;
    if (!locked && firstRatingRef.current) {
      firstRatingRef.current.focus({ preventScroll: true });
    } else {
      backRef.current?.focus({ preventScroll: true });
    }
  }, [revealed, locked]);

  const reveal = () => {
    justRevealedRef.current = true;
    setRevealed(true);
    announce(`Answer revealed: ${plainText(item.back)}`);
  };

  return (
    <div className="k-flashcard">
      <div className="k-card-face k-card-front">
        <span className="k-face-label">Prompt</span>
        <p className="k-stem">{inlineCode(item.front)}</p>
      </div>
      {revealed ? (
        <div ref={backRef} tabIndex={-1} className="k-card-face k-card-back">
          <span className="k-face-label">Answer</span>
          <p className="k-card-answer">{inlineCode(item.back)}</p>
          {!locked && (
            <div className="k-rating-row">
              {ratings.map((r, idx) => (
                <button
                  key={r.id}
                  ref={idx === 0 ? firstRatingRef : undefined}
                  type="button"
                  style={{ ["--i" as string]: idx }}
                  aria-keyshortcuts={keysLive ? r.kbd : undefined}
                  className={`k-grade-key k-grade-${r.tone} ${picked === r.id ? "is-picked" : ""}`}
                  onClick={() => submit({ confidence: r.id })}
                >
                  {/* tells-ok: fake-shortcut 1-4 rate the flashcard via ItemView's keydown listener when hotkeys are on */}
                  {keysLive && (
                    <kbd className="k-keycap k-keycap-sm" aria-hidden="true">
                      {r.kbd}
                    </kbd>
                  )}
                  <span>{r.label}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="k-item-foot">
          <span className="k-muted-text">Recall the answer before revealing</span>
          <button
            type="button"
            className="k-btn k-btn-primary"
            aria-keyshortcuts={keysLive ? "Space" : undefined}
            onClick={reveal}
          >
            Reveal answer
          </button>
        </div>
      )}
    </div>
  );
}

function ShortAnswerBody({ item, mode, value, onChange, grade, submit }: BodyProps<"short_answer">) {
  const stemId = useId();
  const text = value?.text ?? "";
  const locked = mode === "review" || !!grade;
  return (
    <form
      className="k-short-answer"
      onSubmit={(e) => {
        e.preventDefault();
        if (!locked && text.trim()) submit({ text });
      }}
    >
      <p id={stemId} className="k-stem">
        {inlineCode(item.prompt)}
      </p>
      <div className="k-short-row">
        <input
          aria-labelledby={stemId}
          aria-invalid={grade && !grade.correct ? true : undefined}
          value={text}
          disabled={locked}
          placeholder={safePlaceholder(item.placeholder, item.accepted, "Type your answer…")}
          className={grade ? (grade.correct ? "k-opt-right" : "k-opt-wrong") : undefined}
          onChange={(e) => onChange({ text: e.target.value })}
        />
        {mode === "practice" && !grade && (
          <button type="submit" className="k-btn k-btn-primary" disabled={!text.trim()}>
            Check answer
          </button>
        )}
      </div>
      {grade && !grade.correct && (
        <p className="k-config-why">
          <strong>Accepted:</strong> {item.accepted.join(" or ")}
        </p>
      )}
    </form>
  );
}

function MatchingBody({ item, mode, value, onChange, grade, submit }: BodyProps<"matching">) {
  const pairs = value?.pairs ?? {};
  const locked = mode === "review" || !!grade;
  const complete = item.left.every((l) => pairs[l.id]);
  const rightText = (id: string) => item.right.find((r) => r.id === id)?.text;
  const uid = useId();
  const rightOptions = item.right.map((r) => ({ value: r.id, label: inlineCode(r.text), textValue: plainText(r.text) }));
  return (
    <div className="k-matching">
      <p className="k-stem">{inlineCode(item.prompt)}</p>
      <ul>
        {item.left.map((l, idx) => {
          const ok = Boolean(grade?.perPair[l.id]);
          return (
            <li key={l.id} className={grade ? (ok ? "k-pass" : "k-fail") : undefined}>
              <label>
                <span className="k-match-term" id={`${uid}-${idx}`}>
                  {inlineCode(l.text)}
                </span>
                <Select
                  variant="inline"
                  aria-labelledby={`${uid}-${idx}`}
                  placeholder="Choose match…"
                  value={pairs[l.id] ?? ""}
                  disabled={locked}
                  tone={grade ? (ok ? "pass" : "fail") : undefined}
                  options={rightOptions}
                  onChange={(v) => onChange({ pairs: { ...pairs, [l.id]: v } })}
                />
              </label>
              {grade && <RowStatus ok={ok} />}
              {grade && !ok && <small className="k-row-verdict">Correct: {rightText(item.pairs[l.id]!)}</small>}
            </li>
          );
        })}
      </ul>
      {mode === "practice" && !grade && (
        <CheckFooter disabled={!complete} onClick={() => submit({ pairs })} />
      )}
    </div>
  );
}

function OrderingBody({ item, mode, value, onChange, grade, submit, announce }: BodyProps<"ordering">) {
  const defaultOrder = item.steps.map((s) => s.id);
  const order = value?.order ?? defaultOrder;
  const locked = mode === "review" || !!grade;
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [dragOverIdx, setDragOverIdx] = useState<number | null>(null);
  const upRefs = useRef<Map<string, HTMLButtonElement | null>>(new Map());
  const downRefs = useRef<Map<string, HTMLButtonElement | null>>(new Map());
  const pendingFocusRef = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    const fn = pendingFocusRef.current;
    if (fn) {
      pendingFocusRef.current = null;
      fn();
    }
  }, [order]);

  const text = (id: string) => item.steps.find((s) => s.id === id)?.text;
  const move = (i: number, d: -1 | 1) => {
    const newIdx = i + d;
    if (newIdx < 0 || newIdx >= order.length) return;
    const movedId = order[i]!;
    const next = [...order];
    [next[i], next[newIdx]] = [next[newIdx]!, next[i]!];

    if (d === -1 && newIdx === 0) {
      pendingFocusRef.current = () => {
        downRefs.current.get(movedId)?.focus({ preventScroll: true });
      };
    } else if (d === 1 && newIdx === next.length - 1) {
      pendingFocusRef.current = () => {
        upRefs.current.get(movedId)?.focus({ preventScroll: true });
      };
    }

    announce(`Moved ${plainText(text(movedId) ?? "")} to position ${newIdx + 1} of ${next.length}.`);
    onChange({ order: next });
  };
  const dropOn = (target: number) => {
    if (dragIdx === null || dragIdx === target || locked) {
      setDragOverIdx(null);
      return;
    }
    const next = [...order];
    const [moved] = next.splice(dragIdx, 1);
    next.splice(target, 0, moved!);
    announce(`Moved ${plainText(text(moved!) ?? "")} to position ${target + 1} of ${next.length}.`);
    onChange({ order: next });
    setDragIdx(null);
    setDragOverIdx(null);
  };

  return (
    <div className="k-ordering">
      <p className="k-stem">{inlineCode(item.prompt)}</p>
      <ol>
        {order.map((id, i) => {
          const ok = Boolean(grade?.positionCorrect[i]);
          return (
            <li
              key={id}
              draggable={!locked}
              onDragStart={(e) => {
                // Some webviews only complete a drag that carries data.
                e.dataTransfer.setData("text/plain", id);
                e.dataTransfer.effectAllowed = "move";
                setDragIdx(i);
              }}
              onDragOver={(e) => {
                if (!locked) {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  if (dragOverIdx !== i) setDragOverIdx(i);
                }
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null) && dragOverIdx === i) {
                  setDragOverIdx(null);
                }
              }}
              onDrop={(e) => {
                e.preventDefault();
                dropOn(i);
              }}
              onDragEnd={() => {
                setDragIdx(null);
                setDragOverIdx(null);
              }}
              className={`${grade ? (ok ? "k-pass" : "k-fail") : ""} ${dragIdx === i ? "is-dragging" : ""} ${dragOverIdx === i && dragIdx !== i ? "is-drop-target" : ""}`.trim()}
            >
              <span className="k-order-pos tabular">{i + 1}</span>
              {!locked && (
                <span className="k-order-grip" aria-hidden="true">
                  <GripIcon size={14} />
                </span>
              )}
              <span className="k-order-text">{inlineCode(text(id) ?? "")}</span>
              {!locked && (
                <span className="k-row-actions">
                  <button
                    ref={(el) => {
                      if (el) upRefs.current.set(id, el);
                      else upRefs.current.delete(id);
                    }}
                    type="button"
                    className="k-icon-btn-sm"
                    aria-label={`Move ${plainText(text(id) ?? "")} up`}
                    disabled={i === 0}
                    onClick={() => move(i, -1)}
                  >
                    <ArrowUpIcon size={13} />
                  </button>
                  <button
                    ref={(el) => {
                      if (el) downRefs.current.set(id, el);
                      else downRefs.current.delete(id);
                    }}
                    type="button"
                    className="k-icon-btn-sm"
                    aria-label={`Move ${plainText(text(id) ?? "")} down`}
                    disabled={i === order.length - 1}
                    onClick={() => move(i, 1)}
                  >
                    <ArrowDownIcon size={13} />
                  </button>
                </span>
              )}
              {grade && <RowStatus ok={ok} />}
              {grade && !ok && (
                <small className="k-row-verdict">Should be: {inlineCode(text(item.correctOrder[i]!) ?? "")}</small>
              )}
            </li>
          );
        })}
      </ol>
      {mode === "exam" && !value && (
        <div className="k-item-foot">
          <span className="k-muted-text">Reorder steps or confirm the initial order</span>
          <button type="button" className="k-btn k-btn-secondary" onClick={() => onChange({ order })}>
            Keep this order
          </button>
        </div>
      )}
      {mode === "practice" && !grade && (
        <CheckFooter disabled={false} onClick={() => submit({ order })} />
      )}
    </div>
  );
}

function FirewallBody({ item, mode, value, onChange, grade, submit }: BodyProps<"pbq.firewall">) {
  const rules: FirewallRule[] = value?.rules ?? [{ ...EMPTY_RULE }];
  const locked = mode === "review" || !!grade;
  return (
    <>
      <FirewallEditor
        item={item}
        rules={rules}
        onChange={(next) => onChange({ rules: next })}
        grade={grade}
        locked={locked}
      />
      {mode === "practice" && !grade && (
        <CheckFooter disabled={rules.length === 0} onClick={() => submit({ rules })} />
      )}
    </>
  );
}

function ConfigBody({ item, mode, value, onChange, grade, submit }: BodyProps<"pbq.config">) {
  const selections = value?.selections ?? {};
  const locked = mode === "review" || !!grade;
  const complete = item.fields.every((f) => selections[f.id]);
  const uid = useId();
  return (
    <div className="k-config">
      <p className="k-scenario">{inlineCode(item.scenario)}</p>
      <section className="k-config-panel" aria-label={item.panelTitle}>
        <header className="k-config-title">{item.panelTitle}</header>
        <div className="k-config-fields">
          {item.fields.map((f, idx) => {
            const ok = Boolean(grade?.perField[f.id]);
            return (
              <div key={f.id} className={`k-config-row ${grade ? (ok ? "k-pass" : "k-fail") : ""}`}>
                <label>
                  <span id={`${uid}-${idx}`}>{f.label}</span>
                  <Select
                    variant="inline"
                    aria-labelledby={`${uid}-${idx}`}
                    placeholder="Select setting…"
                    value={selections[f.id] ?? ""}
                    disabled={locked}
                    tone={grade ? (ok ? "pass" : "fail") : undefined}
                    options={f.options.map((opt) => ({ value: opt, label: opt }))}
                    onChange={(v) => onChange({ selections: { ...selections, [f.id]: v } })}
                  />
                </label>
                {grade && (
                  <div className="k-row-feedback">
                    <RowStatus ok={ok} />
                    <small className="k-config-why">
                      {!ok && <strong>Accepted: {f.accepted.join(" or ")}. </strong>}
                      {inlineCode(f.why)}
                    </small>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>
      {mode === "practice" && !grade && (
        <CheckFooter disabled={!complete} onClick={() => submit({ selections })} />
      )}
    </div>
  );
}

function LogBody({ item, mode, value, onChange, grade, submit }: BodyProps<"pbq.log">) {
  const answers = value?.answers ?? {};
  const uid = useId();
  const locked = mode === "review" || !!grade;
  const complete = item.questions.every((q) => (answers[q.id] ?? "").trim() !== "");
  const logLines = item.artifact.split(/\r?\n/);

  return (
    <div className="k-log">
      <p className="k-scenario">{inlineCode(item.scenario)}</p>
      <section className="k-artifact" aria-label={item.artifactTitle}>
        <header className="k-config-title">{item.artifactTitle}</header>
        <pre className="k-artifact-code" tabIndex={0} aria-label={`${item.artifactTitle} log output`}>
          {logLines.map((line, i) => (
            <div key={i} className="k-log-line">
              <span className="k-log-num tabular">{i + 1}</span>
              <code>{line}</code>
            </div>
          ))}
        </pre>
      </section>

      <div className="k-config-fields k-log-questions">
        {item.questions.map((q, idx) => {
          const ok = Boolean(grade?.perQuestion[q.id]);
          return (
            <div key={q.id} className={`k-config-row ${grade ? (ok ? "k-pass" : "k-fail") : ""}`}>
              <label>
                <span id={`${uid}-${idx}`}>{inlineCode(q.prompt)}</span>
                {q.options ? (
                  <Select
                    variant="inline"
                    aria-labelledby={`${uid}-${idx}`}
                    placeholder="Choose…"
                    value={answers[q.id] ?? ""}
                    disabled={locked}
                    tone={grade ? (ok ? "pass" : "fail") : undefined}
                    options={q.options.map((opt) => ({ value: opt, label: opt }))}
                    onChange={(v) => onChange({ answers: { ...answers, [q.id]: v } })}
                  />
                ) : (
                  <input
                    value={answers[q.id] ?? ""}
                    disabled={locked}
                    aria-invalid={grade && !ok ? true : undefined}
                    placeholder={safePlaceholder(q.placeholder, q.accepted, "Enter value…")}
                    onChange={(e) => onChange({ answers: { ...answers, [q.id]: e.target.value } })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !locked && mode === "practice" && complete) {
                        e.preventDefault();
                        submit({ answers });
                      }
                    }}
                  />
                )}
              </label>
              {grade && (
                <div className="k-row-feedback">
                  <RowStatus ok={ok} />
                  <small className="k-config-why">
                    {!ok && <strong>Accepted: {q.accepted.join(" or ")}. </strong>}
                    {inlineCode(q.why)}
                  </small>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {mode === "practice" && !grade && <CheckFooter disabled={!complete} onClick={() => submit({ answers })} />}
    </div>
  );
}

function TopologyBody({ item, mode, value, onChange, grade, submit }: BodyProps<"pbq.topology">) {
  const placements = value?.placements ?? {};
  const locked = mode === "review" || !!grade;
  const [dragOverSlot, setDragOverSlot] = useState<string | null>(null);
  const allSlots = item.zones.flatMap((z) => z.slots);
  const complete = allSlots.every((s) => Boolean(placements[s.id]));
  const deviceLabel = (id: string) => item.devices.find((d) => d.id === id)?.text ?? id;
  const uid = useId();
  const deviceOptions = item.devices.map((dev) => ({
    value: dev.id,
    label: inlineCode(dev.text),
    textValue: plainText(dev.text),
  }));

  return (
    <div className="k-topo">
      <p className="k-scenario">{inlineCode(item.scenario)}</p>

      <div className="k-topo-palette" role="group" aria-label="Available appliances">
        <span className="k-muted-text">Drag a device onto a slot or pick from the menu:</span>
        <div className="k-topo-chips">
          {item.devices.map((dev) => (
            <span
              key={dev.id}
              className="k-topo-chip"
              draggable={!locked}
              onDragStart={(e) => {
                e.dataTransfer.setData("text/plain", dev.id);
                e.dataTransfer.effectAllowed = "copy";
              }}
              onDragEnd={() => setDragOverSlot(null)}
            >
              <GripIcon size={12} />
              <span>{inlineCode(dev.text)}</span>
            </span>
          ))}
        </div>
      </div>

      <div className="k-topo-zones">
        {item.zones.map((zone, zoneIdx) => (
          <section key={zone.id} className="k-topo-zone" aria-label={zone.name}>
            <header className="k-topo-zone-head">
              <strong>{zone.name}</strong>
              {zone.cidr && <code className="tabular">{zone.cidr}</code>}
            </header>
            <div className="k-topo-slots">
              {zone.slots.map((slot, slotIdx) => {
                const ok = Boolean(grade?.perSlot[slot.id]);
                const labelId = `${uid}-${zoneIdx}-${slotIdx}`;
                return (
                  <div
                    key={slot.id}
                    className={`k-topo-slot ${grade ? (ok ? "k-pass" : "k-fail") : ""} ${dragOverSlot === slot.id ? "is-drop-target" : ""}`.trim()}
                    onDragOver={(e) => {
                      if (!locked) {
                        e.preventDefault();
                        if (dragOverSlot !== slot.id) setDragOverSlot(slot.id);
                      }
                    }}
                    onDragLeave={(e) => {
                      if (!e.currentTarget.contains(e.relatedTarget as Node | null) && dragOverSlot === slot.id) {
                        setDragOverSlot(null);
                      }
                    }}
                    onDrop={(e) => {
                      if (locked) return;
                      e.preventDefault();
                      setDragOverSlot(null);
                      const devId = e.dataTransfer.getData("text/plain");
                      if (item.devices.some((d) => d.id === devId)) {
                        onChange({ placements: { ...placements, [slot.id]: devId } });
                      }
                    }}
                  >
                    <label>
                      <span id={labelId}>{slot.label}</span>
                      <Select
                        variant="inline"
                        aria-labelledby={labelId}
                        placeholder="Place appliance…"
                        value={placements[slot.id] ?? ""}
                        disabled={locked}
                        tone={grade ? (ok ? "pass" : "fail") : undefined}
                        options={deviceOptions}
                        onChange={(v) => onChange({ placements: { ...placements, [slot.id]: v } })}
                      />
                    </label>
                    {grade && (
                      <div className="k-row-feedback">
                        <RowStatus ok={ok} />
                        <small className="k-config-why">
                          {!ok && <strong>Accepted: {slot.accepted.map(deviceLabel).join(" or ")}. </strong>}
                          {inlineCode(slot.why)}
                        </small>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        ))}
      </div>

      {mode === "practice" && !grade && <CheckFooter disabled={!complete} onClick={() => submit({ placements })} />}
    </div>
  );
}

function TerminalBody({ item, mode, value, onChange, grade, submit }: BodyProps<"pbq.terminal">) {
  const history = value?.history ?? [];
  const answers = value?.answers ?? {};
  const uid = useId();
  const locked = mode === "review" || !!grade;
  const logRef = useRef<HTMLDivElement>(null);
  const cmdInputRef = useRef<HTMLInputElement>(null);
  const [cmdInput, setCmdInput] = useState("");
  const [histCursor, setHistCursor] = useState<number | null>(null);
  const [transcript, setTranscript] = useState<Array<{ cmd: string; output: string }>>(() =>
    history.map((c) => {
      const r = runTerminalCommand(item, c);
      return { cmd: c, output: r.output };
    }),
  );

  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [transcript]);

  const exec = (raw: string) => {
    const res = runTerminalCommand(item, raw);
    if (!res.command) return;
    if (res.clear) {
      setTranscript([]);
    } else {
      setTranscript((t) => [...t, { cmd: res.command, output: res.output }]);
    }
    const nextHistory = [...history, res.command];
    onChange({ history: nextHistory, answers });
    setCmdInput("");
    setHistCursor(null);
  };

  const complete = item.questions.every((q) => (answers[q.id] ?? "").trim() !== "");

  return (
    <div className="k-term">
      <p className="k-scenario">{inlineCode(item.scenario)}</p>

      <section className="k-terminal-box" aria-label="Simulated terminal">
        <header className="k-terminal-head">
          <span className="k-term-title">
            <TerminalIcon size={14} />
            <span>Simulated Shell · {item.promptLabel}</span>
          </span>
          {!locked && (
            <button
              type="button"
              className="k-term-help"
              onClick={() => {
                exec("help");
                cmdInputRef.current?.focus({ preventScroll: true });
              }}
            >
              help
            </button>
          )}
        </header>
        <div
          ref={logRef}
          className="k-terminal-log"
          tabIndex={0}
          role="log"
          aria-live="polite"
          aria-relevant="additions text"
          aria-label="Simulated terminal output"
        >
          {item.welcome && <pre className="k-term-out k-term-welcome">{item.welcome}</pre>}
          {transcript.map((entry, i) => (
            <div key={i} className="k-term-entry">
              <div className="k-term-cmd">
                <span className="k-term-prompt">{item.promptLabel}</span> <code>{entry.cmd}</code>
              </div>
              {entry.output && <pre className="k-term-out">{entry.output}</pre>}
            </div>
          ))}
        </div>
        {!locked && (
          <form
            className="k-term-input-row"
            onSubmit={(e) => {
              e.preventDefault();
              exec(cmdInput);
              cmdInputRef.current?.focus({ preventScroll: true });
            }}
          >
            <span className="k-term-prompt">{item.promptLabel}</span>
            <input
              ref={cmdInputRef}
              aria-label="Terminal command"
              placeholder='Type a command (or "help") and press Enter…'
              value={cmdInput}
              onChange={(e) => {
                setCmdInput(e.target.value);
                setHistCursor(null);
              }}
              onKeyDown={(e) => {
                if (history.length === 0) return;
                if (e.key === "ArrowUp") {
                  e.preventDefault();
                  const next = histCursor === null ? history.length - 1 : Math.max(0, histCursor - 1);
                  setHistCursor(next);
                  setCmdInput(history[next] ?? "");
                } else if (e.key === "ArrowDown") {
                  if (histCursor === null) return;
                  e.preventDefault();
                  if (histCursor >= history.length - 1) {
                    setHistCursor(null);
                    setCmdInput("");
                  } else {
                    const next = histCursor + 1;
                    setHistCursor(next);
                    setCmdInput(history[next] ?? "");
                  }
                }
              }}
            />
            <button type="submit">Run</button>
          </form>
        )}
      </section>

      {grade && item.requiredCommands.length > 0 && (
        <ul className="k-term-reqs">
          {item.requiredCommands.map((req) => {
            const ok = Boolean(grade.perCommand[req]);
            return (
              <li key={req} className={ok ? "k-pass" : "k-fail"}>
                {ok ? <CheckCircleIcon size={14} /> : <XCircleIcon size={14} />}
                <span>
                  Required command: <code>{req}</code>
                </span>
                <span className={`k-row-status ${ok ? "is-pass" : "is-fail"}`}>
                  {ok ? "Ran" : "Missing"}
                </span>
              </li>
            );
          })}
        </ul>
      )}

      <div className="k-config-fields k-log-questions">
        {item.questions.map((q, idx) => {
          const ok = Boolean(grade?.perQuestion[q.id]);
          return (
            <div key={q.id} className={`k-config-row ${grade ? (ok ? "k-pass" : "k-fail") : ""}`}>
              <label>
                <span id={`${uid}-${idx}`}>{inlineCode(q.prompt)}</span>
                {q.options ? (
                  <Select
                    variant="inline"
                    aria-labelledby={`${uid}-${idx}`}
                    placeholder="Choose…"
                    value={answers[q.id] ?? ""}
                    disabled={locked}
                    tone={grade ? (ok ? "pass" : "fail") : undefined}
                    options={q.options.map((opt) => ({ value: opt, label: opt }))}
                    onChange={(v) => onChange({ history, answers: { ...answers, [q.id]: v } })}
                  />
                ) : (
                  <input
                    value={answers[q.id] ?? ""}
                    disabled={locked}
                    aria-invalid={grade && !ok ? true : undefined}
                    placeholder={safePlaceholder(q.placeholder, q.accepted, "Enter value…")}
                    onChange={(e) => onChange({ history, answers: { ...answers, [q.id]: e.target.value } })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !locked && mode === "practice" && complete) {
                        e.preventDefault();
                        submit({ history, answers });
                      }
                    }}
                  />
                )}
              </label>
              {grade && (
                <div className="k-row-feedback">
                  <RowStatus ok={ok} />
                  <small className="k-config-why">
                    {!ok && <strong>Accepted: {q.accepted.join(" or ")}. </strong>}
                    {inlineCode(q.why)}
                  </small>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {mode === "practice" && !grade && (
        <CheckFooter disabled={!complete} onClick={() => submit({ history, answers })} />
      )}
    </div>
  );
}

function HotspotBody({ item, mode, value, onChange, grade, submit }: BodyProps<"pbq.hotspot">) {
  const uid = useId();
  const assignments = value?.assignments ?? {};
  const labelOptions = item.labels.map((l) => ({ value: l.id, label: l.text }));
  const locked = mode === "review" || !!grade;
  const [focusedPin, setFocusedPin] = useState<string | null>(item.hotspots[0]?.id ?? null);
  const complete = item.hotspots.every((h) => Boolean(assignments[h.id]));
  const labelText = (id: string) => item.labels.find((l) => l.id === id)?.text ?? id;

  return (
    <div className="k-hotspot">
      <p className="k-scenario">{inlineCode(item.scenario)}</p>

      <section className="k-diagram-wrap" aria-label={item.diagramTitle}>
        <header className="k-config-title">{item.diagramTitle}</header>
        <svg
          className="k-diagram-svg"
          viewBox={`0 0 ${item.viewBox.width} ${item.viewBox.height}`}
          role="group"
          aria-label={item.diagramTitle}
        >
          <title>{item.diagramTitle}</title>
          {item.shapes.map((s, idx) => (
            <g key={idx}>
              <rect
                x={s.x}
                y={s.y}
                width={s.w}
                height={s.h}
                rx={s.tone === "board" ? 10 : 4}
                className={`k-svg-shape k-svg-${s.tone}`}
              />
              {s.label && (
                <text
                  x={s.x + s.w / 2}
                  y={s.tone === "board" || s.h >= 140 ? s.y + 18 : s.y + s.h / 2 + 4}
                  textAnchor="middle"
                  className="k-svg-label"
                >
                  {s.label}
                </text>
              )}
            </g>
          ))}
          {item.hotspots.map((h) => {
            const ok = Boolean(grade?.perHotspot[h.id]);
            const assignedId = assignments[h.id];
            const assigned = Boolean(assignedId);
            const assignedLabel = assignedId ? labelText(assignedId) : "unassigned";
            const gradeLabel = grade ? (ok ? ", correct" : ", incorrect") : "";
            const selectId = `${uid}-pin-${h.id}`;
            const pinClass = grade
              ? ok
                ? "k-pin-pass"
                : "k-pin-fail"
              : focusedPin === h.id
                ? "k-pin-active"
                : assigned
                  ? "k-pin-set"
                  : "k-pin-idle";
            return (
              <g
                key={h.id}
                role="button"
                tabIndex={0}
                aria-pressed={focusedPin === h.id}
                aria-label={`Pin ${h.marker}, ${assignedLabel}${gradeLabel}`}
                className={`k-svg-pin ${pinClass}`}
                onClick={() => setFocusedPin(h.id)}
                onFocus={() => setFocusedPin(h.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setFocusedPin(h.id);
                    document.getElementById(selectId)?.focus();
                  }
                }}
                style={{ cursor: "pointer" }}
              >
                <circle cx={h.x} cy={h.y} r={14} />
                <text x={h.x} y={h.y + 4} textAnchor="middle" aria-hidden="true">
                  {h.marker}
                </text>
                {grade && (
                  <g className={`k-pin-badge ${ok ? "is-pass" : "is-fail"}`} aria-hidden="true">
                    <circle cx={h.x + 11} cy={h.y - 11} r={6} />
                    <text x={h.x + 11} y={h.y - 8} textAnchor="middle">
                      {ok ? "✓" : "×"}
                    </text>
                  </g>
                )}
              </g>
            );
          })}
        </svg>
      </section>

      <div className="k-config-fields k-log-questions">
        {item.hotspots.map((h) => {
          const ok = Boolean(grade?.perHotspot[h.id]);
          const selectId = `${uid}-pin-${h.id}`;
          return (
            <div
              key={h.id}
              className={`k-config-row ${grade ? (ok ? "k-pass" : "k-fail") : focusedPin === h.id ? "k-opt-selected" : ""}`}
              onClick={() => setFocusedPin(h.id)}
            >
              <label>
                <span>
                  Pin <strong>{h.marker}</strong>
                </span>
                <Select
                  id={selectId}
                  variant="inline"
                  aria-label={`Pin ${h.marker} component`}
                  placeholder="Identify component…"
                  value={assignments[h.id] ?? ""}
                  disabled={locked}
                  tone={grade ? (ok ? "pass" : "fail") : undefined}
                  onFocus={() => setFocusedPin(h.id)}
                  options={labelOptions}
                  onChange={(v) => onChange({ assignments: { ...assignments, [h.id]: v } })}
                />
              </label>
              {grade && (
                <div className="k-row-feedback">
                  <RowStatus ok={ok} />
                  <small className="k-config-why">
                    {!ok && <strong>Accepted: {h.accepted.map(labelText).join(" or ")}. </strong>}
                    {inlineCode(h.why)}
                  </small>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {mode === "practice" && !grade && (
        <CheckFooter disabled={!complete} onClick={() => submit({ assignments })} />
      )}
    </div>
  );
}

function choiceClass(grade: Grade | null, isAnswer: boolean, isPicked: boolean): string {
  if (!grade) return isPicked ? "k-choice k-opt-selected" : "k-choice";
  if (isAnswer && isPicked) return "k-choice k-opt-right";
  if (isAnswer && !isPicked) return "k-choice k-opt-missed";
  return isPicked ? "k-choice k-opt-wrong" : "k-choice k-opt-tempting";
}
