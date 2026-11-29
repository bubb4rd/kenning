import { useMemo, useRef, useState } from "react";
import {
  createItemVariant,
  normalizeObjectiveId,
  primaryDomainForItem,
  TYPE_LABEL,
  type AnyResponse,
  type Grade,
  type ItemType,
  type Pack,
} from "@kenning/core";
import type { Repository } from "@kenning/storage";
import {
  Button,
  ChevronRightIcon,
  ItemView,
  LayersIcon,
  Segmented,
  StatusBadge,
  Switch,
  TargetIcon,
} from "@kenning/ui";

export function DrillView({
  pack,
  examCode,
  repo,
  onGraded,
}: {
  pack: Pack;
  examCode: string;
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
  const openedAt = useRef(Date.now());

  const pool = useMemo(() => {
    if (mode === "type") return examItems.filter((i) => i.type === selectedType);
    return examItems.filter((i) =>
      i.objectives.some((ref) => normalizeObjectiveId(exam, ref) === selectedObjective),
    );
  }, [examItems, exam, mode, selectedType, selectedObjective]);

  const currentItem = useMemo(() => {
    if (pool.length === 0) return null;
    const base = pool[rep % pool.length]!;
    return autoVariant && rep > 0 ? createItemVariant(base, 1000 + rep * 37) : base;
  }, [pool, rep, autoVariant]);

  const resetDrill = () => {
    setRep(0);
    setGraded(false);
    openedAt.current = Date.now();
  };

  const handleGraded = async (g: Grade, response: AnyResponse) => {
    if (!currentItem) return;
    const elapsedMs = Math.max(0, Date.now() - openedAt.current);
    await repo.recordResponse({
      pack,
      examCode: exam.code,
      item: currentItem,
      mode: "drill",
      response,
      grade: g,
      elapsedMs,
    });
    setGraded(true);
    setStats((s) => ({
      total: s.total + 1,
      correct: s.correct + (g.correct ? 1 : 0),
      streak: g.correct ? s.streak + 1 : 0,
    }));
    await onGraded();
  };

  const nextRep = () => {
    setRep((r) => r + 1);
    setGraded(false);
    openedAt.current = Date.now();
  };

  const accuracy = stats.total > 0 ? Math.round((stats.correct / stats.total) * 100) : null;

  return (
    <div className="stack-page">
      <header className="screen-head">
        <div>
          <h1 className="screen-title">Drill</h1>
          <p className="screen-sub">
            {exam.code} · Repeat one PBQ archetype or objective back-to-back with automatic variants.
          </p>
        </div>
        <div className="head-stats tabular">
          <span>
            <strong>{stats.total}</strong> reps
          </span>
          <span>
            <strong>{accuracy === null ? "–" : `${accuracy}%`}</strong> accuracy
          </span>
          <span>
            <strong>{stats.streak}</strong> streak
          </span>
        </div>
      </header>

      <section className="sheet drill-controls">
        <div>
          <Segmented
            label="Drill focus"
            value={mode}
            onChange={(next) => {
              setMode(next);
              resetDrill();
            }}
            options={[
              { value: "type", label: "By format / PBQ", icon: <LayersIcon size={14} /> },
              { value: "objective", label: "By objective", icon: <TargetIcon size={14} /> },
            ]}
          />
        </div>

        <div className="form-grid-2">
          {mode === "type" ? (
            <label className="field-label">
              <span>Item type / PBQ archetype</span>
              <select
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
            </label>
          ) : (
            <label className="field-label">
              <span>Objective</span>
              <select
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
                      {o.id} · {o.title} ({cnt})
                    </option>
                  );
                })}
              </select>
            </label>
          )}

          <div className="field-label" style={{ justifyContent: "flex-end" }}>
            <span>Variants</span>
            <div className="switch-row" onClick={() => setAutoVariant((v) => !v)}>
              <Switch checked={autoVariant} onChange={setAutoVariant} label="Auto-variant on repeat reps" />
              <span>Shuffle choices and re-roll firewall subnets on repeat reps</span>
            </div>
          </div>
        </div>
      </section>

      {currentItem ? (
        <section className="stage-active">
          <div className="stage-meta-bar">
            <span className="tabular" style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              <span>
                Rep #{rep + 1} · Pool <strong>{pool.length}</strong>
              </span>
              {autoVariant && rep > 0 && <StatusBadge status="info" label="Variant" />}
            </span>
            <Button
              variant={graded ? "primary" : "secondary"}
              size="sm"
              icon={<ChevronRightIcon size={14} />}
              onClick={nextRep}
            >
              {graded ? "Next rep" : "Skip"}
            </Button>
          </div>
          <ItemView
            key={`drill-${currentItem.id}-${rep}`}
            item={currentItem}
            onGraded={(g, r) => void handleGraded(g, r)}
          />
        </section>
      ) : (
        <section className="sheet">
          <p className="k-muted-text">No items in this drill selection.</p>
        </section>
      )}
    </div>
  );
}
