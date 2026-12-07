import React, { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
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
import type { AIConfig } from "@kenning/ai";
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
  CpuIcon,
  DatabaseIcon,
  Emblem,
  emblemForPack,
  FlagIcon,
  GearIcon,
  ItemView,
  Kbd,
  KenningMark,
  LibraryIcon,
  MasteryRing,
  MessageIcon,
  PencilIcon,
  RefreshIcon,
  SearchIcon,
  Segmented,
  Select,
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

const IS_MAC = typeof navigator !== "undefined" && /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);
const MOD = IS_MAC ? "⌘" : "Ctrl+";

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
  key: string;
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
      { id: "author", label: "Author", Icon: PencilIcon, key: "0" },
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

function CommandPalette({
  open,
  onClose,
  commands,
}: {
  open: boolean;
  onClose: () => void;
  commands: PaletteCommand[];
}) {
  const [query, setQuery] = useState("");
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter(
      (c) => c.label.toLowerCase().includes(q) || c.group.toLowerCase().includes(q) || (c.hint ?? "").toLowerCase().includes(q),
    );
  }, [commands, query]);

  useEffect(() => {
    if (open) {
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

  const runCmd = (c?: PaletteCommand) => {
    if (!c) return;
    onClose();
    c.run();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIdx((i) => Math.min(filtered.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIdx((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      runCmd(filtered[selectedIdx]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  };

  let lastGroup = "";
  return (
    <div className="palette-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="palette-dialog" role="dialog" aria-modal="true" aria-label="Command palette">
        <div className="palette-input-row">
          <SearchIcon size={16} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Jump to a screen, pack, or objective…"
            role="combobox"
            aria-expanded="true"
            aria-controls="kenning-palette-list"
            aria-activedescendant={filtered[selectedIdx] ? `cmd-${filtered[selectedIdx]!.id}` : undefined}
          />
          <Kbd>Esc</Kbd>
        </div>
        <div className="palette-list" id="kenning-palette-list" role="listbox" ref={listRef}>
          {filtered.length === 0 && <p className="palette-empty">No matches for “{query}”.</p>}
          {filtered.map((c, idx) => {
            const showGroup = c.group !== lastGroup;
            lastGroup = c.group;
            return (
              <React.Fragment key={c.id}>
                {showGroup && <p className="palette-group">{c.group}</p>}
                <button
                  type="button"
                  id={`cmd-${c.id}`}
                  role="option"
                  aria-selected={idx === selectedIdx}
                  className={`palette-row ${idx === selectedIdx ? "is-sel" : ""}`}
                  onMouseEnter={() => setSelectedIdx(idx)}
                  onClick={() => runCmd(c)}
                >
                  <c.Icon size={15} />
                  <span className="palette-label">{c.label}</span>
                  {c.hint && <span className="palette-hint tabular">{c.hint}</span>}
                </button>
              </React.Fragment>
            );
          })}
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

  const [sidebarCollapsed, setSidebarCollapsed] = useState(Boolean(savedPrefs.sidebarCollapsed));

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
  const [retestQueue, setRetestQueue] = useState<Array<{ itemId: string; dueAfter: number; seed: number }>>([]);
  const [visitedSiblings, setVisitedSiblings] = useState<string[]>([]);
  const rephrase = useRephrase(aiConfig);
  const resetRephrase = rephrase.reset;

  // Report issue UI state
  const [reportOpen, setReportOpen] = useState(false);
  const [reportReason, setReportReason] = useState<ItemReportInput["reason"]>("ambiguous");
  const [reportNote, setReportNote] = useState("");
  const [reportStatus, setReportStatus] = useState<string | null>(null);

  const itemOpenedAt = useRef<number>(Date.now());
  const pendingVariantSeedRef = useRef<number | null>(null);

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
    setPracticeStreak(0);
    setPracticeBurstKey(0);
    setRetestQueue([]);
    setVisitedSiblings([]);
    setLastPracticeAttempt(null);
    resetRephrase();
  }, [exam.code, resetRephrase]);

  // Global keyboard shortcuts (Cmd+K palette, Cmd+\ sidebar, Cmd+[ / ] history, Cmd+1..0 and Cmd+, tabs)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      // An open select list keeps the keyboard until it closes.
      if (document.querySelector("[data-k-popover]")) return;
      if (e.key.toLowerCase() === "k") {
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
        window.history.back();
      } else if (e.key === "]") {
        e.preventDefault();
        window.history.forward();
      } else {
        const match = NAV_ITEMS.find((n) => n.key === e.key);
        if (match) {
          e.preventDefault();
          setTab(match.id);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [setTab]);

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
      })
      .catch((err) => {
        if (!cancelled) {
          setStorageError(err instanceof Error ? err.message : String(err));
        }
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

  // Once this exam's history has loaded, start Practice on the first question still unsolved
  // instead of question 1 every launch. Runs once per pack/exam; later picks are the learner's.
  useEffect(() => {
    const key = `${pack.id}:${exam.code}`;
    if (loadedKey !== key || practiceStartRef.current === key) return;
    practiceStartRef.current = key;
    const firstOpen = items.find((i) => !results[i.id]?.correct);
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
    setRecentPractice((prev) => [...prev.slice(-8), { id: selected.id, type: selected.type }]);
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
    const pick = selectNextAdaptiveItem(exam, items, masteries, recentPractice);
    if (!pick) return;
    setSelectedId(pick.item.id);
    setAdaptiveReason(pick.reason);
  };

  // Next walks the filtered queue to the first question still unsolved, wrapping at the end.
  const goNextQuestion = () => {
    if (dueRetests.length > 0) {
      openRetestItem(dueRetests[0]!);
      return;
    }
    if (!selected || items.length < 2) return;
    const idx = items.findIndex((i) => i.id === selected.id);
    const order = [...items.slice(idx + 1), ...items.slice(0, Math.max(0, idx))];
    const next = order.find((i) => !results[i.id]?.correct) ?? order[0];
    if (!next) return;
    resetRephrase();
    setSelectedId(next.id);
    setAdaptiveReason(null);
  };

  const practiceObjective = useCallback(
    (objectiveId: string) => {
      setObjectiveFilter(objectiveId);
      setSource("all");
      setAdaptiveReason(null);
      setTab("practice");
    },
    [setTab],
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

  const handleReportSubmit = async () => {
    if (!storage || !selected || !reportNote.trim()) return;
    await storage.repo.reportItem({
      packId: pack.id,
      itemId: selected.id,
      reason: reportReason,
      note: reportNote.trim(),
    });
    setReportNote("");
    setReportOpen(false);
    setReportStatus("Issue logged locally.");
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

  const paletteCommands = useMemo<PaletteCommand[]>(() => {
    const list: PaletteCommand[] = [
      ...NAV_ITEMS.map((n) => ({
        id: `tab-${n.id}`,
        group: "Screens" as const,
        label: n.label,
        Icon: n.Icon,
        hint: `${MOD}${n.key}`,
        run: () => setTab(n.id),
      })),
      ...packs.map((p) => ({
        id: `pack-${p.id}`,
        group: "Course packs" as const,
        label: p.title,
        Icon: LibraryIcon,
        hint: p.id === pack.id ? "Active" : `${p.items.length} items`,
        run: () => setActivePackId(p.id),
      })),
      {
        id: "act-sidebar",
        group: "Actions",
        label: sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar",
        Icon: SidebarIcon,
        hint: `${MOD}\\`,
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
            activeProviderId: !aiConfig.noAiMode ? null : aiConfig.activeProviderId,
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
  }, [packs, pack.id, sidebarCollapsed, aiConfig, updateAiConfig, exam.objectives, setTab, practiceObjective]);

  const packEmblem = emblemForPack(pack.id, pack.title);
  const aiOff = aiConfig.noAiMode || !aiConfig.activeProviderId;
  const aiStatusLabel = aiConfig.noAiMode
    ? "No-AI mode"
    : aiConfig.activeProviderId
      ? `AI: ${aiConfig.activeProviderId}`
      : "Offline (no AI)";
  const aiStatusShort = aiConfig.noAiMode ? "No-AI" : aiConfig.activeProviderId ? "AI on" : "Offline";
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

  return (
    <div className={`app ${sidebarCollapsed ? "is-collapsed" : ""}`}>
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

      <aside className="sidebar" aria-label="Sidebar">
        <div className="sidebar-brand">
          <span className="brand-mark-row">
            <KenningMark size={24} />
            <span className="brand-name">Kenning</span>
          </span>
          {storage && (
            <span className="storage-tag" title={`Persisted locally with ${storage.backend}`}>
              <DatabaseIcon size={12} />
              <span>{storage.backend === "sqlite" ? "SQLite" : "Local"}</span>
            </span>
          )}
        </div>

        <div className="pack-switcher">
          <Select
            aria-label="Course pack and exam"
            triggerClassName="pack-switch-row"
            placement={sidebarCollapsed ? "right" : "bottom"}
            value={`${pack.id}${PACK_EXAM_SEP}${exam.code}`}
            options={packs.map((p) => ({
              label: p.title,
              leading: <Emblem kind={emblemForPack(p.id, p.title)} size="sm" />,
              options: p.exams.map((ex) => ({
                value: `${p.id}${PACK_EXAM_SEP}${ex.code}`,
                label: ex.title.replace(/^CompTIA\s+/i, ""),
                textValue: `${p.title} ${ex.title}`,
              })),
            }))}
            onChange={(v) => {
              const [packId = "", code = ""] = v.split(PACK_EXAM_SEP);
              if (packId === pack.id) {
                setActiveExamCode(code);
              } else {
                requestedExamRef.current = code;
                setActivePackId(packId);
              }
            }}
            renderTrigger={() => (
              <>
                <Emblem kind={packEmblem} size="sm" />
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
                return (
                  <button
                    key={id}
                    type="button"
                    className={`nav-item ${active ? "is-active" : ""}`}
                    aria-current={active ? "page" : undefined}
                    title={sidebarCollapsed ? `${label} (${MOD}${key})` : undefined}
                    onClick={() => setTab(id)}
                  >
                    <Icon size={16} />
                    <span className="nav-label">{label}</span>
                    {count !== undefined && <span className="nav-count tabular">{count}</span>}
                    {/* tells-ok: fake-shortcut Cmd+1..0 switches tabs via global keydown listener */}
                    <kbd className="nav-kbd">
                      {MOD}
                      {key}
                    </kbd>
                  </button>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="sidebar-foot">
          <button
            type="button"
            className={`foot-row foot-settings ${tab === "settings" ? "is-active" : ""} ${aiOff ? "is-quiet" : "is-live"}`}
            aria-current={tab === "settings" ? "page" : undefined}
            onClick={() => setTab("settings")}
            /* tells-ok: fake-shortcut Cmd+, opens this screen via global keydown listener */
            title={`${SETTINGS_ENTRY.label}: ${aiStatusLabel} (${MOD},)`}
          >
            <GearIcon size={15} />
            <span className="foot-text">{SETTINGS_ENTRY.label}</span>
            <span className="foot-status" title={aiStatusLabel}>
              {aiOff ? <WifiOffIcon size={12} /> : <CpuIcon size={12} />}
              <span>{aiStatusShort}</span>
            </span>
          </button>

          <p className="license">
            {pack.license}
            {pack.certification.vendor === "CompTIA" ? " (Not affiliated with CompTIA)" : ""}
          </p>
        </div>
      </aside>

      <div className="main">
        <header className="toolbar">
          {/* tells-ok: fake-shortcut Cmd+\ toggles sidebar via global keydown listener */}
          <Tooltip content={sidebarCollapsed ? "Show sidebar" : "Hide sidebar"} kbd={`${MOD}\\`}>
            <button
              type="button"
              className="k-icon-btn"
              aria-label="Toggle sidebar"
              aria-keyshortcuts="Meta+\"
              onClick={() => setSidebarCollapsed((c) => !c)}
            >
              <SidebarIcon size={16} />
            </button>
          </Tooltip>

          <div className="toolbar-history">
            {/* tells-ok: fake-shortcut Cmd+[ goes back via global keydown listener */}
            <Tooltip content="Back" kbd={`${MOD}[`}>
              <button
                type="button"
                className="k-icon-btn"
                aria-label="Back"
                aria-keyshortcuts="Meta+["
                disabled={!canGoBack}
                onClick={() => window.history.back()}
              >
                <ChevronLeftIcon size={16} />
              </button>
            </Tooltip>
            {/* tells-ok: fake-shortcut Cmd+] goes forward via global keydown listener */}
            <Tooltip content="Forward" kbd={`${MOD}]`}>
              <button
                type="button"
                className="k-icon-btn"
                aria-label="Forward"
                aria-keyshortcuts="Meta+]"
                disabled={!canGoForward}
                onClick={() => window.history.forward()}
              >
                <ChevronRightIcon size={16} />
              </button>
            </Tooltip>
          </div>

          <div className="toolbar-context">
            <nav className="crumbs" aria-label="Breadcrumb">
              <button type="button" className="crumb crumb-pack" title="Switch or manage packs" onClick={() => setTab("library")}>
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

          <button type="button" className="search-trigger" onClick={() => setPaletteOpen(true)}>
            <SearchIcon size={14} />
            <span>Search or jump</span>
            {/* tells-ok: fake-shortcut Cmd+K opens CommandPalette via global keydown listener */}
            <Kbd small>{MOD}K</Kbd>
          </button>
        </header>

        <main
          className="main-scroll"
          id="main"
          tabIndex={-1}
          ref={mainRef}
          onScroll={(e) => {
            scrollMemoRef.current[tab] = e.currentTarget.scrollTop;
          }}
        >
          <div className="screen">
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
                onNavigate={setTab}
                onPracticeObjective={practiceObjective}
              />
            )}

            {tab === "practice" && (
              <div className="practice-screen">
                <header className="screen-head">
                  <div>
                    <h1 className="screen-title">Practice</h1>
                    <p className="screen-sub">
                      {adaptiveReason
                        ? `Picked for you: ${adaptiveReason}`
                        : `Question ${Math.max(1, items.findIndex((i) => i.id === selected?.id) + 1)} of ${items.length}${
                            objectiveFilter === "all" ? "" : `, objective ${objectiveFilter}`
                          }`}
                    </p>
                  </div>
                  <div className="head-actions">
                    <StreakPill streak={practiceStreak} />
                    <Button variant="secondary" size="sm" icon={<TargetIcon size={14} />} onClick={pickAdaptiveNext}>
                      Adaptive next
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={<RefreshIcon size={14} />}
                      onClick={() => {
                        resetRephrase();
                        setVariantSeed((s) => (s === null ? Date.now() : s + 17));
                      }}
                      title="Shuffle choices or re-roll firewall subnets"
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
                          hotkeys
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
                          onOpenSettings={() => setTab("settings")}
                        />
                        <div className="report-bar">
                          {!reportOpen ? (
                            <Button
                              variant="quiet"
                              size="sm"
                              icon={<FlagIcon size={13} />}
                              onClick={() => setReportOpen(true)}
                            >
                              Report an issue with this item
                            </Button>
                          ) : (
                            <div className="report-form sheet-compact">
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
                              <Button
                                variant="primary"
                                size="sm"
                                disabled={!reportNote.trim()}
                                onClick={() => void handleReportSubmit()}
                              >
                                Save report
                              </Button>
                              <Button variant="quiet" size="sm" onClick={() => setReportOpen(false)}>
                                Cancel
                              </Button>
                            </div>
                          )}
                          {reportStatus && <span className="k-muted-text">{reportStatus}</span>}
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
                          {items.filter((i) => results[i.id]?.correct).length} of {items.length} solved
                        </div>
                      </div>
                      <MasteryRing
                        value={items.length > 0 ? items.filter((i) => results[i.id]?.correct).length / items.length : 0}
                        size={36}
                        stroke={3.5}
                        tone="cobalt"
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
                                <span
                                  className={`queue-mark tabular ${g.correct ? "is-pass" : "is-fail"}`}
                                  aria-label={g.correct ? "correct" : "incorrect"}
                                >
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
                  onGraded={() => refreshPackData(storage.repo, pack, exam.code)}
                  onOpenSettings={() => setTab("settings")}
                />
              )}

              {tab === "drill" && storage && (
                <DrillView
                  key={`drill-${pack.id}-${exam.code}`}
                  pack={pack}
                  examCode={exam.code}
                  masteries={masteriesByExam[exam.code] ?? []}
                  aiConfig={aiConfig}
                  repo={storage.repo}
                  onGraded={() => refreshPackData(storage.repo, pack, exam.code)}
                  onOpenSettings={() => setTab("settings")}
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
                  onOpenSettings={() => setTab("settings")}
                  onReviewed={() => refreshPackData(storage.repo, pack, exam.code)}
                  onStartPractice={() => setTab("practice")}
                />
              )}

              {tab === "exam" && storage && (
                <ExamMode
                  key={`${pack.id}-${exam.code}`}
                  pack={pack}
                  examCode={exam.code}
                  repo={storage.repo}
                  sessions={sessions}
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
                  onOpenSettings={() => setTab("settings")}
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
                  onOpenSettings={() => setTab("settings")}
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

              {tab === "settings" && <SettingsView config={aiConfig} onChange={updateAiConfig} />}
            </Suspense>
            </div>
          </div>
        </main>
      </div>

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} commands={paletteCommands} />
    </div>
  );
}
