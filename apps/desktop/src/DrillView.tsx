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
import { ItemView } from "@kenning/ui";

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
    <div className="drill-page">
      <header className="mastery-head">
        <div>
          <h2>Drill Mode · {exam.code}</h2>
          <p className="k-muted-text">
            Pick one PBQ archetype or objective and rep it back-to-back. Enable auto-variant to shuffle choices and re-roll
            firewall IPs on repeat reps.
          </p>
        </div>
        <div className="mastery-totals">
          <span>
            <strong>{stats.total}</strong> reps
          </span>
          <span>
            <strong>{accuracy === null ? "—" : `${accuracy}%`}</strong> accuracy
          </span>
          <span>
            <strong>{stats.streak}</strong> streak
          </span>
        </div>
      </header>

      <section className="exam-card drill-controls">
        <div className="k-pill-group">
          <button
            type="button"
            className={mode === "type" ? "k-pill k-pill-active" : "k-pill"}
            onClick={() => {
              setMode("type");
              resetDrill();
            }}
          >
            Drill by format / PBQ
          </button>
          <button
            type="button"
            className={mode === "objective" ? "k-pill k-pill-active" : "k-pill"}
            onClick={() => {
              setMode("objective");
              resetDrill();
            }}
          >
            Drill by objective
          </button>
        </div>

        <div className="noai-row">
          {mode === "type" ? (
            <label>
              Item type / PBQ archetype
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
            <label>
              Objective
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

          <label className="exam-checkbox">
            <input type="checkbox" checked={autoVariant} onChange={(e) => setAutoVariant(e.target.checked)} />
            <span>Auto-variant on repeat reps (shuffle choices / re-roll firewall subnets)</span>
          </label>
        </div>
      </section>

      {currentItem ? (
        <section className="review-active">
          <div className="review-card-meta">
            <span>
              Rep #{rep + 1} · Pool size: <strong>{pool.length}</strong>
              {autoVariant && rep > 0 ? " · Variant" : ""}
            </span>
            <button
              type="button"
              className={graded ? "k-primary k-inline-btn" : undefined}
              onClick={nextRep}
            >
              {graded ? "Next rep →" : "Skip →"}
            </button>
          </div>
          <ItemView
            key={`drill-${currentItem.id}-${rep}`}
            item={currentItem}
            onGraded={(g, r) => void handleGraded(g, r)}
          />
        </section>
      ) : (
        <section className="exam-card">
          <p className="k-muted-text">No items in this drill selection.</p>
        </section>
      )}
    </div>
  );
}
