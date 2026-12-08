import React, { Suspense, lazy, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  canProduceVariant,
  checkPack,
  createItemVariant,
  findSiblingItem,
  IS_PBQ,
  isNoAiPack,
  isReviewDue,
  itemPrompt,
  normalizeObjectiveId,
  Pack,
  primaryDomainForItem,
  provenanceLabel,
  selectNextAdaptiveItem,
  TYPE_LABEL,
  type AnyResponse,
  type ExamSession,
  type Grade,
  type Item,
  type ItemType,
  type ObjectiveMastery,
  type Origin,
  type ReviewCard,
} from "@kenning/core";
import { PROVIDER_CATALOG, type AIConfig } from "@kenning/ai";
import { syncBundledPack, type ItemReportInput, type Repository } from "@kenning/storage";
import {
  AlertCircleIcon,
  BookOpenIcon,
  Button,
  CardsIcon,
  CelebrationBurst,
  ChartLineIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpDownIcon,
  ClipboardCheckIcon,
  Emblem,
  emblemForPack,
  FileTextIcon,
  FlagIcon,
  GearIcon,
  isOfficialPack,
  ItemView,
  Kbd,
  KenningEmblem,
  LibraryIcon,
  MasteryRing,
  MessageIcon,
  PencilIcon,
  RefreshIcon,
  SearchIcon,
  Segmented,
  Select,
  ShieldCheckIcon,
  SidebarIcon,
  StatusBadge,
  StreakPill,
  SunIcon,
  TargetIcon,
  TimerIcon,
  Tooltip,
  WifiOffIcon,
  type RetryActions,
} from "@kenning/ui";
import { loadAIConfig, saveAIConfig } from "./aiRuntime.ts";
import { loadBundledPacks } from "./bundledPacks.ts";
import { objectiveGroups, ORIGIN_SHORT } from "./pickerOptions.tsx";
import { BrandGlyph, BrandSvgDefs, PROVIDER_TO_BRAND } from "./ProviderBrandLogos.tsx";
import { TodayView } from "./TodayView.tsx";
import { openRepository, type StorageHandle } from "./storage.ts";
import { TutorDrawer } from "./TutorDrawer.tsx";
import { useRephrase } from "./useRephrase.ts";

const DrillView = lazy(() => import("./DrillView.tsx").then((m) => ({ default: m.DrillView })));
const ExamMode = lazy(() => import("./ExamMode.tsx").then((m) => ({ default: m.ExamMode })));
const ExplainView = lazy(() => import("./ExplainView.tsx").then((m) => ({ default: m.ExplainView })));
const ItemEditorView = lazy(() => import("./ItemEditorView.tsx").then((m) => ({ default: m.ItemEditorView })));
const LearnView = lazy(() => import("./LearnView.tsx").then((m) => ({ default: m.LearnView })));
const LibraryView = lazy(() => import("./LibraryView.tsx").then((m) => ({ default: m.LibraryView })));
const MasteryView = lazy(() => import("./MasteryView.tsx").then((m) => ({ default: m.MasteryView })));
const ReviewView = lazy(() => import("./ReviewView.tsx").then((m) => ({ default: m.ReviewView })));
const SettingsView = lazy(() => import("./SettingsView.tsx").then((m) => ({ default: m.SettingsView })));

const IS_MAC =
  typeof navigator !== "undefined" &&
  /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);
const MOD_GLYPH = IS_MAC ? "⌘" : "Ctrl+";

export type AppTab =
  | "today"
  | "learn"
  | "practice"
  | "drill"
  | "review"
  | "exam"
  | "explain"
  | "mastery"
  | "library"
  | "author"
  | "settings";

type SourceFilter = "all" | Origin;

const REPORT_REASONS: Array<{ value: ItemReportInput["reason"]; label: string }> = [
  { value: "wrong_answer", label: "Wrong answer key" },
  { value: "ambiguous", label: "Ambiguous wording" },
  { value: "outdated", label: "Outdated content" },
  { value: "typo", label: "Typo" },
  { value: "other", label: "Other" },
];

/** The sidebar switcher picks a pack and one of its exams in one go. */
const PACK_EXAM_SEP = "::";

interface NavEntry {
  id: AppTab;
  label: string;
  Icon: React.FC<{ size?: number }>;
  key?: string;
}

interface NavGroup {
  label: string | null;
  items: NavEntry[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    label: null,
    items: [
      { id: "today", label: "Today", Icon: SunIcon, key: "1" },
      { id: "mastery", label: "Mastery", Icon: ChartLineIcon, key: "2" },
    ],
  },
  {
    label: "Study",
    items: [
      { id: "learn", label: "Learn", Icon: BookOpenIcon, key: "3" },
      { id: "practice", label: "Practice", Icon: ClipboardCheckIcon, key: "4" },
      { id: "drill", label: "Drill", Icon: TargetIcon, key: "5" },
      { id: "review", label: "Review", Icon: CardsIcon, key: "6" },
      { id: "exam", label: "Exam", Icon: TimerIcon, key: "7" },
      { id: "explain", label: "Explain", Icon: MessageIcon, key: "8" },
    ],
  },
  {
    label: "Library",
    items: [
      { id: "library", label: "Packs", Icon: LibraryIcon, key: "9" },
      { id: "author", label: "Author", Icon: PencilIcon },
    ],
  },
];

/** Lives in the sidebar footer beside the live AI status, on the macOS settings shortcut. */
const SETTINGS_ENTRY: NavEntry = { id: "settings", label: "AI & privacy", Icon: GearIcon, key: "," };

const NAV_ITEMS: NavEntry[] = [...NAV_GROUPS.flatMap((g) => g.items), SETTINGS_ENTRY];

const DEFAULT_TAB: AppTab = "today";

const TAB_IDS = new Set<string>(NAV_ITEMS.map((n) => n.id));

function tabFromHash(): AppTab | null {
  const id = window.location.hash.replace(/^#\/?/, "");
  return TAB_IDS.has(id) ? (id as AppTab) : null;
}

function historyIndex(): number {
  const state = window.history.state as { kIdx?: number } | null;
  return typeof state?.kIdx === "number" ? state.kIdx : 0;
}

const PREFS_KEY = "kenning.ui.prefs.v1";

interface UiPrefs {
  packId?: string;
  examCode?: string;
  sidebarCollapsed?: boolean;
}

function loadUiPrefs(): UiPrefs {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    return raw ? (JSON.parse(raw) as UiPrefs) : {};
  } catch {
    return {};
  }
}

function saveUiPrefs(prefs: UiPrefs): void {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota errors
  }
}

export function App() {
  const [bundledPacks, setBundledPacks] = useState<Pack[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void loadBundledPacks()
      .then((packs) => {
        if (!cancelled) setBundledPacks(packs);
      })
      .catch((err) => {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (loadError) {
    return (
      <main className="app-error" role="alert">
        <h1>Could not load bundled packs</h1>
        <p className="k-muted-text">{loadError}</p>
      </main>
    );
  }
  if (bundledPacks === null) {
    return (
      <main className="app-error" role="status">
        <p className="k-muted-text">Loading study packs…</p>
      </main>
    );
  }
  if (bundledPacks.length === 0) {
    return (
      <main className="app-error">
        <h1>No valid packs bundled</h1>
      </main>
    );
  }
  return <Shell initialPacks={bundledPacks} />;
}

interface PaletteCommand {
  id: string;
  group: "Screens" | "Course packs" | "Objectives" | "Actions";
  label: string;
  Icon: React.FC<{ size?: number }>;
  hint?: string;
  run: () => void;
}

const PALETTE_IDLE_OBJECTIVES = 12;

function CommandPalette({
  open,
  onClose,
  commands,
  totalObjectives = 0,
}: {
  open: boolean;
  onClose: () => void;
  commands: PaletteCommand[];
  totalObjectives?: number;
}) {
  const [query, setQuery] = useState("");
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      let objSeen = 0;
      return commands.filter((c) => {
        if (c.group !== "Objectives") return true;
        objSeen++;
        return objSeen <= PALETTE_IDLE_OBJECTIVES;
      });
    }
    return commands.filter(
      (c) =>
        c.label.toLowerCase().includes(q) ||
        c.group.toLowerCase().includes(q) ||
        (c.hint ?? "").toLowerCase().includes(q),
    );
  }, [commands, query]);

  const grouped = useMemo(() => {
    const groups: Array<{ name: PaletteCommand["group"]; items: Array<{ cmd: PaletteCommand; flatIdx: number }> }> = [];
    filtered.forEach((cmd, flatIdx) => {
      const last = groups[groups.length - 1];
      if (!last || last.name !== cmd.group) {
        groups.push({ name: cmd.group, items: [{ cmd, flatIdx }] });
      } else {
        last.items.push({ cmd, flatIdx });
      }
    });
    return groups;
  }, [filtered]);

  useEffect(() => {
    if (open) {
      previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setQuery("");
      setSelectedIdx(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query]);

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(".palette-row.is-sel")?.scrollIntoView({ block: "nearest" });
  }, [selectedIdx]);

  if (!open) return null;

  const closeAndRestore = () => {
    const prev = previousFocusRef.current;
    previousFocusRef.current = null;
    onClose();
    requestAnimationFrame(() => prev?.focus());
  };

  const runCmd = (c?: PaletteCommand) => {
    if (!c) return;
    previousFocusRef.current = null;
    onClose();
    c.run();
  };

  const onDialogKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIdx((i) => (filtered.length === 0 ? 0 : Math.min(filtered.length - 1, i + 1)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIdx((i) => Math.max(0, i - 1));
    } else if (e.key === "Home" && e.target !== inputRef.current) {
      e.preventDefault();
      setSelectedIdx(0);
    } else if (e.key === "End" && e.target !== inputRef.current) {
      e.preventDefault();
      setSelectedIdx(Math.max(0, filtered.length - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      runCmd(filtered[selectedIdx]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeAndRestore();
    } else if (e.key === "Tab") {
      // Trap focus inside the palette dialog on the combobox input.
      e.preventDefault();
      inputRef.current?.focus();
    }
  };

  const showObjectivesHint = query.trim() === "" && totalObjectives > PALETTE_IDLE_OBJECTIVES;

  return (
    <div
      className="palette-scrim"
      data-k-popover=""
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closeAndRestore();
      }}
    >
      <div
        className="palette-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onKeyDown={onDialogKeyDown}
      >
        <div className="palette-input-row">
          <SearchIcon size={16} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to a screen, pack, or objective…"
            role="combobox"
            aria-label="Search screens, packs, and objectives"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls="kenning-palette-list"
            aria-activedescendant={filtered[selectedIdx] ? `cmd-${filtered[selectedIdx]!.id}` : undefined}
          />
          <Kbd decorative>Esc</Kbd>
        </div>
        {filtered.length > 0 ? (
          <div className="palette-list" id="kenning-palette-list" role="listbox" aria-label="Commands" ref={listRef}>
            {grouped.map((g) => {
              const groupId = `palette-group-${g.name.toLowerCase().replace(/\s+/g, "-")}`;
              return (
                <div key={g.name} role="group" aria-labelledby={groupId}>
                  <div id={groupId} className="palette-group" role="presentation">
                    {g.name}
                  </div>
                  {g.items.map(({ cmd, flatIdx }) => (
                    <button
                      key={cmd.id}
                      type="button"
                      tabIndex={-1}
                      id={`cmd-${cmd.id}`}
                      role="option"
                      aria-selected={flatIdx === selectedIdx}
                      className={`palette-row ${flatIdx === selectedIdx ? "is-sel" : ""}`}
                      onMouseEnter={() => setSelectedIdx(flatIdx)}
                      onClick={() => runCmd(cmd)}
                    >
                      <cmd.Icon size={15} />
                      <span className="palette-label">{cmd.label}</span>
                      {cmd.hint && <span className="palette-hint tabular">{cmd.hint}</span>}
                    </button>
                  ))}
                </div>
              );
            })}
          </div>
        ) : (
          <div id="kenning-palette-list" role="listbox" aria-label="Commands" className="k-sr" />
        )}
        {filtered.length === 0 && (
          <p className="palette-empty" role="status" aria-live="polite">
            No matches for “{query}”.
          </p>
        )}
        {showObjectivesHint && (
          <p className="palette-hint-foot">Type to search all {totalObjectives} objectives</p>
        )}
      </div>
    </div>
  );
}

function LeaveExamDialog({
  destinationLabel,
  onCancel,
  onConfirm,
}: {
  destinationLabel: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const titleId = useId();
  const descId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!destinationLabel) return;
    const raf = requestAnimationFrame(() => cancelRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [destinationLabel]);

  if (!destinationLabel) return null;

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
      return;
    }
    if (e.key === "Tab" && dialogRef.current) {
      const focusables = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>("button:not([disabled])"),
      );
      if (focusables.length < 2) {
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
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div
        ref={dialogRef}
        className="k-modal-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        onKeyDown={onKeyDown}
      >
        <h2 id={titleId} className="k-modal-title">
          Leave active exam simulation?
        </h2>
        <div id={descId} className="k-modal-body">
          <p>
            An exam simulation is currently in progress. Leaving now will save your current progress and open{" "}
            <strong>{destinationLabel}</strong>.
          </p>
        </div>
        <div className="k-modal-actions">
          <Button ref={cancelRef} variant="secondary" onClick={onCancel}>
            Stay in exam
          </Button>
          <Button variant="primary" onClick={onConfirm}>
            Leave exam
          </Button>
        </div>
      </div>
    </div>
  );
}

function Shell({ initialPacks }: { initialPacks: Pack[] }) {
  const savedPrefs = useRef<UiPrefs>(loadUiPrefs()).current;
  const [storage, setStorage] = useState<StorageHandle | null>(null);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [packs, setPacks] = useState<Pack[]>(initialPacks);
  const [activePackId, setActivePackId] = useState<string>(savedPrefs.packId ?? initialPacks[0]!.id);
  const pack = packs.find((p) => p.id === activePackId) ?? packs[0]!;

  // The saved exam is restored once its pack is actually loaded (user packs arrive after storage opens).
  const pendingExamRef = useRef<string | null>(savedPrefs.examCode ?? null);
  // An exam picked in another pack from the sidebar switcher, applied once that pack is active.
  const requestedExamRef = useRef<string | null>(null);
  const [activeExamCode, setActiveExamCode] = useState<string>(
    pack.id === savedPrefs.packId && pack.exams.some((e) => e.code === savedPrefs.examCode)
      ? savedPrefs.examCode!
      : pack.exams[0]!.code,
  );
  const exam = pack.exams.find((e) => e.code === activeExamCode) ?? pack.exams[0]!;

  const issues = useMemo(() => checkPack(pack), [pack]);

  const [tab, setTabState] = useState<AppTab>(() => tabFromHash() ?? DEFAULT_TAB);
  const tabRef = useRef<AppTab>(tab);
  tabRef.current = tab;

  // Our own position in the session history, so the toolbar knows whether back/forward can move.
  const [histIdx, setHistIdx] = useState<number>(() => historyIndex());
  const histMaxRef = useRef<number>(histIdx);
  // "push" lands at the top of the screen; "pop" (back/forward) restores where you were.
  const navKindRef = useRef<"push" | "pop">("push");
  const setTab = useCallback((next: AppTab) => {
    navKindRef.current = "push";
    setTabState(next);
    if ((tabFromHash() ?? DEFAULT_TAB) !== next) {
      const idx = historyIndex() + 1;
      window.history.pushState({ kIdx: idx }, "", `#/${next}`);
      histMaxRef.current = idx;
      setHistIdx(idx);
    }
  }, []);

  // Active exam navigation guard
  const [examActive, setExamActive] = useState(false);
  const examActiveRef = useRef(examActive);
  examActiveRef.current = examActive;
  const [pendingNav, setPendingNav] = useState<{ label: string; run: () => void } | null>(null);
  const pendingNavRef = useRef(pendingNav);
  pendingNavRef.current = pendingNav;
  const pendingNavTriggerRef = useRef<HTMLElement | null>(null);

  const guardExamNav = useCallback((destinationLabel: string, run: () => void) => {
    if (examActiveRef.current && tabRef.current === "exam") {
      pendingNavTriggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setPendingNav({ label: destinationLabel, run });
      return;
    }
    run();
  }, []);

  const requestTab = useCallback(
    (next: AppTab) => {
      if (next === tabRef.current) return;
      const label = NAV_ITEMS.find((n) => n.id === next)?.label ?? next;
      guardExamNav(label, () => setTab(next));
    },
    [guardExamNav, setTab],
  );

  // Keep the screen addressable: back/forward and pasted #/screen links work.
  useEffect(() => {
    const onHash = () => {
      navKindRef.current = "pop";
      setHistIdx(historyIndex());
      setTabState(tabFromHash() ?? DEFAULT_TAB);
    };
    window.addEventListener("hashchange", onHash);
    window.addEventListener("popstate", onHash);
    return () => {
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("popstate", onHash);
    };
  }, []);
  const canGoBack = histIdx > 0;
  const canGoForward = histIdx < histMaxRef.current;
  const canGoBackRef = useRef(canGoBack);
  canGoBackRef.current = canGoBack;
  const canGoForwardRef = useRef(canGoForward);
  canGoForwardRef.current = canGoForward;

  const [sidebarCollapsed, setSidebarCollapsed] = useState(Boolean(savedPrefs.sidebarCollapsed));

  // Single-key study shortcuts preference (WCAG 2.1.4 opt-out)
  const [singleKeyShortcuts, setSingleKeyShortcuts] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("kenning.singleKeyShortcuts") !== "false";
    } catch {
      return true;
    }
  });
  const updateSingleKeyShortcuts = useCallback((next: boolean) => {
    setSingleKeyShortcuts(next);
    try {
      window.localStorage.setItem("kenning.singleKeyShortcuts", String(next));
    } catch {
      // Ignore storage quota errors
    }
  }, []);

  // Scroll: a fresh visit starts at the top, back/forward returns to where that screen was left.
  const mainRef = useRef<HTMLElement>(null);
  const scrollMemoRef = useRef<Partial<Record<AppTab, number>>>({});
  useLayoutEffect(() => {
    const el = mainRef.current;
    if (!el) return;
    el.scrollTop = navKindRef.current === "pop" ? (scrollMemoRef.current[tab] ?? 0) : 0;
  }, [tab]);

  // Sliding marker behind the active sidebar item.
  const navRef = useRef<HTMLElement>(null);
  const [navMarker, setNavMarker] = useState<{ top: number; height: number } | null>(null);
  const [navMarkerReady, setNavMarkerReady] = useState(false);
  const placeNavMarker = useCallback(() => {
    const active = navRef.current?.querySelector<HTMLElement>(".nav-item.is-active");
    setNavMarker((prev) => {
      if (!active) return null;
      const next = { top: active.offsetTop, height: active.offsetHeight };
      return prev && prev.top === next.top && prev.height === next.height ? prev : next;
    });
  }, []);
  useLayoutEffect(placeNavMarker, [placeNavMarker, tab, sidebarCollapsed]);
  // Web fonts and window resizes can nudge the list after first paint; follow them.
  useEffect(() => {
    const nav = navRef.current;
    if (!nav || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(placeNavMarker);
    observer.observe(nav);
    for (const group of nav.querySelectorAll(".nav-group")) observer.observe(group);
    return () => observer.disconnect();
  }, [placeNavMarker]);
  useEffect(() => {
    // Skip the transition for the very first placement so the marker doesn't fly in on launch.
    const id = requestAnimationFrame(() => setNavMarkerReady(true));
    return () => cancelAnimationFrame(id);
  }, []);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const paletteOpenRef = useRef(paletteOpen);
  paletteOpenRef.current = paletteOpen;

  const [source, setSource] = useState<SourceFilter>("all");
  const [objectiveFilter, setObjectiveFilter] = useState<string>("all");
  const [results, setResults] = useState<Record<string, Grade>>({});
  const [lastPracticeAttempt, setLastPracticeAttempt] = useState<{
    itemId: string;
    grade: Grade;
    response: AnyResponse;
  } | null>(null);
  const [masteriesByExam, setMasteriesByExam] = useState<Record<string, ObjectiveMastery[]>>({});
  const [sessions, setSessions] = useState<ExamSession[]>([]);
  const [reviewSchedule, setReviewSchedule] = useState<ReviewCard[]>([]);
  // Which pack/exam the loaded history belongs to, so Practice can open on the first unsolved question.
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const practiceStartRef = useRef<string | null>(null);
  const [aiConfig, setAiConfig] = useState<AIConfig>(() => loadAIConfig());

  const updateAiConfig = useCallback((next: AIConfig) => {
    setAiConfig(next);
    saveAIConfig(next);
  }, []);

  // Adaptive practice & variant tracking
  const [recentPractice, setRecentPractice] = useState<Array<{ id: string; type: ItemType }>>([]);
  const [adaptiveReason, setAdaptiveReason] = useState<string | null>(null);
  const [variantSeed, setVariantSeed] = useState<number | null>(null);
  const [practiceStreak, setPracticeStreak] = useState(0);
  const [practiceBurstKey, setPracticeBurstKey] = useState(0);
  const [practiceAutoFocus, setPracticeAutoFocus] = useState(false);
  const [retestQueue, setRetestQueue] = useState<Array<{ itemId: string; dueAfter: number; seed: number }>>([]);
  const [visitedSiblings, setVisitedSiblings] = useState<string[]>([]);
  const rephrase = useRephrase(aiConfig);
  const resetRephrase = rephrase.reset;

  // Report issue UI state
  const [reportOpen, setReportOpen] = useState(false);
  const [reportReason, setReportReason] = useState<ItemReportInput["reason"]>("ambiguous");
  const [reportNote, setReportNote] = useState("");
  const [reportStatus, setReportStatus] = useState<string | null>(null);
  const reportTriggerRef = useRef<HTMLButtonElement>(null);
  const reportFormRef = useRef<HTMLFormElement>(null);

  const itemOpenedAt = useRef<number>(Date.now());
  const pendingVariantSeedRef = useRef<number | null>(null);

  // Focus the first control when opening the inline issue-report form.
  useEffect(() => {
    if (!reportOpen) return;
    const raf = requestAnimationFrame(() => {
      reportFormRef.current?.querySelector<HTMLElement>("button, select, input")?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [reportOpen]);

  // Reset exam/filter when pack changes.
  useEffect(() => {
    const requested = requestedExamRef.current;
    requestedExamRef.current = null;
    const wanted = pendingExamRef.current;
    const restore = pack.id === savedPrefs.packId && wanted !== null && pack.exams.some((e) => e.code === wanted);
    if (pack.id === savedPrefs.packId) pendingExamRef.current = null;
    if (requested !== null && pack.exams.some((e) => e.code === requested)) setActiveExamCode(requested);
    else setActiveExamCode(restore ? wanted : pack.exams[0]!.code);
    setSource("all");
    setObjectiveFilter("all");
    setAdaptiveReason(null);
    setRecentPractice([]);
    setPracticeStreak(0);
    setPracticeBurstKey(0);
    setRetestQueue([]);
    setVisitedSiblings([]);
    setLastPracticeAttempt(null);
    resetRephrase();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- pack.exams is derived from pack.id
  }, [pack.id, resetRephrase]);

  // Reopen on the same pack, exam and sidebar state next launch.
  useEffect(() => {
    if (!storage) return;
    saveUiPrefs({ packId: pack.id, examCode: exam.code, sidebarCollapsed });
  }, [storage, pack.id, exam.code, sidebarCollapsed]);

  // Reset objective filter when exam changes.
  useEffect(() => {
    setObjectiveFilter("all");
    setAdaptiveReason(null);
    setRecentPractice([]);
    setPracticeStreak(0);
    setPracticeBurstKey(0);
    setRetestQueue([]);
    setVisitedSiblings([]);
    setLastPracticeAttempt(null);
    resetRephrase();
  }, [exam.code, resetRephrase]);

  // Global keyboard shortcuts (Cmd/Ctrl+K palette, Cmd/Ctrl+\ sidebar, Cmd/Ctrl+[ / ] history, Cmd/Ctrl+1..9 and Cmd/Ctrl+, tabs)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      if (pendingNavRef.current) return;
      const lower = e.key.toLowerCase();
      if (paletteOpenRef.current) {
        if (lower === "k") {
          e.preventDefault();
          setPaletteOpen(false);
        }
        return;
      }
      // An open select list or modal dialog keeps the keyboard until it closes.
      if (document.querySelector('[data-k-popover], [aria-modal="true"]')) return;
      if (lower === "k") {
        e.preventDefault();
        setPaletteOpen((open) => !open);
        return;
      }
      // Don't switch tabs or history behind an open modal dialog.
      if (document.querySelector('[aria-modal="true"]')) return;
      if (e.key === "\\") {
        e.preventDefault();
        setSidebarCollapsed((c) => !c);
      } else if (e.key === "[") {
        e.preventDefault();
        if (canGoBackRef.current) window.history.back();
      } else if (e.key === "]") {
        e.preventDefault();
        if (canGoForwardRef.current) window.history.forward();
      } else {
        const match = NAV_ITEMS.find((n) => n.key && n.key === e.key);
        if (match) {
          e.preventDefault();
          requestTab(match.id);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [requestTab]);

  const refreshPackData = useCallback(async (repo: Repository, targetPack: Pack, targetExamCode: string) => {
    const [latestGrades, latestSessions, schedule, ...examMasteries] = await Promise.all([
      repo.getLatestGradesByItem(targetPack.id, targetExamCode),
      repo.listExamSessions(targetPack.id, targetExamCode),
      repo.listReviewSchedule(targetPack.id),
      ...targetPack.exams.map((ex) => repo.getMastery(targetPack.id, ex.code).then((m) => [ex.code, m] as const)),
    ]);
    setResults(latestGrades);
    setSessions(latestSessions);
    setReviewSchedule(schedule);
    setMasteriesByExam(Object.fromEntries(examMasteries));
    setLoadedKey(`${targetPack.id}:${targetExamCode}`);
  }, []);

  // Initialize repository and sync bundled packs (preserving user edits/retirements) + load user-installed packs.
  useEffect(() => {
    let cancelled = false;
    void openRepository()
      .then(async (handle) => {
        for (const bundled of initialPacks) {
          await syncBundledPack(handle.repo, bundled);
        }
        if (
          import.meta.env.DEV &&
          handle.backend === "localStorage" &&
          new URLSearchParams(window.location.search).has("demo")
        ) {
          const existing = await handle.repo.listResponses(initialPacks[0]!.id, { limit: 1 });
          if (existing.length === 0) {
            const { seedDemoHistory } = await import("./devSeed.ts");
            await seedDemoHistory(handle.repo, initialPacks[0]!);
          }
        }
        const summaries = await handle.repo.listPacks();
        const loaded: Pack[] = [];
        for (const s of summaries) {
          const p = await handle.repo.getPack(s.id);
          if (p) loaded.push(p);
        }
        if (cancelled) return;
        const bundledIds = new Set(initialPacks.map((p) => p.id));
        const ordered = [
          ...initialPacks.map((b) => loaded.find((l) => l.id === b.id) ?? b),
          ...loaded.filter((l) => !bundledIds.has(l.id)),
        ];
        setPacks(ordered);
        setStorage(handle);
        setStorageError(null);
      })
      .catch((err) => {
        if (cancelled) return;
        setStorageError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [initialPacks]);

  // Reload pack/exam data whenever storage, pack, or exam changes.
  useEffect(() => {
    if (!storage) return;
    void refreshPackData(storage.repo, pack, exam.code);
  }, [storage, pack, exam.code, refreshPackData]);

  // Items belonging to the active exam, PBQs first.
  const examItems = useMemo(
    () => pack.items.filter((i) => primaryDomainForItem(exam, i) !== null),
    [pack, exam],
  );

  const items = useMemo(
    () =>
      examItems
        .filter((i) => source === "all" || i.provenance.origin === source)
        .filter(
          (i) =>
            objectiveFilter === "all" ||
            i.objectives.some((ref) => normalizeObjectiveId(exam, ref) === objectiveFilter),
        )
        .sort((a, b) => Number(IS_PBQ[b.type]) - Number(IS_PBQ[a.type])),
    [examItems, exam, source, objectiveFilter],
  );

  const [selectedId, setSelectedId] = useState(items[0]?.id);
  const selected = items.find((i) => i.id === selectedId) ?? items[0];
  // Keyed by the selected item's id, so a rewrite can never render on a different question.
  const rephrasedItem = rephrase.rewriteFor(selected?.id);
  const renderedItem: Item | undefined = useMemo(() => {
    if (rephrasedItem) return rephrasedItem;
    return selected && variantSeed !== null ? createItemVariant(selected, variantSeed) : selected;
  }, [selected, variantSeed, rephrasedItem]);
  const origins = [...new Set(examItems.map((i) => i.provenance.origin))];
  const objectiveCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of examItems) {
      if (source !== "all" && item.provenance.origin !== source) continue;
      for (const ref of item.objectives) {
        const id = normalizeObjectiveId(exam, ref);
        if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
    return counts;
  }, [examItems, exam, source]);
  const sourceCount = source === "all" ? examItems.length : examItems.filter((i) => i.provenance.origin === source).length;

  // Once this exam's history has loaded, start Practice on the first unseen question
  // (falling back to the first unsolved question) instead of question 1 every launch.
  // Runs once per pack/exam; later picks are the learner's.
  useEffect(() => {
    const key = `${pack.id}:${exam.code}`;
    if (loadedKey !== key || practiceStartRef.current === key) return;
    practiceStartRef.current = key;
    const firstOpen = items.find((i) => !results[i.id]) ?? items.find((i) => !results[i.id]?.correct);
    const untouched = selectedId === items[0]?.id || !items.some((i) => i.id === selectedId);
    if (firstOpen && untouched) setSelectedId(firstOpen.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberately keyed on the load, not on every answer
  }, [loadedKey, pack.id, exam.code]);

  const solvedPracticeIds = useMemo(
    () =>
      new Set(
        Object.entries(results)
          .filter(([, g]) => g.correct)
          .map(([id]) => id),
      ),
    [results],
  );

  const practiceSibling = useMemo(() => {
    if (!selected) return null;
    const exclude = new Set(visitedSiblings);
    return (
      findSiblingItem(selected, items, { exam, excludeIds: exclude, solvedIds: solvedPracticeIds }) ??
      findSiblingItem(selected, examItems, { exam, excludeIds: exclude, solvedIds: solvedPracticeIds }) ??
      findSiblingItem(selected, examItems, { exam, solvedIds: solvedPracticeIds })
    );
  }, [selected, items, examItems, exam, visitedSiblings, solvedPracticeIds]);

  const dueRetests = useMemo(
    () =>
      retestQueue.filter(
        (entry) => entry.dueAfter <= 0 && entry.itemId !== selected?.id && examItems.some((i) => i.id === entry.itemId),
      ),
    [retestQueue, selected?.id, examItems],
  );

  const dueCount = useMemo(() => {
    const examItemIds = new Set(examItems.map((i) => i.id));
    return reviewSchedule.filter((c) => examItemIds.has(c.itemId) && isReviewDue(c)).length;
  }, [reviewSchedule, examItems]);

  useEffect(() => {
    itemOpenedAt.current = Date.now();
    setVariantSeed(pendingVariantSeedRef.current);
    pendingVariantSeedRef.current = null;
    setLastPracticeAttempt(null);
    resetRephrase();
    setReportOpen(false);
    setReportNote("");
    setReportStatus(null);
  }, [selected?.id, resetRephrase]);

  const openRetestItem = (entry: { itemId: string; seed: number }) => {
    setRetestQueue((q) => q.filter((x) => x.itemId !== entry.itemId));
    if (!items.some((i) => i.id === entry.itemId)) {
      setSource("all");
      setObjectiveFilter("all");
    }
    pendingVariantSeedRef.current = entry.seed;
    setVariantSeed(entry.seed);
    resetRephrase();
    setPracticeAutoFocus(true);
    setSelectedId(entry.itemId);
    setAdaptiveReason("Re-test · shuffled variant of a missed question");
  };

  const handlePracticeGraded = async (g: Grade, response: AnyResponse) => {
    if (!selected) return;
    const wasSolved = Boolean(results[selected.id]?.correct);
    const nextStreak = g.correct ? practiceStreak + 1 : 0;
    const completedSet =
      g.correct &&
      !wasSolved &&
      items.length > 1 &&
      items.every((i) => (i.id === selected.id ? true : Boolean(results[i.id]?.correct)));
    setPracticeStreak(nextStreak);
    if (completedSet || nextStreak === 3 || (nextStreak >= 5 && nextStreak % 5 === 0)) {
      setPracticeBurstKey((k) => k + 1);
    }
    setRetestQueue((prev) =>
      prev
        .filter((entry) => !(g.correct && entry.itemId === selected.id))
        .map((entry) => (entry.itemId === selected.id ? entry : { ...entry, dueAfter: Math.max(0, entry.dueAfter - 1) })),
    );
    setResults((r) => ({ ...r, [selected.id]: g }));
    setLastPracticeAttempt({ itemId: (renderedItem ?? selected).id, grade: g, response });
    setRecentPractice((prev) => [...prev.slice(-49), { id: selected.id, type: selected.type }]);
    if (!storage) return;
    const elapsedMs = Math.max(0, Date.now() - itemOpenedAt.current);
    await storage.repo.recordResponse({
      pack,
      examCode: exam.code,
      item: selected,
      mode: "practice",
      response,
      grade: g,
      elapsedMs,
    });
    await refreshPackData(storage.repo, pack, exam.code);
  };

  const pickAdaptiveNext = () => {
    if (dueRetests.length > 0) {
      openRetestItem(dueRetests[0]!);
      return;
    }
    const masteries = masteriesByExam[exam.code] ?? [];
    const pick = selectNextAdaptiveItem(exam, items, masteries, recentPractice, undefined, {
      latestGrades: results,
      reviewCards: reviewSchedule,
      currentItemId: selected?.id,
    });
    if (!pick) return;
    if (results[pick.item.id] && canProduceVariant(pick.item)) {
      const seed = Date.now() + 31;
      if (pick.item.id === selected?.id) {
        setVariantSeed(seed);
      } else {
        pendingVariantSeedRef.current = seed;
      }
    }
    resetRephrase();
    setPracticeAutoFocus(true);
    setSelectedId(pick.item.id);
    setAdaptiveReason(pick.reason);
  };

  // Next walks the filtered queue to the first unseen question, then unsolved, wrapping at the end.
  const goNextQuestion = () => {
    if (dueRetests.length > 0) {
      openRetestItem(dueRetests[0]!);
      return;
    }
    if (!selected || items.length < 2) return;
    const idx = items.findIndex((i) => i.id === selected.id);
    const order = [...items.slice(idx + 1), ...items.slice(0, Math.max(0, idx))];
    const next = order.find((i) => !results[i.id]) ?? order.find((i) => !results[i.id]?.correct) ?? order[0];
    if (!next) return;
    if (results[next.id] && canProduceVariant(next)) {
      pendingVariantSeedRef.current = Date.now() + 37;
    }
    resetRephrase();
    setPracticeAutoFocus(true);
    setSelectedId(next.id);
    setAdaptiveReason(null);
  };

  const practiceObjective = useCallback(
    (objectiveId: string) => {
      guardExamNav(`Practice (${objectiveId})`, () => {
        setObjectiveFilter(objectiveId);
        setSource("all");
        setAdaptiveReason(null);
        setTab("practice");
      });
    },
    [guardExamNav, setTab],
  );

  // Keep the current question visible in the queue when Next or Adaptive next jumps around.
  const queueRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const list = queueRef.current;
    const row = list?.querySelector<HTMLElement>(".queue-item.is-current");
    if (!list || !row) return;
    const top = row.offsetTop - list.offsetTop;
    const visible = top >= list.scrollTop && top + row.offsetHeight <= list.scrollTop + list.clientHeight;
    if (!visible) list.scrollTop = Math.max(0, top - (list.clientHeight - row.offsetHeight) / 2);
  }, [selected?.id, tab]);

  const handlePracticeTrySibling = () => {
    if (!selected || !practiceSibling) return;
    setVisitedSiblings((prev) => [...prev.slice(-12), selected.id, practiceSibling.item.id]);
    if (!items.some((i) => i.id === practiceSibling.item.id)) {
      setSource("all");
      setObjectiveFilter("all");
    }
    const seed = Date.now() + 53;
    pendingVariantSeedRef.current = seed;
    setVariantSeed(seed);
    resetRephrase();
    setPracticeAutoFocus(true);
    setSelectedId(practiceSibling.item.id);
    setAdaptiveReason(practiceSibling.reason);
  };

  const handlePracticeQueueRetest = () => {
    if (!selected) return;
    setRetestQueue((prev) => {
      if (prev.some((e) => e.itemId === selected.id)) return prev;
      return [...prev, { itemId: selected.id, dueAfter: 2, seed: Date.now() + 89 }];
    });
  };

  const handlePracticeRephrase = (target: Item) => {
    void rephrase.request(target, () => {
      itemOpenedAt.current = Date.now();
    });
  };

  const practiceRetryActions: RetryActions | undefined = selected
    ? {
        siblingReason: practiceSibling?.reason,
        onTrySibling: practiceSibling ? handlePracticeTrySibling : undefined,
        retestQueued: retestQueue.some((e) => e.itemId === selected.id),
        onRetestLater: handlePracticeQueueRetest,
        onRephrase: rephrase.canRephrase(selected) ? () => handlePracticeRephrase(selected) : undefined,
        rephrasing: rephrase.isPending(selected.id),
        rephraseError: rephrase.errorFor(selected.id),
      }
    : undefined;

  const closeReportForm = () => {
    setReportOpen(false);
    requestAnimationFrame(() => reportTriggerRef.current?.focus());
  };

  const handleReportSubmit = async () => {
    if (!storage || !selected || !reportNote.trim()) return;
    try {
      await storage.repo.reportItem({
        packId: pack.id,
        itemId: selected.id,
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

  const handlePackInstalled = async (installed: Pack) => {
    setPacks((prev) => {
      const exists = prev.some((p) => p.id === installed.id);
      return exists ? prev.map((p) => (p.id === installed.id ? installed : p)) : [...prev, installed];
    });
  };

  const handlePackDeleted = async (packId: string) => {
    setPacks((prev) => {
      const remaining = prev.filter((p) => p.id !== packId);
      if (activePackId === packId && remaining[0]) {
        setActivePackId(remaining[0].id);
        setActiveExamCode(remaining[0].exams[0]!.code);
      }
      return remaining.length > 0 ? remaining : prev;
    });
  };

  const bundledPackIds = useMemo(() => initialPacks.map((p) => p.id), [initialPacks]);
  const bundledPackIdSet = useMemo(() => new Set(bundledPackIds), [bundledPackIds]);

  const paletteCommands = useMemo<PaletteCommand[]>(() => {
    const list: PaletteCommand[] = [
      ...NAV_ITEMS.map((n) => ({
        id: `tab-${n.id}`,
        group: "Screens" as const,
        label: n.label,
        Icon: n.Icon,
        hint: n.key ? `${MOD_GLYPH}${n.key}` : undefined,
        run: () => requestTab(n.id),
      })),
      ...packs.map((p) => ({
        id: `pack-${p.id}`,
        group: "Course packs" as const,
        label: p.title,
        Icon: isOfficialPack(p.id, { officialPackIds: bundledPackIdSet, vendor: p.certification.vendor })
          ? KenningEmblem
          : FileTextIcon,
        hint: p.id === pack.id ? "Active" : `${p.items.length} items`,
        run: () => guardExamNav(p.title, () => setActivePackId(p.id)),
      })),
      {
        id: "act-sidebar",
        group: "Actions",
        label: sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar",
        Icon: SidebarIcon,
        hint: `${MOD_GLYPH}\\`,
        run: () => setSidebarCollapsed((c) => !c),
      },
      {
        id: "act-noai",
        group: "Actions",
        label: aiConfig.noAiMode ? "Allow AI providers" : "Enable No-AI mode",
        Icon: WifiOffIcon,
        run: () =>
          updateAiConfig({
            ...aiConfig,
            noAiMode: !aiConfig.noAiMode,
          }),
      },
      ...exam.objectives.map((o) => ({
        id: `obj-${o.id}`,
        group: "Objectives" as const,
        label: `${o.id} ${o.title}`,
        Icon: TargetIcon,
        hint: "Practice",
        run: () => practiceObjective(o.id),
      })),
    ];
    return list;
  }, [
    packs,
    pack.id,
    bundledPackIdSet,
    sidebarCollapsed,
    aiConfig,
    updateAiConfig,
    exam.objectives,
    requestTab,
    guardExamNav,
    practiceObjective,
  ]);

  const packEmblem = emblemForPack(pack.id, {
    officialPackIds: bundledPackIdSet,
    vendor: pack.certification.vendor,
  });
  const activeAiEntry =
    !aiConfig.noAiMode &&
    aiConfig.activeProviderId &&
    !aiConfig.disabledProviders?.[aiConfig.activeProviderId]
      ? PROVIDER_CATALOG.find((p) => p.id === aiConfig.activeProviderId) ?? null
      : null;
  const activeAiModelId = activeAiEntry
    ? aiConfig.models[activeAiEntry.id]?.trim() || activeAiEntry.defaultModel
    : null;
  const activeAiModelLabel = activeAiEntry && activeAiModelId
    ? activeAiEntry.presetModels.find((m) => m.id === activeAiModelId)?.label ?? activeAiModelId
    : null;
  const aiOff = !activeAiEntry;
  const aiStatusLabel = aiConfig.noAiMode
    ? "No-AI mode"
    : activeAiEntry
      ? `${activeAiEntry.shortName} · ${activeAiModelLabel}`
      : "Offline (no AI)";
  const currentNav = NAV_ITEMS.find((n) => n.id === tab) ?? NAV_ITEMS[0]!;
  const solvedCount = examItems.filter((i) => results[i.id]?.correct).length;
  const tabNeedsStorage =
    tab === "today" ||
    tab === "learn" ||
    tab === "drill" ||
    tab === "review" ||
    tab === "exam" ||
    tab === "library" ||
    tab === "author";
  const practiceSolvedCount = items.filter((i) => results[i.id]?.correct).length;
  const practiceSolvedPct = items.length > 0 ? practiceSolvedCount / items.length : 0;
  const canVariantSelected = Boolean(selected && canProduceVariant(selected));

  useEffect(() => {
    document.title = `${currentNav.label} — ${pack.title} · Kenning`;
  }, [currentNav.label, pack.title]);

  const settingsBtn = (
    <button
      type="button"
      className={`foot-row foot-settings ${tab === "settings" ? "is-active" : ""} ${aiOff ? "is-quiet" : "is-live"}`}
      aria-label={`${SETTINGS_ENTRY.label}: ${aiStatusLabel}`}
      aria-current={tab === "settings" ? "page" : undefined}
      onClick={() => requestTab("settings")}
      /* tells-ok: fake-shortcut Cmd+, opens this screen via global keydown listener */
      title={!sidebarCollapsed ? `${SETTINGS_ENTRY.label}: ${aiStatusLabel} (${MOD_GLYPH},)` : undefined}
    >
      <GearIcon size={15} />
      <span className="foot-ai-sep" aria-hidden="true" />
      {activeAiEntry ? (
        <span className="foot-ai-active">
          <span className="foot-ai-logo" aria-hidden="true">
            <BrandGlyph brand={PROVIDER_TO_BRAND[activeAiEntry.id]} size={13} />
          </span>
          <span className="foot-ai-model">{activeAiModelLabel}</span>
        </span>
      ) : (
        <span className="foot-status">
          {aiConfig.noAiMode ? <ShieldCheckIcon size={12} /> : <WifiOffIcon size={12} />}
          <span>{aiConfig.noAiMode ? "No-AI mode" : "Offline"}</span>
        </span>
      )}
    </button>
  );

  return (
    <div className={`app ${sidebarCollapsed ? "is-collapsed" : ""}`}>
      <BrandSvgDefs />
      <a
        className="skip-link"
        href="#main"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById("main")?.focus();
        }}
      >
        Skip to content
      </a>

      <aside id="app-sidebar" className="sidebar" aria-label="Sidebar">
        <div className="pack-switcher">
          <Select
            aria-label="Course pack and exam"
            triggerClassName="pack-switch-row"
            placement={sidebarCollapsed ? "right" : "bottom"}
            value={`${pack.id}${PACK_EXAM_SEP}${exam.code}`}
            options={packs.map((p) => ({
              label: p.title,
              leading: (
                <Emblem
                  kind={emblemForPack(p.id, {
                    officialPackIds: bundledPackIdSet,
                    vendor: p.certification.vendor,
                  })}
                  size="sm"
                />
              ),
              options: p.exams.map((ex) => ({
                value: `${p.id}${PACK_EXAM_SEP}${ex.code}`,
                label: ex.title.replace(/^CompTIA\s+/i, ""),
                textValue: `${p.title} ${ex.title}`,
              })),
            }))}
            onChange={(v) => {
              const [packId = "", code = ""] = v.split(PACK_EXAM_SEP);
              const nextPack = packs.find((p) => p.id === packId);
              const destLabel = nextPack ? `${nextPack.title} (${code})` : code;
              guardExamNav(destLabel, () => {
                if (packId === pack.id) {
                  setActiveExamCode(code);
                } else {
                  requestedExamRef.current = code;
                  setActivePackId(packId);
                }
              });
            }}
            renderTrigger={() => (
              <>
                <Emblem kind={packEmblem} size="md" />
                <span className="pack-switch-text">
                  <span className="pack-switch-title">{pack.title}</span>
                  <span className="pack-switch-sub">
                    {pack.exams.length > 1 ? exam.title.replace(/^CompTIA\s+/i, "") : exam.code}
                  </span>
                </span>
                <ChevronUpDownIcon size={12} className="pack-switch-chevron" />
              </>
            )}
          />
        </div>

        <nav className="nav" aria-label="Primary navigation" ref={navRef}>
          {navMarker && (
            <span
              className={`nav-marker ${navMarkerReady ? "is-ready" : ""}`}
              style={{ transform: `translateY(${navMarker.top}px)`, height: navMarker.height }}
              aria-hidden="true"
            />
          )}
          {NAV_GROUPS.map((group, groupIdx) => (
            <div
              key={group.label ?? "overview"}
              className="nav-group"
              role="group"
              aria-label={group.label ?? "Overview"}
            >
              {group.label ? <p className="nav-group-label">{group.label}</p> : groupIdx > 0 && <hr className="nav-rule" />}
              {group.items.map(({ id, label, Icon, key }) => {
                const active = tab === id;
                const count = id === "review" && dueCount > 0 ? dueCount : undefined;
                const navButton = (
                  <button
                    key={id}
                    type="button"
                    className={`nav-item ${active ? "is-active" : ""}`}
                    aria-current={active ? "page" : undefined}
                    onClick={() => requestTab(id)}
                  >
                    <Icon size={16} />
                    <span className="nav-label">{label}</span>
                    {count !== undefined && (
                      <span className="nav-count tabular">
                        {count}
                        <span className="sr-only"> due</span>
                      </span>
                    )}
                    {/* tells-ok: fake-shortcut Cmd+1..9 switches tabs via global keydown listener */}
                    {key && (
                      <kbd className="nav-kbd" aria-hidden="true">
                        {MOD_GLYPH}
                        {key}
                      </kbd>
                    )}
                  </button>
                );
                return sidebarCollapsed ? (
                  <Tooltip
                    key={id}
                    content={count !== undefined ? `${label} (${count} due)` : label}
                    kbd={key ? `${MOD_GLYPH}${key}` : undefined}
                    placement="bottom"
                  >
                    {navButton}
                  </Tooltip>
                ) : (
                  navButton
                );
              })}
            </div>
          ))}
        </nav>

        <div className="sidebar-foot">
          {sidebarCollapsed ? (
            <Tooltip content={`${SETTINGS_ENTRY.label}: ${aiStatusLabel}`} kbd={`${MOD_GLYPH},`} placement="bottom">
              {settingsBtn}
            </Tooltip>
          ) : (
            settingsBtn
          )}

          <p className="license">
            {pack.license}
            {pack.certification.vendor === "CompTIA" ? " (Not affiliated with CompTIA)" : ""}
          </p>
        </div>
      </aside>

      <div className="main">
        <header className="toolbar">
          {/* tells-ok: fake-shortcut Cmd+\ toggles sidebar via global keydown listener */}
          <Tooltip content={sidebarCollapsed ? "Show sidebar" : "Hide sidebar"} kbd={`${MOD_GLYPH}\\`}>
            <button
              type="button"
              className="k-icon-btn"
              aria-label="Toggle sidebar"
              aria-expanded={!sidebarCollapsed}
              aria-controls="app-sidebar"
              aria-keyshortcuts="Meta+\ Control+\"
              onClick={() => setSidebarCollapsed((c) => !c)}
            >
              <SidebarIcon size={16} />
            </button>
          </Tooltip>

          <div className="toolbar-history">
            {/* tells-ok: fake-shortcut Cmd+[ goes back via global keydown listener */}
            <Tooltip content="Back" kbd={`${MOD_GLYPH}[`}>
              <button
                type="button"
                className="k-icon-btn"
                aria-label="Back"
                aria-keyshortcuts="Meta+[ Control+["
                disabled={!canGoBack}
                onClick={() => {
                  if (canGoBack) window.history.back();
                }}
              >
                <ChevronLeftIcon size={16} />
              </button>
            </Tooltip>
            {/* tells-ok: fake-shortcut Cmd+] goes forward via global keydown listener */}
            <Tooltip content="Forward" kbd={`${MOD_GLYPH}]`}>
              <button
                type="button"
                className="k-icon-btn"
                aria-label="Forward"
                aria-keyshortcuts="Meta+] Control+]"
                disabled={!canGoForward}
                onClick={() => {
                  if (canGoForward) window.history.forward();
                }}
              >
                <ChevronRightIcon size={16} />
              </button>
            </Tooltip>
          </div>

          <div className="toolbar-context">
            <nav className="crumbs" aria-label="Breadcrumb">
              <button
                type="button"
                className="crumb crumb-pack"
                title="Switch or manage packs"
                onClick={() => requestTab("library")}
              >
                <Emblem kind={packEmblem} size="sm" />
                <span className="crumb-text">{pack.title}</span>
              </button>
              <span className="crumb-sep" aria-hidden="true">
                /
              </span>
              <span key={tab} className="crumb crumb-screen" aria-current="page">
                <currentNav.Icon size={14} />
                <span className="crumb-text">{currentNav.label}</span>
              </span>
            </nav>
            {isNoAiPack(pack) && (
              <StatusBadge status="noai" label="No-AI pack" title="Active pack contains zero AI-generated items" />
            )}
            {aiConfig.noAiMode && (
              <StatusBadge status="noai" label="No-AI mode" title="Global No-AI mode active" />
            )}
          </div>

          <button
            type="button"
            className="search-trigger"
            aria-haspopup="dialog"
            aria-keyshortcuts="Meta+K Control+K"
            onClick={() => setPaletteOpen(true)}
          >
            <SearchIcon size={14} />
            <span>Search or jump</span>
            {/* tells-ok: fake-shortcut Cmd+K opens CommandPalette via global keydown listener */}
            <Kbd small decorative>
              {MOD_GLYPH}K
            </Kbd>
          </button>
        </header>

        <main
          className="main-scroll"
          id="main"
          tabIndex={-1}
          aria-busy={!storage && !storageError}
          ref={mainRef}
          onScroll={(e) => {
            scrollMemoRef.current[tab] = e.currentTarget.scrollTop;
          }}
        >
          <div className="screen">
            {storageError && (
              <div className="pack-issues" role="alert">
                <span className="pack-issues-head">
                  <AlertCircleIcon size={15} />
                  <strong>Could not open local study database</strong>
                </span>
                <p style={{ marginTop: 4 }}>{storageError}</p>
              </div>
            )}

            {issues.length > 0 && (
              <div className="pack-issues" role="status">
                <span className="pack-issues-head">
                  <AlertCircleIcon size={15} />
                  <strong>{issues.length} pack check issue(s)</strong>
                </span>
                <ul>
                  {issues.map((x, i) => (
                    <li key={i}>
                      <code>{x.itemId}</code>: {x.message}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {!storage && !storageError && tab !== "practice" && tab !== "explain" && tab !== "mastery" && tab !== "settings" && (
              <section className="sheet app-loading" role="status" aria-live="polite">
                <p className="k-muted-text">Loading local study library…</p>
              </section>
            )}

            <div key={tab} className="screen-stage">
              {!storage && tabNeedsStorage && (
                <section className="sheet" role={storageError ? "alert" : "status"}>
                  {storageError ? (
                    <>
                      <h2 className="sheet-title">Could not open local study database</h2>
                      <p className="k-muted-text">{storageError}</p>
                    </>
                  ) : (
                    <p className="k-muted-text">Opening local study library…</p>
                  )}
                </section>
              )}

              {tab === "today" && storage && (
                <TodayView
                  key={`today-${pack.id}-${exam.code}`}
                  pack={pack}
                  exam={exam}
                  masteries={masteriesByExam[exam.code] ?? []}
                  sessions={sessions}
                  dueCount={dueCount}
                  solvedCount={solvedCount}
                  questionCount={examItems.length}
                  repo={storage.repo}
                  onNavigate={requestTab}
                  onPracticeObjective={practiceObjective}
                />
              )}

              {tab === "practice" && (
                <div className="practice-screen">
                  <header className="screen-head">
                    <div>
                      <h1 className="screen-title">Practice</h1>
                      <p className="screen-sub">
                        {items.length === 0
                          ? `0 questions match these filters${objectiveFilter === "all" ? "" : ` (objective ${objectiveFilter})`}`
                          : adaptiveReason
                            ? `Picked for you: ${adaptiveReason}`
                            : `Question ${Math.max(1, items.findIndex((i) => i.id === selected?.id) + 1)} of ${items.length}${
                                objectiveFilter === "all" ? "" : `, objective ${objectiveFilter}`
                              }`}
                      </p>
                    </div>
                    <div className="head-actions">
                      <StreakPill streak={practiceStreak} />
                      <Button
                        variant="secondary"
                        size="sm"
                        icon={<TargetIcon size={14} />}
                        disabled={items.length === 0 && dueRetests.length === 0}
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
                          resetRephrase();
                          setVariantSeed((s) => (s === null ? Date.now() : s + 17));
                        }}
                        title={
                          canVariantSelected
                            ? "Shuffle choices or re-roll firewall subnets"
                            : "Variants aren't available for this question type"
                        }
                      >
                        New variant
                      </Button>
                      {rephrasedItem ? (
                        <StatusBadge status="info" label="AI rephrased" />
                      ) : (
                        variantSeed !== null && <StatusBadge status="info" label="Variant" />
                      )}
                      {retestQueue.length > 0 && (
                        <StatusBadge
                          status="learning"
                          label={`${retestQueue.length} queued`}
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

                  <div className="practice-layout">
                    <div className="practice-main stage-celebrate-host">
                      <CelebrationBurst
                        active={practiceBurstKey > 0}
                        triggerKey={practiceBurstKey}
                        tone="mixed"
                        count={26}
                        spread={1.05}
                      />
                      {selected && renderedItem ? (
                        <>
                          <ItemView
                            key={`${renderedItem.id}-${variantSeed ?? "base"}`}
                            item={renderedItem}
                            streak={practiceStreak}
                            retryActions={practiceRetryActions}
                            onGraded={(g, r) => void handlePracticeGraded(g, r)}
                            hotkeys={singleKeyShortcuts}
                            autoFocusStem={practiceAutoFocus}
                            onNext={items.length > 1 || dueRetests.length > 0 ? goNextQuestion : undefined}
                            nextLabel={dueRetests.length > 0 ? "Re-test a miss" : "Next question"}
                          />
                          <TutorDrawer
                            key={`tutor-${renderedItem.id}`}
                            item={renderedItem}
                            aiConfig={aiConfig}
                            lastGrade={lastPracticeAttempt?.itemId === renderedItem.id ? lastPracticeAttempt.grade : null}
                            lastResponse={
                              lastPracticeAttempt?.itemId === renderedItem.id ? lastPracticeAttempt.response : null
                            }
                            onOpenSettings={() => requestTab("settings")}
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
                      ) : (
                        <section className="sheet">
                          <p className="k-muted-text">No items match these filters.</p>
                        </section>
                      )}
                    </div>

                    <aside className="practice-rail" aria-label="Question queue and filters">
                      <div className="rail-head">
                        <div>
                          <span className="rail-title">Questions</span>
                          <div className="rail-sub tabular">
                            {practiceSolvedCount} of {items.length} solved
                          </div>
                        </div>
                        <MasteryRing
                          value={practiceSolvedPct}
                          size={36}
                          stroke={3.5}
                          tone="cobalt"
                          ariaLabel={`${practiceSolvedCount} of ${items.length} questions solved (${Math.round(practiceSolvedPct * 100)}%)`}
                        />
                      </div>

                      <div className="rail-filters">
                        {/* One origin means "All" and that origin are the same list, so there is nothing to switch. */}
                        {origins.length > 1 && (
                          <div className="field-label">
                            <span>Source</span>
                            {origins.length <= 3 ? (
                              <Segmented
                                size="sm"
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

                        <label className="field-label">
                          <span>Objective</span>
                          <Select
                            size="sm"
                            aria-label="Objective"
                            value={objectiveFilter}
                            onChange={setObjectiveFilter}
                            options={[
                              {
                                value: "all",
                                label: "All objectives",
                                meta: <span className="tabular">{sourceCount}</span>,
                              },
                              ...objectiveGroups(exam, {
                                meta: (id) => <span className="tabular">{objectiveCounts.get(id) ?? 0}</span>,
                              }),
                            ]}
                          />
                        </label>
                      </div>

                      <ul
                        ref={queueRef}
                        className="item-list"
                        data-tells-ok="clipped-text each row previews the question's opening; the full question opens beside it on click"
                      >
                        {items.map((i, idx) => {
                          const g = results[i.id];
                          const isCurrent = i.id === selected?.id;
                          return (
                            <li key={i.id}>
                              <button
                                type="button"
                                className={`queue-item ${isCurrent ? "is-current" : ""}`}
                                aria-current={isCurrent ? "true" : undefined}
                                onClick={() => {
                                  setPracticeAutoFocus(true);
                                  setSelectedId(i.id);
                                  setAdaptiveReason(null);
                                }}
                              >
                                <span className="queue-idx tabular">{idx + 1}</span>
                                <span className="queue-body">
                                  <span className="queue-type">
                                    {TYPE_LABEL[i.type]}
                                    <span className="queue-obj tabular">{i.objectives.join(", ")}</span>
                                  </span>
                                  <span className="queue-prompt" title={itemPrompt(i)}>
                                    {itemPrompt(i)}
                                  </span>
                                </span>
                                {g && (
                                  <span className={`queue-mark tabular ${g.correct ? "is-pass" : "is-fail"}`}>
                                    <span className="k-sr">{g.correct ? "Correct" : "Incorrect, "}</span>
                                    {g.correct ? <CheckIcon size={13} /> : `${Math.round(g.score * 100)}%`}
                                  </span>
                                )}
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    </aside>
                  </div>
                </div>
              )}

              <Suspense
                fallback={
                  <section className="sheet" role="status">
                    <p className="k-muted-text">Loading view…</p>
                  </section>
                }
              >
                {tab === "learn" && storage && (
                  <LearnView
                    key={`learn-${pack.id}-${exam.code}`}
                    pack={pack}
                    examCode={exam.code}
                    masteries={masteriesByExam[exam.code] ?? []}
                    aiConfig={aiConfig}
                    repo={storage.repo}
                    singleKeyShortcuts={singleKeyShortcuts}
                    onGraded={() => refreshPackData(storage.repo, pack, exam.code)}
                    onOpenSettings={() => requestTab("settings")}
                  />
                )}

                {tab === "drill" && storage && (
                  <DrillView
                    key={`drill-${pack.id}-${exam.code}`}
                    pack={pack}
                    examCode={exam.code}
                    masteries={masteriesByExam[exam.code] ?? []}
                    latestGrades={results}
                    historyReady={loadedKey === `${pack.id}:${exam.code}`}
                    aiConfig={aiConfig}
                    repo={storage.repo}
                    singleKeyShortcuts={singleKeyShortcuts}
                    onGraded={() => refreshPackData(storage.repo, pack, exam.code)}
                    onOpenSettings={() => requestTab("settings")}
                  />
                )}

                {tab === "review" && storage && (
                  <ReviewView
                    key={`review-${pack.id}-${exam.code}`}
                    pack={pack}
                    examCode={exam.code}
                    repo={storage.repo}
                    schedule={reviewSchedule}
                    aiConfig={aiConfig}
                    singleKeyShortcuts={singleKeyShortcuts}
                    onOpenSettings={() => requestTab("settings")}
                    onReviewed={() => refreshPackData(storage.repo, pack, exam.code)}
                    onStartPractice={() => requestTab("practice")}
                  />
                )}

                {tab === "exam" && storage && (
                  <ExamMode
                    key={`${pack.id}-${exam.code}`}
                    pack={pack}
                    examCode={exam.code}
                    repo={storage.repo}
                    sessions={sessions}
                    singleKeyShortcuts={singleKeyShortcuts}
                    onActiveExamChange={setExamActive}
                    onSessionsChanged={() => refreshPackData(storage.repo, pack, exam.code)}
                  />
                )}

                {tab === "explain" && (
                  <ExplainView
                    key={`${pack.id}-${exam.code}`}
                    pack={pack}
                    examCode={exam.code}
                    aiConfig={aiConfig}
                    repo={storage?.repo}
                    masteries={masteriesByExam[exam.code] ?? []}
                    onMasteryChanged={storage ? () => refreshPackData(storage.repo, pack, exam.code) : undefined}
                    onOpenSettings={() => requestTab("settings")}
                  />
                )}

                {tab === "mastery" && (
                  <MasteryView
                    key={`mastery-${pack.id}-${exam.code}`}
                    pack={pack}
                    examCode={exam.code}
                    masteriesByExam={masteriesByExam}
                    sessions={sessions}
                    onSelectExam={(code) => setActiveExamCode(code)}
                    onPracticeObjective={practiceObjective}
                  />
                )}

                {tab === "library" && storage && (
                  <LibraryView
                    key={`library-${pack.id}-${exam.code}`}
                    packs={packs}
                    activePackId={pack.id}
                    activeExamCode={exam.code}
                    bundledPackIds={bundledPackIds}
                    aiConfig={aiConfig}
                    repo={storage.repo}
                    onSelectPack={(id) => {
                      setActivePackId(id);
                      setTab("today");
                    }}
                    onPackInstalled={handlePackInstalled}
                    onPackUpdated={(updated) => {
                      setPacks((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
                    }}
                    onPackDeleted={handlePackDeleted}
                    onOpenItem={(itemId) => {
                      setObjectiveFilter("all");
                      setSource("all");
                      setSelectedId(itemId);
                      setTab("practice");
                    }}
                    onOpenSettings={() => requestTab("settings")}
                  />
                )}

                {tab === "author" && storage && (
                  <ItemEditorView
                    key={`${pack.id}-${exam.code}`}
                    pack={pack}
                    examCode={exam.code}
                    repo={storage.repo}
                    onPackUpdated={async (updated, createdId) => {
                      setPacks((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
                      setSelectedId(createdId);
                    }}
                  />
                )}

                {tab === "settings" && (
                  <SettingsView
                    config={aiConfig}
                    onChange={updateAiConfig}
                    singleKeyShortcuts={singleKeyShortcuts}
                    onSingleKeyShortcutsChange={updateSingleKeyShortcuts}
                  />
                )}
              </Suspense>
            </div>
          </div>
        </main>
      </div>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        commands={paletteCommands}
        totalObjectives={exam.objectives.length}
      />

      <LeaveExamDialog
        destinationLabel={pendingNav?.label ?? null}
        onCancel={() => {
          const trigger = pendingNavTriggerRef.current;
          pendingNavTriggerRef.current = null;
          setPendingNav(null);
          requestAnimationFrame(() => trigger?.focus());
        }}
        onConfirm={() => {
          const action = pendingNav;
          pendingNavTriggerRef.current = null;
          setPendingNav(null);
          setExamActive(false);
          action?.run();
        }}
      />
    </div>
  );
}
