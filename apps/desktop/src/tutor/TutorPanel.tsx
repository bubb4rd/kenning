import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ModelBrandId } from "@kenning/ai";
import { TYPE_LABEL } from "@kenning/core";
import {
  AlertCircleIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  Button,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronUpDownIcon,
  CloseIcon,
  GearIcon,
  InlineMarkdown,
  Kbd,
  KenningMark,
  LightbulbIcon,
  parseUserError,
  RefreshIcon,
  ShieldCheckIcon,
  SparkleIcon,
  Tooltip,
  useToast,
} from "@kenning/ui";
import { BrandGlyph } from "../ProviderBrandLogos.tsx";
import { MAX_PANEL_WIDTH, MIN_PANEL_WIDTH, useTutor, type TutorMessage } from "./TutorContext.tsx";
import { TutorMessageBody } from "./TutorMessageBody.tsx";
import { TutorThinkingStatus } from "./TutorThinkingStatus.tsx";
import {
  buildAttemptBadge,
  buildContextMentions,
  buildContextPromptChips,
  buildSlashCommands,
  getTutorMode,
  itemStemPreview,
} from "./tutorPrompts.ts";

function CopyGlyph({ size = 13 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
      <path d="M3.5 10.5H3a1.5 1.5 0 0 1-1.5-1.5V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5" />
    </svg>
  );
}

function ModelAvatar({
  brand,
  size = 13,
  framed = true,
}: {
  brand?: ModelBrandId | null;
  size?: number;
  framed?: boolean;
}) {
  const glyph = brand ? <BrandGlyph brand={brand} size={size} /> : <KenningMark size={size} />;
  if (!framed) return glyph;
  return (
    <span className="tp-brand-tile" data-brand={brand ?? undefined} aria-hidden="true">
      {glyph}
    </span>
  );
}

/**
 * Toolbar button + global Cmd/Ctrl+J shortcut to toggle the docked AI Tutor panel.
 * Automatically hidden in No-AI mode or during a live timed exam simulation.
 */
export function ToolbarTutorToggle({
  modGlyph,
  hidden,
}: {
  modGlyph: string;
  hidden?: boolean;
}) {
  const { open, toggleOpen, aiConfig, messages } = useTutor();
  const isHidden = Boolean(hidden || aiConfig.noAiMode);

  useEffect(() => {
    if (isHidden) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      if (e.key.toLowerCase() !== "j") return;
      if (document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      toggleOpen();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isHidden, toggleOpen]);

  if (isHidden) return null;

  return (
    <Tooltip content={open ? "Hide AI Tutor" : "Open AI Tutor"} kbd={`${modGlyph}J`} placement="bottom">
      <button
        type="button"
        className={`toolbar-tutor-btn ${open ? "is-active" : ""}`.trim()}
        aria-expanded={open}
        aria-label={open ? "Hide AI Tutor" : "Open AI Tutor"}
        aria-keyshortcuts="Meta+J Control+J"
        onClick={toggleOpen}
      >
        <SparkleIcon size={14} />
        <span>Tutor</span>
        {!open && messages.length > 0 ? (
          <span className="toolbar-tutor-count tabular">{messages.length}</span>
        ) : (
          /* tells-ok: fake-shortcut Cmd+J toggles TutorPanel via global keydown listener above */
          <Kbd small decorative>
            {modGlyph}J
          </Kbd>
        )}
      </button>
    </Tooltip>
  );
}

type PickerMode = "slash" | "mention" | "model" | null;

/**
 * Docked right-hand AI Study Tutor chat panel.
 * Open editorial assistant turns with real provider brand logo + versioned model identity,
 * collapsible single-line context bar, structured Pick-vs-Key & Exam Trap cards with
 * cross-pane choice highlighting & Q# jumps, and a rich composer with `@`, `/`, and inline model switcher.
 */
export function TutorPanel() {
  const {
    open,
    setOpen,
    panelWidth,
    setPanelWidth,
    providerId,
    providerLabel,
    providerBrand,
    activeModelOptionId,
    modelOptions,
    selectModel,
    previewMode,
    enablePreviewMode,
    canChat,
    onOpenSettings,
    itemContext,
    examContext,
    activeScope,
    setActiveScope,
    activeContext,
    highlightedChoiceIndex,
    setHighlightedChoiceIndex,
    jumpToExamQuestion,
    messages,
    busy,
    error,
    sendMessage,
    regenerateLastResponse,
    clearThread,
  } = useTutor();

  const [draft, setDraft] = useState("");
  const [resizing, setResizing] = useState(false);
  const [contextExpanded, setContextExpanded] = useState(false);
  const [pickerMode, setPickerMode] = useState<PickerMode>(null);
  const [pickerIndex, setPickerIndex] = useState(0);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [showScrollBtn, setShowScrollBtn] = useState(false);
  const [lastFailedPrompt, setLastFailedPrompt] = useState<string | null>(null);
  const { pushToast } = useToast();

  const scrollRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const composerFormRef = useRef<HTMLFormElement>(null);
  const dragStartRef = useRef<{ x: number; width: number } | null>(null);

  // Focus composer when opening the panel or when chat first becomes available (not on every item switch).
  const hasContext = Boolean(activeContext);
  useEffect(() => {
    if (!open || !canChat || !hasContext) return;
    const raf = requestAnimationFrame(() => composerRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(raf);
  }, [open, canChat, hasContext]);

  // Collapse detail drawer and popovers when switching study items.
  useEffect(() => {
    setContextExpanded(false);
    setPickerMode(null);
    setLastFailedPrompt(null);
  }, [activeContext?.contextKey]);

  // Dismiss any open composer popover on outside click.
  useEffect(() => {
    if (!pickerMode) return;
    const onPointerDown = (e: PointerEvent) => {
      if (composerFormRef.current && !composerFormRef.current.contains(e.target as Node)) {
        setPickerMode(null);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [pickerMode]);

  // Keep latest message / thinking indicator scrolled into view.
  useEffect(() => {
    if (!open) return;
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    setShowScrollBtn(false);
  }, [open, messages.length, busy, activeContext?.contextKey]);

  // Auto-grow composer textarea height cleanly.
  useEffect(() => {
    const ta = composerRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(124, Math.max(36, ta.scrollHeight))}px`;
  }, [draft, open]);

  // Pointer drag resize on the panel's left hairline divider.
  useEffect(() => {
    if (!resizing) return;
    const onMove = (e: PointerEvent) => {
      if (!dragStartRef.current) return;
      const delta = dragStartRef.current.x - e.clientX;
      setPanelWidth(dragStartRef.current.width + delta);
    };
    const onUp = () => {
      setResizing(false);
      dragStartRef.current = null;
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [resizing, setPanelWidth]);

  const promptChips = useMemo(
    () => (activeContext ? buildContextPromptChips(activeContext) : []),
    [activeContext],
  );

  const slashCommands = useMemo(
    () => (activeContext ? buildSlashCommands(activeContext) : []),
    [activeContext],
  );

  const contextMentions = useMemo(
    () => (activeContext ? buildContextMentions(activeContext) : []),
    [activeContext],
  );

  const attemptBadge = useMemo(() => {
    if (!activeContext || activeContext.kind !== "item") return null;
    return buildAttemptBadge(activeContext.item, activeContext.lastGrade, activeContext.lastResponse);
  }, [activeContext]);

  // Filter slash / mention picker entries when typing directly in the composer.
  const slashQuery = draft.startsWith("/") ? draft.slice(1).trim().toLowerCase() : "";
  const filteredSlash = useMemo(
    () =>
      slashQuery
        ? slashCommands.filter(
            (c) =>
              c.command.toLowerCase().includes(slashQuery) ||
              c.label.toLowerCase().includes(slashQuery),
          )
        : slashCommands,
    [slashCommands, slashQuery],
  );

  const mentionMatch = draft.match(/(?:^|\s)@([^\s]*)$/);
  const mentionQuery = mentionMatch ? (mentionMatch[1] ?? "").toLowerCase() : "";
  const filteredMentions = useMemo(
    () =>
      mentionQuery
        ? contextMentions.filter(
            (m) =>
              m.token.toLowerCase().includes(mentionQuery) ||
              m.label.toLowerCase().includes(mentionQuery) ||
              m.detail.toLowerCase().includes(mentionQuery),
          )
        : contextMentions,
    [contextMentions, mentionQuery],
  );

  // Sync cross-pane choice highlight with the active `@Choice` item in the mention popover.
  useEffect(() => {
    if (pickerMode !== "mention") {
      setHighlightedChoiceIndex(null);
      return;
    }
    const activeMention = filteredMentions[pickerIndex];
    if (typeof activeMention?.choiceIndex === "number") {
      setHighlightedChoiceIndex(activeMention.choiceIndex);
    } else {
      setHighlightedChoiceIndex(null);
    }
    return () => setHighlightedChoiceIndex(null);
  }, [pickerMode, pickerIndex, filteredMentions, setHighlightedChoiceIndex]);

  const keepScrollPinned = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distanceFromBottom < 96) {
      el.scrollTop = el.scrollHeight;
    }
  }, []);

  if (!open) return null;

  const mode = activeContext ? getTutorMode(activeContext) : null;
  const hasBothScopes = Boolean(examContext && itemContext);
  const activeModelDisplay = providerLabel ?? "Kenning Preview";

  const activePickerCount =
    pickerMode === "slash"
      ? filteredSlash.length
      : pickerMode === "mention"
        ? filteredMentions.length
        : 0;

  const handleCopyMessage = async (msg: TutorMessage) => {
    const parts = [msg.text];
    if (msg.examTrap) parts.push(`Exam trap: ${msg.examTrap}`);
    if (msg.takeaway) parts.push(`Key takeaway: ${msg.takeaway}`);
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error("Clipboard API unavailable");
      }
      await navigator.clipboard.writeText(parts.join("\n\n"));
      setCopiedId(msg.id);
      window.setTimeout(() => {
        setCopiedId((cur) => (cur === msg.id ? null : cur));
      }, 1500);
    } catch {
      pushToast({
        id: "tutor-copy-error",
        tone: "warning",
        title: "Could not copy message",
        hint: "Clipboard access is unavailable in this environment.",
      });
    }
  };

  const applySlashCommand = (cmd: (typeof slashCommands)[number]) => {
    setDraft("");
    setPickerMode(null);
    void sendMessage(cmd.prompt);
  };

  const applyMention = (mention: (typeof contextMentions)[number]) => {
    setDraft((prev) => {
      if (/(?:^|\s)@[^\s]*$/.test(prev)) {
        return prev.replace(/(^|\s)@[^\s]*$/, `$1${mention.token} `);
      }
      const sep = prev.length === 0 || /\s$/.test(prev) ? "" : " ";
      return `${prev}${sep}${mention.token} `;
    });
    setPickerMode(null);
    composerRef.current?.focus();
  };

  const handleDraftChange = (next: string) => {
    if (busy) return;
    setDraft(next);
    if (next.startsWith("/") && !next.includes(" ")) {
      setPickerMode("slash");
      setPickerIndex(0);
    } else if (/(?:^|\s)@[^\s]*$/.test(next)) {
      setPickerMode("mention");
      setPickerIndex(0);
    } else if (pickerMode) {
      setPickerMode(null);
    }
  };

  const handleSubmit = () => {
    if (busy || !canChat || !activeContext || !draft.trim()) return;
    const text = draft.trim();
    const matchedSlash = slashCommands.find((c) => c.command === text.toLowerCase());
    const promptToSend = matchedSlash ? matchedSlash.prompt : text;
    setDraft("");
    setPickerMode(null);
    setLastFailedPrompt(null);
    void sendMessage(promptToSend).then((ok) => {
      if (!ok) {
        setLastFailedPrompt(promptToSend);
        setDraft((cur) => (cur.trim() ? cur : text));
      }
    });
  };

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setShowScrollBtn(distanceFromBottom > 72);
  };

  const scrollToLatest = () => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  };

  const emptyGreeting = (() => {
    if (!activeContext) {
      return "Open a question in Practice, Drill, Review, Learn, or an Exam Report to chat side-by-side.";
    }
    switch (mode) {
      case "pre_answer":
        return "Stuck on the wording or a concept? Ask me anything and I will clarify without spoiling the answer.";
      case "post_miss":
        return "Let's pinpoint why your answer missed and lock in a clean decision rule for exam day.";
      case "post_correct":
        return "Clean solve. Pressure-test why the distractors fail or try a quick scenario twist.";
      case "exam_debrief":
        return "Ask me to diagnose patterns across your missed questions or build a targeted drill plan.";
      default:
        return "Ask anything about what you're studying right now.";
    }
  })();

  const latestUserQuestion = [...messages].reverse().find((m) => m.role === "user")?.text;

  const composerPlaceholder = !activeContext
    ? "Open a question or exam report to ask…"
    : mode === "exam_debrief"
      ? "Ask about your misses, @ a domain, / for quick asks"
      : "Ask a question, @ a choice, / for quick asks";

  const latestTutorMsg = [...messages].reverse().find((m) => m.role === "tutor");
  const modeAdvanced = Boolean(
    activeContext &&
      mode &&
      !busy &&
      messages.length > 0 &&
      latestTutorMsg?.mode &&
      latestTutorMsg.mode !== mode &&
      promptChips.length > 0,
  );
  const transitionLabel =
    mode === "post_miss"
      ? "Answer checked · Unpack this miss"
      : mode === "post_correct"
        ? "Answer checked · Go deeper"
        : "Context updated";

  return (
    <>
      <button
        type="button"
        className="tutor-scrim"
        aria-label="Close AI Tutor"
        tabIndex={-1}
        onClick={() => setOpen(false)}
      />
      <aside
        className={`tutor-panel ${resizing ? "is-resizing" : ""}`.trim()}
        style={{ width: panelWidth }}
        aria-label="AI Study Tutor"
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.defaultPrevented) {
          e.preventDefault();
          e.stopPropagation();
          if (pickerMode) {
            setPickerMode(null);
          } else {
            setOpen(false);
          }
        }
      }}
    >
      <div
        className="tp-resize-handle"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize AI Tutor panel"
        aria-valuemin={MIN_PANEL_WIDTH}
        aria-valuemax={MAX_PANEL_WIDTH}
        aria-valuenow={panelWidth}
        tabIndex={0}
        onPointerDown={(e) => {
          e.preventDefault();
          dragStartRef.current = { x: e.clientX, width: panelWidth };
          setResizing(true);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") {
            e.preventDefault();
            setPanelWidth(panelWidth + 24);
          } else if (e.key === "ArrowRight") {
            e.preventDefault();
            setPanelWidth(panelWidth - 24);
          }
        }}
      />

      {/* 1. Compact Context Header Bar (1-line collapsible strip + actions) */}
      <header className="tp-top">
        <div className="tp-top-row">
          {hasBothScopes ? (
            <div className="tp-scope-switch" role="tablist" aria-label="Tutor scope">
              <button
                type="button"
                role="tab"
                aria-selected={activeScope === "exam"}
                className={`tp-scope-tab ${activeScope === "exam" ? "is-active" : ""}`.trim()}
                onClick={() => setActiveScope("exam")}
              >
                Whole exam
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeScope === "item"}
                className={`tp-scope-tab ${activeScope === "item" ? "is-active" : ""}`.trim()}
                onClick={() => setActiveScope("item")}
              >
                {itemContext?.surfaceLabel.replace(/^Exam Report · /, "") ?? "Selected question"}
              </button>
            </div>
          ) : activeContext ? (
            <button
              type="button"
              className={`tp-context-strip ${contextExpanded ? "is-expanded" : ""}`.trim()}
              aria-expanded={contextExpanded}
              onClick={() => setContextExpanded((v) => !v)}
            >
              {activeContext.kind === "item" && attemptBadge ? (
                <>
                  <span className={`tp-state-pill is-${attemptBadge.tone}`}>
                    {attemptBadge.tone === "spoiler" && <ShieldCheckIcon size={11} />}
                    <span>{attemptBadge.label}</span>
                  </span>
                  <span className="tp-strip-summary tabular">
                    {attemptBadge.detail && attemptBadge.tone !== "spoiler"
                      ? attemptBadge.detail
                      : activeContext.item.objectives.length > 0
                        ? `Obj ${activeContext.item.objectives.join(", ")}`
                        : TYPE_LABEL[activeContext.item.type]}
                  </span>
                </>
              ) : activeContext.kind === "exam" ? (
                <>
                  <span className={`tp-state-pill ${activeContext.report.passed ? "is-correct" : "is-miss"}`}>
                    <span>
                      {activeContext.report.estimatedScaledScore}/{activeContext.report.scaleMax}
                    </span>
                  </span>
                  <span className="tp-strip-summary tabular">
                    {activeContext.report.items.filter((r) => !r.grade.correct).length} missed ·{" "}
                    {activeContext.session.examCode}
                  </span>
                </>
              ) : null}
              <ChevronDownIcon size={13} className="tp-strip-chev" />
            </button>
          ) : (
            <div className="tp-head-fallback">
              <SparkleIcon size={14} />
              <span>AI Tutor</span>
            </div>
          )}

          <div className="tp-head-actions">
            {messages.length > 0 && (
              <Tooltip content="Clear conversation" placement="bottom">
                <button
                  type="button"
                  className="k-icon-btn tp-icon-btn"
                  aria-label="Clear this conversation"
                  onClick={clearThread}
                >
                  <RefreshIcon size={13} />
                </button>
              </Tooltip>
            )}
            <Tooltip content="Close Tutor" kbd="Esc" placement="bottom">
              <button
                type="button"
                className="k-icon-btn tp-icon-btn"
                aria-label="Close AI Tutor"
                onClick={() => setOpen(false)}
              >
                <CloseIcon size={15} />
              </button>
            </Tooltip>
          </div>
        </div>

        {/* Slim secondary context line when both scopes (Exam + Q#) are mounted */}
        {hasBothScopes && activeContext && (
          <button
            type="button"
            className={`tp-context-substrip ${contextExpanded ? "is-expanded" : ""}`.trim()}
            aria-expanded={contextExpanded}
            onClick={() => setContextExpanded((v) => !v)}
          >
            {activeContext.kind === "item" && attemptBadge ? (
              <>
                <span className={`tp-state-pill is-${attemptBadge.tone}`}>
                  <span>{attemptBadge.label}</span>
                </span>
                <span className="tp-strip-summary tabular">
                  {attemptBadge.detail ?? TYPE_LABEL[activeContext.item.type]}
                </span>
                {activeContext.item.objectives.length > 0 && (
                  <span className="tp-strip-obj tabular">Obj {activeContext.item.objectives[0]}</span>
                )}
              </>
            ) : activeContext.kind === "exam" ? (
              <>
                <span className={`tp-state-pill ${activeContext.report.passed ? "is-correct" : "is-miss"}`}>
                  <span>
                    {activeContext.report.passed ? "Passed" : "Needs review"} ·{" "}
                    {activeContext.report.estimatedScaledScore}/{activeContext.report.scaleMax}
                  </span>
                </span>
                <span className="tp-strip-summary tabular">
                  {activeContext.report.items.filter((r) => !r.grade.correct).length} missed of{" "}
                  {activeContext.report.totalItems}
                </span>
              </>
            ) : null}
            <ChevronDownIcon size={13} className="tp-strip-chev" />
          </button>
        )}

        {/* Expandable stem / exam detail drawer */}
        {contextExpanded && activeContext && (
          <div className="tp-context-drawer">
            {activeContext.kind === "item" ? (
              <>
                <p className="tp-context-meta">
                  <span>{TYPE_LABEL[activeContext.item.type]}</span>
                  {activeContext.item.objectives.length > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="tabular">Obj {activeContext.item.objectives.join(", ")}</span>
                    </>
                  )}
                </p>
                <p className="tp-context-stem">{itemStemPreview(activeContext.item, 180)}</p>
              </>
            ) : (
              <p className="tp-context-meta">
                <span>{activeContext.pack.title}</span>
                <span aria-hidden="true">·</span>
                <span className="tabular">{activeContext.session.examCode}</span>
                <span aria-hidden="true">·</span>
                <span className="tabular">{Math.round(activeContext.report.rawScore * 100)}% raw</span>
              </p>
            )}
          </div>
        )}
      </header>

      {/* 2. Scrollable Open Chat Stream */}
      <div className="tp-stream-wrap">
        <div
          ref={scrollRef}
          className="tp-scroll"
          role="log"
          aria-live="polite"
          aria-relevant="additions text"
          aria-label="AI Tutor conversation"
          onScroll={handleScroll}
        >
          {!canChat ? (
            <div className="tp-connect-card">
              <span className="tp-connect-icon" aria-hidden="true">
                <SparkleIcon size={18} />
              </span>
              <h3>Connect an AI provider</h3>
              <p className="k-muted-text">
                Ask grounded follow-ups about any question, compare distractors, or debrief exam misses right beside your study card.
              </p>
              <div className="tp-connect-actions">
                <Button variant="primary" size="sm" icon={<GearIcon size={13} />} onClick={onOpenSettings}>
                  Connect AI in Settings
                </Button>
                <Button variant="secondary" size="sm" onClick={enablePreviewMode}>
                  Try interactive preview
                </Button>
              </div>
            </div>
          ) : !activeContext ? (
            <div className="tp-empty-state">
              <p className="tp-empty-lead">{emptyGreeting}</p>
            </div>
          ) : messages.length === 0 && !busy ? (
            <div className="tp-empty-state">
              <div className="tp-empty-identity">
                <ModelAvatar brand={providerBrand} size={15} />
                <div className="tp-empty-id-text">
                  <span className="tp-empty-model">{activeModelDisplay}</span>
                  <span className="tp-empty-sub">
                    {providerId ? "Grounded in your active question" : "Interactive preview · pack-grounded"}
                  </span>
                </div>
              </div>
              <p className="tp-empty-lead">{emptyGreeting}</p>
              <div className="tp-starter-list" role="group" aria-label="One-click starter prompts">
                {promptChips.map((chip) => (
                  <button
                    key={chip.id}
                    type="button"
                    className={`tp-starter-card ${chip.emphasis === "primary" ? "is-primary" : ""}`.trim()}
                    onClick={() => void sendMessage(chip.prompt)}
                  >
                    <span className="tp-starter-title">{chip.label}</span>
                    <span className="tp-starter-hint">{chip.hint}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="tp-thread">
              {messages.map((m, idx) => {
                const isLatestTutor = m.role === "tutor" && idx === messages.length - 1 && !busy;
                if (m.role === "user") {
                  return (
                    <div key={m.id} className="tp-msg-user">
                      <p className="tp-msg-user-text">{m.text}</p>
                      {m.contextNote && (
                        <span className="tp-msg-user-note">
                          <CheckIcon size={11} />
                          <span>{m.contextNote}</span>
                        </span>
                      )}
                    </div>
                  );
                }
                return (
                  <article key={m.id} className="tp-msg-assistant">
                    <header className="tp-turn-head">
                      <div className="tp-turn-sender">
                        <ModelAvatar brand={m.modelBrand} size={13} />
                        <span className="tp-turn-model">{m.modelLabel ?? activeModelDisplay}</span>
                        <time className="tp-turn-time tabular">{m.timestamp}</time>
                        {m.isPreview && <span className="tp-turn-badge">Preview</span>}
                      </div>

                      <div className="tp-turn-actions">
                        <Tooltip content={copiedId === m.id ? "Copied" : "Copy reply"} placement="top">
                          <button
                            type="button"
                            className="tp-turn-btn"
                            aria-label="Copy response"
                            onClick={() => void handleCopyMessage(m)}
                          >
                            {copiedId === m.id ? <CheckIcon size={13} /> : <CopyGlyph size={13} />}
                          </button>
                        </Tooltip>
                        {isLatestTutor && (
                          <Tooltip content="Regenerate reply" placement="top">
                            <button
                              type="button"
                              className="tp-turn-btn"
                              aria-label="Regenerate response"
                              onClick={() => void regenerateLastResponse()}
                            >
                              <RefreshIcon size={13} />
                            </button>
                          </Tooltip>
                        )}
                      </div>
                    </header>

                    <TutorMessageBody content={m.text} className="tp-msg-md" />

                    {/* Structured Pick-vs-Key / Domain Gap Comparison Card */}
                    {m.comparison && m.comparison.length > 0 && (
                      <div className="tp-compare-card" role="list" aria-label="Structured breakdown">
                        {m.comparison.map((row) => {
                          const hasChoiceLink = typeof row.choiceIndex === "number";
                          const isHighlighted = hasChoiceLink && highlightedChoiceIndex === row.choiceIndex;
                          return (
                            <div
                              key={`${row.badge}-${row.title}`}
                              className={`tp-compare-row is-${row.status} ${hasChoiceLink ? "is-linkable" : ""} ${isHighlighted ? "is-highlighted" : ""}`.trim()}
                              role="listitem"
                              tabIndex={hasChoiceLink ? 0 : undefined}
                              title={hasChoiceLink ? "Highlights this option on the question card" : undefined}
                              onMouseEnter={
                                hasChoiceLink
                                  ? () => setHighlightedChoiceIndex(row.choiceIndex!)
                                  : undefined
                              }
                              onMouseLeave={
                                hasChoiceLink ? () => setHighlightedChoiceIndex(null) : undefined
                              }
                              onFocus={
                                hasChoiceLink
                                  ? () => setHighlightedChoiceIndex(row.choiceIndex!)
                                  : undefined
                              }
                              onBlur={
                                hasChoiceLink ? () => setHighlightedChoiceIndex(null) : undefined
                              }
                            >
                              <div className="tp-compare-top">
                                <span className={`tp-compare-badge is-${row.status} tabular`}>
                                  {row.badge}
                                </span>
                                <span className="tp-compare-title">{row.title}</span>
                                <span className={`tp-compare-status is-${row.status} tabular`}>
                                  {row.statusLabel}
                                </span>
                                {row.jumpItemId && (
                                  <button
                                    type="button"
                                    className="tp-compare-jump tabular"
                                    aria-label={`Jump to ${row.jumpLabel ?? "missed question"}`}
                                    onClick={() => jumpToExamQuestion(row.jumpItemId!)}
                                  >
                                    <span>{row.jumpLabel ?? "Review"}</span>
                                    <ChevronRightIcon size={11} />
                                  </button>
                                )}
                              </div>
                              <p className="tp-compare-detail">{row.detail}</p>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* Clickable Q# Jump Chips for Exam Report Debriefs */}
                    {m.citedQuestions && m.citedQuestions.length > 0 && (
                      <div className="tp-jump-strip" role="group" aria-label="Jump to missed exam questions">
                        <span className="tp-jump-label">Jump to missed question</span>
                        <div className="tp-jump-chips">
                          {m.citedQuestions.map((q) => (
                            <Tooltip
                              key={q.itemId}
                              content={`Q${q.qNum} (${q.typeLabel}): ${q.stemPreview}`}
                              placement="top"
                            >
                              <button
                                type="button"
                                className="tp-jump-chip tabular"
                                onClick={() => jumpToExamQuestion(q.itemId)}
                              >
                                <span className="tp-jump-q">Q{q.qNum}</span>
                                {q.objectiveId && (
                                  <span className="tp-jump-obj">{q.objectiveId}</span>
                                )}
                                <ChevronRightIcon size={11} className="tp-jump-chev" />
                              </button>
                            </Tooltip>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Amber Exam Trap / Misconception Callout */}
                    {m.examTrap && (
                      <div className="tp-trap-card">
                        <span className="tp-trap-head">
                          <AlertCircleIcon size={13} />
                          <span>Exam trap</span>
                        </span>
                        <p>
                          <InlineMarkdown content={m.examTrap} />
                        </p>
                      </div>
                    )}

                    {/* Violet Key Takeaway */}
                    {m.takeaway && (
                      <div className="tp-takeaway">
                        <span className="tp-takeaway-head">
                          <LightbulbIcon size={13} />
                          <span>Key takeaway</span>
                        </span>
                        <p>
                          <InlineMarkdown content={m.takeaway} />
                        </p>
                      </div>
                    )}

                    {isLatestTutor && m.followUps && m.followUps.length > 0 && (
                      <div className="tp-followups" role="group" aria-label="Suggested follow-ups">
                        {m.followUps.map((f) => (
                          <button
                            key={f}
                            type="button"
                            className="tp-followup-chip"
                            onClick={() => void sendMessage(f)}
                          >
                            {f}
                          </button>
                        ))}
                      </div>
                    )}
                  </article>
                );
              })}

              {busy && (
                <TutorThinkingStatus
                  brand={providerBrand}
                  modelLabel={activeModelDisplay}
                  mode={mode}
                  context={activeContext}
                  latestQuestion={latestUserQuestion}
                  onHeightChange={keepScrollPinned}
                />
              )}
            </div>
          )}

          {error && (() => {
            const parsed = parseUserError(error, {
              action: "AI Tutor",
              providerName: providerLabel ?? undefined,
            });
            return (
              <div className="tp-error" role="alert">
                <div className="tp-error-head">
                  <AlertCircleIcon size={14} />
                  <strong className="tp-error-title">{parsed.title}</strong>
                </div>
                {parsed.hint && <p className="tp-error-hint">{parsed.hint}</p>}
                <div className="tp-error-actions">
                  {lastFailedPrompt && (
                    <button
                      type="button"
                      className="tp-error-btn"
                      onClick={() => {
                        const retryText = lastFailedPrompt;
                        setLastFailedPrompt(null);
                        setDraft("");
                        void sendMessage(retryText).then((ok) => {
                          if (!ok) {
                            setLastFailedPrompt(retryText);
                            setDraft((cur) => (cur.trim() ? cur : retryText));
                          }
                        });
                      }}
                    >
                      Retry
                    </button>
                  )}
                  <button type="button" className="tp-error-btn" onClick={onOpenSettings}>
                    AI settings
                  </button>
                </div>
                {parsed.rawDetails && (
                  <details className="tp-error-details">
                    <summary>Details</summary>
                    <pre>{parsed.rawDetails}</pre>
                  </details>
                )}
              </div>
            );
          })()}
        </div>

        {/* Floating Jump-to-Latest Button */}
        {showScrollBtn && (
          <button
            type="button"
            className="tp-scroll-bottom"
            aria-label="Jump to latest message"
            onClick={scrollToLatest}
          >
            <ArrowDownIcon size={14} />
          </button>
        )}
      </div>

      {/* 3. Rich Chat Composer with @ Mentions, / Quick Asks & Inline Model Switcher */}
      {canChat && (
        <form
          ref={composerFormRef}
          className="tp-composer"
          onSubmit={(e) => {
            e.preventDefault();
            handleSubmit();
          }}
        >
          {modeAdvanced && (
            <div className="tp-transition-bar" role="group" aria-label="Updated quick actions">
              <span className="tp-transition-label">{transitionLabel}</span>
              <div className="tp-transition-grid">
                {promptChips.slice(0, 2).map((chip) => (
                  <button
                    key={chip.id}
                    type="button"
                    className={`tp-transition-btn ${chip.emphasis === "primary" ? "is-primary" : ""}`.trim()}
                    onClick={() => void sendMessage(chip.prompt)}
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Contextual `/` or `@` Picker Popover */}
          {(pickerMode === "slash" || pickerMode === "mention") && activePickerCount > 0 && (
            <div
              className="tp-picker-popover"
              role="listbox"
              aria-label={pickerMode === "slash" ? "Quick ask commands" : "Mention question context"}
            >
              <div className="tp-picker-head">
                <span>{pickerMode === "slash" ? "Quick asks" : "Reference context"}</span>
                <span className="tp-picker-hint">Enter / Esc</span>
              </div>
              {pickerMode === "slash"
                ? filteredSlash.map((cmd, idx) => (
                    <button
                      key={cmd.command}
                      type="button"
                      role="option"
                      aria-selected={idx === pickerIndex}
                      className={`tp-picker-item ${idx === pickerIndex ? "is-active" : ""}`.trim()}
                      onMouseEnter={() => setPickerIndex(idx)}
                      onClick={() => applySlashCommand(cmd)}
                    >
                      <span className="tp-picker-code">{cmd.command}</span>
                      <span className="tp-picker-label">{cmd.label}</span>
                      <span className="tp-picker-desc">{cmd.hint}</span>
                    </button>
                  ))
                : filteredMentions.map((m, idx) => (
                    <button
                      key={m.token}
                      type="button"
                      role="option"
                      aria-selected={idx === pickerIndex}
                      className={`tp-picker-item ${idx === pickerIndex ? "is-active" : ""}`.trim()}
                      onMouseEnter={() => setPickerIndex(idx)}
                      onClick={() => applyMention(m)}
                    >
                      <span className="tp-picker-code">{m.token}</span>
                      <span className="tp-picker-desc">{m.detail}</span>
                    </button>
                  ))}
            </div>
          )}

          {/* Inline Model Switcher Popover */}
          {pickerMode === "model" && (
            <div
              className="tp-picker-popover tp-model-popover"
              role="listbox"
              aria-label="Switch AI model"
            >
              <div className="tp-picker-head">
                <span>{providerId ? "Switch model" : "Preview model"}</span>
                <span className="tp-picker-hint">
                  {providerId ? `${modelOptions.length} ready` : "Pack-grounded"}
                </span>
              </div>
              <div className="tp-model-list">
                {modelOptions.map((opt) => {
                  const isSelected = opt.id === activeModelOptionId;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      className={`tp-picker-item tp-model-opt ${isSelected ? "is-active" : ""}`.trim()}
                      onClick={() => {
                        selectModel(opt);
                        setPickerMode(null);
                        composerRef.current?.focus();
                      }}
                    >
                      <ModelAvatar brand={opt.brand} size={13} />
                      <span className="tp-model-opt-text">
                        <span className="tp-model-opt-name">{opt.label}</span>
                        <span className="tp-model-opt-meta">{opt.meta}</span>
                      </span>
                      {isSelected && (
                        <span className="tp-model-opt-check" aria-hidden="true">
                          <CheckIcon size={13} />
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
              <div className="tp-picker-foot">
                <button
                  type="button"
                  className="tp-picker-settings-btn"
                  onClick={() => {
                    setPickerMode(null);
                    onOpenSettings();
                  }}
                >
                  <GearIcon size={13} />
                  <span>
                    {providerId ? "Manage AI providers in Settings" : "Connect live AI in Settings"}
                  </span>
                </button>
              </div>
            </div>
          )}

          <div className="tp-composer-shell">
            <textarea
              ref={composerRef}
              rows={1}
              aria-label="Ask AI Tutor"
              placeholder={composerPlaceholder}
              value={draft}
              disabled={!activeContext}
              readOnly={busy}
              aria-busy={busy}
              onChange={(e) => handleDraftChange(e.target.value)}
              onKeyDown={(e) => {
                if ((pickerMode === "slash" || pickerMode === "mention") && activePickerCount > 0) {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setPickerIndex((i) => (i + 1) % activePickerCount);
                    return;
                  }
                  if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setPickerIndex((i) => (i - 1 + activePickerCount) % activePickerCount);
                    return;
                  }
                  if (e.key === "Enter" || e.key === "Tab") {
                    e.preventDefault();
                    if (pickerMode === "slash") {
                      const chosen = filteredSlash[pickerIndex];
                      if (chosen) applySlashCommand(chosen);
                    } else {
                      const chosen = filteredMentions[pickerIndex];
                      if (chosen) applyMention(chosen);
                    }
                    return;
                  }
                }
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  handleSubmit();
                }
              }}
            />

            <div className="tp-composer-foot">
              <div className="tp-composer-tools">
                <Tooltip content="Mention choice or objective" placement="top">
                  <button
                    type="button"
                    className={`tp-tool-btn ${pickerMode === "mention" ? "is-active" : ""}`.trim()}
                    aria-label="Mention context"
                    aria-expanded={pickerMode === "mention"}
                    disabled={!activeContext || busy}
                    onClick={() => {
                      setPickerIndex(0);
                      setPickerMode((cur) => (cur === "mention" ? null : "mention"));
                    }}
                  >
                    @
                  </button>
                </Tooltip>
                <Tooltip content="Quick ask commands" placement="top">
                  <button
                    type="button"
                    className={`tp-tool-btn ${pickerMode === "slash" ? "is-active" : ""}`.trim()}
                    aria-label="Quick ask commands"
                    aria-expanded={pickerMode === "slash"}
                    disabled={!activeContext || busy}
                    onClick={() => {
                      setPickerIndex(0);
                      setPickerMode((cur) => (cur === "slash" ? null : "slash"));
                    }}
                  >
                    /
                  </button>
                </Tooltip>

                <span className="tp-tool-sep" aria-hidden="true" />

                <button
                  type="button"
                  className={`tp-composer-model ${pickerMode === "model" ? "is-open" : ""}`.trim()}
                  aria-haspopup="listbox"
                  aria-expanded={pickerMode === "model"}
                  aria-label={`Switch AI model (${activeModelDisplay})`}
                  onClick={() => setPickerMode((cur) => (cur === "model" ? null : "model"))}
                >
                  <ModelAvatar brand={providerBrand} size={13} framed={false} />
                  <span className="tp-composer-model-name">{activeModelDisplay}</span>
                  {previewMode && !providerId && (
                    <span className="tp-composer-preview-dot">Preview</span>
                  )}
                  <ChevronUpDownIcon size={11} className="tp-composer-chev" />
                </button>
              </div>

              <button
                type="submit"
                className={`tp-send-btn ${busy ? "is-busy" : ""}`.trim()}
                aria-label={busy ? "AI Tutor is thinking" : "Send question to AI Tutor"}
                disabled={busy || !activeContext || !draft.trim()}
              >
                {busy ? (
                  <span className="tp-send-spinner" aria-hidden="true" />
                ) : (
                  <ArrowUpIcon size={15} />
                )}
              </button>
            </div>
          </div>
        </form>
      )}
      </aside>
    </>
  );
}
