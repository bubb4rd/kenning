import { useMemo, useRef, useState } from "react";
import type { AIConfig } from "@kenning/ai";
import {
  createItemVariant,
  findSiblingItem,
  normalizeObjectiveId,
  primaryDomainForItem,
  TYPE_LABEL,
  type AnyResponse,
  type Grade,
  type Item,
  type ItemType,
  type Pack,
} from "@kenning/core";
import type { Repository } from "@kenning/storage";
import {
  Button,
  CelebrationBurst,
  ChevronRightIcon,
  ItemView,
  LayersIcon,
  Segmented,
  StatusBadge,
  StreakPill,
  Switch,
  TargetIcon,
  type RetryActions,
} from "@kenning/ui";
import { useRephrase } from "./useRephrase.ts";

interface DrillOverride {
  baseItem: Item;
  item: Item;
  badge: string;
  key: string;
}

interface DrillRetestEntry {
  baseItem: Item;
  dueAtRep: number;
  seed: number;
}

export function DrillView({
  pack,
  examCode,
  aiConfig,
  repo,
  onGraded,
}: {
  pack: Pack;
  examCode: string;
  aiConfig: AIConfig;
  repo: Repository;
  onGraded: () => Promise<void>;
}) {
  const exam = pack.exams.find((e) => e.code === examCode) ?? pack.exams[0]!;
  const examItems = useMemo(
    () => pack.items.filter((i) => primaryDomainForItem(exam, i) !== null),
    [pack, exam],
  );
  const availableTypes = useMemo(() => [...new Set(examItems.map((i) => i.type))], [examItems]);

  const [mode, setMode] = useState<"type" | "objective">("type");
  const [selectedType, setSelectedType] = useState<ItemType>(availableTypes[0] ?? "pbq.firewall");
  const [selectedObjective, setSelectedObjective] = useState<string>(exam.objectives[0]!.id);
  const [autoVariant, setAutoVariant] = useState(true);

  const [rep, setRep] = useState(0);
  const [graded, setGraded] = useState(false);
  const [stats, setStats] = useState({ total: 0, correct: 0, streak: 0 });
  const [trail, setTrail] = useState<Array<{ id: number; ok: boolean }>>([]);
  const [milestoneKey, setMilestoneKey] = useState(0);
  const [overrideCard, setOverrideCard] = useState<DrillOverride | null>(null);
  const [retestQueue, setRetestQueue] = useState<DrillRetestEntry[]>([]);
  const [visitedSiblingIds, setVisitedSiblingIds] = useState<string[]>([]);
  const rephrase = useRephrase(aiConfig);
  const openedAt = useRef(Date.now());

  const pool = useMemo(() => {
    if (mode === "type") return examItems.filter((i) => i.type === selectedType);
    return examItems.filter((i) =>
      i.objectives.some((ref) => normalizeObjectiveId(exam, ref) === selectedObjective),
    );
  }, [examItems, exam, mode, selectedType, selectedObjective]);

  const poolItem = useMemo(() => {
    if (pool.length === 0) return null;
    const base = pool[rep % pool.length]!;
    return autoVariant && rep > 0 ? createItemVariant(base, 1000 + rep * 37) : base;
  }, [pool, rep, autoVariant]);

  const activeBaseItem = overrideCard?.baseItem ?? (pool.length > 0 ? pool[rep % pool.length]! : null);
  const currentItem = overrideCard?.item ?? poolItem;

  const siblingMatch = useMemo(() => {
    if (!activeBaseItem) return null;
    const exclude = new Set(visitedSiblingIds);
    return (
      findSiblingItem(activeBaseItem, examItems, { exam, excludeIds: exclude }) ??
      findSiblingItem(activeBaseItem, examItems, { exam })
    );
  }, [activeBaseItem, examItems, exam, visitedSiblingIds]);

  const resetDrill = () => {
    setRep(0);
    setTrail([]);
    setStats({ total: 0, correct: 0, streak: 0 });
    setGraded(false);
    setOverrideCard(null);
    setRetestQueue([]);
    setVisitedSiblingIds([]);
    rephrase.reset();
    openedAt.current = Date.now();
  };

  const handleGraded = async (g: Grade, response: AnyResponse) => {
    if (!currentItem || !activeBaseItem) return;
    const elapsedMs = Math.max(0, Date.now() - openedAt.current);
    await repo.recordResponse({
      pack,
      examCode: exam.code,
      item: activeBaseItem,
      mode: "drill",
      response,
      grade: g,
      elapsedMs,
    });
    const nextStreak = g.correct ? stats.streak + 1 : 0;
    setGraded(true);
    setTrail((t) => [...t, { id: stats.total + 1, ok: g.correct }].slice(-20));
    setStats((s) => ({
      total: s.total + 1,
      correct: s.correct + (g.correct ? 1 : 0),
      streak: g.correct ? s.streak + 1 : 0,
    }));
    if (g.correct) {
      setRetestQueue((q) => q.filter((entry) => entry.baseItem.id !== activeBaseItem.id));
    }
    if (nextStreak === 3 || (nextStreak >= 5 && nextStreak % 5 === 0)) {
      setMilestoneKey((k) => k + 1);
    }
    await onGraded();
  };

  const nextRep = () => {
    const nextR = rep + 1;
    setRep(nextR);
    setGraded(false);
    rephrase.reset();
    openedAt.current = Date.now();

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
    rephrase.reset();
    openedAt.current = Date.now();
  };

  const handleQueueRetest = () => {
    if (!activeBaseItem) return;
    setRetestQueue((prev) => {
      if (prev.some((e) => e.baseItem.id === activeBaseItem.id)) return prev;
      return [...prev, { baseItem: activeBaseItem, dueAtRep: rep + 2, seed: Date.now() + rep * 73 }];
    });
  };

  const handleRephrase = (target: Item) => {
    // Next rep, sibling jump and drill reset all call rephrase.reset(), so a late
    // response is dropped instead of pulling the learner back to an old card.
    void rephrase.request(target, (rewritten) => {
      setOverrideCard({
        baseItem: target,
        item: rewritten,
        badge: "AI rephrased",
        key: `rephrase-${rewritten.id}`,
      });
      setGraded(false);
      openedAt.current = Date.now();
    });
  };

  const isQueuedForRetest = Boolean(
    activeBaseItem && retestQueue.some((e) => e.baseItem.id === activeBaseItem.id),
  );

  const retryActions: RetryActions | undefined = activeBaseItem
    ? {
        siblingReason: siblingMatch?.reason,
        onTrySibling: siblingMatch ? handleTrySibling : undefined,
        retestQueued: isQueuedForRetest,
        onRetestLater: handleQueueRetest,
        onRephrase: rephrase.canRephrase(activeBaseItem) ? () => handleRephrase(activeBaseItem) : undefined,
        rephrasing: rephrase.isPending(activeBaseItem.id),
        rephraseError: rephrase.errorFor(activeBaseItem.id),
      }
    : undefined;

  const focusLabel =
    mode === "type"
      ? TYPE_LABEL[selectedType]
      : `${selectedObjective} ${exam.objectives.find((o) => o.id === selectedObjective)?.title ?? ""}`;

  return (
    <div className="stack-page">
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
            setMode(next);
            resetDrill();
          }}
          options={[
            { value: "type", label: "Format", icon: <LayersIcon size={14} /> },
            { value: "objective", label: "Objective", icon: <TargetIcon size={14} /> },
          ]}
        />
        {mode === "type" ? (
          <select
            aria-label="Question format"
            value={selectedType}
            onChange={(e) => {
              setSelectedType(e.target.value as ItemType);
              resetDrill();
            }}
          >
            {availableTypes.map((t) => (
              <option key={t} value={t}>
                {TYPE_LABEL[t]} ({examItems.filter((i) => i.type === t).length})
              </option>
            ))}
          </select>
        ) : (
          <select
            aria-label="Objective"
            value={selectedObjective}
            onChange={(e) => {
              setSelectedObjective(e.target.value);
              resetDrill();
            }}
          >
            {exam.objectives.map((o) => {
              const cnt = examItems.filter((i) =>
                i.objectives.some((ref) => normalizeObjectiveId(exam, ref) === o.id),
              ).length;
              return (
                <option key={o.id} value={o.id}>
                  {o.id} {o.title} ({cnt})
                </option>
              );
            })}
          </select>
        )}
        <div className="switch-row drill-variant" onClick={() => setAutoVariant((v) => !v)}>
          <Switch checked={autoVariant} onChange={setAutoVariant} label="New variant on each repeat" />
          <span>New variant on each repeat</span>
        </div>
      </div>

      {currentItem ? (
        <section className="stage-active stage-celebrate-host">
          <CelebrationBurst active={milestoneKey > 0} triggerKey={milestoneKey} tone="amber" count={24} spread={1.05} />
          <div className="stage-line">
            <span className="drill-rep-count tabular">
              Rep <strong>{rep + 1}</strong>
            </span>
            <span className="drill-trail" aria-label={`${stats.correct} of ${stats.total} right`}>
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
            {overrideCard ? (
              <StatusBadge status="learning" label={overrideCard.badge} />
            ) : (
              autoVariant && rep > 0 && <StatusBadge status="info" label="Variant" />
            )}
            {retestQueue.length > 0 && (
              <StatusBadge
                status="learning"
                label={`${retestQueue.length} queued`}
                title="Missed items scheduled to come back shuffled in a couple reps"
              />
            )}
            <Button
              variant={graded ? "primary" : "secondary"}
              size="sm"
              className={graded ? "btn-next-pop" : undefined}
              icon={<ChevronRightIcon size={14} />}
              onClick={nextRep}
            >
              {graded ? "Next rep" : "Skip"}
            </Button>
          </div>
          <ItemView
            key={overrideCard ? overrideCard.key : `drill-${currentItem.id}-${rep}`}
            item={currentItem}
            streak={stats.streak}
            retryActions={retryActions}
            onGraded={(g, r) => void handleGraded(g, r)}
          />
        </section>
      ) : (
        <section className="sheet">
          <p className="k-muted-text">No questions match this drill. Pick another format or objective.</p>
        </section>
      )}
    </div>
  );
}
