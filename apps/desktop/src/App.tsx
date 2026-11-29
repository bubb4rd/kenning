import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  checkPack,
  createItemVariant,
  IS_PBQ,
  isNoAiPack,
  isReviewDue,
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
import { ItemView } from "@kenning/ui";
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

const BUNDLED_PACKS: Pack[] = [rawSecPlus, rawAplus, rawNetPlus]
  .map((r) => Pack.safeParse(r))
  .filter((r): r is { success: true; data: Pack } => r.success)
  .map((r) => r.data);

type AppTab = "learn" | "practice" | "drill" | "review" | "exam" | "explain" | "mastery" | "library" | "author" | "settings";
type SourceFilter = "all" | Origin;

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

function Shell({ initialPacks }: { initialPacks: Pack[] }) {
  const [storage, setStorage] = useState<StorageHandle | null>(null);
  const [packs, setPacks] = useState<Pack[]>(initialPacks);
  const [activePackId, setActivePackId] = useState<string>(initialPacks[0]!.id);
  const pack = packs.find((p) => p.id === activePackId) ?? packs[0]!;

  const [activeExamCode, setActiveExamCode] = useState<string>(pack.exams[0]!.code);
  const exam = pack.exams.find((e) => e.code === activeExamCode) ?? pack.exams[0]!;

  const issues = useMemo(() => checkPack(pack), [pack]);

  const [tab, setTab] = useState<AppTab>("practice");
  const [source, setSource] = useState<SourceFilter>("all");
  const [objectiveFilter, setObjectiveFilter] = useState<string>("all");
  const [results, setResults] = useState<Record<string, Grade>>({});
  const [masteriesByExam, setMasteriesByExam] = useState<Record<string, ObjectiveMastery[]>>({});
  const [sessions, setSessions] = useState<ExamSession[]>([]);
  const [reviewSchedule, setReviewSchedule] = useState<ReviewCard[]>([]);
  const [aiConfig, setAiConfig] = useState<AIConfig>(() => loadAIConfig());

  const updateAiConfig = (next: AIConfig) => {
    setAiConfig(next);
    saveAIConfig(next);
  };

  // Adaptive practice & variant tracking
  const [recentPractice, setRecentPractice] = useState<Array<{ id: string; type: ItemType }>>([]);
  const [adaptiveReason, setAdaptiveReason] = useState<string | null>(null);
  const [variantSeed, setVariantSeed] = useState<number | null>(null);

  // Report issue UI state
  const [reportOpen, setReportOpen] = useState(false);
  const [reportReason, setReportReason] = useState<ItemReportInput["reason"]>("ambiguous");
  const [reportNote, setReportNote] = useState("");
  const [reportStatus, setReportStatus] = useState<string | null>(null);

  const itemOpenedAt = useRef<number>(Date.now());

  // Reset exam/filter when pack changes.
  useEffect(() => {
    setActiveExamCode(pack.exams[0]!.code);
    setSource("all");
    setObjectiveFilter("all");
    setAdaptiveReason(null);
  }, [pack.id]);

  // Reset objective filter when exam changes.
  useEffect(() => {
    setObjectiveFilter("all");
    setAdaptiveReason(null);
  }, [exam.code]);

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
      const summaries = await handle.repo.listPacks();
      const loaded: Pack[] = [];
      for (const s of summaries) {
        const p = await handle.repo.getPack(s.id);
        if (p) loaded.push(p);
      }
      if (cancelled) return;
      // Keep bundled packs first in predictable order, then user-uploaded packs.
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
  const renderedItem: Item | undefined = useMemo(
    () => (selected && variantSeed !== null ? createItemVariant(selected, variantSeed) : selected),
    [selected, variantSeed],
  );
  const origins = [...new Set(examItems.map((i) => i.provenance.origin))];

  const dueCount = useMemo(() => {
    const examItemIds = new Set(examItems.map((i) => i.id));
    return reviewSchedule.filter((c) => examItemIds.has(c.itemId) && isReviewDue(c)).length;
  }, [reviewSchedule, examItems]);

  useEffect(() => {
    itemOpenedAt.current = Date.now();
    setVariantSeed(null);
    setReportOpen(false);
    setReportNote("");
    setReportStatus(null);
  }, [selected?.id]);

  const handlePracticeGraded = async (g: Grade, response: AnyResponse) => {
    if (!selected) return;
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
    const masteries = masteriesByExam[exam.code] ?? [];
    const pick = selectNextAdaptiveItem(exam, items, masteries, recentPractice);
    if (!pick) return;
    setSelectedId(pick.item.id);
    setAdaptiveReason(pick.reason);
  };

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

  return (
    <div className="app">
      <nav className="sidebar" aria-label="Navigation">
        <div className="sidebar-brand">
          <h1>Kenning</h1>
          <div className="brand-pills">
            {isNoAiPack(pack) && (
              <span className="storage-pill pill-noai" title="Active pack contains zero AI-generated items">
                No-AI Pack
              </span>
            )}
            {aiConfig.noAiMode && (
              <span className="storage-pill pill-noai" title="Global No-AI mode active">
                No-AI
              </span>
            )}
            {storage && (
              <span className="storage-pill" title={`Persisted with ${storage.backend}`}>
                {storage.backend === "sqlite" ? "SQLite" : "Local"}
              </span>
            )}
          </div>
        </div>

        <label className="filter">
          Course pack
          <select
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
        </label>

        {pack.exams.length > 1 && (
          <label className="filter">
            Exam
            <select
              aria-label="Exam"
              value={exam.code}
              onChange={(e) => setActiveExamCode(e.target.value)}
            >
              {pack.exams.map((ex) => (
                <option key={ex.code} value={ex.code}>
                  {ex.code} · {ex.title.replace(/^CompTIA\s+/i, "")}
                </option>
              ))}
            </select>
          </label>
        )}

        <p className="exam-meta">
          {exam.blueprint.maxQuestions} Qs · {exam.blueprint.minutes} min · pass {exam.blueprint.passingScore}/
          {exam.blueprint.scale.max}
        </p>

        <div className="mode-tabs" role="tablist" aria-label="Study mode">
          {(
            [
              ["learn", "Learn"],
              ["practice", "Practice"],
              ["drill", "Drill"],
              ["review", dueCount > 0 ? `Review (${dueCount})` : "Review"],
              ["exam", "Exam"],
              ["explain", "Explain"],
              ["mastery", "Mastery"],
              ["library", "Packs"],
              ["author", "Author"],
              ["settings", "AI"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              className={tab === key ? "mode-tab active" : "mode-tab"}
              onClick={() => setTab(key)}
            >
              {label}
            </button>
          ))}
        </div>

        {tab === "practice" && (
          <>
            <label className="filter">
              Source
              <select value={source} onChange={(e) => setSource(e.target.value as SourceFilter)}>
                <option value="all">All sources</option>
                {origins.map((o) => (
                  <option key={o} value={o}>
                    {provenanceLabel({ origin: o, method: "human" }).badge}
                  </option>
                ))}
              </select>
            </label>

            <label className="filter">
              Objective
              <select value={objectiveFilter} onChange={(e) => setObjectiveFilter(e.target.value)}>
                <option value="all">All objectives ({examItems.length})</option>
                {exam.objectives.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.id} · {o.title}
                  </option>
                ))}
              </select>
            </label>

            <ul className="item-list">
              {items.map((i) => {
                const g = results[i.id];
                return (
                  <li key={i.id}>
                    <button
                      type="button"
                      aria-current={i.id === selected?.id ? "true" : undefined}
                      onClick={() => {
                        setSelectedId(i.id);
                        setAdaptiveReason(null);
                      }}
                    >
                      <span className="item-type">{TYPE_LABEL[i.type]}</span>
                      <span className="item-obj">{i.objectives.join(", ")}</span>
                      {g && (
                        <span
                          className={g.correct ? "mark pass" : "mark fail"}
                          aria-label={g.correct ? "correct" : "incorrect"}
                        >
                          {g.correct ? "✓" : `${Math.round(g.score * 100)}%`}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </>
        )}

        {tab !== "practice" && <div className="sidebar-spacer" />}

        <p className="license">Pack: {pack.license}. Not affiliated with CompTIA.</p>
      </nav>

      <main className="content">
        {issues.length > 0 && (
          <div className="pack-issues" role="status">
            <strong>{issues.length} pack check issue(s):</strong>
            <ul>
              {issues.map((x, i) => (
                <li key={i}>
                  {x.itemId}: {x.message}
                </li>
              ))}
            </ul>
          </div>
        )}

        {tab === "practice" &&
          (selected && renderedItem ? (
            <>
              <div className="adaptive-bar">
                <button type="button" onClick={pickAdaptiveNext}>
                  ✦ Adaptive next
                </button>
                <button
                  type="button"
                  onClick={() => setVariantSeed((s) => (s === null ? Date.now() : s + 17))}
                  title="Shuffle choices/steps or re-roll firewall IPs (No-AI variant)"
                >
                  ↻ New variant
                </button>
                {variantSeed !== null && <span className="storage-pill">Variant</span>}
                {adaptiveReason ? (
                  <span className="k-muted-text">Recommended: {adaptiveReason}</span>
                ) : (
                  <span className="k-muted-text">Picks by weakness × exam weight × format variety</span>
                )}
              </div>

              <ItemView
                key={`${renderedItem.id}-${variantSeed ?? "base"}`}
                item={renderedItem}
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
                  <button type="button" className="report-trigger" onClick={() => setReportOpen(true)}>
                    Report an issue with this item
                  </button>
                ) : (
                  <div className="report-form">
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
                    <button type="button" disabled={!reportNote.trim()} onClick={() => void handleReportSubmit()}>
                      Save report
                    </button>
                    <button type="button" onClick={() => setReportOpen(false)}>
                      Cancel
                    </button>
                  </div>
                )}
                {reportStatus && <span className="k-muted-text">{reportStatus}</span>}
              </div>
            </>
          ) : (
            <p>No items match these filters.</p>
          ))}

        {tab === "learn" && storage && (
          <LearnView
            key={`learn-${pack.id}-${exam.code}`}
            pack={pack}
            examCode={exam.code}
            masteries={masteriesByExam[exam.code] ?? []}
            repo={storage.repo}
            onGraded={() => refreshPackData(storage.repo, pack, exam.code)}
          />
        )}

        {tab === "drill" && storage && (
          <DrillView
            key={`drill-${pack.id}-${exam.code}`}
            pack={pack}
            examCode={exam.code}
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
      </main>
    </div>
  );
}
