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
  const [trail, setTrail] = useState<boolean[]>([]);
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
    setTrail([]);
    setStats({ total: 0, correct: 0, streak: 0 });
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
    setTrail((t) => [...t, g.correct].slice(-20));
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
        <section className="stage-active">
          <div className="stage-line">
            <span className="drill-rep-count tabular">
              Rep <strong>{rep + 1}</strong>
            </span>
            <span className="drill-trail" aria-label={`${stats.correct} of ${stats.total} right`}>
              {trail.map((ok, i) => (
                <span key={i} className={`drill-trail-mark ${ok ? "is-right" : "is-wrong"}`} />
              ))}
            </span>
            <span className="drill-score tabular">
              {stats.total === 0
                ? "No reps yet"
                : `${stats.correct} of ${stats.total} right${stats.streak > 1 ? `, ${stats.streak} in a row` : ""}`}
            </span>
            {autoVariant && rep > 0 && <StatusBadge status="info" label="Variant" />}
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
          <p className="k-muted-text">No questions match this drill. Pick another format or objective.</p>
        </section>
      )}
    </div>
  );
}
