import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { AIConfig, DetectedModelEntry, ModelBrandId, ProviderId } from "@kenning/ai";
import {
  advanceDualTrackSessionState,
  buildLearnerProfile,
  buildPracticeQueue,
  canProduceVariant,
  countAvailableCurveballs,
  createDualTrackSessionState,
  createItemVariant,
  DEFAULT_PRACTICE_CONFIG,
  filterPracticeItems,
  findSiblingItem,
  formatTutorDiagnosticContext,
  isResponseAnswered,
  itemPrompt,
  normalizeObjectiveId,
  pickUnseenOrMissedObjectives,
  pickWeakestObjectives,
  primaryDomainForItem,
  provenanceLabel,
  selectNextAdaptiveItem,
  selectNextDualTrackItem,
  summarizePracticeTopics,
  TYPE_LABEL,
  type AdaptiveTrack,
  type AnyResponse,
  type AttemptAssist,
  type ConceptMastery,
  type DualTrackSessionState,
  type Grade,
  type Item,
  type ItemType,
  type LearnerProfile,
  type ObjectiveMastery,
  type Origin,
  type PracticeOrderMode,
  type PracticeQueueEntry,
  type PracticeSessionConfig,
  type PracticeStatusFilter,
  type PracticeTopicSummary,
  type Pack,
  type ReviewCard,
  type WheelSpinSignal,
} from "@kenning/core";
import type { ItemReportInput, Repository } from "@kenning/storage";
import {
  Button,
  CelebrationBurst,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  CloseIcon,
  FlagIcon,
  ItemView,
  LayersIcon,
  MasteryRing,
  PlayIcon,
  RefreshIcon,
  SearchIcon,
  Select,
  SlidersIcon,
  SparkleIcon,
  StatusBadge,
  StreakPill,
  Switch,
  TargetIcon,
  TimerIcon,
  type BadgeStatus,
  type RetryActions,
} from "@kenning/ui";
import { ORIGIN_SHORT } from "./pickerOptions.tsx";
import { BrandGlyph } from "./ProviderBrandLogos.tsx";
import { TutorActionBar } from "./tutor/TutorActionBar.tsx";
import { useActiveTimer } from "./useActiveTimer.ts";
import { useRephrase } from "./useRephrase.ts";

type SourceFilter = "all" | Origin;
type LengthPreset = "10" | "20" | "30" | "all";

const PRACTICE_PREFS_KEY = "kenning.practice.prefs.v1";
const PBQ_WIDGET_SELECTOR = ".k-fw, .k-terminal, .k-ordering, .k-topo, .k-hotspot, .k-config, .k-log";

const REPORT_REASONS: Array<{ value: ItemReportInput["reason"]; label: string }> = [
  { value: "wrong_answer", label: "Wrong answer key" },
  { value: "ambiguous", label: "Ambiguous wording" },
  { value: "outdated", label: "Outdated content" },
  { value: "typo", label: "Typo" },
  { value: "other", label: "Other" },
];

const ORDER_LABELS: Record<PracticeOrderMode, string> = {
  interleaved: "Smart mix",
  shuffle: "Shuffle",
  in_order: "In order",
};

const ORDER_CARDS: ReadonlyArray<{
  value: PracticeOrderMode;
  label: string;
  cue: string;
  Icon: React.FC<{ size?: number }>;
}> = [
  { value: "interleaved", label: "Smart mix", cue: "Dual-track adaptive", Icon: SparkleIcon },
  { value: "shuffle", label: "Shuffle", cue: "Pure random", Icon: RefreshIcon },
  { value: "in_order", label: "In order", cue: "Syllabus path", Icon: LayersIcon },
];

function badgeStatusForTrack(track?: AdaptiveTrack): BadgeStatus {
  switch (track) {
    case "strong_boost":
      return "mastered";
    case "scaffold_stepdown":
      return "partial";
    case "fluency_maintenance":
      return "due";
    case "curveball":
      return "learning";
    default:
      return "info";
  }
}

export interface PracticeLaunchIntent {
  token: number;
  kind: "objective" | "item";
  objectiveId?: string;
  itemId?: string;
}

export interface PracticeSessionAttempt {
  /** Exact rendered variant or AI rewrite that was graded. */
  item: Item;
  grade: Grade;
  response: AnyResponse;
  /** Brand glyph of the AI model if `item` was AI-rephrased. */
  rephrasedBrand?: ModelBrandId | null;
}

export interface PracticeDraftResponse {
  /** Matches the rendered item's variant/rephrase key so fresh variants or AI rewrites start clean. */
  variantKey: string;
  response: AnyResponse;
}

export interface PracticeActiveSession {
  config: PracticeSessionConfig;
  entries: PracticeQueueEntry[];
  currentIndex: number;
  sessionResults: Record<string, Grade>;
  /** Full latest attempt (rendered item, user response, and grade) per base item answered in this session. */
  sessionAttempts?: Record<string, PracticeSessionAttempt>;
  /** Base item IDs skipped via forward navigation without answering in this session; cleared once answered. */
  skippedIds?: string[];
  /** In-progress unsubmitted responses per base item ID so moving away and coming back preserves drafts. */
  draftResponses?: Record<string, PracticeDraftResponse>;
  streak: number;
  retestQueue: Array<{ itemId: string; dueAfter: number; seed: number }>;
  recentPractice: Array<{ id: string; type: ItemType }>;
  visitedSiblings: string[];
  /** Live Dual-Track session policy state (track budget, miss streaks, cooldowns). */
  dualTrack?: DualTrackSessionState;
  /** Active non-blocking wheel-spinning pivot alert, if triggered during the session. */
  wheelSpinBanner?: WheelSpinSignal | null;
  /** Wheel-spin target IDs dismissed by the user in this session. */
  dismissedSpinTargets?: string[];
  /** Non-null when viewing an ad-hoc re-test or sibling outside the main entry index. */
  overrideCard: {
    item: Item;
    baseItem: Item;
    badge: string;
    reason: string;
    seed: number;
    attempt?: PracticeSessionAttempt;
  } | null;
}

const RETEST_BADGE = "Re-test, shuffled";
const RETEST_REASON = "Re-test of a missed question (shuffled variant)";
const RETEST_AI_REASON = "Re-test of a missed question (AI rewrite)";

interface StoredPracticePrefs {
  objectiveIds?: string[];
  order?: PracticeOrderMode;
  statusFilter?: PracticeStatusFilter;
  source?: SourceFilter;
  limit?: number | null;
  memoryCurveballs?: boolean;
  autoRetestMisses?: boolean;
  shuffleVariants?: boolean;
}

function loadStoredPrefs(scopeKey: string): StoredPracticePrefs | null {
  try {
    const raw = window.localStorage.getItem(PRACTICE_PREFS_KEY);
    if (!raw) return null;
    const all = JSON.parse(raw) as Record<string, StoredPracticePrefs>;
    return all[scopeKey] ?? null;
  } catch {
    return null;
  }
}

function saveStoredPrefs(scopeKey: string, prefs: StoredPracticePrefs): void {
  try {
    const raw = window.localStorage.getItem(PRACTICE_PREFS_KEY);
    const all = raw ? (JSON.parse(raw) as Record<string, StoredPracticePrefs>) : {};
    all[scopeKey] = prefs;
    window.localStorage.setItem(PRACTICE_PREFS_KEY, JSON.stringify(all));
  } catch {
    // Ignore storage quota or private mode errors
  }
}

function TopicCheckbox({
  checked,
  indeterminate,
  onChange,
  ariaLabel,
  id,
}: {
  checked: boolean;
  indeterminate: boolean;
  onChange: () => void;
  ariaLabel: string;
  id?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);

  return (
    <input
      ref={ref}
      id={id}
      type="checkbox"
      className="practice-check"
      checked={checked}
      onChange={onChange}
      aria-label={ariaLabel}
    />
  );
}

function PillTray<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (value: T) => void;
}) {
  const activeIdx = Math.max(0, options.findIndex((o) => o.value === value));

  const onKeyDown = (e: React.KeyboardEvent, idx: number) => {
    let next = idx;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") next = (idx + 1) % options.length;
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") next = (idx - 1 + options.length) % options.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = options.length - 1;
    else return;
    e.preventDefault();
    onChange(options[next]!.value);
    const parent = (e.currentTarget as HTMLElement).parentElement;
    const target = parent?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next];
    target?.focus();
  };

  return (
    <div className="practice-tray" role="radiogroup" aria-label={label}>
      {options.map((opt, idx) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={idx === activeIdx ? 0 : -1}
            className={`practice-tray-btn ${active ? "is-active" : ""}`}
            onClick={() => onChange(opt.value)}
            onKeyDown={(e) => onKeyDown(e, idx)}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

export function PracticeView({
  pack,
  examCode,
  masteries,
  conceptMasteries = [],
  learnerProfile = null,
  latestGrades,
  reviewSchedule,
  aiConfig,
  detectedModelsByProvider,
  repo,
  onGraded,
  onOpenSettings,
  onOpenLearnObjective,
  onOpenExplainObjective,
  singleKeyShortcuts = true,
  launchIntent = null,
  onConsumeLaunchIntent,
  initialSession = null,
  onSessionChange,
}: {
  pack: Pack;
  examCode: string;
  masteries: ObjectiveMastery[];
  conceptMasteries?: ConceptMastery[];
  learnerProfile?: LearnerProfile | null;
  latestGrades: Readonly<Record<string, Grade>>;
  reviewSchedule: ReviewCard[];
  aiConfig: AIConfig;
  detectedModelsByProvider?: Partial<Record<ProviderId, DetectedModelEntry[]>>;
  repo: Repository | null;
  onGraded: () => Promise<void>;
  onOpenSettings: () => void;
  onOpenLearnObjective?: (objectiveId: string) => void;
  onOpenExplainObjective?: (objectiveId: string) => void;
  singleKeyShortcuts?: boolean;
  launchIntent?: PracticeLaunchIntent | null;
  onConsumeLaunchIntent?: () => void;
  initialSession?: PracticeActiveSession | null;
  onSessionChange?: (session: PracticeActiveSession | null) => void;
}) {
  const exam = pack.exams.find((e) => e.code === examCode) ?? pack.exams[0]!;
  const scopeKey = `${pack.id}:${exam.code}`;

  const examItems = useMemo(
    () => pack.items.filter((i) => primaryDomainForItem(exam, i) !== null),
    [pack, exam],
  );
  const origins = useMemo(() => [...new Set(examItems.map((i) => i.provenance.origin))], [examItems]);
  const allExamObjectiveIds = useMemo(() => exam.objectives.map((o) => o.id), [exam.objectives]);

  const initialPrefs = useMemo(() => loadStoredPrefs(scopeKey), [scopeKey]);

  const [source, setSource] = useState<SourceFilter>(() =>
    initialPrefs?.source && (initialPrefs.source === "all" || origins.includes(initialPrefs.source))
      ? initialPrefs.source
      : "all",
  );
  const [selectedObjectives, setSelectedObjectives] = useState<string[]>(() => {
    if (initialPrefs?.objectiveIds) {
      const valid = initialPrefs.objectiveIds.filter((id) => allExamObjectiveIds.includes(id));
      if (valid.length > 0) return valid;
    }
    return allExamObjectiveIds;
  });
  const [order, setOrder] = useState<PracticeOrderMode>(
    () => initialPrefs?.order ?? DEFAULT_PRACTICE_CONFIG.order,
  );
  const [statusFilter, setStatusFilter] = useState<PracticeStatusFilter>(
    () => initialPrefs?.statusFilter ?? DEFAULT_PRACTICE_CONFIG.statusFilter,
  );
  const [lengthPreset, setLengthPreset] = useState<LengthPreset>(() => {
    if (initialPrefs && "limit" in initialPrefs) {
      if (initialPrefs.limit === 10) return "10";
      if (initialPrefs.limit === 20) return "20";
      if (initialPrefs.limit === 30) return "30";
      return "all";
    }
    return "20";
  });
  const [topicQuery, setTopicQuery] = useState("");
  const [memoryCurveballs, setMemoryCurveballs] = useState<boolean>(
    () => initialPrefs?.memoryCurveballs ?? DEFAULT_PRACTICE_CONFIG.memoryCurveballs,
  );
  const [autoRetestMisses, setAutoRetestMisses] = useState<boolean>(
    () => initialPrefs?.autoRetestMisses ?? DEFAULT_PRACTICE_CONFIG.autoRetestMisses,
  );
  const [shuffleVariants, setShuffleVariants] = useState<boolean>(
    () => initialPrefs?.shuffleVariants ?? DEFAULT_PRACTICE_CONFIG.shuffleVariants,
  );

  const [expandedDomains, setExpandedDomains] = useState<Record<string, boolean>>(() => {
    // Expand the first domain (or all if there are 2 or fewer) so subtopics are immediately discoverable.
    const map: Record<string, boolean> = {};
    exam.blueprint.domains.forEach((d, idx) => {
      map[d.id] = exam.blueprint.domains.length <= 2 || idx === 0;
    });
    return map;
  });

  const [session, setSessionState] = useState<PracticeActiveSession | null>(initialSession);
  const [view, setView] = useState<"setup" | "session">(() =>
    initialSession && initialSession.entries.length > 0 ? "session" : "setup",
  );

  const setSession = useCallback(
    (updater: PracticeActiveSession | null | ((prev: PracticeActiveSession | null) => PracticeActiveSession | null)) => {
      setSessionState((prev) => {
        const next = typeof updater === "function" ? updater(prev) : updater;
        onSessionChange?.(next);
        return next;
      });
    },
    [onSessionChange],
  );

  // Per-question transient UI state
  const [localGrades, setLocalGrades] = useState<Record<string, Grade>>({});
  const mergedGrades = useMemo(() => ({ ...latestGrades, ...localGrades }), [latestGrades, localGrades]);
  const [lastAttempt, setLastAttempt] = useState<{ itemId: string; grade: Grade; response: AnyResponse } | null>(null);
  const [isRetrying, setIsRetrying] = useState(false);
  const [manualVariantSeed, setManualVariantSeed] = useState<number | null>(null);
  const [adaptiveReason, setAdaptiveReason] = useState<string | null>(null);
  const [burstKey, setBurstKey] = useState(0);
  const [autoFocusStem, setAutoFocusStem] = useState(false);

  // Report issue UI state
  const [reportOpen, setReportOpen] = useState(false);
  const [reportReason, setReportReason] = useState<ItemReportInput["reason"]>("ambiguous");
  const [reportNote, setReportNote] = useState("");
  const [reportStatus, setReportStatus] = useState<string | null>(null);
  const reportTriggerRef = useRef<HTMLButtonElement>(null);
  const reportFormRef = useRef<HTMLFormElement>(null);

  const rephrase = useRephrase(aiConfig, detectedModelsByProvider);
  const resetRephrase = rephrase.reset;
  const activeTimer = useActiveTimer();
  const resetTimer = activeTimer.reset;
  const queueRef = useRef<HTMLUListElement>(null);
  const consumedIntentTokenRef = useRef<number | null>(null);

  const effectiveProfile = useMemo(
    () =>
      learnerProfile ??
      buildLearnerProfile({
        exam,
        items: examItems,
        masteries,
        conceptMasteries,
        reviewCards: reviewSchedule,
        latestGrades: mergedGrades,
      }),
    [learnerProfile, exam, examItems, masteries, conceptMasteries, reviewSchedule, mergedGrades],
  );

  const curveballsId = useId();
  const curveballsLabelId = useId();
  const curveballsDescId = useId();
  const retestId = useId();
  const retestLabelId = useId();
  const retestDescId = useId();
  const variantsId = useId();
  const variantsLabelId = useId();
  const variantsDescId = useId();
  const topicsHeadingPrefix = useId();

  // Persist setup choices per exam so returning learners keep their personalized preferences.
  useEffect(() => {
    saveStoredPrefs(scopeKey, {
      objectiveIds: selectedObjectives,
      order,
      statusFilter,
      source,
      limit: lengthPreset === "all" ? null : Number(lengthPreset),
      memoryCurveballs,
      autoRetestMisses,
      shuffleVariants,
    });
  }, [
    scopeKey,
    selectedObjectives,
    order,
    statusFilter,
    source,
    lengthPreset,
    memoryCurveballs,
    autoRetestMisses,
    shuffleVariants,
  ]);

  const topicSummaries = useMemo(
    () => summarizePracticeTopics(exam, examItems, masteries, mergedGrades, source),
    [exam, examItems, masteries, mergedGrades, source],
  );

  const selectedObjSet = useMemo(() => new Set(selectedObjectives), [selectedObjectives]);

  const draftConfig = useMemo<PracticeSessionConfig>(
    () => ({
      objectiveIds: selectedObjectives,
      order,
      statusFilter,
      source,
      limit: lengthPreset === "all" ? null : Number(lengthPreset),
      memoryCurveballs,
      autoRetestMisses,
      shuffleVariants,
    }),
    [
      selectedObjectives,
      order,
      statusFilter,
      source,
      lengthPreset,
      memoryCurveballs,
      autoRetestMisses,
      shuffleVariants,
    ],
  );

  const matchingItems = useMemo(
    () => filterPracticeItems(exam, examItems, draftConfig, mergedGrades),
    [exam, examItems, draftConfig, mergedGrades],
  );

  const matchingUnseenCount = useMemo(
    () => matchingItems.filter((i) => !mergedGrades[i.id]).length,
    [matchingItems, mergedGrades],
  );

  const lengthOptions = useMemo<Array<{ value: LengthPreset; label: string }>>(() => {
    const opts: Array<{ value: LengthPreset; label: string }> = [];
    if (matchingItems.length > 10) opts.push({ value: "10", label: "10" });
    if (matchingItems.length > 20) opts.push({ value: "20", label: "20" });
    if (matchingItems.length > 30) opts.push({ value: "30", label: "30" });
    opts.push({ value: "all", label: matchingItems.length > 0 ? `All (${matchingItems.length})` : "All" });
    return opts;
  }, [matchingItems.length]);

  const effectiveLengthPreset: LengthPreset = lengthOptions.some((o) => o.value === lengthPreset)
    ? lengthPreset
    : "all";
  const effectiveLimit = effectiveLengthPreset === "all" ? null : Number(effectiveLengthPreset);
  const basePlannedCount = effectiveLimit ? Math.min(effectiveLimit, matchingItems.length) : matchingItems.length;

  const expectedCurveballs = useMemo(() => {
    if (!memoryCurveballs || basePlannedCount < 4) return 0;
    const mainIds = new Set(matchingItems.map((i) => i.id));
    const available = countAvailableCurveballs(exam, examItems, mainIds, draftConfig, {
      latestGrades: mergedGrades,
      reviewCards: reviewSchedule,
    });
    if (available === 0) return 0;
    return Math.min(available, Math.max(1, Math.round(basePlannedCount * 0.16)));
  }, [memoryCurveballs, basePlannedCount, matchingItems, exam, examItems, draftConfig, mergedGrades, reviewSchedule]);

  const plannedCount = effectiveLimit === null ? basePlannedCount + expectedCurveballs : basePlannedCount;

  const startSessionWithConfig = useCallback(
    (
      config: PracticeSessionConfig,
      opts?: { pinItemId?: string; seed?: number },
    ) => {
      const plan = buildPracticeQueue(exam, examItems, config, {
        masteries,
        latestGrades: mergedGrades,
        reviewCards: reviewSchedule,
        seed: opts?.seed,
      });

      let entries = plan.entries;
      let startIndex = 0;
      const dualTrack = createDualTrackSessionState();
      let initialReason: string | null = null;

      if (opts?.pinItemId) {
        const idx = entries.findIndex((e) => e.item.id === opts.pinItemId);
        if (idx >= 0) {
          startIndex = idx;
        } else {
          const fallbackItem = examItems.find((i) => i.id === opts.pinItemId);
          if (fallbackItem) {
            const objId =
              fallbackItem.objectives
                .map((r) => normalizeObjectiveId(exam, r))
                .find((x): x is string => x !== null) ?? exam.objectives[0]!.id;
            const domainId = primaryDomainForItem(exam, fallbackItem) ?? exam.blueprint.domains[0]!.id;
            entries = [
              {
                item: fallbackItem,
                objectiveId: objId,
                domainId,
                isCurveball: false,
                reason: null,
                variantSeed: null,
              },
              ...entries,
            ];
            startIndex = 0;
          }
        }
      } else if (config.order === "interleaved" && entries.length > 0) {
        const regularItems = entries.filter((e) => !e.isCurveball).map((e) => e.item);
        const candidates = regularItems.length > 0 ? regularItems : entries.map((e) => e.item);
        const decision = selectNextDualTrackItem({
          exam,
          candidateItems: candidates,
          selectedObjectiveIds: config.objectiveIds ? new Set(config.objectiveIds) : undefined,
          profile: effectiveProfile,
          masteries,
          conceptMasteries,
          reviewCards: reviewSchedule,
          latestGrades: mergedGrades,
          session: dualTrack,
          memoryCurveballs: false,
          shuffleVariants: config.shuffleVariants,
          seed: opts?.seed,
        });
        if (decision) {
          const idx = entries.findIndex((e) => e.item.id === decision.item.id);
          if (idx >= 0) {
            startIndex = idx;
            entries = [...entries];
            entries[idx] = {
              ...entries[idx]!,
              track: decision.track,
              badge: decision.badge,
              reason: decision.reason,
              variantSeed: decision.variantSeed ?? entries[idx]!.variantSeed,
            };
            initialReason = decision.reason;
          }
        }
      }

      if (entries.length === 0) return;

      const nextSession: PracticeActiveSession = {
        config,
        entries,
        currentIndex: startIndex,
        sessionResults: {},
        sessionAttempts: {},
        skippedIds: [],
        draftResponses: {},
        streak: 0,
        retestQueue: [],
        recentPractice: [],
        visitedSiblings: [],
        dualTrack,
        wheelSpinBanner: null,
        dismissedSpinTargets: [],
        overrideCard: null,
      };
      setSession(nextSession);
      setManualVariantSeed(null);
      setAdaptiveReason(initialReason);
      setLastAttempt(null);
      setIsRetrying(false);
      setAutoFocusStem(false);
      resetRephrase();
      resetTimer();
      setView("session");
      document.getElementById("main")?.scrollTo({ top: 0 });
    },
    [
      exam,
      examItems,
      masteries,
      conceptMasteries,
      effectiveProfile,
      mergedGrades,
      reviewSchedule,
      setSession,
      resetRephrase,
      resetTimer,
    ],
  );

  // Handle deep-link launches (e.g., Mastery "Practice 2.3" or Library "Open item").
  useEffect(() => {
    if (!launchIntent || consumedIntentTokenRef.current === launchIntent.token) return;
    consumedIntentTokenRef.current = launchIntent.token;
    onConsumeLaunchIntent?.();

    if (launchIntent.kind === "objective" && launchIntent.objectiveId) {
      const objId = launchIntent.objectiveId;
      setSelectedObjectives([objId]);
      setSource("all");
      setStatusFilter("all");
      setLengthPreset("all");
      const focusedConfig: PracticeSessionConfig = {
        objectiveIds: [objId],
        order,
        statusFilter: "all",
        source: "all",
        limit: null,
        memoryCurveballs,
        autoRetestMisses,
        shuffleVariants,
      };
      startSessionWithConfig(focusedConfig);
    } else if (launchIntent.kind === "item" && launchIntent.itemId) {
      const allConfig: PracticeSessionConfig = {
        objectiveIds: allExamObjectiveIds,
        order: "in_order",
        statusFilter: "all",
        source: "all",
        limit: null,
        memoryCurveballs: false,
        autoRetestMisses,
        shuffleVariants: false,
      };
      startSessionWithConfig(allConfig, { pinItemId: launchIntent.itemId });
    }
  }, [
    launchIntent,
    onConsumeLaunchIntent,
    order,
    memoryCurveballs,
    autoRetestMisses,
    shuffleVariants,
    allExamObjectiveIds,
    startSessionWithConfig,
  ]);

  const activeEntry = session && !session.overrideCard ? session.entries[session.currentIndex] ?? null : null;
  const activeBaseItem = session?.overrideCard?.baseItem ?? activeEntry?.item ?? null;
  const activeVariantSeed =
    manualVariantSeed !== null
      ? manualVariantSeed
      : session?.overrideCard
        ? session.overrideCard.seed
        : activeEntry?.variantSeed ?? null;

  const rephrasedItem = rephrase.rewriteFor(activeBaseItem?.id);
  const savedSlotAttempt: PracticeSessionAttempt | null = useMemo(() => {
    if (!session || !activeBaseItem) return null;
    if (manualVariantSeed !== null || rephrasedItem !== null) return null;
    if (session.overrideCard) return session.overrideCard.attempt ?? null;
    return session.sessionAttempts?.[activeBaseItem.id] ?? null;
  }, [session, activeBaseItem, manualVariantSeed, rephrasedItem]);

  const renderedItem: Item | null = useMemo(() => {
    if (!activeBaseItem) return null;
    if (rephrasedItem) return rephrasedItem;
    if (savedSlotAttempt) return savedSlotAttempt.item;
    if (session?.overrideCard) return session.overrideCard.item;
    return activeVariantSeed !== null ? createItemVariant(activeBaseItem, activeVariantSeed) : activeBaseItem;
  }, [activeBaseItem, rephrasedItem, savedSlotAttempt, session?.overrideCard, activeVariantSeed]);

  const activeVariantKey = `${manualVariantSeed ?? activeVariantSeed ?? "base"}-${rephrasedItem?.id ?? "std"}`;
  const restoredDraftResponse: AnyResponse | undefined = useMemo(() => {
    if (!session || !activeBaseItem || savedSlotAttempt) return undefined;
    const draft = session.draftResponses?.[activeBaseItem.id];
    return draft && draft.variantKey === activeVariantKey ? draft.response : undefined;
  }, [session, activeBaseItem, savedSlotAttempt, activeVariantKey]);

  const tutorDiagnosticContext = useMemo(
    () => (activeBaseItem ? formatTutorDiagnosticContext(effectiveProfile, activeBaseItem, exam) : ""),
    [effectiveProfile, activeBaseItem, exam],
  );

  // Reset per-item UI when moving to another question.
  const activeSlotKey = session?.overrideCard
    ? `override-${session.overrideCard.baseItem.id}-${session.overrideCard.seed}`
    : session && activeEntry
      ? `entry-${session.currentIndex}-${activeEntry.item.id}`
      : "none";

  const singleKeyRef = useRef(singleKeyShortcuts);
  singleKeyRef.current = singleKeyShortcuts;
  const navKeyActionsRef = useRef<{
    canPrev: boolean;
    canNext: boolean;
    prev: () => void;
    next: () => void;
  } | null>(null);
  navKeyActionsRef.current = null;

  // P moves back, N skips/moves forward in the practice set (matching ExamMode single-key shortcuts).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const actions = navKeyActionsRef.current;
      if (!actions || !singleKeyRef.current || e.defaultPrevented || e.repeat || e.metaKey || e.ctrlKey || e.altKey) {
        return;
      }
      if (document.querySelector('[aria-modal="true"], [data-k-popover]')) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      const tag = target?.tagName ?? "";
      const isChoiceInput =
        target instanceof HTMLInputElement && (target.type === "radio" || target.type === "checkbox");
      if (!isChoiceInput && (target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(tag))) return;
      if (target?.getAttribute("role") === "combobox") return;
      if (target?.closest(PBQ_WIDGET_SELECTOR)) return;
      if (target && target !== document.body && target.id !== "main" && !target.closest(".practice-screen")) return;

      const key = e.key.length === 1 ? e.key.toUpperCase() : e.key;
      if (key === "P" && actions.canPrev) {
        e.preventDefault();
        actions.prev();
      } else if (key === "N" && actions.canNext) {
        e.preventDefault();
        actions.next();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    resetTimer();
    setManualVariantSeed(null);
    setLastAttempt(null);
    setIsRetrying(false);
    resetRephrase();
    setReportOpen(false);
    setReportNote("");
    setReportStatus(null);
  }, [activeSlotKey, resetRephrase, resetTimer]);

  // Re-tests of a miss get an AI rewrite (new scenario and distractors) when AI is connected.
  // Must run after the reset effect above, which cancels any in-flight rephrase on slot change.
  // ItemView shows the RephraseStage while pending; cancel or failure falls back to the shuffled variant.
  const retestCard = session?.overrideCard?.badge === RETEST_BADGE ? session.overrideCard : null;
  useEffect(() => {
    if (retestCard && rephrase.canRephrase(retestCard.baseItem)) {
      void rephrase.request(
        retestCard.baseItem,
        () => {
          setLastAttempt(null);
          setIsRetrying(false);
          resetTimer();
        },
        retestCard.baseItem.id,
        retestCard.item,
      );
    }
  }, [activeSlotKey]); // once per slot; rephrase identity changes every render

  // Focus first control when opening report form.
  useEffect(() => {
    if (!reportOpen) return;
    const raf = requestAnimationFrame(() => {
      reportFormRef.current?.querySelector<HTMLElement>("button, select, input")?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [reportOpen]);

  // Keep current row visible in the right-hand session queue.
  useEffect(() => {
    if (view !== "session") return;
    const list = queueRef.current;
    const row = list?.querySelector<HTMLElement>(".queue-item.is-current");
    if (!list || !row) return;
    const top = row.offsetTop - list.offsetTop;
    const visible = top >= list.scrollTop && top + row.offsetHeight <= list.scrollTop + list.clientHeight;
    if (!visible) list.scrollTop = Math.max(0, top - (list.clientHeight - row.offsetHeight) / 2);
  }, [activeSlotKey, view]);

  const solvedIds = useMemo(
    () =>
      new Set(
        Object.entries(mergedGrades)
          .filter(([, g]) => g.correct)
          .map(([id]) => id),
      ),
    [mergedGrades],
  );

  const sessionItems = useMemo(() => session?.entries.map((e) => e.item) ?? [], [session?.entries]);

  const practiceSibling = useMemo(() => {
    if (!activeBaseItem || !session) return null;
    const exclude = new Set(session.visitedSiblings);
    return (
      findSiblingItem(activeBaseItem, sessionItems, { exam, excludeIds: exclude, solvedIds }) ??
      findSiblingItem(activeBaseItem, examItems, { exam, excludeIds: exclude, solvedIds }) ??
      findSiblingItem(activeBaseItem, examItems, { exam, solvedIds })
    );
  }, [activeBaseItem, session, sessionItems, examItems, exam, solvedIds]);

  const dueRetests = useMemo(
    () =>
      (session?.retestQueue ?? []).filter(
        (entry) =>
          entry.dueAfter <= 0 &&
          entry.itemId !== activeBaseItem?.id &&
          examItems.some((i) => i.id === entry.itemId),
      ),
    [session?.retestQueue, activeBaseItem?.id, examItems],
  );

  const openRetestItem = (entry: { itemId: string; seed: number }) => {
    const baseItem = examItems.find((i) => i.id === entry.itemId);
    if (!baseItem || !session) return;
    const variantItem = createItemVariant(baseItem, entry.seed);
    setSession((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        retestQueue: prev.retestQueue.filter((x) => x.itemId !== entry.itemId),
        overrideCard: {
          baseItem,
          item: variantItem,
          badge: RETEST_BADGE,
          reason: RETEST_REASON,
          seed: entry.seed,
        },
      };
    });
    setAdaptiveReason(RETEST_REASON);
    setAutoFocusStem(true);
    resetRephrase();
  };

  const handleGraded = async (g: Grade, response: AnyResponse, assist?: AttemptAssist, gradedItem?: Item) => {
    if (!session || !activeBaseItem || !renderedItem) return;
    const elapsedMs = activeTimer.getElapsedMs();
    const resolvedItem = gradedItem ?? renderedItem;
    const resolvedRephrasedBrand = resolvedItem.provenance.rephrased
      ? (rephrase.rewriteBrandFor(activeBaseItem.id) ?? savedSlotAttempt?.rephrasedBrand ?? null)
      : null;
    const nextAttempt: PracticeSessionAttempt = {
      item: resolvedItem,
      grade: g,
      response,
      rephrasedBrand: resolvedRephrasedBrand,
    };

    setLocalGrades((prev) => ({ ...prev, [activeBaseItem.id]: g }));
    setIsRetrying(false);
    setLastAttempt({ itemId: resolvedItem.id, grade: g, response });

    const nextStreak = g.correct ? session.streak + 1 : 0;
    const nextSessionResults = { ...session.sessionResults, [activeBaseItem.id]: g };
    const allAnswered = session.entries.every((e) => Boolean(nextSessionResults[e.item.id]));

    let nextRetestQueue = session.retestQueue
      .filter((entry) => !(g.correct && entry.itemId === activeBaseItem.id))
      .map((entry) =>
        entry.itemId === activeBaseItem.id ? entry : { ...entry, dueAfter: Math.max(0, entry.dueAfter - 1) },
      );

    // Auto-schedule missed questions for a shuffled re-test a couple questions later when enabled.
    if (
      !g.correct &&
      session.config.autoRetestMisses &&
      session.entries.length > 1 &&
      !nextRetestQueue.some((e) => e.itemId === activeBaseItem.id)
    ) {
      nextRetestQueue = [
        ...nextRetestQueue,
        {
          itemId: activeBaseItem.id,
          dueAfter: 2,
          seed: Date.now() + nextRetestQueue.length * 97 + 41,
        },
      ];
    }

    if (
      (allAnswered && nextRetestQueue.length === 0 && session.entries.length > 1) ||
      nextStreak === 3 ||
      (nextStreak >= 5 && nextStreak % 5 === 0)
    ) {
      setBurstKey((k) => k + 1);
    }

    const objectiveId =
      activeEntry?.objectiveId ??
      activeBaseItem.objectives
        .map((r) => normalizeObjectiveId(exam, r))
        .find((x): x is string => x !== null) ??
      exam.objectives[0]!.id;
    const domainId =
      activeEntry?.domainId ??
      primaryDomainForItem(exam, activeBaseItem) ??
      exam.blueprint.domains[0]!.id;
    const objectiveTitle = exam.objectives.find((o) => o.id === objectiveId)?.title;
    const resolvedTrack: AdaptiveTrack =
      activeEntry?.track ?? (activeEntry?.isCurveball ? "curveball" : "weak_zpd");

    setSession((prev) => {
      if (!prev) return prev;
      const nextDualTrack = advanceDualTrackSessionState(
        prev.dualTrack ?? createDualTrackSessionState(),
        {
          item: activeBaseItem,
          objectiveId,
          domainId,
          objectiveTitle,
          track: resolvedTrack,
          score: g.score,
          correct: g.correct,
        },
      );
      const dismissed = new Set(prev.dismissedSpinTargets ?? []);
      let nextBanner = prev.wheelSpinBanner ?? null;
      if (g.correct && nextBanner && nextBanner.objectiveId === objectiveId) {
        nextBanner = null;
      }
      if (nextDualTrack.lastWheelSpinAlert && !dismissed.has(nextDualTrack.lastWheelSpinAlert.targetId)) {
        nextBanner = nextDualTrack.lastWheelSpinAlert;
      }

      const nextDraftResponses = { ...(prev.draftResponses ?? {}) };
      delete nextDraftResponses[activeBaseItem.id];
      const nextSkippedIds = (prev.skippedIds ?? []).filter((id) => id !== activeBaseItem.id);

      return {
        ...prev,
        sessionResults: nextSessionResults,
        sessionAttempts: { ...(prev.sessionAttempts ?? {}), [activeBaseItem.id]: nextAttempt },
        skippedIds: nextSkippedIds,
        draftResponses: nextDraftResponses,
        overrideCard: prev.overrideCard ? { ...prev.overrideCard, attempt: nextAttempt } : null,
        streak: nextStreak,
        retestQueue: nextRetestQueue,
        recentPractice: [...prev.recentPractice.slice(-49), { id: activeBaseItem.id, type: activeBaseItem.type }],
        dualTrack: nextDualTrack,
        wheelSpinBanner: nextBanner,
      };
    });

    if (repo) {
      await repo.recordResponse({
        pack,
        examCode: exam.code,
        item: activeBaseItem,
        mode: "practice",
        response,
        grade: g,
        elapsedMs,
        hintUsed: assist?.hintOpened,
        eliminatedCount: assist?.eliminatedCount,
      });
      await onGraded();
    }
  };

  const clearDraftForItem = (itemId: string) => {
    setSession((prev) => {
      if (!prev?.draftResponses?.[itemId]) return prev;
      const nextDrafts = { ...prev.draftResponses };
      delete nextDrafts[itemId];
      return { ...prev, draftResponses: nextDrafts };
    });
  };

  const handleDraftChange = (response: AnyResponse) => {
    if (!session || !activeBaseItem || !renderedItem || savedSlotAttempt) return;
    const itemId = activeBaseItem.id;
    const variantKey = activeVariantKey;
    const hasAnswer = isResponseAnswered(renderedItem, response);
    setSession((prev) => {
      if (!prev) return prev;
      const prevDrafts = prev.draftResponses ?? {};
      if (!hasAnswer) {
        if (!(itemId in prevDrafts)) return prev;
        const nextDrafts = { ...prevDrafts };
        delete nextDrafts[itemId];
        return { ...prev, draftResponses: nextDrafts };
      }
      return {
        ...prev,
        draftResponses: { ...prevDrafts, [itemId]: { variantKey, response } },
      };
    });
  };

  const requeueUnansweredRetest = (
    prev: PracticeActiveSession,
    dueAfter: number,
  ): PracticeActiveSession["retestQueue"] => {
    if (
      !prev.overrideCard ||
      prev.overrideCard.badge !== RETEST_BADGE ||
      prev.overrideCard.attempt ||
      prev.retestQueue.some((e) => e.itemId === prev.overrideCard!.baseItem.id)
    ) {
      return prev.retestQueue;
    }
    return [
      ...prev.retestQueue,
      { itemId: prev.overrideCard.baseItem.id, dueAfter, seed: prev.overrideCard.seed },
    ];
  };

  const goPrevQuestion = () => {
    if (!session || session.entries.length === 0) return;
    if (session.overrideCard) {
      setSession((prev) =>
        prev
          ? {
              ...prev,
              retestQueue: requeueUnansweredRetest(prev, 1),
              overrideCard: null,
            }
          : prev,
      );
    } else if (session.currentIndex > 0) {
      setSession((prev) =>
        prev
          ? {
              ...prev,
              currentIndex: prev.currentIndex - 1,
              overrideCard: null,
            }
          : prev,
      );
    } else {
      return;
    }
    setAdaptiveReason(null);
    setAutoFocusStem(true);
    resetRephrase();
  };

  const goNextInQueue = () => {
    if (!session || session.entries.length === 0) return;
    if (session.overrideCard) {
      setSession((prev) => {
        if (!prev) return prev;
        const nextIdx = Math.min(prev.entries.length - 1, prev.currentIndex + 1);
        return {
          ...prev,
          retestQueue: requeueUnansweredRetest(prev, 2),
          currentIndex: nextIdx,
          overrideCard: null,
        };
      });
    } else if (session.currentIndex < session.entries.length - 1) {
      setSession((prev) => {
        if (!prev) return prev;
        const curEntry = prev.entries[prev.currentIndex];
        const isUnanswered = Boolean(curEntry && !prev.sessionResults[curEntry.item.id]);
        const prevSkipped = prev.skippedIds ?? [];
        const nextSkipped =
          isUnanswered && curEntry && !prevSkipped.includes(curEntry.item.id)
            ? [...prevSkipped, curEntry.item.id]
            : prevSkipped;
        return {
          ...prev,
          currentIndex: prev.currentIndex + 1,
          skippedIds: nextSkipped,
          overrideCard: null,
        };
      });
    } else {
      return;
    }
    setAdaptiveReason(null);
    setAutoFocusStem(true);
    resetRephrase();
  };

  const jumpToQueueMatching = (predicate: (entry: PracticeQueueEntry, idx: number) => boolean) => {
    if (!session || session.entries.length === 0) return;
    const total = session.entries.length;
    const startFrom = session.overrideCard ? session.currentIndex : session.currentIndex + 1;
    let targetIdx = -1;
    for (let offset = 0; offset < total; offset++) {
      const candidateIdx = (startFrom + offset) % total;
      if (!session.overrideCard && candidateIdx === session.currentIndex) continue;
      if (predicate(session.entries[candidateIdx]!, candidateIdx)) {
        targetIdx = candidateIdx;
        break;
      }
    }
    if (targetIdx < 0) return;
    setSession((prev) =>
      prev
        ? {
            ...prev,
            retestQueue: requeueUnansweredRetest(prev, 1),
            currentIndex: targetIdx,
            overrideCard: null,
          }
        : prev,
    );
    setAdaptiveReason(null);
    setAutoFocusStem(true);
    resetRephrase();
  };

  const goNextQuestion = () => {
    if (!session) return;
    if (dueRetests.length > 0) {
      openRetestItem(dueRetests[0]!);
      return;
    }
    if (session.entries.length === 0) return;

    // Live Dual-Track selection for Smart Mix sessions.
    if (session.config.order === "interleaved") {
      const unansweredEntries = session.entries.filter((e) => !session.sessionResults[e.item.id]);
      if (unansweredEntries.length > 0) {
        const regularUnanswered = unansweredEntries.filter((e) => !e.isCurveball);
        const curveballUnanswered = unansweredEntries.filter((e) => e.isCurveball);
        const decision = selectNextDualTrackItem({
          exam,
          candidateItems:
            regularUnanswered.length > 0
              ? regularUnanswered.map((e) => e.item)
              : unansweredEntries.map((e) => e.item),
          allExamItems:
            regularUnanswered.length > 0 && curveballUnanswered.length > 0
              ? curveballUnanswered.map((e) => e.item)
              : undefined,
          selectedObjectiveIds: session.config.objectiveIds ? new Set(session.config.objectiveIds) : undefined,
          profile: effectiveProfile,
          masteries,
          conceptMasteries,
          reviewCards: reviewSchedule,
          latestGrades: mergedGrades,
          session: session.dualTrack ?? createDualTrackSessionState(),
          currentItemId: activeBaseItem?.id,
          memoryCurveballs: regularUnanswered.length > 0 && curveballUnanswered.length > 0,
          shuffleVariants: session.config.shuffleVariants,
        });

        if (decision) {
          const nextIdx = session.entries.findIndex((e) => e.item.id === decision.item.id);
          if (nextIdx >= 0) {
            setSession((prev) => {
              if (!prev) return prev;
              const entries = [...prev.entries];
              const existing = entries[nextIdx]!;
              entries[nextIdx] = {
                ...existing,
                track: decision.track,
                badge: decision.badge,
                reason: decision.reason,
                variantSeed: decision.variantSeed ?? existing.variantSeed,
              };
              const dismissed = new Set(prev.dismissedSpinTargets ?? []);
              const nextBanner =
                decision.wheelSpinAlert && !dismissed.has(decision.wheelSpinAlert.targetId)
                  ? decision.wheelSpinAlert
                  : prev.wheelSpinBanner ?? null;
              return {
                ...prev,
                entries,
                currentIndex: nextIdx,
                overrideCard: null,
                wheelSpinBanner: nextBanner,
              };
            });
            setAdaptiveReason(decision.reason);
            setAutoFocusStem(true);
            resetRephrase();
            return;
          }
        }
      }
    }

    // If currently on an override card, advance to the next unanswered entry in the session queue.
    const startFrom = session.overrideCard ? session.currentIndex : session.currentIndex + 1;
    const total = session.entries.length;
    let nextIdx = -1;
    for (let offset = 0; offset < total; offset++) {
      const candidateIdx = (startFrom + offset) % total;
      const entry = session.entries[candidateIdx]!;
      if (!session.sessionResults[entry.item.id]) {
        nextIdx = candidateIdx;
        break;
      }
    }
    // If all entries have been answered, check if any missed retest is still queued and bring it up now.
    if (nextIdx < 0 && session.retestQueue.length > 0) {
      openRetestItem(session.retestQueue[0]!);
      return;
    }
    if (nextIdx < 0) {
      nextIdx = (session.currentIndex + 1) % total;
    }

    setSession((prev) => (prev ? { ...prev, currentIndex: nextIdx, overrideCard: null } : prev));
    setAdaptiveReason(null);
    setAutoFocusStem(true);
    resetRephrase();
  };

  const pickAdaptiveNext = () => {
    if (!session) return;
    if (dueRetests.length > 0) {
      openRetestItem(dueRetests[0]!);
      return;
    }
    const unanswered = session.entries.filter((e) => !session.sessionResults[e.item.id]).map((e) => e.item);
    const pool = unanswered.length > 0 ? unanswered : sessionItems;
    const decision = selectNextDualTrackItem({
      exam,
      candidateItems: pool,
      selectedObjectiveIds: session.config.objectiveIds ? new Set(session.config.objectiveIds) : undefined,
      profile: effectiveProfile,
      masteries,
      conceptMasteries,
      reviewCards: reviewSchedule,
      latestGrades: mergedGrades,
      session: session.dualTrack ?? createDualTrackSessionState(),
      currentItemId: activeBaseItem?.id,
      memoryCurveballs: false,
      shuffleVariants: session.config.shuffleVariants,
    });

    if (decision) {
      const idx = session.entries.findIndex((e) => e.item.id === decision.item.id);
      if (idx >= 0) {
        setSession((prev) => {
          if (!prev) return prev;
          const entries = [...prev.entries];
          const existing = entries[idx]!;
          entries[idx] = {
            ...existing,
            track: decision.track,
            badge: decision.badge,
            reason: decision.reason,
            variantSeed:
              decision.variantSeed ??
              (mergedGrades[decision.item.id] && canProduceVariant(decision.item)
                ? Date.now() + 31
                : existing.variantSeed),
          };
          return { ...prev, entries, currentIndex: idx, overrideCard: null };
        });
        setAdaptiveReason(decision.reason);
        setAutoFocusStem(true);
        resetRephrase();
        return;
      }
    }

    const pick = selectNextAdaptiveItem(exam, sessionItems, masteries, session.recentPractice, undefined, {
      latestGrades: mergedGrades,
      reviewCards: reviewSchedule,
      currentItemId: activeBaseItem?.id,
    });
    if (!pick) return;
    const idx = session.entries.findIndex((e) => e.item.id === pick.item.id);
    if (idx < 0) return;

    setSession((prev) => {
      if (!prev) return prev;
      const entries = [...prev.entries];
      if (mergedGrades[pick.item.id] && canProduceVariant(pick.item)) {
        entries[idx] = { ...entries[idx]!, variantSeed: Date.now() + 31 };
      }
      return { ...prev, entries, currentIndex: idx, overrideCard: null };
    });
    setAdaptiveReason(pick.reason);
    setAutoFocusStem(true);
    resetRephrase();
  };

  const handleTrySibling = () => {
    if (!activeBaseItem || !practiceSibling || !session) return;
    const seed = Date.now() + 53;
    const variantItem = createItemVariant(practiceSibling.item, seed);
    setSession((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        visitedSiblings: [...prev.visitedSiblings.slice(-12), activeBaseItem.id, practiceSibling.item.id],
        overrideCard: {
          baseItem: practiceSibling.item,
          item: variantItem,
          badge: practiceSibling.reason,
          reason: practiceSibling.reason,
          seed,
        },
      };
    });
    setAdaptiveReason(practiceSibling.reason);
    setAutoFocusStem(true);
    resetRephrase();
  };

  const handleQueueRetest = () => {
    if (!activeBaseItem || !session) return;
    setSession((prev) => {
      if (!prev || prev.retestQueue.some((e) => e.itemId === activeBaseItem.id)) return prev;
      return {
        ...prev,
        retestQueue: [...prev.retestQueue, { itemId: activeBaseItem.id, dueAfter: 2, seed: Date.now() + 89 }],
      };
    });
  };

  const handleRephrase = (baseItem: Item, sourceItem: Item) => {
    void rephrase.request(
      baseItem,
      () => {
        setLastAttempt(null);
        setIsRetrying(false);
        resetTimer();
      },
      baseItem.id,
      sourceItem,
    );
  };

  const rephrasedBrand =
    rephrase.rewriteBrandFor(activeBaseItem?.id) ??
    (savedSlotAttempt?.item.provenance.rephrased ? (savedSlotAttempt.rephrasedBrand ?? null) : null);

  const retryActions: RetryActions | undefined = activeBaseItem
    ? {
        siblingReason: practiceSibling?.reason,
        onTrySibling: practiceSibling ? handleTrySibling : undefined,
        retestQueued: Boolean(session?.retestQueue.some((e) => e.itemId === activeBaseItem.id)),
        onRetestLater: handleQueueRetest,
        onRephrase: rephrase.canRephrase(activeBaseItem)
          ? () => handleRephrase(activeBaseItem, renderedItem ?? activeBaseItem)
          : undefined,
        rephrasing: rephrase.isPending(activeBaseItem.id),
        rephraseError: rephrase.errorFor(activeBaseItem.id),
        onCancelRephrase: rephrase.cancel,
        rephraseModelLabel: rephrase.modelLabel ?? undefined,
        rephraseModelId: rephrase.modelId ?? undefined,
        rephraseProviderLabel: rephrase.providerLabel ?? undefined,
        rephraseProviderKind: rephrase.providerKindLabel ?? undefined,
        rephraseModelIcon: rephrase.modelBrand ? (
          <BrandGlyph brand={rephrase.modelBrand} size={rephrase.modelBrand === "acp" ? 22 : 18} />
        ) : undefined,
        rephrasedModelIcon: rephrasedBrand ? (
          <BrandGlyph brand={rephrasedBrand} size={rephrasedBrand === "acp" ? 15 : 13} />
        ) : undefined,
      }
    : undefined;

  const closeReportForm = () => {
    setReportOpen(false);
    requestAnimationFrame(() => reportTriggerRef.current?.focus());
  };

  const handleReportSubmit = async () => {
    if (!repo || !activeBaseItem || !reportNote.trim()) return;
    try {
      await repo.reportItem({
        packId: pack.id,
        itemId: activeBaseItem.id,
        reason: reportReason,
        note: reportNote.trim(),
      });
      setReportNote("");
      setReportOpen(false);
      setReportStatus("Issue logged locally.");
      requestAnimationFrame(() => reportTriggerRef.current?.focus());
    } catch {
      setReportStatus("Could not save report. Please try again.");
    }
  };

  // Topic & subtopic toggle helpers
  const toggleDomain = (topic: PracticeTopicSummary) => {
    const subIds = topic.subtopics.map((s) => s.objectiveId);
    const allSelected = subIds.every((id) => selectedObjSet.has(id));
    setSelectedObjectives((prev) => {
      const next = new Set(prev);
      if (allSelected) {
        for (const id of subIds) next.delete(id);
      } else {
        for (const id of subIds) next.add(id);
      }
      return allExamObjectiveIds.filter((id) => next.has(id));
    });
  };

  const toggleSubtopic = (objectiveId: string) => {
    setSelectedObjectives((prev) => {
      const next = new Set(prev);
      if (next.has(objectiveId)) next.delete(objectiveId);
      else next.add(objectiveId);
      return allExamObjectiveIds.filter((id) => next.has(id));
    });
  };

  const allExpanded =
    topicSummaries.length > 0 && topicSummaries.every((t) => Boolean(expandedDomains[t.domainId]));
  const toggleExpandAll = () => {
    const nextState = !allExpanded;
    const map: Record<string, boolean> = {};
    for (const t of topicSummaries) map[t.domainId] = nextState;
    setExpandedDomains(map);
  };

  const selectedTopicCount = useMemo(
    () =>
      topicSummaries.filter((t) => t.subtopics.some((s) => selectedObjSet.has(s.objectiveId))).length,
    [topicSummaries, selectedObjSet],
  );

  // ================= SETUP VIEW =================
  if (view === "setup" || !session || session.entries.length === 0) {
    const startCurrentPlan = () => {
      startSessionWithConfig({
        ...draftConfig,
        limit: effectiveLimit,
      });
    };

    const hasResumable = Boolean(session && session.entries.length > 0);
    const resumableAnswered = session ? Object.keys(session.sessionResults).length : 0;

    const resumeSession = () => {
      if (!session) return;
      if (!session.overrideCard) {
        const cur = session.entries[session.currentIndex];
        if (cur && session.sessionResults[cur.item.id]) {
          const total = session.entries.length;
          for (let offset = 1; offset < total; offset++) {
            const idx = (session.currentIndex + offset) % total;
            if (!session.sessionResults[session.entries[idx]!.item.id]) {
              setSession((prev) => (prev ? { ...prev, currentIndex: idx } : prev));
              break;
            }
          }
        }
      }
      setView("session");
    };

    const sameSelection = (ids: string[]) =>
      ids.length === selectedObjectives.length && ids.every((id) => selectedObjSet.has(id));

    const weakestPresetIds = pickWeakestObjectives(topicSummaries);
    const unseenMissedPresetIds = pickUnseenOrMissedObjectives(topicSummaries);
    const isAllSelected =
      allExamObjectiveIds.length > 0 && selectedObjectives.length === allExamObjectiveIds.length;
    const isWeakestActive = !isAllSelected && weakestPresetIds.length > 0 && sameSelection(weakestPresetIds);
    const isUnseenMissedActive =
      !isAllSelected && unseenMissedPresetIds.length > 0 && sameSelection(unseenMissedPresetIds);

    const normalizedQuery = topicQuery.trim().toLowerCase();
    const visibleTopics = topicSummaries
      .map((topic) => {
        if (!normalizedQuery) return topic;
        const domainMatches =
          topic.title.toLowerCase().includes(normalizedQuery) ||
          `${topic.domainId}.0`.includes(normalizedQuery);
        if (domainMatches) return topic;
        const filteredSubs = topic.subtopics.filter(
          (s) =>
            s.title.toLowerCase().includes(normalizedQuery) ||
            s.objectiveId.toLowerCase().includes(normalizedQuery),
        );
        return filteredSubs.length > 0 ? { ...topic, subtopics: filteredSubs } : null;
      })
      .filter((t): t is PracticeTopicSummary => t !== null);

    const matchingMissedCount = matchingItems.filter((i) => {
      const g = mergedGrades[i.id];
      return Boolean(g && !g.correct);
    }).length;
    const mainSlots = Math.max(0, plannedCount - expectedCurveballs);
    const mixUnseen = Math.min(mainSlots, matchingUnseenCount);
    const mixMissed = Math.min(Math.max(0, mainSlots - mixUnseen), matchingMissedCount);
    const mixReview = Math.max(0, mainSlots - mixUnseen - mixMissed);
    const estMinutes = Math.max(1, Math.round((plannedCount * 35) / 60));

    const handleOrderKeyDown = (e: React.KeyboardEvent, idx: number) => {
      let next = idx;
      if (e.key === "ArrowRight" || e.key === "ArrowDown") next = (idx + 1) % ORDER_CARDS.length;
      else if (e.key === "ArrowLeft" || e.key === "ArrowUp")
        next = (idx - 1 + ORDER_CARDS.length) % ORDER_CARDS.length;
      else if (e.key === "Home") next = 0;
      else if (e.key === "End") next = ORDER_CARDS.length - 1;
      else return;
      e.preventDefault();
      setOrder(ORDER_CARDS[next]!.value);
      const parent = (e.currentTarget as HTMLElement).parentElement;
      const target = parent?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next];
      target?.focus();
    };

    return (
      <div className="stack-page practice-setup-screen">
        <header className="screen-head">
          <div>
            <h1 className="screen-title">Practice</h1>
            <p className="screen-sub tabular">
              Choose the topics, order, and recall mix you want ({examItems.length} questions in{" "}
              {exam.title.replace(/^CompTIA\s+/i, "")}).
            </p>
          </div>
          {hasResumable && (
            <div className="head-actions">
              <Button
                variant="secondary"
                size="sm"
                icon={<PlayIcon size={14} />}
                onClick={resumeSession}
              >
                Resume session ({resumableAnswered}/{session!.entries.length})
              </Button>
            </div>
          )}
        </header>

        <div className="practice-setup-grid">
          <section className="practice-topics-pane" aria-label="Topics and subtopics">
            <div className="practice-topics-head">
              <div>
                <h2 className="practice-pane-title">Topics &amp; subtopics</h2>
                <p className="k-muted-text tabular">
                  {selectedObjectives.length} of {allExamObjectiveIds.length} subtopics selected across{" "}
                  {selectedTopicCount} topic{selectedTopicCount === 1 ? "" : "s"}
                </p>
              </div>
              <Button variant="quiet" size="sm" onClick={toggleExpandAll}>
                {allExpanded ? "Collapse" : "Expand all"}
              </Button>
            </div>

            <div className="practice-topics-toolbar">
              <div className="practice-presets" role="group" aria-label="Quick topic presets">
                <button
                  type="button"
                  className={`practice-preset-chip ${isAllSelected ? "is-active" : ""}`}
                  onClick={() => setSelectedObjectives(allExamObjectiveIds)}
                >
                  All
                </button>
                <button
                  type="button"
                  className={`practice-preset-chip ${isWeakestActive ? "is-active" : ""}`}
                  onClick={() => setSelectedObjectives(weakestPresetIds)}
                >
                  Weakest
                </button>
                <button
                  type="button"
                  className={`practice-preset-chip ${isUnseenMissedActive ? "is-active" : ""}`}
                  onClick={() => {
                    setSelectedObjectives(
                      unseenMissedPresetIds.length > 0 ? unseenMissedPresetIds : allExamObjectiveIds,
                    );
                  }}
                >
                  Unseen &amp; missed
                </button>
                <button
                  type="button"
                  className="practice-preset-chip is-clear"
                  disabled={selectedObjectives.length === 0}
                  onClick={() => setSelectedObjectives([])}
                >
                  Clear
                </button>
              </div>

              <div className="practice-topic-search">
                <SearchIcon size={14} />
                <input
                  type="text"
                  inputMode="search"
                  value={topicQuery}
                  onChange={(e) => setTopicQuery(e.target.value)}
                  placeholder="Filter topics…"
                  aria-label="Filter topics or subtopics"
                />
                {topicQuery && (
                  <button
                    type="button"
                    className="practice-search-clear"
                    aria-label="Clear filter"
                    onClick={() => setTopicQuery("")}
                  >
                    <CloseIcon size={12} />
                  </button>
                )}
              </div>
            </div>

            <div className="practice-topic-list">
              {visibleTopics.length === 0 ? (
                <div className="practice-topic-empty">
                  <p className="k-muted-text">No topics or subtopics match “{topicQuery.trim()}”.</p>
                  <Button variant="secondary" size="sm" onClick={() => setTopicQuery("")}>
                    Clear filter
                  </Button>
                </div>
              ) : (
                visibleTopics.map((topic) => {
                  const fullTopic = topicSummaries.find((t) => t.domainId === topic.domainId) ?? topic;
                  const subIds = fullTopic.subtopics.map((s) => s.objectiveId);
                  const selectedCount = subIds.filter((id) => selectedObjSet.has(id)).length;
                  const selectedQuestions = fullTopic.subtopics
                    .filter((s) => selectedObjSet.has(s.objectiveId))
                    .reduce((sum, s) => sum + s.total, 0);
                  const allChecked = subIds.length > 0 && selectedCount === subIds.length;
                  const someChecked = selectedCount > 0 && selectedCount < subIds.length;
                  const noneChecked = selectedCount === 0;
                  const isExpanded = normalizedQuery.length > 0 || Boolean(expandedDomains[topic.domainId]);
                  const panelId = `${topicsHeadingPrefix}-domain-${topic.domainId}`;

                  return (
                    <div
                      key={topic.domainId}
                      className={`practice-topic-group ${noneChecked ? "is-unselected" : ""}`}
                    >
                      <div className="practice-topic-row">
                        <TopicCheckbox
                          checked={allChecked}
                          indeterminate={someChecked}
                          onChange={() => toggleDomain(fullTopic)}
                          ariaLabel={`Select all subtopics in ${topic.domainId}.0 ${topic.title}`}
                        />
                        <button
                          type="button"
                          className="practice-topic-expand"
                          aria-expanded={isExpanded}
                          aria-controls={panelId}
                          onClick={() =>
                            setExpandedDomains((prev) => ({
                              ...prev,
                              [topic.domainId]: !prev[topic.domainId],
                            }))
                          }
                        >
                          <span className="practice-topic-copy">
                            <span className="practice-topic-title">
                              <span className="practice-topic-code mono">{topic.domainId}.0</span>
                              <span className="practice-topic-name">{topic.title}</span>
                            </span>
                            <span className="practice-topic-meta tabular">
                              <span>{Math.round(topic.weight * 100)}% of exam</span>
                              <span>
                                {selectedCount}/{subIds.length} subtopics
                              </span>
                              {topic.averageMastery !== null ? (
                                <span
                                  className={
                                    topic.averageMastery >= 0.8
                                      ? "is-strong"
                                      : topic.averageMastery < 0.6
                                        ? "is-weak"
                                        : ""
                                  }
                                >
                                  {Math.round(topic.averageMastery * 100)}% mastery
                                </span>
                              ) : (
                                <span>New</span>
                              )}
                            </span>
                          </span>
                          <span className="practice-topic-right tabular">
                            <span className="practice-topic-qty">
                              {someChecked ? `${selectedQuestions}/${topic.total}` : topic.total}
                            </span>
                            <span className="practice-topic-chevron" aria-hidden="true">
                              {isExpanded ? <ChevronDownIcon size={15} /> : <ChevronRightIcon size={15} />}
                            </span>
                          </span>
                        </button>
                      </div>

                      {isExpanded && (
                        <ul id={panelId} className="practice-subtopic-list">
                          {topic.subtopics.map((sub) => {
                            const checked = selectedObjSet.has(sub.objectiveId);
                            const subCheckId = `${topicsHeadingPrefix}-sub-${sub.objectiveId}`;
                            return (
                              <li key={sub.objectiveId}>
                                <label
                                  htmlFor={subCheckId}
                                  className={`practice-subtopic-row ${checked ? "is-selected" : "is-unselected"} ${
                                    sub.total === 0 ? "is-empty" : ""
                                  }`}
                                >
                                  <input
                                    id={subCheckId}
                                    type="checkbox"
                                    className="practice-check"
                                    checked={checked}
                                    onChange={() => toggleSubtopic(sub.objectiveId)}
                                  />
                                  <span className="practice-subtopic-code mono">{sub.objectiveId}</span>
                                  <span className="practice-subtopic-title">{sub.title}</span>
                                  <span className="practice-subtopic-stats tabular">
                                    {sub.missed > 0 && (
                                      <span className="practice-stat-missed">{sub.missed} missed</span>
                                    )}
                                    {sub.masteryScore !== null && (
                                      <span
                                        className={`practice-stat-mastery ${
                                          sub.masteryScore >= 0.8
                                            ? "is-strong"
                                            : sub.masteryScore < 0.6
                                              ? "is-weak"
                                              : ""
                                        }`}
                                      >
                                        {Math.round(sub.masteryScore * 100)}%
                                      </span>
                                    )}
                                    <span className="practice-stat-count">{sub.total}</span>
                                  </span>
                                </label>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </section>

          <aside className="practice-plan-pane" aria-label="Session plan">
            <div className="practice-plan-head">
              <h2 className="practice-pane-title">Session plan</h2>
              {plannedCount > 0 && (
                <span className="practice-est-time tabular">
                  <ClockIcon size={12} />
                  <span>~{estMinutes} min</span>
                </span>
              )}
            </div>

            <div className="practice-plan-fields">
              <div className="practice-field">
                <span className="practice-field-label">Question order</span>
                <div className="practice-order-grid" role="radiogroup" aria-label="Question order">
                  {ORDER_CARDS.map(({ value, label, cue, Icon }, idx) => {
                    const active = order === value;
                    const titleId = `${topicsHeadingPrefix}-order-${value}`;
                    const cueId = `${topicsHeadingPrefix}-order-cue-${value}`;
                    return (
                      <button
                        key={value}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        aria-labelledby={titleId}
                        aria-describedby={cueId}
                        tabIndex={active ? 0 : -1}
                        className={`practice-order-card ${active ? "is-active" : ""}`}
                        onClick={() => setOrder(value)}
                        onKeyDown={(e) => handleOrderKeyDown(e, idx)}
                      >
                        <span className="practice-order-icon" aria-hidden="true">
                          <Icon size={15} />
                        </span>
                        <span id={titleId} className="practice-order-title">
                          {label}
                        </span>
                        <span id={cueId} className="practice-order-cue">
                          {cue}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="practice-field">
                <span className="practice-field-label">Include</span>
                <PillTray
                  label="Question focus"
                  value={statusFilter}
                  onChange={setStatusFilter}
                  options={[
                    { value: "all", label: "All" },
                    { value: "unseen_or_missed", label: "Unseen & missed" },
                    { value: "missed", label: "Missed only" },
                  ]}
                />
              </div>

              <div className="practice-field">
                <span className="practice-field-label">Session length</span>
                <PillTray
                  label="Session length"
                  value={effectiveLengthPreset}
                  onChange={setLengthPreset}
                  options={lengthOptions}
                />
              </div>

              {origins.length > 1 && (
                <div className="practice-field">
                  <span className="practice-field-label">Source</span>
                  {origins.length <= 3 ? (
                    <PillTray
                      label="Source"
                      value={source}
                      onChange={setSource}
                      options={[
                        { value: "all" as SourceFilter, label: "All" },
                        ...origins.map((o) => ({ value: o as SourceFilter, label: ORIGIN_SHORT[o] })),
                      ]}
                    />
                  ) : (
                    <Select
                      size="sm"
                      aria-label="Source"
                      value={source}
                      onChange={setSource}
                      options={[
                        { value: "all" as SourceFilter, label: "All sources" },
                        ...origins.map((o) => ({
                          value: o as SourceFilter,
                          label: provenanceLabel({ origin: o, method: "human" }).badge,
                        })),
                      ]}
                    />
                  )}
                </div>
              )}

              <div className="practice-boosters">
                <p className="practice-field-label">Memory &amp; recall boosters</p>
                <div className="practice-booster-list">
                  <label className="practice-booster-row" htmlFor={curveballsId}>
                    <span className="practice-booster-copy">
                      <strong id={curveballsLabelId}>Memory curveballs</strong>
                      <span id={curveballsDescId} className="practice-booster-desc">
                        Mix ~15% surprise recall questions across topics
                      </span>
                    </span>
                    <Switch
                      id={curveballsId}
                      checked={memoryCurveballs}
                      onChange={setMemoryCurveballs}
                      aria-labelledby={curveballsLabelId}
                      aria-describedby={curveballsDescId}
                    />
                  </label>

                  <label className="practice-booster-row" htmlFor={retestId}>
                    <span className="practice-booster-copy">
                      <strong id={retestLabelId}>Auto-retest misses</strong>
                      <span id={retestDescId} className="practice-booster-desc">
                        Bring missed questions back shuffled later
                      </span>
                    </span>
                    <Switch
                      id={retestId}
                      checked={autoRetestMisses}
                      onChange={setAutoRetestMisses}
                      aria-labelledby={retestLabelId}
                      aria-describedby={retestDescId}
                    />
                  </label>

                  <label className="practice-booster-row" htmlFor={variantsId}>
                    <span className="practice-booster-copy">
                      <strong id={variantsLabelId}>Shuffle choices &amp; variants</strong>
                      <span id={variantsDescId} className="practice-booster-desc">
                        Randomize option order so you learn concepts
                      </span>
                    </span>
                    <Switch
                      id={variantsId}
                      checked={shuffleVariants}
                      onChange={setShuffleVariants}
                      aria-labelledby={variantsLabelId}
                      aria-describedby={variantsDescId}
                    />
                  </label>
                </div>
              </div>
            </div>

            <div className="practice-plan-footer">
              {matchingItems.length > 0 ? (
                <div className="practice-recipe">
                  <div className="practice-recipe-head tabular">
                    <strong>
                      {plannedCount} question{plannedCount === 1 ? "" : "s"}
                    </strong>
                    <span className="practice-recipe-sub">
                      {ORDER_LABELS[order]}
                      {effectiveLimit !== null && matchingItems.length > effectiveLimit
                        ? `, from ${matchingItems.length} matching`
                        : ""}
                    </span>
                  </div>

                  <div className="practice-mix-bar" aria-hidden="true">
                    {mixUnseen > 0 && (
                      <span className="practice-mix-seg is-unseen" style={{ flexGrow: mixUnseen }} />
                    )}
                    {mixMissed > 0 && (
                      <span className="practice-mix-seg is-missed" style={{ flexGrow: mixMissed }} />
                    )}
                    {mixReview > 0 && (
                      <span className="practice-mix-seg is-review" style={{ flexGrow: mixReview }} />
                    )}
                    {expectedCurveballs > 0 && (
                      <span
                        className="practice-mix-seg is-curveball"
                        style={{ flexGrow: expectedCurveballs }}
                      />
                    )}
                  </div>

                  <div className="practice-mix-legend tabular">
                    {mixUnseen > 0 && (
                      <span className="practice-mix-item">
                        <span className="practice-mix-dot is-unseen" aria-hidden="true" />
                        {mixUnseen} unseen
                      </span>
                    )}
                    {mixMissed > 0 && (
                      <span className="practice-mix-item">
                        <span className="practice-mix-dot is-missed" aria-hidden="true" />
                        {mixMissed} missed
                      </span>
                    )}
                    {mixReview > 0 && (
                      <span className="practice-mix-item">
                        <span className="practice-mix-dot is-review" aria-hidden="true" />
                        {mixReview} review
                      </span>
                    )}
                    {expectedCurveballs > 0 && (
                      <span className="practice-mix-item">
                        <span className="practice-mix-dot is-curveball" aria-hidden="true" />
                        ~{expectedCurveballs} curveball{expectedCurveballs === 1 ? "" : "s"}
                      </span>
                    )}
                  </div>
                </div>
              ) : (
                <p className="practice-plan-summary practice-plan-empty">
                  {selectedObjectives.length === 0
                    ? "Select at least one topic or subtopic to start."
                    : statusFilter === "missed"
                      ? "No missed questions in these topics yet. Switch Include to All or Unseen & missed."
                      : "No questions match these filters. Try selecting more subtopics or switching Include to All."}
                </p>
              )}

              <Button
                variant="primary"
                size="lg"
                className="practice-start-btn"
                icon={<PlayIcon size={14} />}
                disabled={matchingItems.length === 0}
                onClick={startCurrentPlan}
              >
                Start practice
              </Button>
            </div>
          </aside>
        </div>
      </div>
    );
  }

  // ================= ACTIVE SESSION VIEW =================
  const answeredCount = session.entries.filter((e) => Boolean(session.sessionResults[e.item.id])).length;
  const correctCount = session.entries.filter((e) => Boolean(session.sessionResults[e.item.id]?.correct)).length;
  const skippedSet = new Set(
    (session.skippedIds ?? []).filter((id) => !session.sessionResults[id]),
  );
  const skippedCount = session.entries.filter(
    (e) => !session.sessionResults[e.item.id] && skippedSet.has(e.item.id),
  ).length;
  const otherSkippedCount = session.entries.filter(
    (e, idx) =>
      !session.sessionResults[e.item.id] &&
      skippedSet.has(e.item.id) &&
      (Boolean(session.overrideCard) || idx !== session.currentIndex),
  ).length;
  const otherUnansweredCount = session.entries.filter(
    (e, idx) =>
      !session.sessionResults[e.item.id] && (Boolean(session.overrideCard) || idx !== session.currentIndex),
  ).length;
  const missedInSession = session.entries
    .filter((e) => session.sessionResults[e.item.id] && !session.sessionResults[e.item.id]!.correct)
    .map((e) => e.item);
  const progressPct = session.entries.length > 0 ? answeredCount / session.entries.length : 0;
  const currentAttempt = isRetrying
    ? null
    : lastAttempt && renderedItem && lastAttempt.itemId === renderedItem.id
      ? lastAttempt
      : savedSlotAttempt
        ? { itemId: savedSlotAttempt.item.id, grade: savedSlotAttempt.grade, response: savedSlotAttempt.response }
        : null;
  const sessionComplete =
    session.entries.length > 0 &&
    answeredCount === session.entries.length &&
    session.retestQueue.length === 0 &&
    Boolean(currentAttempt);

  const canGoPrev = Boolean(session.overrideCard) || session.currentIndex > 0;
  const canGoNext = Boolean(session.overrideCard) || session.currentIndex < session.entries.length - 1;
  const showQuestionNav = session.entries.length > 1 || Boolean(session.overrideCard);
  const nextNavLabel = !currentAttempt && canGoNext ? "Skip" : "Next";
  const isCurrentSkipped = Boolean(
    !session.overrideCard && activeEntry && !currentAttempt && skippedSet.has(activeEntry.item.id),
  );
  const isRephrasingCurrent = Boolean(activeBaseItem && rephrase.isPending(activeBaseItem.id));

  if (showQuestionNav && !isRephrasingCurrent && !reportOpen) {
    navKeyActionsRef.current = {
      canPrev: canGoPrev,
      canNext: canGoNext,
      prev: goPrevQuestion,
      next: goNextInQueue,
    };
  }

  const canVariantSelected = Boolean(activeBaseItem && canProduceVariant(activeBaseItem));
  const isCurveballNow = Boolean(activeEntry?.isCurveball && !session.overrideCard);
  const activeReason =
    retestCard && rephrasedItem
      ? RETEST_AI_REASON
      : (adaptiveReason ?? session.overrideCard?.reason ?? activeEntry?.reason ?? null);

  const scopeSummary =
    session.config.objectiveIds && session.config.objectiveIds.length === 1
      ? session.config.objectiveIds[0]!
      : session.config.objectiveIds && session.config.objectiveIds.length < allExamObjectiveIds.length
        ? `${session.config.objectiveIds.length} subtopics`
        : "all topics";

  const retryMissedSession = () => {
    if (missedInSession.length === 0) return;
    const missedObjs = [
      ...new Set(
        missedInSession
          .flatMap((i) => i.objectives)
          .map((r) => normalizeObjectiveId(exam, r))
          .filter((x): x is string => x !== null),
      ),
    ];
    startSessionWithConfig({
      ...session.config,
      objectiveIds: missedObjs,
      order: "shuffle",
      statusFilter: "missed",
      limit: null,
      memoryCurveballs: false,
      shuffleVariants: true,
    });
  };

  return (
    <div className="practice-screen">
      <header className="screen-head">
        <div>
          <h1 className="screen-title">Practice</h1>
          <p className="screen-sub tabular">
            {activeReason
              ? activeReason
              : `Question ${Math.min(session.entries.length, session.currentIndex + 1)} of ${session.entries.length}, ${ORDER_LABELS[session.config.order]}, ${scopeSummary}`}
          </p>
        </div>
        <div className="head-actions">
          <StreakPill streak={session.streak} />
          <Button
            variant="secondary"
            size="sm"
            icon={<SlidersIcon size={14} />}
            onClick={() => setView("setup")}
          >
            Setup
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon={<TargetIcon size={14} />}
            disabled={session.entries.length === 0 && dueRetests.length === 0}
            onClick={pickAdaptiveNext}
          >
            Adaptive next
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon={<RefreshIcon size={14} />}
            disabled={!canVariantSelected}
            onClick={() => {
              if (activeBaseItem) clearDraftForItem(activeBaseItem.id);
              resetRephrase();
              setLastAttempt(null);
              setIsRetrying(false);
              setManualVariantSeed((s) => (s === null ? Date.now() : s + 17));
            }}
            title={
              canVariantSelected
                ? "Shuffle choices or re-roll firewall subnets"
                : "Variants aren't available for this question type"
            }
          >
            New variant
          </Button>
          {isCurveballNow && (
            <StatusBadge
              status="learning"
              label="Memory curveball"
              title={activeEntry?.reason ?? "Surprise recall question to test long-term memory"}
            />
          )}
          {!isCurveballNow && !session.overrideCard && activeEntry?.badge && (
            <StatusBadge
              status={badgeStatusForTrack(activeEntry.track)}
              label={activeEntry.badge}
              title={activeEntry.reason ?? undefined}
            />
          )}
          {session.overrideCard && (
            <StatusBadge
              status="learning"
              label={retestCard && rephrasedItem ? "Re-test" : session.overrideCard.badge}
              title={retestCard && rephrasedItem ? RETEST_AI_REASON : session.overrideCard.reason}
            />
          )}
          {!rephrasedItem && manualVariantSeed !== null && <StatusBadge status="info" label="Variant" />}
          {session.retestQueue.length > 0 && (
            <StatusBadge
              status="learning"
              label={`${session.retestQueue.length} queued`}
              title="Missed questions scheduled to come back shuffled"
            />
          )}
        </div>
      </header>

      {dueRetests.length > 0 && (
        <div className="retest-banner" role="status">
          <span className="retest-banner-copy">
            <TimerIcon size={15} />
            <span>
              <strong>
                {dueRetests.length} missed question{dueRetests.length === 1 ? "" : "s"}
              </strong>{" "}
              ready for a shuffled re-test
            </span>
          </span>
          <Button
            variant="primary"
            size="sm"
            className="btn-next-pop"
            onClick={() => openRetestItem(dueRetests[0]!)}
          >
            Re-test now
          </Button>
        </div>
      )}

      <div role="status" aria-live="polite" aria-atomic="true">
        {session.wheelSpinBanner && (
          <div className="pivot-banner">
            <span className="pivot-banner-copy">
              <SparkleIcon size={15} />
              <span>
                <strong>Stuck on {session.wheelSpinBanner.label}</strong> ({session.wheelSpinBanner.recentMisses} misses
                in a row) — rotating to a stronger topic while you reset.
              </span>
            </span>
            <div className="pivot-banner-actions">
              {onOpenLearnObjective && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => onOpenLearnObjective(session.wheelSpinBanner!.objectiveId)}
                >
                  Open walkthrough
                </Button>
              )}
              {onOpenExplainObjective && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => onOpenExplainObjective(session.wheelSpinBanner!.objectiveId)}
                >
                  Explain it back
                </Button>
              )}
              <Button
                variant="quiet"
                size="sm"
                onClick={() =>
                  setSession((prev) => {
                    if (!prev || !prev.wheelSpinBanner) return prev;
                    return {
                      ...prev,
                      dismissedSpinTargets: [
                        ...(prev.dismissedSpinTargets ?? []),
                        prev.wheelSpinBanner.targetId,
                      ],
                      wheelSpinBanner: null,
                    };
                  })
                }
              >
                Dismiss
              </Button>
            </div>
          </div>
        )}
      </div>

      <div className="practice-layout">
        <div className="practice-main stage-celebrate-host">
          <CelebrationBurst
            active={burstKey > 0}
            triggerKey={burstKey}
            tone="mixed"
            count={26}
            spread={1.05}
          />

          {activeBaseItem && renderedItem ? (
            <>
              <ItemView
                key={`${activeSlotKey}-${activeVariantKey}`}
                item={renderedItem}
                response={savedSlotAttempt?.response ?? restoredDraftResponse}
                onResponseChange={handleDraftChange}
                grade={savedSlotAttempt?.grade ?? null}
                streak={session.streak}
                retryActions={retryActions}
                onGraded={(g, r, assist, gradedItem) => void handleGraded(g, r, assist, gradedItem)}
                onRetry={() => {
                  clearDraftForItem(activeBaseItem.id);
                  setIsRetrying(true);
                  setLastAttempt(null);
                }}
                hotkeys={singleKeyShortcuts && !sessionComplete}
                autoFocusStem={autoFocusStem}
                onNext={
                  !sessionComplete && (session.entries.length > 1 || dueRetests.length > 0 || session.retestQueue.length > 0)
                    ? goNextQuestion
                    : undefined
                }
                nextLabel={dueRetests.length > 0 ? "Re-test a miss" : "Next question"}
              />

              {showQuestionNav && !isRephrasingCurrent && (
                /* tells-ok: fake-shortcut P and N are bound in the PracticeView keydown listener above */
                <nav className="practice-nav-bar" aria-label="Question navigation">
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<ChevronLeftIcon size={14} />}
                    kbd={singleKeyShortcuts ? "P" : undefined}
                    aria-keyshortcuts={singleKeyShortcuts ? "P" : undefined}
                    disabled={!canGoPrev}
                    onClick={goPrevQuestion}
                    title={session.overrideCard ? "Return to question in queue" : "Previous question"}
                  >
                    Previous
                  </Button>

                  <div className="practice-nav-status tabular">
                    <span>
                      {session.overrideCard
                        ? `Queue ${Math.min(session.entries.length, session.currentIndex + 1)} of ${session.entries.length}`
                        : `Question ${Math.min(session.entries.length, session.currentIndex + 1)} of ${session.entries.length}`}
                    </span>
                    {otherSkippedCount > 0 ? (
                      <button
                        type="button"
                        className="practice-nav-jump"
                        onClick={() =>
                          jumpToQueueMatching(
                            (e) => !session.sessionResults[e.item.id] && skippedSet.has(e.item.id),
                          )
                        }
                        title="Jump to next skipped question"
                      >
                        {skippedCount} skipped
                      </button>
                    ) : isCurrentSkipped ? (
                      <span className="practice-nav-tag">Skipped earlier</span>
                    ) : !canGoNext && otherUnansweredCount > 0 ? (
                      <button
                        type="button"
                        className="practice-nav-jump"
                        onClick={() => jumpToQueueMatching((e) => !session.sessionResults[e.item.id])}
                        title="Jump to next unanswered question"
                      >
                        {otherUnansweredCount} unanswered
                      </button>
                    ) : null}
                  </div>

                  <Button
                    variant="secondary"
                    size="sm"
                    kbd={singleKeyShortcuts ? "N" : undefined}
                    aria-keyshortcuts={singleKeyShortcuts ? "N" : undefined}
                    disabled={!canGoNext}
                    onClick={goNextInQueue}
                    title={
                      !currentAttempt && canGoNext
                        ? "Skip for now and come back later"
                        : "Next question in queue"
                    }
                  >
                    <span className="practice-nav-btn-label">
                      <span>{nextNavLabel}</span>
                      <ChevronRightIcon size={14} />
                    </span>
                  </Button>
                </nav>
              )}

              {sessionComplete && (
                <section className="sheet sheet-celebrate practice-complete-card" aria-label="Session complete">
                  <div className="practice-complete-body">
                    <div className="practice-complete-lead">
                      <MasteryRing
                        value={session.entries.length > 0 ? correctCount / session.entries.length : 0}
                        size={52}
                        stroke={4.5}
                        tone={correctCount / session.entries.length >= 0.8 ? "emerald" : "cobalt"}
                        ariaLabel={`${correctCount} of ${session.entries.length} right`}
                      />
                      <div>
                        <span className="practice-complete-label">
                          <SparkleIcon size={13} />
                          <span>Session complete</span>
                        </span>
                        <h2 className="practice-complete-title tabular">
                          {correctCount} of {session.entries.length} right (
                          {Math.round((correctCount / session.entries.length) * 100)}%)
                        </h2>
                        <p className="k-muted-text">
                          Keep momentum going with a fresh shuffled round or adjust your topics.
                        </p>
                      </div>
                    </div>
                    <div className="practice-complete-actions">
                      {missedInSession.length > 0 && (
                        <Button variant="primary" onClick={retryMissedSession}>
                          Retry missed ({missedInSession.length})
                        </Button>
                      )}
                      <Button
                        variant={missedInSession.length > 0 ? "secondary" : "primary"}
                        icon={<RefreshIcon size={14} />}
                        onClick={() =>
                          startSessionWithConfig({
                            ...session.config,
                            order: session.config.order === "in_order" ? "shuffle" : session.config.order,
                            shuffleVariants: true,
                          })
                        }
                      >
                        New shuffled round
                      </Button>
                      <Button variant="secondary" icon={<SlidersIcon size={14} />} onClick={() => setView("setup")}>
                        Change topics
                      </Button>
                    </div>
                  </div>
                </section>
              )}

              {!isRephrasingCurrent && (
                <>
                  <TutorActionBar
                    item={renderedItem}
                    aiConfig={aiConfig}
                    lastGrade={currentAttempt?.grade ?? null}
                    lastResponse={currentAttempt?.response ?? null}
                    diagnosticContext={tutorDiagnosticContext}
                    surfaceLabel="Practice"
                    onOpenSettings={onOpenSettings}
                  />

                  <div className="report-bar">
                    {!reportOpen ? (
                      <Button
                        ref={reportTriggerRef}
                        variant="quiet"
                        size="sm"
                        icon={<FlagIcon size={13} />}
                        onClick={() => setReportOpen(true)}
                      >
                        Report an issue with this item
                      </Button>
                    ) : (
                      <form
                        ref={reportFormRef}
                        className="report-form sheet-compact"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void handleReportSubmit();
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") {
                            e.preventDefault();
                            closeReportForm();
                          }
                        }}
                      >
                        <Select
                          aria-label="Issue reason"
                          className="report-reason"
                          value={reportReason}
                          options={REPORT_REASONS}
                          onChange={setReportReason}
                        />
                        <input
                          aria-label="Issue details"
                          placeholder="Briefly describe the issue…"
                          value={reportNote}
                          onChange={(e) => setReportNote(e.target.value)}
                        />
                        <Button type="submit" variant="primary" size="sm" disabled={!reportNote.trim()}>
                          Save report
                        </Button>
                        <Button variant="quiet" size="sm" onClick={closeReportForm}>
                          Cancel
                        </Button>
                      </form>
                    )}
                    <span className="k-muted-text" role="status" aria-live="polite">
                      {reportStatus ?? ""}
                    </span>
                  </div>
                </>
              )}
            </>
          ) : (
            <section className="sheet">
              <p className="k-muted-text">No questions in this session. Return to setup to choose topics.</p>
            </section>
          )}
        </div>

        <aside className="practice-rail" aria-label="Session queue">
          <div className="rail-head">
            <div>
              <span className="rail-title">Session queue</span>
              <div className="rail-sub tabular">
                {answeredCount} of {session.entries.length} answered ({correctCount} right)
                {skippedCount > 0 ? ` · ${skippedCount} skipped` : ""}
              </div>
            </div>
            <MasteryRing
              value={progressPct}
              size={36}
              stroke={3.5}
              tone="cobalt"
              ariaLabel={`${answeredCount} of ${session.entries.length} questions answered (${Math.round(progressPct * 100)}%)`}
            />
          </div>

          <div className="practice-rail-meta">
            <span className="practice-rail-mode">{ORDER_LABELS[session.config.order]}</span>
            <span className="practice-rail-scope">{scopeSummary}</span>
            <button type="button" className="practice-rail-edit" onClick={() => setView("setup")}>
              Edit
            </button>
          </div>

          <ul
            ref={queueRef}
            className="item-list"
            data-tells-ok="clipped-text each row previews the question's opening; the full question opens beside it on click"
          >
            {session.entries.map((entry, idx) => {
              const g = session.sessionResults[entry.item.id] ?? mergedGrades[entry.item.id];
              const answeredThisSession = Boolean(session.sessionResults[entry.item.id]);
              const isCurrent = !session.overrideCard && idx === session.currentIndex;
              const isSkipped = !answeredThisSession && skippedSet.has(entry.item.id);
              return (
                <li key={`${entry.item.id}-${idx}`}>
                  <button
                    type="button"
                    className={`queue-item ${isCurrent ? "is-current" : ""} ${
                      entry.isCurveball ? "is-curveball" : ""
                    } ${isSkipped ? "is-skipped" : ""}`}
                    aria-current={isCurrent ? "true" : undefined}
                    onClick={() => {
                      setSession((prev) =>
                        prev
                          ? {
                              ...prev,
                              retestQueue: requeueUnansweredRetest(prev, 1),
                              currentIndex: idx,
                              overrideCard: null,
                            }
                          : prev,
                      );
                      setAdaptiveReason(null);
                      setAutoFocusStem(true);
                    }}
                  >
                    <span className="queue-idx tabular">{idx + 1}</span>
                    <span className="queue-body">
                      <span className="queue-type">
                        {entry.isCurveball ? (
                          <span className="queue-curveball-tag">
                            <SparkleIcon size={11} />
                            <span>Curveball</span>
                          </span>
                        ) : (
                          TYPE_LABEL[entry.item.type]
                        )}
                        <span className="queue-obj tabular">{entry.objectiveId}</span>
                      </span>
                      <span className="queue-prompt" title={itemPrompt(entry.item)}>
                        {itemPrompt(entry.item)}
                      </span>
                    </span>
                    {isSkipped ? (
                      <span className="queue-mark is-skipped" title="Skipped — click to return">
                        Skipped
                      </span>
                    ) : (
                      g && (
                        <span
                          className={`queue-mark tabular ${g.correct ? "is-pass" : "is-fail"} ${
                            answeredThisSession ? "" : "is-prior"
                          }`}
                          title={answeredThisSession ? "Answered in this session" : "From earlier practice"}
                        >
                          <span className="k-sr">{g.correct ? "Correct" : "Incorrect, "}</span>
                          {g.correct ? <CheckIcon size={13} /> : `${Math.round(g.score * 100)}%`}
                        </span>
                      )
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        </aside>
      </div>
    </div>
  );
}
