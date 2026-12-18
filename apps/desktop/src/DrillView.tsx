import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { AIConfig, DetectedModelEntry, ProviderId } from "@kenning/ai";
import {
  assessDrillGrasp,
  canProduceVariant,
  createItemVariant,
  findSiblingItem,
  formatTutorDiagnosticContext,
  normalizeObjectiveId,
  orderDrillPool,
  pickInitialDrillObjective,
  pickNextDrillSection,
  primaryDomainForItem,
  TYPE_LABEL,
  type AnyResponse,
  type AttemptAssist,
  type DrillAttempt,
  type Grade,
  type Item,
  type ItemType,
  type LearnerProfile,
  type ObjectiveMastery,
  type Pack,
} from "@kenning/core";
import type { Repository } from "@kenning/storage";
import {
  Button,
  CelebrationBurst,
  ChevronRightIcon,
  ItemView,
  LayersIcon,
  MasteryRing,
  RefreshIcon,
  Segmented,
  Select,
  SparkleIcon,
  StatusBadge,
  StreakPill,
  Switch,
  TargetIcon,
  Tooltip,
  useToast,
  type RetryActions,
} from "@kenning/ui";
import { objectiveGroups } from "./pickerOptions.tsx";
import { AcronymChipsBar } from "./AcronymChipsBar.tsx";
import { BrandGlyph } from "./ProviderBrandLogos.tsx";
import { MASTERY_TARGET } from "./studyPlan.ts";
import { ReportItemBar } from "./ReportItemBar.tsx";
import { TutorActionBar } from "./tutor/TutorActionBar.tsx";
import { useActiveTimer } from "./useActiveTimer.ts";
import { useRephrase } from "./useRephrase.ts";

interface DrillOverride {
  baseItem: Item;
  item: Item;
  badge?: string;
  key: string;
}

interface DrillRetestEntry {
  baseItem: Item;
  dueAtRep: number;
  seed: number;
}

interface NextDrillTarget {
  mode: "type" | "objective";
  id: string;
  shortLabel: string;
  label: string;
}

/** Re-arm the move-on prompt if grasp drops below this score after the learner chose to keep drilling. */
const REARM_GRASP_SCORE = 0.72;

export function DrillView({
  pack,
  examCode,
  masteries = [],
  latestGrades = {},
  learnerProfile = null,
  historyReady = true,
  aiConfig,
  detectedModelsByProvider,
  repo,
  onGraded,
  onOpenSettings,
  onOpenAcronym,
  singleKeyShortcuts = true,
}: {
  pack: Pack;
  examCode: string;
  masteries?: ObjectiveMastery[];
  latestGrades?: Readonly<Record<string, Grade>>;
  learnerProfile?: LearnerProfile | null;
  historyReady?: boolean;
  aiConfig: AIConfig;
  detectedModelsByProvider?: Partial<Record<ProviderId, DetectedModelEntry[]>>;
  repo: Repository;
  onGraded: () => Promise<void>;
  onOpenSettings?: () => void;
  onOpenAcronym?: (term: string) => void;
  singleKeyShortcuts?: boolean;
}) {
  const exam = pack.exams.find((e) => e.code === examCode) ?? pack.exams[0]!;
  const { pushError } = useToast();
  const examItems = useMemo(
    () => pack.items.filter((i) => primaryDomainForItem(exam, i) !== null),
    [pack, exam],
  );
  const availableTypes = useMemo(() => [...new Set(examItems.map((i) => i.type))], [examItems]);
  const objectiveCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of examItems) {
      for (const ref of item.objectives) {
        const id = normalizeObjectiveId(exam, ref);
        if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
    return counts;
  }, [examItems, exam]);
  const drillableObjectives = useMemo(
    () => exam.objectives.filter((o) => (objectiveCounts.get(o.id) ?? 0) > 0),
    [exam.objectives, objectiveCounts],
  );
  const domainWeights = useMemo(
    () => new Map(exam.blueprint.domains.map((d) => [d.id, d.weight])),
    [exam.blueprint.domains],
  );
  const masteryByObjective = useMemo(() => new Map(masteries.map((m) => [m.objectiveId, m])), [masteries]);
  const masteredObjectiveIds = useMemo(
    () =>
      new Set(
        masteries
          .filter((m) => m.attempts > 0 && m.score >= MASTERY_TARGET)
          .map((m) => m.objectiveId),
      ),
    [masteries],
  );

  const [mode, setMode] = useState<"type" | "objective">(() =>
    drillableObjectives.length > 0 ? "objective" : "type",
  );
  const [selectedType, setSelectedType] = useState<ItemType>(availableTypes[0] ?? "pbq.firewall");
  const [selectedObjective, setSelectedObjective] = useState<string>(
    () =>
      pickInitialDrillObjective(drillableObjectives, domainWeights, masteryByObjective, MASTERY_TARGET) ??
      drillableObjectives[0]?.id ??
      exam.objectives[0]?.id ??
      "",
  );
  const [autoVariant, setAutoVariant] = useState(true);

  const [rep, setRep] = useState(0);
  const [graded, setGraded] = useState(false);
  const [lastAttempt, setLastAttempt] = useState<{ itemId: string; grade: Grade; response: AnyResponse } | null>(null);
  const [hasAdvanced, setHasAdvanced] = useState(false);
  const [stats, setStats] = useState({ total: 0, correct: 0, streak: 0 });
  const [trail, setTrail] = useState<Array<{ id: number; ok: boolean }>>([]);
  const [attempts, setAttempts] = useState<DrillAttempt[]>([]);
  const [milestoneKey, setMilestoneKey] = useState(0);
  const [graspBurstKey, setGraspBurstKey] = useState(0);
  const [graspPromptOpen, setGraspPromptOpen] = useState(false);
  const [graspDismissed, setGraspDismissed] = useState(false);
  const [graspAnnouncement, setGraspAnnouncement] = useState("");
  const [graspedTypeIds, setGraspedTypeIds] = useState<string[]>([]);
  const [graspedObjectiveIds, setGraspedObjectiveIds] = useState<string[]>([]);
  const [overrideCard, setOverrideCard] = useState<DrillOverride | null>(null);
  const [retestQueue, setRetestQueue] = useState<DrillRetestEntry[]>([]);
  const [visitedSiblingIds, setVisitedSiblingIds] = useState<string[]>([]);
  const rephrase = useRephrase(aiConfig, detectedModelsByProvider, { onOpenSettings });
  const activeTimer = useActiveTimer();
  const graspCardRef = useRef<HTMLElement>(null);
  const latestGradesRef = useRef(latestGrades);
  latestGradesRef.current = latestGrades;
  const userSelectedRef = useRef(false);
  const historySyncedRef = useRef(historyReady);

  useEffect(() => {
    if (!historyReady || historySyncedRef.current) return;
    historySyncedRef.current = true;
    if (userSelectedRef.current || rep !== 0 || graded || hasAdvanced) return;
    if (mode !== "objective" || drillableObjectives.length === 0) return;
    const best = pickInitialDrillObjective(drillableObjectives, domainWeights, masteryByObjective, MASTERY_TARGET);
    if (best && best !== selectedObjective) {
      setSelectedObjective(best);
    }
  }, [
    historyReady,
    mode,
    drillableObjectives,
    domainWeights,
    masteryByObjective,
    selectedObjective,
    rep,
    graded,
    hasAdvanced,
  ]);

  const variantSwitchId = useId();
  const variantLabelId = useId();
  const graspTitleId = useId();

  const pool = useMemo(() => {
    if (mode === "type") return examItems.filter((i) => i.type === selectedType);
    return examItems.filter((i) =>
      i.objectives.some((ref) => normalizeObjectiveId(exam, ref) === selectedObjective),
    );
  }, [examItems, exam, mode, selectedType, selectedObjective]);

  const poolKey = useMemo(
    () => `${mode}:${mode === "type" ? selectedType : selectedObjective}:${pool.map((i) => i.id).join(",")}`,
    [mode, selectedType, selectedObjective, pool],
  );
  const cycle = pool.length > 0 ? Math.floor(rep / pool.length) : 0;

  // Snapshot one shuffled pass per cycle: cycle 0 puts unseen -> missed -> solved (each bucket
  // shuffled) using prior history; subsequent cycles freshly shuffle the pool while avoiding
  // back-to-back repeats across cycle boundaries. If history arrives asynchronously on first
  // render (e.g. switching pack/exam while on Drill), resync once before any interaction.
  const cycleStateRef = useRef<{
    poolKey: string;
    cycle: number;
    order: Item[];
    priorSeenIds: Set<string>;
    historyReady: boolean;
  } | null>(null);

  const needsHistoryResync =
    historyReady &&
    !cycleStateRef.current?.historyReady &&
    rep === 0 &&
    !graded &&
    !hasAdvanced &&
    !overrideCard;

  if (
    !cycleStateRef.current ||
    cycleStateRef.current.poolKey !== poolKey ||
    cycleStateRef.current.cycle !== cycle ||
    needsHistoryResync
  ) {
    const prev = cycleStateRef.current;
    const samePool = prev !== null && prev.poolKey === poolKey && !needsHistoryResync;
    const avoidFirstId = samePool && prev.order.length > 0 ? prev.order[prev.order.length - 1]!.id : null;
    const priorSeenIds = samePool ? prev.priorSeenIds : new Set(Object.keys(latestGradesRef.current));
    const order = orderDrillPool(pool, {
      latestGrades: cycle === 0 ? latestGradesRef.current : undefined,
      avoidFirstId,
    });
    cycleStateRef.current = { poolKey, cycle, order, priorSeenIds, historyReady };
  }

  const orderedPool = cycleStateRef.current.order;
  const priorSeenIds = cycleStateRef.current.priorSeenIds;
  const poolBaseItem = orderedPool.length > 0 ? orderedPool[rep % orderedPool.length]! : null;
  const isRepeatPoolItem = Boolean(poolBaseItem && (cycle > 0 || priorSeenIds.has(poolBaseItem.id)));

  const poolItem = useMemo(() => {
    if (!poolBaseItem) return null;
    return autoVariant && isRepeatPoolItem ? createItemVariant(poolBaseItem, 1000 + rep * 37) : poolBaseItem;
  }, [poolBaseItem, rep, autoVariant, isRepeatPoolItem]);

  const activeBaseItem = overrideCard?.baseItem ?? poolBaseItem;
  const currentItem = overrideCard?.item ?? poolItem;

  const priorMastery = useMemo(() => {
    if (mode !== "objective") return null;
    const record = masteryByObjective.get(selectedObjective);
    return record && record.attempts > 0 ? record.score : null;
  }, [mode, masteryByObjective, selectedObjective]);

  const grasp = useMemo(
    () =>
      assessDrillGrasp(attempts, {
        poolSize: pool.length,
        pendingRetests: retestQueue.length,
        priorMastery,
      }),
    [attempts, pool.length, retestQueue.length, priorMastery],
  );

  const graspedTypeSet = useMemo(() => new Set(graspedTypeIds), [graspedTypeIds]);
  const graspedObjectiveSet = useMemo(() => new Set(graspedObjectiveIds), [graspedObjectiveIds]);

  const nextTarget = useMemo<NextDrillTarget | null>(() => {
    if (mode === "objective") {
      const nextObjId = pickNextDrillSection(
        drillableObjectives.map((o) => o.id),
        selectedObjective,
        graspedObjectiveSet,
        masteredObjectiveIds,
      );
      if (nextObjId) {
        const obj = exam.objectives.find((o) => o.id === nextObjId);
        return {
          mode: "objective",
          id: nextObjId,
          shortLabel: nextObjId,
          label: obj ? `${obj.id} ${obj.title}` : nextObjId,
        };
      }
      if (availableTypes.length > 0) {
        const fallbackType = availableTypes[0]!;
        return {
          mode: "type",
          id: fallbackType,
          shortLabel: TYPE_LABEL[fallbackType],
          label: `${TYPE_LABEL[fallbackType]} format`,
        };
      }
      return null;
    }

    const nextTypeId = pickNextDrillSection(availableTypes, selectedType, graspedTypeSet);
    if (nextTypeId) {
      const label = TYPE_LABEL[nextTypeId as ItemType];
      return {
        mode: "type",
        id: nextTypeId,
        shortLabel: label,
        label,
      };
    }
    if (drillableObjectives.length > 0) {
      const fallbackObj =
        drillableObjectives.find((o) => !graspedObjectiveSet.has(o.id) && !masteredObjectiveIds.has(o.id)) ??
        drillableObjectives[0]!;
      return {
        mode: "objective",
        id: fallbackObj.id,
        shortLabel: fallbackObj.id,
        label: `${fallbackObj.id} ${fallbackObj.title}`,
      };
    }
    return null;
  }, [
    mode,
    drillableObjectives,
    selectedObjective,
    graspedObjectiveSet,
    masteredObjectiveIds,
    exam.objectives,
    availableTypes,
    selectedType,
    graspedTypeSet,
  ]);

  const siblingMatch = useMemo(() => {
    if (!activeBaseItem) return null;
    const exclude = new Set(visitedSiblingIds);
    return (
      findSiblingItem(activeBaseItem, examItems, { exam, excludeIds: exclude }) ??
      findSiblingItem(activeBaseItem, examItems, { exam })
    );
  }, [activeBaseItem, examItems, exam, visitedSiblingIds]);

  const focusLabel =
    mode === "type"
      ? TYPE_LABEL[selectedType]
      : `${selectedObjective} ${exam.objectives.find((o) => o.id === selectedObjective)?.title ?? ""}`;

  const showGraspChoice = graspPromptOpen && graded;
  const graspPct = Math.round(grasp.score * 100);

  useEffect(() => {
    if (!showGraspChoice) return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
    const id = window.requestAnimationFrame(() => {
      graspCardRef.current?.scrollIntoView({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
      graspCardRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(id);
  }, [showGraspChoice]);

  const resetDrill = (preserveAdvanceFocus = false) => {
    cycleStateRef.current = null;
    setRep(0);
    setTrail([]);
    setAttempts([]);
    setStats({ total: 0, correct: 0, streak: 0 });
    setGraded(false);
    setLastAttempt(null);
    setHasAdvanced(preserveAdvanceFocus);
    setGraspPromptOpen(false);
    setGraspDismissed(false);
    setGraspAnnouncement("");
    setOverrideCard(null);
    setRetestQueue([]);
    setVisitedSiblingIds([]);
    rephrase.reset();
    activeTimer.reset();
  };

  const handleGraded = async (g: Grade, response: AnyResponse, assist?: AttemptAssist) => {
    if (!currentItem || !activeBaseItem) return;
    const elapsedMs = activeTimer.getElapsedMs();
    try {
      await repo.recordResponse({
        pack,
        examCode: exam.code,
        item: activeBaseItem,
        mode: "drill",
        response,
        grade: g,
        elapsedMs,
        hintUsed: assist?.hintOpened,
        eliminatedCount: assist?.eliminatedCount,
      });
    } catch (err) {
      pushError(err, { id: "save-progress-error", action: "Saving drill progress" });
    }
    const nextStreak = g.correct ? stats.streak + 1 : 0;
    const nextRetestQueue = g.correct
      ? retestQueue.filter((entry) => entry.baseItem.id !== activeBaseItem.id)
      : retestQueue;
    const nextAttempts: DrillAttempt[] = [
      ...attempts,
      {
        itemId: activeBaseItem.id,
        score: g.score,
        correct: g.correct,
        difficulty: activeBaseItem.difficulty,
        elapsedMs,
      },
    ];
    const nextGrasp = assessDrillGrasp(nextAttempts, {
      poolSize: pool.length,
      pendingRetests: nextRetestQueue.length,
      priorMastery,
    });

    setGraded(true);
    setLastAttempt({ itemId: currentItem.id, grade: g, response });
    setTrail((t) => [...t, { id: stats.total + 1, ok: g.correct }].slice(-20));
    setAttempts(nextAttempts);
    setStats((s) => ({
      total: s.total + 1,
      correct: s.correct + (g.correct ? 1 : 0),
      streak: nextStreak,
    }));
    if (g.correct) {
      setRetestQueue(nextRetestQueue);
    }

    const triggerGraspPrompt = nextGrasp.grasped && !graspDismissed;
    if (nextGrasp.grasped) {
      if (mode === "objective") {
        setGraspedObjectiveIds((prev) => (prev.includes(selectedObjective) ? prev : [...prev, selectedObjective]));
      } else {
        setGraspedTypeIds((prev) => (prev.includes(selectedType) ? prev : [...prev, selectedType]));
      }
      if (!graspDismissed) {
        const nextPct = Math.round(nextGrasp.score * 100);
        setGraspPromptOpen(true);
        setGraspBurstKey((k) => k + 1);
        setGraspAnnouncement(
          `${mode === "objective" ? "Topic" : "Format"} grasped: ${focusLabel} at ${nextPct}%. Ready to move on or keep drilling.`,
        );
      }
    } else if (graspDismissed && nextGrasp.score < REARM_GRASP_SCORE) {
      setGraspDismissed(false);
    }

    if (!triggerGraspPrompt && (nextStreak === 3 || (nextStreak >= 5 && nextStreak % 5 === 0))) {
      setMilestoneKey((k) => k + 1);
    }
    await onGraded();
  };

  const nextRep = () => {
    const nextR = rep + 1;
    setRep(nextR);
    setGraded(false);
    setLastAttempt(null);
    setHasAdvanced(true);
    setGraspPromptOpen(false);
    setGraspAnnouncement("");
    rephrase.reset();
    activeTimer.reset();

    const dueIdx = retestQueue.findIndex((e) => e.dueAtRep <= nextR);
    if (dueIdx >= 0) {
      const due = retestQueue[dueIdx]!;
      setRetestQueue((q) => q.filter((_, i) => i !== dueIdx));
      setOverrideCard({
        baseItem: due.baseItem,
        item: createItemVariant(due.baseItem, due.seed),
        badge: "Re-test · shuffled",
        key: `retest-${due.baseItem.id}-${due.seed}`,
      });
    } else {
      setOverrideCard(null);
    }
  };

  const handleKeepDrilling = () => {
    setGraspDismissed(true);
    setGraspPromptOpen(false);
    nextRep();
  };

  const handleMoveOn = () => {
    if (!nextTarget) return;
    if (nextTarget.mode !== mode) {
      setMode(nextTarget.mode);
    }
    if (nextTarget.mode === "objective") {
      setSelectedObjective(nextTarget.id);
    } else {
      setSelectedType(nextTarget.id as ItemType);
    }
    resetDrill(true);
    document.getElementById("main")?.scrollTo({ top: 0 });
  };

  const handleTrySibling = () => {
    if (!siblingMatch || !activeBaseItem) return;
    const seed = Date.now() + rep * 41;
    setVisitedSiblingIds((prev) => [...prev.slice(-10), activeBaseItem.id, siblingMatch.item.id]);
    setOverrideCard({
      baseItem: siblingMatch.item,
      item: createItemVariant(siblingMatch.item, seed),
      badge: siblingMatch.reason,
      key: `sib-${siblingMatch.item.id}-${seed}`,
    });
    setGraded(false);
    setLastAttempt(null);
    setHasAdvanced(true);
    setGraspPromptOpen(false);
    rephrase.reset();
    activeTimer.reset();
  };

  const handleQueueRetest = () => {
    if (!activeBaseItem) return;
    setRetestQueue((prev) => {
      if (prev.some((e) => e.baseItem.id === activeBaseItem.id)) return prev;
      return [...prev, { baseItem: activeBaseItem, dueAtRep: rep + 2, seed: Date.now() + rep * 73 }];
    });
  };

  const handleRephrase = (baseItem: Item, sourceItem: Item) => {
    // Next rep, sibling jump and drill reset all call rephrase.reset(), so a late
    // response is dropped instead of pulling the learner back to an old card.
    void rephrase.request(
      baseItem,
      (rewritten) => {
        setOverrideCard({
          baseItem,
          item: rewritten,
          key: `rephrase-${rewritten.id}`,
        });
        setGraded(false);
        setLastAttempt(null);
        setHasAdvanced(true);
        setGraspPromptOpen(false);
        activeTimer.reset();
      },
      baseItem.id,
      sourceItem,
    );
  };

  const isQueuedForRetest = Boolean(
    activeBaseItem && retestQueue.some((e) => e.baseItem.id === activeBaseItem.id),
  );
  const rephrasedBrand = rephrase.rewriteBrandFor(activeBaseItem?.id);

  const retryActions: RetryActions | undefined = activeBaseItem
    ? {
        siblingReason: siblingMatch?.reason,
        onTrySibling: siblingMatch ? handleTrySibling : undefined,
        retestQueued: isQueuedForRetest,
        onRetestLater: handleQueueRetest,
        onRephrase: rephrase.canRephrase(activeBaseItem)
          ? () => handleRephrase(activeBaseItem, currentItem ?? activeBaseItem)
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

  return (
    <div className="stack-page">
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {graspAnnouncement}
      </div>

      <header className="screen-head">
        <div>
          <h1 className="screen-title">Drill</h1>
          <p className="screen-sub tabular">
            {focusLabel}, {pool.length} question{pool.length === 1 ? "" : "s"} in rotation
          </p>
        </div>
        <div className="head-actions">
          <StreakPill streak={stats.streak} />
        </div>
      </header>

      <div className="drill-bar">
        <Segmented
          label="Drill by"
          value={mode}
          onChange={(next) => {
            userSelectedRef.current = true;
            setMode(next);
            resetDrill();
          }}
          options={[
            { value: "type", label: "Format", icon: <LayersIcon size={14} /> },
            { value: "objective", label: "Objective", icon: <TargetIcon size={14} /> },
          ]}
        />
        {mode === "type" ? (
          <Select
            size="sm"
            aria-label="Question format"
            value={selectedType}
            onChange={(t) => {
              userSelectedRef.current = true;
              setSelectedType(t);
              resetDrill();
            }}
            options={availableTypes.map((t) => ({
              value: t,
              label: TYPE_LABEL[t],
              leading: <GraspedDot grasped={graspedTypeSet.has(t)} />,
              meta: <span className="tabular">{examItems.filter((i) => i.type === t).length}</span>,
            }))}
          />
        ) : (
          <Select
            size="sm"
            aria-label="Objective"
            value={selectedObjective}
            onChange={(id) => {
              userSelectedRef.current = true;
              setSelectedObjective(id);
              resetDrill();
            }}
            options={objectiveGroups(exam, {
              leading: (id) => <GraspedDot grasped={graspedObjectiveSet.has(id)} />,
              meta: (id) => <span className="tabular">{objectiveCounts.get(id) ?? 0}</span>,
            })}
          />
        )}
        <label className="switch-row drill-variant" htmlFor={variantSwitchId}>
          <Switch
            id={variantSwitchId}
            checked={autoVariant}
            onChange={setAutoVariant}
            aria-labelledby={variantLabelId}
          />
          <span id={variantLabelId}>New variant on each repeat</span>
        </label>
      </div>

      {currentItem ? (
        <section className="stage-active stage-celebrate-host">
          <CelebrationBurst active={milestoneKey > 0} triggerKey={milestoneKey} tone="amber" count={24} spread={1.05} />
          <CelebrationBurst
            active={graspBurstKey > 0}
            triggerKey={`grasp-${graspBurstKey}`}
            tone="emerald"
            count={30}
            spread={1.15}
          />
          <div className="stage-line">
            <span className="drill-rep-count tabular">
              Rep <strong>{rep + 1}</strong>
            </span>
            <span className="drill-trail" aria-hidden="true">
              {trail.map((entry) => (
                <span
                  key={entry.id}
                  className={`drill-trail-mark ${entry.ok ? "is-right" : "is-wrong"}`}
                />
              ))}
            </span>
            <span className="drill-score tabular">
              {stats.total === 0 ? "No reps yet" : `${stats.correct} of ${stats.total} right`}
            </span>
            {grasp.grasped ? (
              <StatusBadge
                status="mastered"
                label={`Grasped · ${graspPct}%`}
                title={`Estimated grasp ${graspPct}% (${grasp.uniqueItems} unique, ${grasp.streak} in a row)`}
              />
            ) : (
              attempts.length > 0 && (
                <Tooltip content={`Estimated grasp ${graspPct}% — ${grasp.hint}`}>
                  <span className={`drill-grasp-meter is-${grasp.stage}`} tabIndex={0}>
                    <MasteryRing
                      value={grasp.score}
                      size={22}
                      stroke={2.75}
                      label={false}
                      tone={grasp.stage === "close" ? "emerald" : "cobalt"}
                      ariaLabel={`Estimated grasp ${graspPct} percent`}
                    />
                    <span className="drill-grasp-pct tabular">{graspPct}%</span>
                    <span className="drill-grasp-hint">{grasp.hint}</span>
                  </span>
                </Tooltip>
              )
            )}
            {overrideCard ? (
              overrideCard.badge ? <StatusBadge status="learning" label={overrideCard.badge} /> : null
            ) : (
              autoVariant &&
              isRepeatPoolItem &&
              canProduceVariant(currentItem) && <StatusBadge status="info" label="Variant" />
            )}
            {retestQueue.length > 0 && (
              <StatusBadge
                status="learning"
                label={`${retestQueue.length} queued`}
                title="Missed items scheduled to come back shuffled in a couple reps"
              />
            )}
            <div className="stage-line-actions">
              {grasp.grasped && graspDismissed && nextTarget && (
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<ChevronRightIcon size={14} />}
                  onClick={handleMoveOn}
                  title={`Move on to ${nextTarget.label}`}
                >
                  Move on to {nextTarget.shortLabel}
                </Button>
              )}
              {!graded && (
                <Button variant="secondary" size="sm" icon={<ChevronRightIcon size={14} />} onClick={nextRep}>
                  Skip
                </Button>
              )}
            </div>
          </div>

          <ItemView
            key={overrideCard ? overrideCard.key : `drill-${currentItem.id}-${rep}`}
            item={currentItem}
            streak={stats.streak}
            retryActions={retryActions}
            autoFocusStem={hasAdvanced}
            onGraded={(g, r, assist) => void handleGraded(g, r, assist)}
            hotkeys={singleKeyShortcuts && !showGraspChoice}
            onNext={showGraspChoice ? undefined : nextRep}
            nextLabel="Next rep"
          />

          {showGraspChoice && (
            <section
              ref={graspCardRef}
              tabIndex={-1}
              className="sheet sheet-celebrate drill-grasp-card"
              aria-labelledby={graspTitleId}
            >
              <div className="drill-grasp-body">
                <div className="drill-grasp-lead">
                  <MasteryRing
                    value={grasp.score}
                    size={52}
                    stroke={4.5}
                    tone="emerald"
                    ariaLabel={`Estimated grasp ${graspPct} percent`}
                  />
                  <div className="drill-grasp-copy">
                    <span className="celebrate-kicker">
                      <SparkleIcon size={13} />
                      <span>{mode === "objective" ? "Topic grasped" : "Format grasped"}</span>
                    </span>
                    <h2 id={graspTitleId} className="drill-grasp-title">
                      Ready to move on from {focusLabel}?
                    </h2>
                    <p className="drill-grasp-meta tabular">
                      {stats.correct} of {stats.total} right · {grasp.uniqueItems} unique question
                      {grasp.uniqueItems === 1 ? "" : "s"} · {grasp.streak} in a row
                      {nextTarget && (
                        <>
                          {" "}
                          · <span className="drill-grasp-next">Up next: {nextTarget.label}</span>
                        </>
                      )}
                    </p>
                  </div>
                </div>
                <div className="drill-grasp-actions">
                  <Button variant="secondary" icon={<RefreshIcon size={14} />} onClick={handleKeepDrilling}>
                    Keep drilling
                  </Button>
                  {nextTarget && (
                    <Button
                      variant="primary"
                      className="btn-next-pop"
                      icon={<ChevronRightIcon size={14} />}
                      onClick={handleMoveOn}
                      title={nextTarget.label}
                    >
                      Move on to {nextTarget.shortLabel}
                    </Button>
                  )}
                </div>
              </div>
            </section>
          )}

          {!rephrase.isPending(activeBaseItem?.id) && lastAttempt?.itemId === currentItem.id && (
            <AcronymChipsBar
              pack={pack}
              examCode={exam.code}
              item={currentItem}
              onOpenAcronym={onOpenAcronym}
            />
          )}
          {onOpenSettings && !rephrase.isPending(activeBaseItem?.id) && (
            <TutorActionBar
              item={currentItem}
              aiConfig={aiConfig}
              lastGrade={lastAttempt?.itemId === currentItem.id ? lastAttempt.grade : null}
              lastResponse={lastAttempt?.itemId === currentItem.id ? lastAttempt.response : null}
              diagnosticContext={activeBaseItem ? formatTutorDiagnosticContext(learnerProfile, activeBaseItem, exam) : ""}
              surfaceLabel="Drill"
              onOpenSettings={onOpenSettings}
            />
          )}
          {activeBaseItem && !rephrase.isPending(activeBaseItem.id) && (
            <ReportItemBar repo={repo} packId={pack.id} itemId={activeBaseItem.id} />
          )}
        </section>
      ) : (
        <section className="sheet">
          <p className="k-muted-text">No questions match this drill. Pick another format or objective.</p>
        </section>
      )}
    </div>
  );
}

/** Emerald dot for a grasped section; an empty one keeps the other rows aligned. */
function GraspedDot({ grasped }: { grasped: boolean }) {
  return grasped ? (
    <span className="k-dot" role="img" aria-label="Grasped" />
  ) : (
    <span className="k-dot is-empty" aria-hidden="true" />
  );
}
