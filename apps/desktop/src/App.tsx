import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import type { ItemReportInput, Repository } from "@kenning/storage";
import {
  AlertCircleIcon,
  BookOpenIcon,
  Button,
  CalendarIcon,
  CardsIcon,
  CelebrationBurst,
  ChartLineIcon,
  CheckIcon,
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
  SidebarIcon,
  StatusBadge,
  StreakPill,
  TargetIcon,
  TimerIcon,
  WifiOffIcon,
  type RetryActions,
} from "@kenning/ui";
import rawAplus from "../../../packs/aplus/pack.json";
import rawNetPlus from "../../../packs/netplus-009/pack.json";
import rawSecPlus from "../../../packs/secplus-701/pack.json";
import { loadAIConfig, saveAIConfig } from "./aiRuntime.ts";
import { DrillView } from "./DrillView.tsx";
import { ExamMode } from "./ExamMode.tsx";
import { ExplainView } from "./ExplainView.tsx";
import { ItemEditorView } from "./ItemEditorView.tsx";
import { LearnView } from "./LearnView.tsx";
import { LibraryView } from "./LibraryView.tsx";
import { MasteryView } from "./MasteryView.tsx";
import { ReviewView } from "./ReviewView.tsx";
import { SettingsView } from "./SettingsView.tsx";
import { openRepository, type StorageHandle } from "./storage.ts";
import { TutorDrawer } from "./TutorDrawer.tsx";
import { useRephrase } from "./useRephrase.ts";

const BUNDLED_PACKS: Pack[] = [rawSecPlus, rawAplus, rawNetPlus]
  .map((r) => Pack.safeParse(r))
  .filter((r): r is { success: true; data: Pack } => r.success)
  .map((r) => r.data);

export type AppTab =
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

interface NavEntry {
  id: AppTab;
  label: string;
  Icon: React.FC<{ size?: number }>;
  key: string;
}

const NAV_ITEMS: NavEntry[] = [
  { id: "learn", label: "Learn", Icon: BookOpenIcon, key: "1" },
  { id: "practice", label: "Practice", Icon: ClipboardCheckIcon, key: "2" },
  { id: "drill", label: "Drill", Icon: TargetIcon, key: "3" },
  { id: "review", label: "Review", Icon: CardsIcon, key: "4" },
  { id: "exam", label: "Exam", Icon: TimerIcon, key: "5" },
  { id: "explain", label: "Explain", Icon: MessageIcon, key: "6" },
  { id: "mastery", label: "Mastery", Icon: ChartLineIcon, key: "7" },
  { id: "library", label: "Packs", Icon: LibraryIcon, key: "8" },
  { id: "author", label: "Author", Icon: PencilIcon, key: "9" },
  { id: "settings", label: "AI & privacy", Icon: GearIcon, key: "0" },
];

const TAB_IDS = new Set<string>(NAV_ITEMS.map((n) => n.id));

function tabFromHash(): AppTab | null {
  const id = window.location.hash.replace(/^#\/?/, "");
  return TAB_IDS.has(id) ? (id as AppTab) : null;
}

export function App() {
  if (BUNDLED_PACKS.length === 0) {
    return (
      <main className="app-error">
        <h1>No valid packs bundled</h1>
      </main>
    );
  }
  return <Shell initialPacks={BUNDLED_PACKS} />;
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
  const [storage, setStorage] = useState<StorageHandle | null>(null);
  const [packs, setPacks] = useState<Pack[]>(initialPacks);
  const [activePackId, setActivePackId] = useState<string>(initialPacks[0]!.id);
  const pack = packs.find((p) => p.id === activePackId) ?? packs[0]!;

  const [activeExamCode, setActiveExamCode] = useState<string>(pack.exams[0]!.code);
  const exam = pack.exams.find((e) => e.code === activeExamCode) ?? pack.exams[0]!;

  const issues = useMemo(() => checkPack(pack), [pack]);

  const [tab, setTabState] = useState<AppTab>(() => tabFromHash() ?? "practice");
  const setTab = useCallback((next: AppTab) => {
    setTabState(next);
    if (tabFromHash() !== next) window.history.pushState(null, "", `#/${next}`);
  }, []);

  // Keep the screen addressable: back/forward and pasted #/screen links work.
  useEffect(() => {
    const onHash = () => {
      const t = tabFromHash();
      if (t) setTabState(t);
    };
    window.addEventListener("hashchange", onHash);
    window.addEventListener("popstate", onHash);
    return () => {
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("popstate", onHash);
    };
  }, []);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);

  const [source, setSource] = useState<SourceFilter>("all");
  const [objectiveFilter, setObjectiveFilter] = useState<string>("all");
  const [results, setResults] = useState<Record<string, Grade>>({});
  const [masteriesByExam, setMasteriesByExam] = useState<Record<string, ObjectiveMastery[]>>({});
  const [sessions, setSessions] = useState<ExamSession[]>([]);
  const [reviewSchedule, setReviewSchedule] = useState<ReviewCard[]>([]);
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
    setActiveExamCode(pack.exams[0]!.code);
    setSource("all");
    setObjectiveFilter("all");
    setAdaptiveReason(null);
    setPracticeStreak(0);
    setPracticeBurstKey(0);
    setRetestQueue([]);
    setVisitedSiblings([]);
    resetRephrase();
  }, [pack.id, resetRephrase]);

  // Reset objective filter when exam changes.
  useEffect(() => {
    setObjectiveFilter("all");
    setAdaptiveReason(null);
    setPracticeStreak(0);
    setPracticeBurstKey(0);
    setRetestQueue([]);
    setVisitedSiblings([]);
    resetRephrase();
  }, [exam.code, resetRephrase]);

  // Global keyboard shortcuts (Cmd+K palette, Cmd+\ sidebar, Cmd+1..0 tabs)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((open) => !open);
      } else if (e.key === "\\") {
        e.preventDefault();
        setSidebarCollapsed((c) => !c);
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
      repo.getLatestGradesByItem(targetPack.id),
      repo.listExamSessions(targetPack.id, targetExamCode),
      repo.listReviewSchedule(targetPack.id),
      ...targetPack.exams.map((ex) => repo.getMastery(targetPack.id, ex.code).then((m) => [ex.code, m] as const)),
    ]);
    setResults(latestGrades);
    setSessions(latestSessions);
    setReviewSchedule(schedule);
    setMasteriesByExam(Object.fromEntries(examMasteries));
  }, []);

  // Initialize repository and seed bundled packs + load any user-installed packs.
  useEffect(() => {
    let cancelled = false;
    void openRepository().then(async (handle) => {
      for (const bundled of initialPacks) {
        await handle.repo.upsertPack(bundled);
      }
      if (import.meta.env.DEV && handle.backend === "localStorage" && new URLSearchParams(window.location.search).has("demo")) {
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
      const without = prev.filter((p) => p.id !== installed.id);
      return [...without, installed];
    });
    setActivePackId(installed.id);
    setActiveExamCode(installed.exams[0]!.code);
    setTab("practice");
  };

  const paletteCommands = useMemo<PaletteCommand[]>(() => {
    const list: PaletteCommand[] = [
      ...NAV_ITEMS.map((n) => ({
        id: `tab-${n.id}`,
        group: "Screens" as const,
        label: n.label,
        Icon: n.Icon,
        hint: `⌘${n.key}`,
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
        hint: "⌘\\",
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
      ...exam.objectives.slice(0, 20).map((o) => ({
        id: `obj-${o.id}`,
        group: "Objectives" as const,
        label: `${o.id} ${o.title}`,
        Icon: TargetIcon,
        hint: "Practice",
        run: () => {
          setObjectiveFilter(o.id);
          setSource("all");
          setTab("practice");
        },
      })),
    ];
    return list;
  }, [packs, pack.id, sidebarCollapsed, aiConfig, updateAiConfig, exam.objectives]);

  const packEmblem = emblemForPack(pack.id, pack.title);
  const aiStatusLabel = aiConfig.noAiMode
    ? "No-AI mode"
    : aiConfig.activeProviderId
      ? `AI: ${aiConfig.activeProviderId}`
      : "Offline (no AI)";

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
          <div className="pack-switch-row">
            <Emblem kind={packEmblem} size="sm" />
            <select
              className="pack-select"
              aria-label="Course pack"
              value={pack.id}
              onChange={(e) => setActivePackId(e.target.value)}
            >
              {packs.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
          </div>

          {pack.exams.length > 1 && (
            <select
              className="exam-select"
              aria-label="Exam"
              value={exam.code}
              onChange={(e) => setActiveExamCode(e.target.value)}
            >
              {pack.exams.map((ex) => (
                <option key={ex.code} value={ex.code}>
                  {ex.code} — {ex.title.replace(/^CompTIA\s+/i, "")}
                </option>
              ))}
            </select>
          )}
        </div>

        <nav className="nav" aria-label="Primary navigation">
          {NAV_ITEMS.map(({ id, label, Icon, key }) => {
            const active = tab === id;
            const count = id === "review" && dueCount > 0 ? dueCount : undefined;
            return (
              <button
                key={id}
                type="button"
                className={`nav-item ${active ? "is-active" : ""}`}
                aria-current={active ? "page" : undefined}
                title={sidebarCollapsed ? `${label} (Cmd+${key})` : undefined}
                onClick={() => setTab(id)}
              >
                <Icon size={16} />
                <span className="nav-label">{label}</span>
                {count !== undefined && <span className="nav-count tabular">{count}</span>}
                {/* tells-ok: fake-shortcut Cmd+1..0 switches tabs via global keydown listener */}
                <kbd className="nav-kbd">⌘{key}</kbd>
              </button>
            );
          })}
        </nav>

        <div className="sidebar-foot">
          <button
            type="button"
            className="foot-row"
            onClick={() => setTab("exam")}
            title={`${exam.blueprint.maxQuestions} questions, ${exam.blueprint.minutes} min, passing ${exam.blueprint.passingScore}/${exam.blueprint.scale.max}`}
          >
            <CalendarIcon size={15} />
            <span className="foot-text tabular">
              {exam.code}, pass {exam.blueprint.passingScore}
            </span>
          </button>

          <button
            type="button"
            className={`foot-row ${aiConfig.noAiMode || !aiConfig.activeProviderId ? "is-quiet" : "is-live"}`}
            onClick={() => setTab("settings")}
            title="AI & privacy settings"
          >
            {aiConfig.noAiMode || !aiConfig.activeProviderId ? <WifiOffIcon size={15} /> : <CpuIcon size={15} />}
            <span className="foot-text">{aiStatusLabel}</span>
          </button>

          <p className="license">{pack.license} (Not affiliated with CompTIA)</p>
        </div>
      </aside>

      <div className="main">
        <header className="toolbar">
          <button
            type="button"
            className="k-icon-btn"
            aria-label="Toggle sidebar"
            /* tells-ok: fake-shortcut Cmd+\ toggles sidebar via global keydown listener */
            title="Toggle sidebar (⌘\)"
            onClick={() => setSidebarCollapsed((c) => !c)}
          >
            <SidebarIcon size={16} />
          </button>

          <div className="toolbar-context">
            <span className="toolbar-course">
              <Emblem kind={packEmblem} size="sm" />
              <span className="toolbar-course-name">{pack.title}</span>
              <span className="toolbar-course-code tabular">{exam.code}</span>
            </span>
            <span className="toolbar-meta tabular">
              {exam.blueprint.maxQuestions} Qs, {exam.blueprint.minutes} min
            </span>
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
            <Kbd small>⌘K</Kbd>
          </button>
        </header>

        <main className="main-scroll" id="main" tabIndex={-1}>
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
                        />
                        <TutorDrawer
                          key={`tutor-${renderedItem.id}`}
                          item={renderedItem}
                          aiConfig={aiConfig}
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
                              <select
                                aria-label="Issue reason"
                                value={reportReason}
                                onChange={(e) => setReportReason(e.target.value as ItemReportInput["reason"])}
                              >
                                <option value="wrong_answer">Wrong answer key</option>
                                <option value="ambiguous">Ambiguous wording</option>
                                <option value="outdated">Outdated content</option>
                                <option value="typo">Typo</option>
                                <option value="other">Other</option>
                              </select>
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
                      <label className="field-label">
                        <span>Source</span>
                        <select value={source} onChange={(e) => setSource(e.target.value as SourceFilter)}>
                          <option value="all">All sources</option>
                          {origins.map((o) => (
                            <option key={o} value={o}>
                              {provenanceLabel({ origin: o, method: "human" }).badge}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="field-label">
                        <span>Objective</span>
                        <select value={objectiveFilter} onChange={(e) => setObjectiveFilter(e.target.value)}>
                          <option value="all">All objectives ({examItems.length})</option>
                          {exam.objectives.map((o) => (
                            <option key={o.id} value={o.id}>
                              {o.id} {o.title}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>

                    <ul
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

            {tab === "learn" && storage && (
              <LearnView
                key={`learn-${pack.id}-${exam.code}`}
                pack={pack}
                examCode={exam.code}
                masteries={masteriesByExam[exam.code] ?? []}
                aiConfig={aiConfig}
                repo={storage.repo}
                onGraded={() => refreshPackData(storage.repo, pack, exam.code)}
              />
            )}

            {tab === "drill" && storage && (
              <DrillView
                key={`drill-${pack.id}-${exam.code}`}
                pack={pack}
                examCode={exam.code}
                aiConfig={aiConfig}
                repo={storage.repo}
                onGraded={() => refreshPackData(storage.repo, pack, exam.code)}
              />
            )}

            {tab === "review" && storage && (
              <ReviewView
                pack={pack}
                examCode={exam.code}
                repo={storage.repo}
                schedule={reviewSchedule}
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
                onOpenSettings={() => setTab("settings")}
              />
            )}

            {tab === "mastery" && (
              <MasteryView
                pack={pack}
                examCode={exam.code}
                masteriesByExam={masteriesByExam}
                sessions={sessions}
                onSelectExam={(code) => setActiveExamCode(code)}
                onPracticeObjective={(objId) => {
                  setObjectiveFilter(objId);
                  setSource("all");
                  setTab("practice");
                }}
              />
            )}

            {tab === "library" && storage && (
              <LibraryView
                packs={packs}
                activePackId={pack.id}
                activeExamCode={exam.code}
                aiConfig={aiConfig}
                repo={storage.repo}
                onSelectPack={(id) => {
                  setActivePackId(id);
                  setTab("practice");
                }}
                onPackInstalled={handlePackInstalled}
                onPackUpdated={(updated) => {
                  setPacks((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
                }}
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
            </div>
          </div>
        </main>
      </div>

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} commands={paletteCommands} />
    </div>
  );
}
