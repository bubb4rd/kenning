import { StudyStatus, useLocalDay } from "./StudyProgress.tsx";
import { calendarStats, dailyGoal, reviewTarget } from "./milestones.ts";
import type { StudyActivity } from "@kenning/storage";
import React, { Component, Suspense, lazy, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  acronymReviewItemId,
  buildLearnerProfile,
  checkPack,
  isAcronymReviewItemId,
  isNoAiPack,
  isReviewDue,
  Pack,
  primaryDomainForItem,
  type ConceptMastery,
  type ExamSession,
  type Grade,
  type ObjectiveMastery,
  type ReviewCard,
} from "@kenning/core";
import {
  formatModelLabel,
  PROVIDER_CATALOG,
  type AIConfig,
  type DetectedModelEntry,
  type ProviderId,
} from "@kenning/ai";
import { syncBundledPack, type Repository, type StoredResponse } from "@kenning/storage";
import {
  AlertCircleIcon,
  BookOpenIcon,
  Button,
  CardsIcon,
  ChartLineIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpDownIcon,
  ClipboardCheckIcon,
  Emblem,
  emblemForPack,
  FileTextIcon,
  GearIcon,
  isOfficialPack,
  Kbd,
  KenningEmblem,
  LibraryIcon,
  MessageIcon,
  MonitorIcon,
  MoonIcon,
  parseUserError,
  PencilIcon,
  SearchIcon,
  Select,
  ShieldCheckIcon,
  SidebarIcon,
  StatusBadge,
  SunIcon,
  TargetIcon,
  TimerIcon,
  Tooltip,
  useToast,
  WifiOffIcon,
} from "@kenning/ui";
import {
  buildProvider,
  isTauriRuntime,
  loadAIConfig,
  loadDetectedModelsCache,
  saveAIConfig,
  saveDetectedModelsCache,
} from "./aiRuntime.ts";
import { loadBundledPacks } from "./bundledPacks.ts";
import {
  PracticeView,
  type PracticeActiveSession,
  type PracticeLaunchIntent,
} from "./PracticeView.tsx";
import { BrandGlyph, BrandSvgDefs, PROVIDER_TO_BRAND } from "./ProviderBrandLogos.tsx";
import { TodayView } from "./TodayView.tsx";
import { openRepository, type StorageHandle } from "./storage.ts";
import {
  applyUiScale,
  DEFAULT_UI_SCALE,
  formatUiScale,
  normalizeUiScale,
  stepUiScale,
  type UiScale,
} from "./scale.ts";
import {
  applyThemePreference,
  getSystemTheme,
  normalizeThemePreference,
  resolveTheme,
  subscribeSystemTheme,
  type ResolvedTheme,
  type ThemePreference,
} from "./theme.ts";
import { TutorProvider } from "./tutor/TutorContext.tsx";
import { ToolbarTutorToggle, TutorPanel } from "./tutor/TutorPanel.tsx";
import {
  applyDevAppIcon,
  applyDevDomFlags,
  applyDevWindowTitle,
  clearDevSettings,
  DEFAULT_DEV_SETTINGS,
  getDevIconPreset,
  loadDevSettings,
  resolveEffectiveWindowPlatform,
  saveDevSettings,
  type DevPersistScope,
  type DevSettingsState,
} from "./devSettings.ts";

const AcronymsView = lazy(() => import("./AcronymsView.tsx").then((m) => ({ default: m.AcronymsView })));
const DrillView = lazy(() => import("./DrillView.tsx").then((m) => ({ default: m.DrillView })));
const ExamMode = lazy(() => import("./ExamMode.tsx").then((m) => ({ default: m.ExamMode })));
const ExplainView = lazy(() => import("./ExplainView.tsx").then((m) => ({ default: m.ExplainView })));
const ItemEditorView = lazy(() => import("./ItemEditorView.tsx").then((m) => ({ default: m.ItemEditorView })));
const LearnView = lazy(() => import("./LearnView.tsx").then((m) => ({ default: m.LearnView })));
const LibraryView = lazy(() => import("./LibraryView.tsx").then((m) => ({ default: m.LibraryView })));
const MasteryView = lazy(() => import("./MasteryView.tsx").then((m) => ({ default: m.MasteryView })));
const ReviewView = lazy(() => import("./ReviewView.tsx").then((m) => ({ default: m.ReviewView })));
const SettingsView = lazy(() => import("./SettingsView.tsx").then((m) => ({ default: m.SettingsView })));

const WindowsControls = lazy(() => import("./WindowsControls.tsx"));

const IS_MAC =
  typeof navigator !== "undefined" &&
  /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);
function getWindowPlatform() {
  if (!isTauriRuntime()) return undefined;
  if (IS_MAC) return "mac";
  if (/win32|win64|windows/i.test(navigator.platform || navigator.userAgent)) return "windows";
}
const windowPlatform = getWindowPlatform();
const MOD_GLYPH = IS_MAC ? "⌘" : "Ctrl+";

export type AppTab =
  | "today"
  | "learn"
  | "practice"
  | "drill"
  | "review"
  | "exam"
  | "explain"
  | "acronyms"
  | "mastery"
  | "library"
  | "author"
  | "settings";

/** The sidebar switcher picks a pack and one of its exams in one go. */
const PACK_EXAM_SEP = "::";

/** Drop trailing parenthetical exam codes (e.g. "Security+ (SY0-701)" -> "Security+") when the code sits below. */
function shortPackTitle(title: string): string {
  const stripped = title.replace(/\s*\([^)]*\)\s*$/, "").trim();
  return stripped || title;
}

/** Format the sidebar exam sub-label cleanly (e.g. "CompTIA A+ Core 1 (220-1201)" -> "Core 1 220-1201"). */
function shortExamSubLabel(pack: Pack, exam: Pack["exams"][number]): string {
  if (pack.exams.length <= 1) return exam.code;
  const packShort = shortPackTitle(pack.title);
  let label = exam.title.replace(/^CompTIA\s+/i, "").trim();
  if (packShort && label.toLowerCase().startsWith(packShort.toLowerCase())) {
    label = label.slice(packShort.length).trim();
  }
  label = label.replace(/\(([^)]+)\)/g, "$1").replace(/\s+/g, " ").trim();
  return label || exam.code;
}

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
      { id: "acronyms", label: "Acronyms", Icon: FileTextIcon },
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
  theme?: ThemePreference;
  scale?: UiScale;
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

class ScreenErrorBoundary extends Component<
  { resetKey: string; onReturnHome: () => void; children: ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidUpdate(prevProps: { resetKey: string }) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error !== null) {
      this.setState({ error: null });
    }
  }

  render() {
    if (this.state.error) {
      const parsed = parseUserError(this.state.error);
      return (
        <section className="sheet" role="alert">
          <h2 className="sheet-title">{parsed.title || "This screen hit an unexpected error"}</h2>
          <p className="k-muted-text" style={{ marginTop: 6 }}>
            {parsed.hint || "Try reloading this view or returning to Today. Your saved study progress is intact."}
          </p>
          <div className="form-actions" style={{ marginTop: 14 }}>
            <Button variant="primary" size="sm" onClick={() => this.setState({ error: null })}>
              Try again
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                this.setState({ error: null });
                this.props.onReturnHome();
              }}
            >
              Return to Today
            </Button>
          </div>
        </section>
      );
    }
    return this.props.children;
  }
}

export function App() {
  const [bundledPacks, setBundledPacks] = useState<Pack[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retrySeq, setRetrySeq] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoadError(null);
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
  }, [retrySeq]);

  if (loadError) {
    const parsed = parseUserError(loadError);
    return (
      <main className="app-error" role="alert">
        <h1>Could not load bundled study packs</h1>
        <p className="k-muted-text">{parsed.hint ?? parsed.title}</p>
        <div className="form-actions" style={{ marginTop: 12 }}>
          <Button variant="primary" size="sm" onClick={() => setRetrySeq((n) => n + 1)}>
            Retry
          </Button>
        </div>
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
  keywords?: string;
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
        (c.hint ?? "").toLowerCase().includes(q) ||
        (c.keywords ?? "").toLowerCase().includes(q),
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

  const bypassHistoryGuardRef = useRef(false);
  const requestHistoryNav = useCallback(
    (direction: "back" | "forward") => {
      if (direction === "back" && !canGoBackRef.current) return;
      if (direction === "forward" && !canGoForwardRef.current) return;
      guardExamNav(direction === "back" ? "the previous screen" : "the next screen", () => {
        bypassHistoryGuardRef.current = true;
        if (direction === "back") window.history.back();
        else window.history.forward();
      });
    },
    [guardExamNav],
  );

  // Keep the screen addressable: back/forward and pasted #/screen links work.
  useEffect(() => {
    const onHash = () => {
      const targetTab = tabFromHash() ?? DEFAULT_TAB;
      if (!bypassHistoryGuardRef.current && examActiveRef.current && tabRef.current === "exam" && targetTab !== "exam") {
        // Restore #/exam immediately and ask for confirmation instead of silently unmounting the active exam.
        const idx = historyIndex() + 1;
        window.history.pushState({ kIdx: idx }, "", "#/exam");
        histMaxRef.current = idx;
        setHistIdx(idx);
        const label = NAV_ITEMS.find((n) => n.id === targetTab)?.label ?? targetTab;
        guardExamNav(label, () => setTab(targetTab));
        return;
      }
      bypassHistoryGuardRef.current = false;
      navKindRef.current = "pop";
      setHistIdx(historyIndex());
      setTabState(targetTab);
    };
    window.addEventListener("hashchange", onHash);
    window.addEventListener("popstate", onHash);
    return () => {
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("popstate", onHash);
    };
  }, [guardExamNav, setTab]);
  const canGoBack = histIdx > 0;
  const canGoForward = histIdx < histMaxRef.current;
  const canGoBackRef = useRef(canGoBack);
  canGoBackRef.current = canGoBack;
  const canGoForwardRef = useRef(canGoForward);
  canGoForwardRef.current = canGoForward;

  const [sidebarCollapsed, setSidebarCollapsed] = useState(Boolean(savedPrefs.sidebarCollapsed));
  const [isNarrowViewport, setIsNarrowViewport] = useState<boolean>(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 820px)").matches
      : false,
  );
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(max-width: 820px)");
    const onChange = (event: MediaQueryListEvent) => setIsNarrowViewport(event.matches);
    setIsNarrowViewport(mq.matches);
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", onChange);
      return () => mq.removeEventListener("change", onChange);
    }
    return undefined;
  }, []);
  const effectiveSidebarCollapsed = sidebarCollapsed || isNarrowViewport;

  const [theme, setThemeState] = useState<ThemePreference>(() => normalizeThemePreference(savedPrefs.theme));
  const [systemTheme, setSystemTheme] = useState<ResolvedTheme>(() => getSystemTheme());
  const resolvedTheme = resolveTheme(theme, systemTheme);

  useLayoutEffect(() => {
    applyThemePreference(theme, systemTheme);
  }, [theme, systemTheme]);

  useEffect(() => subscribeSystemTheme(setSystemTheme), []);

  const updateTheme = useCallback((next: ThemePreference) => {
    setThemeState(next);
    const current = loadUiPrefs();
    saveUiPrefs({ ...current, theme: next });
  }, []);

  const [uiScale, setUiScaleState] = useState<UiScale>(() => normalizeUiScale(savedPrefs.scale));
  useLayoutEffect(() => {
    void applyUiScale(uiScale);
  }, [uiScale]);
  const updateUiScale = useCallback((next: UiScale) => {
    const normalized = normalizeUiScale(next);
    setUiScaleState(normalized);
    const current = loadUiPrefs();
    saveUiPrefs({ ...current, scale: normalized });
  }, []);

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

  // Developer-only runtime overrides and icon customization (compiled out of release builds).
  const initialDev = useMemo(
    () =>
      import.meta.env.DEV
        ? loadDevSettings()
        : { state: DEFAULT_DEV_SETTINGS, scope: "global" as DevPersistScope },
    [],
  );
  const [devSettings, setDevSettings] = useState<DevSettingsState>(initialDev.state);
  const [devPersistScope, setDevPersistScope] = useState<DevPersistScope>(initialDev.scope);
  const [devIconSyncStatus, setDevIconSyncStatus] = useState<{
    tone: "ok" | "warn" | "muted";
    text: string;
  } | null>(null);
  const devIconSeqRef = useRef(0);

  const updateDevSettings = useCallback(
    (next: DevSettingsState, nextScope?: DevPersistScope) => {
      if (!import.meta.env.DEV) return;
      const scope = nextScope ?? devPersistScope;
      setDevSettings(next);
      if (nextScope) setDevPersistScope(nextScope);
      saveDevSettings(next, scope);
    },
    [devPersistScope],
  );

  const resetAllDevSettings = useCallback(() => {
    if (!import.meta.env.DEV) return;
    const cleared = clearDevSettings();
    setDevSettings(cleared.state);
    setDevPersistScope(cleared.scope);
  }, []);

  useLayoutEffect(() => {
    if (!import.meta.env.DEV) return;
    applyDevDomFlags(devSettings);
  }, [devSettings.reducedMotion, devSettings.layoutOutlines]);

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    void applyDevWindowTitle(devSettings.windowTitleTag);
  }, [devSettings.windowTitleTag]);

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const seq = ++devIconSeqRef.current;
    const preset = getDevIconPreset(devSettings.iconPreset);
    void applyDevAppIcon(devSettings.iconPreset).then((res) => {
      if (seq !== devIconSeqRef.current) return;
      if (res.error) {
        setDevIconSyncStatus({ tone: "warn", text: `Native icon update failed: ${res.error}` });
      } else if (res.nativeApplied) {
        setDevIconSyncStatus({
          tone: "ok",
          text: `Applied ${preset.label} to native app icon and favicon.`,
        });
      } else {
        setDevIconSyncStatus({
          tone: "muted",
          text: `Applied ${preset.label} to browser favicon. Launch via Tauri dev to update Dock / Taskbar.`,
        });
      }
    });
  }, [devSettings.iconPreset]);

  const effectiveWindowPlatform = import.meta.env.DEV
    ? resolveEffectiveWindowPlatform(windowPlatform, devSettings.platformOverride)
    : windowPlatform;
  const activeDevPreset = import.meta.env.DEV ? getDevIconPreset(devSettings.iconPreset) : null;

  // Scroll: a fresh visit starts at the top, back/forward returns to where that screen was left.
  const mainRef = useRef<HTMLElement>(null);
  const scrollMemoRef = useRef<Partial<Record<AppTab, number>>>({});
  useLayoutEffect(() => {
    const el = mainRef.current;
    if (!el) return;
    el.scrollTop = navKindRef.current === "pop" ? (scrollMemoRef.current[tab] ?? 0) : 0;
  }, [tab]);

  const [paletteOpen, setPaletteOpen] = useState(false);
  const paletteOpenRef = useRef(paletteOpen);
  paletteOpenRef.current = paletteOpen;

  const [results, setResults] = useState<Record<string, Grade>>({});
  const [masteriesByExam, setMasteriesByExam] = useState<Record<string, ObjectiveMastery[]>>({});
  const [conceptMasteries, setConceptMasteries] = useState<ConceptMastery[]>([]);
  const [examResponses, setExamResponses] = useState<StoredResponse[]>([]);
  const [sessions, setSessions] = useState<ExamSession[]>([]);
  const [reviewSchedule, setReviewSchedule] = useState<ReviewCard[]>([]);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const refreshSeqRef = useRef(0);
  const [aiConfig, setAiConfig] = useState<AIConfig>(() => loadAIConfig());
  const [detectedModelsByProvider, setDetectedModelsByProvider] = useState<
    Partial<Record<ProviderId, DetectedModelEntry[]>>
  >(() => loadDetectedModelsCache());

  const [practiceLaunchIntent, setPracticeLaunchIntent] = useState<PracticeLaunchIntent | null>(null);
  const practiceLaunchTokenRef = useRef(0);
  const [learnObjectiveId, setLearnObjectiveId] = useState<string | null>(null);
  const [explainObjectiveId, setExplainObjectiveId] = useState<string | null>(null);
  const [acronymTerm, setAcronymTerm] = useState<string | null>(null);
  const [practiceSessionsByScope, setPracticeSessionsByScope] = useState<
    Record<string, PracticeActiveSession | null>
  >({});

  const updateAiConfig = useCallback((next: AIConfig) => {
    setAiConfig(next);
    saveAIConfig(next);
  }, []);

  // Reset exam selection when pack changes.
  useEffect(() => {
    const requested = requestedExamRef.current;
    requestedExamRef.current = null;
    const wanted = pendingExamRef.current;
    const restore = pack.id === savedPrefs.packId && wanted !== null && pack.exams.some((e) => e.code === wanted);
    if (pack.id === savedPrefs.packId) pendingExamRef.current = null;
    if (requested !== null && pack.exams.some((e) => e.code === requested)) setActiveExamCode(requested);
    else setActiveExamCode(restore ? wanted : pack.exams[0]!.code);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- pack.exams is derived from pack.id
  }, [pack.id]);

  // Reopen on the same pack, exam, sidebar, theme, and scale state next launch.
  useEffect(() => {
    if (!storage) return;
    saveUiPrefs({ packId: pack.id, examCode: exam.code, sidebarCollapsed, theme, scale: uiScale });
  }, [storage, pack.id, exam.code, sidebarCollapsed, theme, uiScale]);

  // Global keyboard shortcuts (Cmd/Ctrl+K palette, Cmd/Ctrl+\ sidebar, Cmd/Ctrl++/-/0 zoom, Cmd/Ctrl+[ / ] history, Cmd/Ctrl+1..9 and Cmd/Ctrl+, tabs)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      if (pendingNavRef.current) return;
      const key = e.key;
      const lower = key.toLowerCase();

      // Zoom controls work globally (Cmd/Ctrl +, -, 0; Shift+= produces '+').
      if (key === "=" || key === "+") {
        e.preventDefault();
        setUiScaleState((prev) => {
          const next = stepUiScale(prev, 1);
          const current = loadUiPrefs();
          saveUiPrefs({ ...current, scale: next });
          return next;
        });
        return;
      }
      if (key === "-" || key === "_") {
        e.preventDefault();
        setUiScaleState((prev) => {
          const next = stepUiScale(prev, -1);
          const current = loadUiPrefs();
          saveUiPrefs({ ...current, scale: next });
          return next;
        });
        return;
      }
      if (key === "0" && !e.shiftKey) {
        e.preventDefault();
        updateUiScale(DEFAULT_UI_SCALE);
        return;
      }

      if (e.shiftKey) return;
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
      if (key === "\\") {
        e.preventDefault();
        setSidebarCollapsed((c) => !c);
        return;
      }
      const target = e.target;
      const isEditable =
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      if (key === "[") {
        if (isEditable) return;
        e.preventDefault();
        requestHistoryNav("back");
      } else if (key === "]") {
        if (isEditable) return;
        e.preventDefault();
        requestHistoryNav("forward");
      } else {
        const match = NAV_ITEMS.find((n) => n.key && n.key === key);
        if (match) {
          e.preventDefault();
          requestTab(match.id);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [requestTab, requestHistoryNav, updateUiScale]);

  const today = useLocalDay();
  const [activity, setActivity] = useState<StudyActivity>({ days: [], reviewed: [] });
  const refreshPackData = useCallback(async (repo: Repository, targetPack: Pack, targetExamCode: string) => {
    const reqId = ++refreshSeqRef.current;
    const [latestGrades, latestSessions, schedule, concepts, recentResponses, study, ...examMasteries] = await Promise.all([
      repo.getLatestGradesByItem(targetPack.id, targetExamCode),
      repo.listExamSessions(targetPack.id, targetExamCode),
      repo.listReviewSchedule(targetPack.id),
      repo.getConceptMastery(targetPack.id, targetExamCode),
      repo.listResponses(targetPack.id, { examCode: targetExamCode, limit: 1500 }),
      repo.studyActivity(targetPack.id, targetExamCode, today),
      ...targetPack.exams.map((ex) => repo.getMastery(targetPack.id, ex.code).then((m) => [ex.code, m] as const)),
    ]);
    if (reqId !== refreshSeqRef.current) return;
    setResults(latestGrades);
    setSessions(latestSessions);
    setReviewSchedule(schedule);
    setConceptMasteries(concepts);
    setExamResponses(recentResponses);
    setActivity(study);
    setMasteriesByExam(Object.fromEntries(examMasteries));
    setLoadedKey(`${targetPack.id}:${targetExamCode}`);
  }, [today]);

  const { pushToast, pushError } = useToast();
  const [storageRetrySeq, setStorageRetrySeq] = useState(0);

  // Initialize repository and sync bundled packs (preserving user edits/retirements) + load user-installed packs.
  useEffect(() => {
    let cancelled = false;
    setStorageError(null);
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
        const skippedIds: string[] = [];
        for (const s of summaries) {
          try {
            const p = await handle.repo.getPack(s.id);
            if (p) loaded.push(p);
          } catch (packErr) {
            console.warn(`Could not load pack "${s.id}"; skipping:`, packErr);
            skippedIds.push(s.title || s.id);
          }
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
        if (skippedIds.length > 0) {
          pushToast({
            id: "skipped-corrupt-packs",
            tone: "warning",
            title: `Skipped ${skippedIds.length} unreadable ${skippedIds.length === 1 ? "pack" : "packs"}`,
            hint: `${skippedIds.slice(0, 3).join(", ")} could not be loaded from local storage.`,
          });
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setStorageError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [initialPacks, storageRetrySeq, pushToast]);

  // Reload pack/exam data whenever storage, pack, or exam changes.
  useEffect(() => {
    if (!storage) return;
    void refreshPackData(storage.repo, pack, exam.code).catch((err) => {
      pushError(err, { id: "load-progress-error", action: "Loading study progress" });
    });
    return () => {
      refreshSeqRef.current += 1;
    };
  }, [storage, pack, exam.code, refreshPackData, pushError]);

  // Drop pending Learn/Explain objective deep links if the user switches pack or exam.
  useEffect(() => {
    setLearnObjectiveId(null);
    setExplainObjectiveId(null);
  }, [pack.id, exam.code]);

  // Items belonging to the active exam, PBQs first.
  const examItems = useMemo(
    () => pack.items.filter((i) => primaryDomainForItem(exam, i) !== null),
    [pack, exam],
  );

  const scopeKey = `${pack.id}:${exam.code}`;
  const dataMatchesScope = loadedKey === scopeKey;

  const activeExamMasteries = useMemo(
    () => (dataMatchesScope ? (masteriesByExam[exam.code] ?? []) : []),
    [dataMatchesScope, masteriesByExam, exam.code],
  );

  const itemReviewSchedule = useMemo(
    () => reviewSchedule.filter((c) => !isAcronymReviewItemId(c.itemId)),
    [reviewSchedule],
  );

  const learnerProfile = useMemo(
    () =>
      buildLearnerProfile({
        exam,
        items: examItems,
        masteries: activeExamMasteries,
        conceptMasteries: dataMatchesScope ? conceptMasteries : [],
        reviewCards: dataMatchesScope ? itemReviewSchedule : [],
        latestGrades: dataMatchesScope ? results : {},
        responses: dataMatchesScope ? examResponses : [],
      }),
    [
      exam,
      examItems,
      activeExamMasteries,
      dataMatchesScope,
      conceptMasteries,
      itemReviewSchedule,
      results,
      examResponses,
    ],
  );

  const dueItems = useMemo(() => {
    if (!dataMatchesScope) return [];
    const ids = new Set(examItems.map(i => i.id));
    return itemReviewSchedule.filter(c => ids.has(c.itemId) && isReviewDue(c)).map(c => c.itemId);
  }, [dataMatchesScope, itemReviewSchedule, examItems]);
  const dueCount = dueItems.length;
  const progress = useMemo(() => {
    const days = new Set(activity.days);
    return { days, today, ...calendarStats(days, today), ...dailyGoal(activity.reviewed, dueItems, reviewTarget(scopeKey, today)) };
  }, [today, activity, dueItems, scopeKey]);

  const dueAcronymCount = useMemo(() => {
    if (!dataMatchesScope || !exam.acronyms?.length) return 0;
    const acronymIds = new Set(exam.acronyms.map((a) => acronymReviewItemId(exam.code, a.term)));
    return reviewSchedule.filter((c) => acronymIds.has(c.itemId) && isReviewDue(c)).length;
  }, [dataMatchesScope, reviewSchedule, exam]);

  const practiceObjective = useCallback(
    (objectiveId: string) => {
      guardExamNav(`Practice (${objectiveId})`, () => {
        practiceLaunchTokenRef.current += 1;
        setPracticeLaunchIntent({
          token: practiceLaunchTokenRef.current,
          kind: "objective",
          objectiveId,
        });
        setTab("practice");
      });
    },
    [guardExamNav, setTab],
  );

  const openLearnObjective = useCallback(
    (objectiveId: string) => {
      guardExamNav(`Learn (${objectiveId})`, () => {
        setLearnObjectiveId(objectiveId);
        setTab("learn");
      });
    },
    [guardExamNav, setTab],
  );

  const openExplainObjective = useCallback(
    (objectiveId: string) => {
      guardExamNav(`Explain (${objectiveId})`, () => {
        setExplainObjectiveId(objectiveId);
        setTab("explain");
      });
    },
    [guardExamNav, setTab],
  );

  const openAcronym = useCallback(
    (term: string) => {
      guardExamNav(`Acronyms (${term})`, () => {
        setAcronymTerm(term);
        setTab("acronyms");
      });
    },
    [guardExamNav, setTab],
  );

  const consumeLearnObjective = useCallback(() => setLearnObjectiveId(null), []);
  const consumeExplainObjective = useCallback(() => setExplainObjectiveId(null), []);
  const consumeAcronymTerm = useCallback(() => setAcronymTerm(null), []);

  const openPracticeItem = useCallback(
    (itemId: string) => {
      const targetItem = pack.items.find((i) => i.id === itemId);
      if (targetItem && primaryDomainForItem(exam, targetItem) === null) {
        const ownerExam = pack.exams.find((ex) => primaryDomainForItem(ex, targetItem) !== null);
        if (ownerExam) {
          setActiveExamCode(ownerExam.code);
        }
      }
      practiceLaunchTokenRef.current += 1;
      setPracticeLaunchIntent({
        token: practiceLaunchTokenRef.current,
        kind: "item",
        itemId,
      });
      setTab("practice");
    },
    [pack, exam, setTab],
  );

  const handlePackInstalled = async (installed: Pack) => {
    setPacks((prev) => {
      const exists = prev.some((p) => p.id === installed.id);
      return exists ? prev.map((p) => (p.id === installed.id ? installed : p)) : [...prev, installed];
    });
  };

  const handlePackDeleted = async (packId: string) => {
    const remaining = packs.filter((p) => p.id !== packId);
    if (remaining.length === 0) return;
    setPacks(remaining);
    if (activePackId === packId && remaining[0]) {
      setActivePackId(remaining[0].id);
      setActiveExamCode(remaining[0].exams[0]!.code);
    }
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
      ...packs.flatMap((p) => {
        const icon = isOfficialPack(p.id, { officialPackIds: bundledPackIdSet, vendor: p.certification.vendor })
          ? KenningEmblem
          : FileTextIcon;
        if (p.exams.length <= 1) {
          return [
            {
              id: `pack-${p.id}`,
              group: "Course packs" as const,
              label: p.title,
              Icon: icon,
              hint: p.id === pack.id ? "Active" : `${p.items.length} items`,
              run: () => guardExamNav(p.title, () => setActivePackId(p.id)),
            },
          ];
        }
        return p.exams.map((ex) => {
          const isActiveExam = p.id === pack.id && ex.code === exam.code;
          const shortTitle = ex.title.replace(/^CompTIA\s+/i, "");
          return {
            id: `pack-${p.id}-${ex.code}`,
            group: "Course packs" as const,
            label: `${shortTitle} (${ex.code})`,
            Icon: icon,
            hint: isActiveExam ? "Active" : p.title,
            run: () =>
              guardExamNav(`${shortTitle} (${ex.code})`, () => {
                if (p.id === pack.id) {
                  setActiveExamCode(ex.code);
                } else {
                  requestedExamRef.current = ex.code;
                  setActivePackId(p.id);
                }
              }),
          };
        });
      }),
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
      {
        id: "act-theme-light",
        group: "Actions",
        label: "Switch to light mode",
        Icon: SunIcon,
        hint: theme === "light" ? "Active" : undefined,
        keywords: "theme appearance color light mode",
        run: () => updateTheme("light"),
      },
      {
        id: "act-theme-dark",
        group: "Actions",
        label: "Switch to dark mode",
        Icon: MoonIcon,
        hint: theme === "dark" ? "Active" : undefined,
        keywords: "theme appearance color dark mode",
        run: () => updateTheme("dark"),
      },
      {
        id: "act-theme-system",
        group: "Actions",
        label: "Use system theme",
        Icon: MonitorIcon,
        hint: theme === "system" ? `Active (${resolvedTheme === "dark" ? "Dark" : "Light"})` : undefined,
        keywords: "theme appearance color system auto mode",
        run: () => updateTheme("system"),
      },
      {
        id: "act-zoom-in",
        group: "Actions",
        label: `Zoom in interface (${formatUiScale(stepUiScale(uiScale, 1))})`,
        Icon: MonitorIcon,
        hint: `${MOD_GLYPH}+`,
        keywords: "zoom scale font size bigger larger accessibility",
        run: () => updateUiScale(stepUiScale(uiScale, 1)),
      },
      {
        id: "act-zoom-out",
        group: "Actions",
        label: `Zoom out interface (${formatUiScale(stepUiScale(uiScale, -1))})`,
        Icon: MonitorIcon,
        hint: `${MOD_GLYPH}-`,
        keywords: "zoom scale font size smaller accessibility",
        run: () => updateUiScale(stepUiScale(uiScale, -1)),
      },
      {
        id: "act-zoom-reset",
        group: "Actions",
        label: "Reset interface zoom (100%)",
        Icon: MonitorIcon,
        hint: uiScale === DEFAULT_UI_SCALE ? "Active" : `${MOD_GLYPH}0`,
        keywords: "zoom scale font size reset default 100%",
        run: () => updateUiScale(DEFAULT_UI_SCALE),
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
    exam.code,
    bundledPackIdSet,
    sidebarCollapsed,
    aiConfig,
    updateAiConfig,
    theme,
    resolvedTheme,
    updateTheme,
    uiScale,
    updateUiScale,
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
  const activeDetectedModels = activeAiEntry ? detectedModelsByProvider[activeAiEntry.id] : undefined;
  const activeAiModelLabel = activeAiEntry && activeAiModelId
    ? formatModelLabel(activeAiModelId, activeAiEntry, activeDetectedModels)
    : null;

  const aiConfigRef = useRef(aiConfig);
  aiConfigRef.current = aiConfig;

  useEffect(() => {
    if (!activeAiEntry || activeAiEntry.kind !== "cli_bridge") return;
    let cancelled = false;
    void buildProvider(activeAiEntry.id, aiConfigRef.current)
      .detect()
      .then((status) => {
        if (cancelled || !status.detectedModels || status.detectedModels.length === 0) return;
        const update = { [activeAiEntry.id]: status.detectedModels } as Partial<
          Record<ProviderId, DetectedModelEntry[]>
        >;
        setDetectedModelsByProvider((prev) => ({ ...prev, ...update }));
        saveDetectedModelsCache(update);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeAiEntry?.id, activeAiEntry?.kind]);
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
    tab === "acronyms" ||
    tab === "library" ||
    tab === "author";
  const practiceScopeKey = `${pack.id}:${exam.code}`;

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
      title={!effectiveSidebarCollapsed ? `${SETTINGS_ENTRY.label}: ${aiStatusLabel} (${MOD_GLYPH},)` : undefined}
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
    <TutorProvider
      aiConfig={aiConfig}
      detectedModelsByProvider={detectedModelsByProvider}
      examActive={examActive}
      onOpenSettings={() => requestTab("settings")}
      onUpdateAiConfig={updateAiConfig}
    >
    <div className={`app ${sidebarCollapsed ? "is-collapsed" : ""}`} data-window={effectiveWindowPlatform}>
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

      <aside id="app-sidebar" className="sidebar" data-tauri-drag-region aria-label="Sidebar">
        <div className="pack-switcher">
          <Select
            aria-label="Course pack and exam"
            triggerClassName="pack-switch-row"
            placement={effectiveSidebarCollapsed ? "right" : "bottom"}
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
                  <span className="pack-switch-title">{shortPackTitle(pack.title)}</span>
                  <span className="pack-switch-sub">{shortExamSubLabel(pack, exam)}</span>
                </span>
                <ChevronUpDownIcon size={12} className="pack-switch-chevron" />
              </>
            )}
          />
        </div>

        <nav className="nav" aria-label="Primary navigation">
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
                const count =
                  id === "review" && dueCount > 0
                    ? dueCount
                    : id === "acronyms" && dueAcronymCount > 0
                      ? dueAcronymCount
                      : undefined;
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
                return (
                  <Tooltip
                    key={id}
                    disabled={!effectiveSidebarCollapsed}
                    content={count !== undefined ? `${label} (${count} due)` : label}
                    kbd={key ? `${MOD_GLYPH}${key}` : undefined}
                    placement="bottom"
                  >
                    {navButton}
                  </Tooltip>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="sidebar-foot">
          <Tooltip
            disabled={!effectiveSidebarCollapsed}
            content={`${SETTINGS_ENTRY.label}: ${aiStatusLabel}`}
            kbd={`${MOD_GLYPH},`}
            placement="bottom"
          >
            {settingsBtn}
          </Tooltip>
        </div>
      </aside>

      <div className="main">
        <header className="toolbar" data-tauri-drag-region="deep">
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
                onClick={() => requestHistoryNav("back")}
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
                onClick={() => requestHistoryNav("forward")}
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
            {import.meta.env.DEV && devSettings.showDevBanner && activeDevPreset && (
              <button
                type="button"
                className="dev-toolbar-pill"
                title="Open Developer settings"
                onClick={() => requestTab("settings")}
              >
                <img
                  src={activeDevPreset.src}
                  alt=""
                  width={14}
                  height={14}
                  className="dev-toolbar-icon"
                  aria-hidden="true"
                />
                <span>{devSettings.windowTitleTag || "DEV"}</span>
              </button>
            )}
          </div>

          {!examActive && dataMatchesScope && (
            <StudyStatus progress={progress} onOpen={() => requestTab("today")} />
          )}
          <button
            type="button"
            className="search-trigger"
            aria-label="Search or jump"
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

          <ToolbarTutorToggle modGlyph={MOD_GLYPH} hidden={examActive} />
          {effectiveWindowPlatform === "windows" && (
            <Suspense fallback={null}>
              <WindowsControls previewOnly={!isTauriRuntime()} />
            </Suspense>
          )}
        </header>

        <div className="workspace-split">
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
            {storageError && !tabNeedsStorage && (
              <div className="pack-issues" role="alert">
                <span className="pack-issues-head">
                  <AlertCircleIcon size={15} />
                  <strong>Could not open local study database</strong>
                </span>
                <p style={{ marginTop: 4 }}>{parseUserError(storageError).hint ?? parseUserError(storageError).title}</p>
                <div className="form-actions" style={{ marginTop: 8 }}>
                  <Button variant="secondary" size="sm" onClick={() => setStorageRetrySeq((n) => n + 1)}>
                    Retry database
                  </Button>
                </div>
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

            {(storage?.fallbackReason || (import.meta.env.DEV && devSettings.simulateStorageFallback)) && (
              <div className="k-errors" role="alert">
                <strong>Local SQLite database unavailable.</strong>
                <p style={{ margin: "4px 0 0" }}>
                  Kenning fell back to temporary browser storage (
                  {storage?.fallbackReason
                    ? parseUserError(storage.fallbackReason).title
                    : "Simulated SQLite fallback (Developer override)"}
                  ). Export a backup in AI &amp; privacy before closing so your progress is safe.
                </p>
              </div>
            )}

            <div key={tab} className="screen-stage">
              <ScreenErrorBoundary
                resetKey={`${tab}:${pack.id}:${exam.code}`}
                onReturnHome={() => setTab("today")}
              >
              {!storage && tabNeedsStorage && (
                <section className="sheet" role={storageError ? "alert" : "status"}>
                  {storageError ? (
                    <>
                      <h2 className="sheet-title">Could not open local study database</h2>
                      <p className="k-muted-text">
                        {parseUserError(storageError).hint ?? parseUserError(storageError).title}
                      </p>
                      <div className="form-actions" style={{ marginTop: 12 }}>
                        <Button variant="primary" size="sm" onClick={() => setStorageRetrySeq((n) => n + 1)}>
                          Retry
                        </Button>
                      </div>
                    </>
                  ) : (
                    <p className="k-muted-text">Opening local study library…</p>
                  )}
                </section>
              )}

              {tab === "today" && storage && (
                <TodayView
                  progress={progress}
                  key={`today-${pack.id}-${exam.code}`}
                  pack={pack}
                  exam={exam}
                  masteries={activeExamMasteries}
                  learnerProfile={learnerProfile}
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
                <PracticeView
                  history={dataMatchesScope ? examResponses : []}
                  onDone={() => {
                    setPracticeSessionsByScope(prev => ({ ...prev, [practiceScopeKey]: null }));
                    requestTab("today");
                  }}
                  key={`practice-${practiceScopeKey}`}
                  pack={pack}
                  examCode={exam.code}
                  masteries={activeExamMasteries}
                  conceptMasteries={dataMatchesScope ? conceptMasteries : []}
                  learnerProfile={learnerProfile}
                  latestGrades={dataMatchesScope ? results : {}}
                  reviewSchedule={dataMatchesScope ? itemReviewSchedule : []}
                  aiConfig={aiConfig}
                  detectedModelsByProvider={detectedModelsByProvider}
                  repo={storage?.repo ?? null}
                  singleKeyShortcuts={singleKeyShortcuts}
                  launchIntent={practiceLaunchIntent}
                  onConsumeLaunchIntent={() => setPracticeLaunchIntent(null)}
                  initialSession={practiceSessionsByScope[practiceScopeKey] ?? null}
                  onSessionChange={(nextSession) =>
                    setPracticeSessionsByScope((prev) => ({ ...prev, [practiceScopeKey]: nextSession }))
                  }
                  onGraded={async () => {
                    if (storage) await refreshPackData(storage.repo, pack, exam.code);
                  }}
                  onOpenSettings={() => requestTab("settings")}
                  onOpenLearnObjective={openLearnObjective}
                  onOpenExplainObjective={openExplainObjective}
                  onOpenAcronym={openAcronym}
                />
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
                    covered={paletteOpen || !!pendingNav}
                    key={`learn-${pack.id}-${exam.code}`}
                    pack={pack}
                    examCode={exam.code}
                    masteries={activeExamMasteries}
                    learnerProfile={learnerProfile}
                    initialObjectiveId={learnObjectiveId}
                    onConsumeInitialObjective={consumeLearnObjective}
                    aiConfig={aiConfig}
                    detectedModelsByProvider={detectedModelsByProvider}
                    repo={storage.repo}
                    singleKeyShortcuts={singleKeyShortcuts}
                    onGraded={() => refreshPackData(storage.repo, pack, exam.code)}
                    onOpenSettings={() => requestTab("settings")}
                    onOpenAcronym={openAcronym}
                  />
                )}

                {tab === "drill" && storage && (
                  <DrillView
                    key={`drill-${pack.id}-${exam.code}`}
                    pack={pack}
                    examCode={exam.code}
                    masteries={activeExamMasteries}
                    latestGrades={results}
                    learnerProfile={learnerProfile}
                    historyReady={dataMatchesScope}
                    aiConfig={aiConfig}
                    detectedModelsByProvider={detectedModelsByProvider}
                    repo={storage.repo}
                    singleKeyShortcuts={singleKeyShortcuts}
                    onGraded={() => refreshPackData(storage.repo, pack, exam.code)}
                    onOpenSettings={() => requestTab("settings")}
                    onOpenAcronym={openAcronym}
                  />
                )}

                {tab === "review" && storage && (
                  <ReviewView
                    progress={dataMatchesScope ? progress : undefined}
                    history={dataMatchesScope ? examResponses : []}
                    onDone={() => requestTab("today")}
                    key={`review-${pack.id}-${exam.code}`}
                    pack={pack}
                    examCode={exam.code}
                    repo={storage.repo}
                    schedule={itemReviewSchedule}
                    learnerProfile={learnerProfile}
                    aiConfig={aiConfig}
                    singleKeyShortcuts={singleKeyShortcuts}
                    onOpenSettings={() => requestTab("settings")}
                    onReviewed={() => refreshPackData(storage.repo, pack, exam.code)}
                    onStartPractice={() => requestTab("practice")}
                    onOpenAcronym={openAcronym}
                  />
                )}

                {tab === "exam" && storage && (
                  <ExamMode
                    key={`${pack.id}-${exam.code}`}
                    pack={pack}
                    examCode={exam.code}
                    repo={storage.repo}
                    sessions={sessions}
                    aiConfig={aiConfig}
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
                    masteries={activeExamMasteries}
                    learnerProfile={learnerProfile}
                    initialObjectiveId={explainObjectiveId}
                    onConsumeInitialObjective={consumeExplainObjective}
                    onMasteryChanged={storage ? () => refreshPackData(storage.repo, pack, exam.code) : undefined}
                    onOpenSettings={() => requestTab("settings")}
                  />
                )}

                {tab === "acronyms" && storage && (
                  <AcronymsView
                    key={`acronyms-${pack.id}-${exam.code}`}
                    pack={pack}
                    examCode={exam.code}
                    reviewCards={dataMatchesScope ? reviewSchedule : []}
                    repo={storage.repo}
                    aiConfig={aiConfig}
                    singleKeyShortcuts={singleKeyShortcuts}
                    initialTerm={acronymTerm}
                    onConsumeInitialTerm={consumeAcronymTerm}
                    onCardsChanged={() => refreshPackData(storage.repo, pack, exam.code)}
                    onOpenSettings={() => requestTab("settings")}
                  />
                )}

                {tab === "mastery" && (
                  <MasteryView
                    key={`mastery-${pack.id}-${exam.code}`}
                    pack={pack}
                    examCode={exam.code}
                    masteriesByExam={masteriesByExam}
                    learnerProfile={learnerProfile}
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
                    onOpenItem={openPracticeItem}
                    onOpenSettings={() => requestTab("settings")}
                  />
                )}

                {tab === "author" && storage && (
                  <ItemEditorView
                    key={`${pack.id}-${exam.code}`}
                    pack={pack}
                    examCode={exam.code}
                    repo={storage.repo}
                    onPackUpdated={async (updated) => {
                      setPacks((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
                    }}
                  />
                )}

                {tab === "settings" && (
                  <SettingsView
                    config={aiConfig}
                    onChange={updateAiConfig}
                    singleKeyShortcuts={singleKeyShortcuts}
                    onSingleKeyShortcutsChange={updateSingleKeyShortcuts}
                    theme={theme}
                    resolvedTheme={resolvedTheme}
                    onThemeChange={updateTheme}
                    uiScale={uiScale}
                    onUiScaleChange={updateUiScale}
                    repo={storage?.repo ?? null}
                    onStudyDataChanged={async () => {
                      if (!storage) return;
                      const summaries = await storage.repo.listPacks();
                      const loaded: Pack[] = [];
                      for (const s of summaries) {
                        try {
                          const p = await storage.repo.getPack(s.id);
                          if (p) loaded.push(p);
                        } catch (packErr) {
                          console.warn(`Could not load pack "${s.id}" after data change:`, packErr);
                        }
                      }
                      if (loaded.length > 0) {
                        const bundledIds = new Set(initialPacks.map((p) => p.id));
                        const ordered = [
                          ...initialPacks.map((b) => loaded.find((l) => l.id === b.id) ?? b),
                          ...loaded.filter((l) => !bundledIds.has(l.id)),
                        ];
                        setPacks(ordered);
                      }
                      setPracticeSessionsByScope({});
                      await refreshPackData(storage.repo, pack, exam.code);
                    }}
                    onDetectedModels={(updates) =>
                      setDetectedModelsByProvider((prev) => ({ ...prev, ...updates }))
                    }
                    devMode={import.meta.env.DEV}
                    devSettings={devSettings}
                    devPersistScope={devPersistScope}
                    onUpdateDevSettings={updateDevSettings}
                    onResetAllDevSettings={resetAllDevSettings}
                    devIconSyncStatus={devIconSyncStatus}
                    activePack={pack}
                    devDiagnostics={{
                      storageBackend: storage?.backend ?? "uninitialized",
                      activePackTitle: pack.title,
                      activeExamCode: exam.code,
                      solvedCount,
                      questionCount: examItems.length,
                      dueCount,
                      detectedPlatform: windowPlatform,
                      effectivePlatform: effectiveWindowPlatform,
                    }}
                  />
                )}
              </Suspense>
              </ScreenErrorBoundary>
            </div>
          </div>
        </main>
        <TutorPanel />
        </div>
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
    </TutorProvider>
  );
}
