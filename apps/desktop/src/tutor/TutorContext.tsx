import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  askTutor,
  formatModelLabel,
  PROVIDER_CATALOG,
  type AIConfig,
  type DetectedModelEntry,
  type ModelBrandId,
  type OptInBridgeId,
  type ProviderId,
  type TutorMode,
} from "@kenning/ai";
import { buildProvider } from "../aiRuntime.ts";
import { inferModelBrand, PROVIDER_TO_BRAND } from "../ProviderBrandLogos.tsx";
import { generatePreviewTutorReply } from "./tutorDemoResponder.ts";
import {
  buildDefaultFollowUps,
  buildExamCitedQuestions,
  buildStructuredComparison,
  buildTutorContextSummary,
  buildUserContextNote,
  getTutorMode,
  type TutorCitedQuestion,
  type TutorComparisonRow,
  type TutorExamContext,
  type TutorItemContext,
  type TutorStudyContext,
} from "./tutorPrompts.ts";

export interface TutorModelOption {
  id: string;
  providerId: ProviderId;
  providerName: string;
  modelId: string;
  label: string;
  meta: string;
  brand: ModelBrandId;
  isPreviewOnly?: boolean;
}

const PREVIEW_MODEL_OPTIONS: TutorModelOption[] = [
  {
    id: "preview:anthropic-api:claude-sonnet-4-5",
    providerId: "anthropic-api",
    providerName: "Anthropic",
    modelId: "claude-sonnet-4-5",
    label: "Claude Sonnet 4.5",
    meta: "Anthropic, Balanced",
    brand: "claude",
    isPreviewOnly: true,
  },
  {
    id: "preview:openai-api:gpt-4.1",
    providerId: "openai-api",
    providerName: "OpenAI",
    modelId: "gpt-4.1",
    label: "GPT-4.1",
    meta: "OpenAI, Balanced",
    brand: "openai",
    isPreviewOnly: true,
  },
  {
    id: "preview:google-api:gemini-2.5-pro",
    providerId: "google-api",
    providerName: "Google Gemini",
    modelId: "gemini-2.5-pro",
    label: "Gemini 2.5 Pro",
    meta: "Google, Deep reasoning",
    brand: "gemini",
    isPreviewOnly: true,
  },
];

export interface TutorMessage {
  id: string;
  role: "user" | "tutor";
  text: string;
  timestamp: string;
  /** Compact grounded note rendered inside the user bubble (e.g. "Picked A · Business impact analysis"). */
  contextNote?: string;
  takeaway?: string;
  examTrap?: string;
  comparison?: TutorComparisonRow[];
  citedQuestions?: TutorCitedQuestion[];
  followUps?: string[];
  mode?: TutorMode;
  modelLabel?: string;
  modelBrand?: ModelBrandId | null;
  isPreview?: boolean;
}

export type TutorScope = "item" | "exam";

export interface TutorContextValue {
  open: boolean;
  setOpen: (next: boolean) => void;
  toggleOpen: () => void;
  panelWidth: number;
  setPanelWidth: (width: number) => void;
  aiConfig: AIConfig;
  providerId: ProviderId | null;
  providerLabel: string | null;
  providerBrand: ModelBrandId | null;
  activeModelOptionId: string | null;
  modelOptions: TutorModelOption[];
  selectModel: (option: TutorModelOption) => void;
  previewMode: boolean;
  enablePreviewMode: () => void;
  canChat: boolean;
  onOpenSettings: () => void;

  itemContext: TutorItemContext | null;
  examContext: TutorExamContext | null;
  activeScope: TutorScope;
  setActiveScope: (scope: TutorScope) => void;
  activeContext: TutorStudyContext | null;

  registerItemContext: (ctx: TutorItemContext | null, matchKey?: string) => void;
  registerExamContext: (ctx: TutorExamContext | null, matchKey?: string) => void;

  highlightedChoiceIndex: number | null;
  setHighlightedChoiceIndex: (idx: number | null) => void;
  jumpToExamQuestion: (itemId: string, opts?: { switchToItemScope?: boolean }) => void;

  messages: TutorMessage[];
  busy: boolean;
  error: string | null;
  messageCountForKey: (contextKey: string, spoilerSafeOnly?: boolean) => number;
  openWithPrompt: (opts: { scope?: TutorScope; prompt?: string; context?: TutorStudyContext }) => void;
  sendMessage: (question: string, overrideContext?: TutorStudyContext) => Promise<boolean>;
  regenerateLastResponse: () => Promise<void>;
  clearThread: () => void;
}

const TutorContext = createContext<TutorContextValue | null>(null);

const WIDTH_STORAGE_KEY = "kenning.tutor.panelWidth.v1";
const DEFAULT_PANEL_WIDTH = 420;
export const MIN_PANEL_WIDTH = 348;
export const MAX_PANEL_WIDTH = 580;

function maxDockedPanelWidth(): number {
  if (typeof window === "undefined") return MAX_PANEL_WIDTH;
  if (window.innerWidth <= 1024) {
    return Math.max(MIN_PANEL_WIDTH, Math.min(MAX_PANEL_WIDTH, window.innerWidth - 48));
  }
  const sidebarEl = document.querySelector<HTMLElement>(".sidebar");
  const sidebarW = sidebarEl ? sidebarEl.getBoundingClientRect().width : 232;
  const available = window.innerWidth - sidebarW - 420;
  return Math.max(MIN_PANEL_WIDTH, Math.min(MAX_PANEL_WIDTH, Math.round(available)));
}

function clampPanelWidth(width: number): number {
  const maxW = maxDockedPanelWidth();
  return Math.max(MIN_PANEL_WIDTH, Math.min(maxW, Math.round(width)));
}

function loadPanelWidth(): number {
  if (typeof window === "undefined") return DEFAULT_PANEL_WIDTH;
  try {
    const raw = Number(window.localStorage.getItem(WIDTH_STORAGE_KEY));
    if (Number.isFinite(raw) && raw >= MIN_PANEL_WIDTH && raw <= MAX_PANEL_WIDTH) return raw;
  } catch {
    // ignore storage errors
  }
  return DEFAULT_PANEL_WIDTH;
}

function isDemoQueryActive(): boolean {
  if (typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).has("demo");
}

function formatMessageTime(date = new Date()): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      hour: "numeric",
      minute: "2-digit",
    }).format(date);
  } catch {
    return date.toTimeString().slice(0, 5);
  }
}

function isSpoilerHiddenThread(ctx: TutorStudyContext | null, rawMessages: TutorMessage[]): boolean {
  if (!ctx || ctx.kind !== "item" || ctx.lastGrade) return false;
  return rawMessages.some((m) => Boolean(m.mode && m.mode !== "pre_answer"));
}

function visibleMessagesForContext(ctx: TutorStudyContext | null, rawMessages: TutorMessage[]): TutorMessage[] {
  return isSpoilerHiddenThread(ctx, rawMessages) ? [] : rawMessages;
}

export function TutorProvider({
  aiConfig,
  detectedModelsByProvider,
  examActive,
  onOpenSettings,
  onUpdateAiConfig,
  children,
}: {
  aiConfig: AIConfig;
  detectedModelsByProvider?: Partial<Record<ProviderId, DetectedModelEntry[]>>;
  examActive: boolean;
  onOpenSettings: () => void;
  onUpdateAiConfig?: (next: AIConfig) => void;
  children: ReactNode;
}) {
  const [open, setOpenState] = useState(false);
  const [panelWidth, setPanelWidthState] = useState<number>(loadPanelWidth);
  const [itemContext, setItemContext] = useState<TutorItemContext | null>(null);
  const [examContext, setExamContext] = useState<TutorExamContext | null>(null);
  const [activeScope, setActiveScope] = useState<TutorScope>("item");
  const [threads, setThreads] = useState<Record<string, TutorMessage[]>>({});
  const [busyByKey, setBusyByKey] = useState<Record<string, boolean>>({});
  const [errorByKey, setErrorByKey] = useState<Record<string, string | null>>({});
  const [previewOptIn, setPreviewOptIn] = useState<boolean>(isDemoQueryActive);
  const [previewModel, setPreviewModel] = useState<TutorModelOption>(PREVIEW_MODEL_OPTIONS[0]!);
  const [highlightedChoiceIndex, setHighlightedChoiceIndex] = useState<number | null>(null);

  const threadsRef = useRef(threads);
  threadsRef.current = threads;
  const busyRef = useRef(busyByKey);
  busyRef.current = busyByKey;
  const msgSeqRef = useRef(0);
  const threadGenRef = useRef<Record<string, number>>({});

  const providerId: ProviderId | null =
    !aiConfig.noAiMode &&
    aiConfig.activeProviderId &&
    !aiConfig.disabledProviders?.[aiConfig.activeProviderId] &&
    !aiConfig.killSwitches?.[aiConfig.activeProviderId]
      ? aiConfig.activeProviderId
      : null;

  const previewMode = !providerId && !aiConfig.noAiMode && previewOptIn;
  const canChat = !aiConfig.noAiMode && (Boolean(providerId) || previewMode);

  const modelOptions = useMemo<TutorModelOption[]>(() => {
    if (aiConfig.noAiMode) return [];
    if (!providerId) {
      return previewMode ? PREVIEW_MODEL_OPTIONS : [];
    }

    const out: TutorModelOption[] = [];
    const seen = new Set<string>();

    for (const entry of PROVIDER_CATALOG) {
      if (aiConfig.disabledProviders?.[entry.id]) continue;
      if (aiConfig.killSwitches?.[entry.id]) continue;

      const isOptInReady = entry.requiresOptIn
        ? Boolean(aiConfig.bridgeOptIn?.[entry.id as OptInBridgeId])
        : false;
      // Never surface opt-in CLI/ACP bridges in the Tutor model picker until opted in.
      if (entry.requiresOptIn && !isOptInReady) continue;
      const detected = detectedModelsByProvider?.[entry.id] ?? [];
      const isConfigured =
        entry.id === providerId ||
        Boolean(aiConfig.configuredProviders?.[entry.id]) ||
        isOptInReady ||
        Boolean(aiConfig.models[entry.id]) ||
        detected.length > 0;
      if (!isConfigured) continue;

      const disabledSet = new Set(aiConfig.disabledModels?.[entry.id] ?? []);
      const activeForProvider = aiConfig.models[entry.id]?.trim() || entry.defaultModel;

      const candidateIds: Array<{ id: string; meta?: string; brand?: ModelBrandId }> = [];
      if (detected.length > 0) {
        for (const d of detected) {
          candidateIds.push({ id: d.id, meta: d.meta });
        }
      } else {
        for (const preset of entry.presetModels) {
          candidateIds.push({ id: preset.id, meta: preset.meta, brand: preset.brand });
        }
      }
      for (const customId of aiConfig.customModels?.[entry.id] ?? []) {
        if (customId.trim()) candidateIds.push({ id: customId.trim(), meta: `${entry.shortName}, Custom` });
      }
      if (activeForProvider && !candidateIds.some((c) => c.id === activeForProvider)) {
        candidateIds.unshift({ id: activeForProvider });
      }

      for (const cand of candidateIds) {
        if (disabledSet.has(cand.id) && !(entry.id === providerId && cand.id === activeForProvider)) {
          continue;
        }
        const key = `${entry.id}:${cand.id}`;
        if (seen.has(key)) continue;
        seen.add(key);

        const preset = entry.presetModels.find((m) => m.id === cand.id);
        out.push({
          id: key,
          providerId: entry.id,
          providerName: entry.shortName,
          modelId: cand.id,
          label: formatModelLabel(cand.id, entry, detected),
          meta: cand.meta ?? preset?.meta ?? entry.shortName,
          brand: cand.brand ?? preset?.brand ?? inferModelBrand(cand.id, entry.id),
        });
      }
    }

    return out;
  }, [
    aiConfig.noAiMode,
    aiConfig.disabledProviders,
    aiConfig.killSwitches,
    aiConfig.configuredProviders,
    aiConfig.bridgeOptIn,
    aiConfig.models,
    aiConfig.disabledModels,
    aiConfig.customModels,
    detectedModelsByProvider,
    providerId,
    previewMode,
  ]);

  const { providerLabel, providerBrand, activeModelOptionId } = useMemo<{
    providerLabel: string | null;
    providerBrand: ModelBrandId | null;
    activeModelOptionId: string | null;
  }>(() => {
    if (providerId) {
      const entry = PROVIDER_CATALOG.find((p) => p.id === providerId);
      if (!entry) {
        return {
          providerLabel: providerId,
          providerBrand: PROVIDER_TO_BRAND[providerId] ?? null,
          activeModelOptionId: null,
        };
      }
      const modelId = aiConfig.models[providerId]?.trim() || entry.defaultModel;
      const detected = detectedModelsByProvider?.[providerId];
      const preset = entry.presetModels.find((m) => m.id === modelId);
      return {
        providerLabel: formatModelLabel(modelId, entry, detected),
        providerBrand: preset?.brand ?? inferModelBrand(modelId, providerId),
        activeModelOptionId: `${providerId}:${modelId}`,
      };
    }

    if (previewMode) {
      return {
        providerLabel: previewModel.label,
        providerBrand: previewModel.brand,
        activeModelOptionId: previewModel.id,
      };
    }

    return { providerLabel: null, providerBrand: null, activeModelOptionId: null };
  }, [providerId, aiConfig.models, detectedModelsByProvider, previewMode, previewModel]);

  const selectModel = useCallback(
    (option: TutorModelOption) => {
      if (option.isPreviewOnly) {
        setPreviewModel(option);
        return;
      }
      if (!onUpdateAiConfig) return;
      onUpdateAiConfig({
        ...aiConfig,
        noAiMode: false,
        activeProviderId: option.providerId,
        models: {
          ...aiConfig.models,
          [option.providerId]: option.modelId,
        },
      });
    },
    [aiConfig, onUpdateAiConfig],
  );

  // Never keep Tutor open during an active timed exam or in No-AI mode.
  useEffect(() => {
    if (examActive || aiConfig.noAiMode) {
      setOpenState(false);
    }
  }, [examActive, aiConfig.noAiMode]);

  const setOpen = useCallback(
    (next: boolean) => {
      if (next && (examActive || aiConfig.noAiMode)) return;
      setOpenState(next);
    },
    [examActive, aiConfig.noAiMode],
  );

  const toggleOpen = useCallback(() => {
    if (examActive || aiConfig.noAiMode) return;
    setOpenState((prev) => !prev);
  }, [examActive, aiConfig.noAiMode]);

  const setPanelWidth = useCallback((width: number) => {
    const clamped = clampPanelWidth(width);
    setPanelWidthState(clamped);
    try {
      window.localStorage.setItem(WIDTH_STORAGE_KEY, String(clamped));
    } catch {
      // ignore storage errors
    }
  }, []);

  // Re-clamp docked Tutor width on window resize and expose right offset so floating toasts never overlap the composer.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const syncLayout = () => {
      const clamped = clampPanelWidth(panelWidth);
      if (clamped !== panelWidth) {
        setPanelWidthState(clamped);
      }
      const isDockedOpen = open && window.innerWidth > 1024;
      document.documentElement.style.setProperty(
        "--tutor-offset-right",
        isDockedOpen ? `${clamped}px` : "0px",
      );
    };
    syncLayout();
    window.addEventListener("resize", syncLayout);
    return () => {
      window.removeEventListener("resize", syncLayout);
      document.documentElement.style.setProperty("--tutor-offset-right", "0px");
    };
  }, [open, panelWidth]);

  const registerItemContext = useCallback((ctx: TutorItemContext | null, matchKey?: string) => {
    setItemContext((prev) => {
      if (ctx !== null) return ctx;
      if (matchKey !== undefined && prev?.contextKey !== matchKey) return prev;
      return null;
    });
  }, []);

  const registerExamContext = useCallback((ctx: TutorExamContext | null, matchKey?: string) => {
    setExamContext((prev) => {
      if (ctx !== null) return ctx;
      if (matchKey !== undefined && prev?.contextKey !== matchKey) return prev;
      return null;
    });
  }, []);

  // Resolve the active study context based on scope and availability.
  const activeContext: TutorStudyContext | null = useMemo(() => {
    if (activeScope === "exam") {
      return examContext ?? itemContext;
    }
    return itemContext ?? examContext;
  }, [activeScope, itemContext, examContext]);

  // Reset choice highlight whenever panel closes or study context changes.
  useEffect(() => {
    setHighlightedChoiceIndex(null);
  }, [open, activeContext?.contextKey]);

  // Cross-pane choice highlight: gently highlights the matching `.k-choice` option on the active study card.
  useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.getElementById("main") ?? document;
    const nodes = Array.from(root.querySelectorAll<HTMLElement>(".k-choice-list > .k-choice"));
    for (const el of nodes) {
      el.classList.remove("tutor-choice-highlight");
    }
    if (
      open &&
      activeContext?.kind === "item" &&
      highlightedChoiceIndex !== null &&
      highlightedChoiceIndex >= 0 &&
      highlightedChoiceIndex < nodes.length
    ) {
      nodes[highlightedChoiceIndex]?.classList.add("tutor-choice-highlight");
    }
    return () => {
      for (const el of nodes) {
        el.classList.remove("tutor-choice-highlight");
      }
    };
  }, [open, activeContext?.kind, activeContext?.contextKey, highlightedChoiceIndex]);

  const jumpToExamQuestion = useCallback(
    (itemId: string, opts?: { switchToItemScope?: boolean }) => {
      examContext?.onJumpToItem?.(itemId);
      if (opts?.switchToItemScope !== false) {
        setActiveScope("item");
      }
    },
    [examContext],
  );

  const activeKey = activeContext?.contextKey ?? null;
  const rawMessages = activeKey ? (threads[activeKey] ?? []) : [];
  const messages = visibleMessagesForContext(activeContext, rawMessages);
  const busy = activeKey ? Boolean(busyByKey[activeKey]) : false;
  const error = activeKey ? (errorByKey[activeKey] ?? null) : null;

  const messageCountForKey = useCallback(
    (contextKey: string, spoilerSafeOnly = false) => {
      const list = threads[contextKey] ?? [];
      if (spoilerSafeOnly && list.some((m) => Boolean(m.mode && m.mode !== "pre_answer"))) {
        return 0;
      }
      return list.length;
    },
    [threads],
  );

  const runTutorTurn = useCallback(
    async (
      targetCtx: TutorStudyContext,
      question: string,
      priorHistory: TutorMessage[],
      nextHistoryWithUser: TutorMessage[],
    ): Promise<boolean> => {
      const key = targetCtx.contextKey;
      const gen = (threadGenRef.current[key] ?? 0) + 1;
      threadGenRef.current[key] = gen;
      setThreads((prev) => ({ ...prev, [key]: nextHistoryWithUser }));
      setErrorByKey((prev) => ({ ...prev, [key]: null }));
      setBusyByKey((prev) => ({ ...prev, [key]: true }));

      const mode = getTutorMode(targetCtx);
      const comparison = buildStructuredComparison(targetCtx, question);
      const citedQuestions = buildExamCitedQuestions(targetCtx, question);

      try {
        let replyText: string;
        let takeaway: string | undefined;
        let examTrap: string | undefined;
        let followUps: string[] | undefined;

        if (providerId) {
          const provider = buildProvider(providerId, aiConfig);
          const { title, summary } = buildTutorContextSummary(targetCtx);
          const reply = await askTutor(provider, {
            contextTitle: title,
            contextSummary: summary,
            question,
            mode,
            history: priorHistory.map((m) => ({ role: m.role, text: m.text })),
          });
          replyText = reply.reply;
          takeaway = reply.keyTakeaway;
          examTrap = reply.examTrap;
          followUps =
            reply.followUps && reply.followUps.length > 0
              ? reply.followUps
              : buildDefaultFollowUps(targetCtx);
        } else {
          const reply = await generatePreviewTutorReply(targetCtx, question);
          replyText = reply.reply;
          takeaway = reply.keyTakeaway;
          examTrap = reply.examTrap;
          followUps = reply.followUps ?? buildDefaultFollowUps(targetCtx);
        }

        if (threadGenRef.current[key] !== gen) return false;

        const tutorMsg: TutorMessage = {
          id: `t-${++msgSeqRef.current}`,
          role: "tutor",
          text: replyText,
          timestamp: formatMessageTime(),
          takeaway,
          examTrap,
          comparison,
          citedQuestions,
          followUps,
          mode,
          modelLabel: providerLabel ?? "Kenning Preview",
          modelBrand: providerBrand,
          isPreview: !providerId,
        };
        setThreads((prev) => ({
          ...prev,
          [key]: [...nextHistoryWithUser, tutorMsg],
        }));
        return true;
      } catch (err) {
        if (threadGenRef.current[key] !== gen) return false;
        setThreads((prev) => ({ ...prev, [key]: priorHistory }));
        setErrorByKey((prev) => ({
          ...prev,
          [key]: err instanceof Error ? err.message : String(err),
        }));
        return false;
      } finally {
        if (threadGenRef.current[key] === gen) {
          setBusyByKey((prev) => ({ ...prev, [key]: false }));
        }
      }
    },
    [aiConfig, providerId, providerLabel, providerBrand],
  );

  const sendMessage = useCallback(
    async (rawQuestion: string, overrideContext?: TutorStudyContext): Promise<boolean> => {
      const targetCtx = overrideContext ?? activeContext;
      const q = rawQuestion.trim();
      if (!targetCtx || !q || aiConfig.noAiMode) return false;
      const key = targetCtx.contextKey;
      if (busyRef.current[key]) return false;
      if (!providerId && !previewMode) return false;

      const rawPrior = threadsRef.current[key] ?? [];
      const prior = visibleMessagesForContext(targetCtx, rawPrior);
      const mode = getTutorMode(targetCtx);
      const userMsg: TutorMessage = {
        id: `u-${++msgSeqRef.current}`,
        role: "user",
        text: q,
        timestamp: formatMessageTime(),
        contextNote: buildUserContextNote(targetCtx),
        mode,
      };
      return runTutorTurn(targetCtx, q, prior, [...prior, userMsg]);
    },
    [activeContext, aiConfig.noAiMode, providerId, previewMode, runTutorTurn],
  );

  const regenerateLastResponse = useCallback(async () => {
    if (!activeContext || aiConfig.noAiMode) return;
    const key = activeContext.contextKey;
    if (busyRef.current[key]) return;
    if (!providerId && !previewMode) return;

    const current = visibleMessagesForContext(activeContext, threadsRef.current[key] ?? []);
    if (current.length < 2) return;
    const last = current[current.length - 1];
    const lastUser = current[current.length - 2];
    if (!last || last.role !== "tutor" || !lastUser || lastUser.role !== "user") return;

    const priorBeforeUser = current.slice(0, -2);
    const historyUpToUser = current.slice(0, -1);
    await runTutorTurn(activeContext, lastUser.text, priorBeforeUser, historyUpToUser);
  }, [activeContext, aiConfig.noAiMode, providerId, previewMode, runTutorTurn]);

  const openWithPrompt = useCallback(
    (opts: { scope?: TutorScope; prompt?: string; context?: TutorStudyContext }) => {
      if (examActive || aiConfig.noAiMode) return;
      if (opts.scope) setActiveScope(opts.scope);
      setOpenState(true);
      if (opts.prompt && opts.prompt.trim()) {
        const targetCtx =
          opts.context ??
          (opts.scope === "exam" ? (examContext ?? itemContext) : (itemContext ?? examContext));
        if (targetCtx) {
          void sendMessage(opts.prompt, targetCtx);
        }
      }
    },
    [examActive, aiConfig.noAiMode, examContext, itemContext, sendMessage],
  );

  const clearThread = useCallback(() => {
    if (!activeKey) return;
    threadGenRef.current[activeKey] = (threadGenRef.current[activeKey] ?? 0) + 1;
    setThreads((prev) => {
      const copy = { ...prev };
      delete copy[activeKey];
      return copy;
    });
    setErrorByKey((prev) => ({ ...prev, [activeKey]: null }));
    setBusyByKey((prev) => ({ ...prev, [activeKey]: false }));
  }, [activeKey]);

  const enablePreviewMode = useCallback(() => {
    setPreviewOptIn(true);
  }, []);

  const value = useMemo<TutorContextValue>(
    () => ({
      open,
      setOpen,
      toggleOpen,
      panelWidth,
      setPanelWidth,
      aiConfig,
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
      registerItemContext,
      registerExamContext,
      highlightedChoiceIndex,
      setHighlightedChoiceIndex,
      jumpToExamQuestion,
      messages,
      busy,
      error,
      messageCountForKey,
      openWithPrompt,
      sendMessage,
      regenerateLastResponse,
      clearThread,
    }),
    [
      open,
      setOpen,
      toggleOpen,
      panelWidth,
      setPanelWidth,
      aiConfig,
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
      activeContext,
      registerItemContext,
      registerExamContext,
      highlightedChoiceIndex,
      jumpToExamQuestion,
      messages,
      busy,
      error,
      messageCountForKey,
      openWithPrompt,
      sendMessage,
      regenerateLastResponse,
      clearThread,
    ],
  );

  return <TutorContext.Provider value={value}>{children}</TutorContext.Provider>;
}

export function useTutor(): TutorContextValue {
  const ctx = useContext(TutorContext);
  if (!ctx) throw new Error("useTutor must be used inside <TutorProvider>");
  return ctx;
}

export function useTutorOptional(): TutorContextValue | null {
  return useContext(TutorContext);
}
