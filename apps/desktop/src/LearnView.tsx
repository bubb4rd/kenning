import { useMemo, useRef, useState } from "react";
import {
  IS_PBQ,
  normalizeObjectiveId,
  TYPE_LABEL,
  type AnyResponse,
  type Grade,
  type Item,
  type ObjectiveMastery,
  type Pack,
} from "@kenning/core";
import type { Repository } from "@kenning/storage";
import { ItemView } from "@kenning/ui";

type LearnStage = "walkthrough" | "recall" | "applied" | "done";

const RECALL_TYPES = new Set<Item["type"]>(["flashcard", "short_answer", "tf"]);

export function LearnView({
  pack,
  examCode,
  masteries,
  repo,
  onGraded,
}: {
  pack: Pack;
  examCode: string;
  masteries: ObjectiveMastery[];
  repo: Repository;
  onGraded: () => Promise<void>;
}) {
  const exam = pack.exams.find((e) => e.code === examCode) ?? pack.exams[0]!;
  const masteryByObj = useMemo(() => new Map(masteries.map((m) => [m.objectiveId, m])), [masteries]);

  const [objectiveId, setObjectiveId] = useState(exam.objectives[0]!.id);
  const [stage, setStage] = useState<LearnStage>("walkthrough");
  const [recallIndex, setRecallIndex] = useState(0);
  const [gradedCurrent, setGradedCurrent] = useState(false);
  const [sessionScores, setSessionScores] = useState<number[]>([]);
  const openedAt = useRef(Date.now());

  const objective = exam.objectives.find((o) => o.id === objectiveId) ?? exam.objectives[0]!;

  const { concepts, takeaways, recallItems, appliedItem } = useMemo(() => {
    const objItems = pack.items.filter((i) =>
      i.objectives.some((ref) => normalizeObjectiveId(exam, ref) === objective.id),
    );
    const conceptList = [...new Set(objItems.flatMap((i) => i.concepts))];
    const notes = [...new Set(objItems.map((i) => i.explanation))].slice(0, 5);

    const recall = objItems
      .filter((i) => RECALL_TYPES.has(i.type))
      .sort((a, b) => a.difficulty - b.difficulty)
      .slice(0, 3);

    // Pick an applied PBQ first, else a scenario MCQ, as the capstone check.
    const pbqs = objItems.filter((i) => IS_PBQ[i.type]);
    const mcqs = objItems.filter((i) => i.type === "mcq.single" || i.type === "mcq.multi");
    const applied = pbqs[0] ?? mcqs[0] ?? objItems[0] ?? null;

    // If an objective has no dedicated flashcard/T/F/short_answer, use up to 2 non-applied items for warm-up recall.
    const warmup =
      recall.length > 0
        ? recall
        : objItems.filter((i) => i.id !== applied?.id).slice(0, 2);

    return { concepts: conceptList, takeaways: notes, recallItems: warmup, appliedItem: applied };
  }, [pack, exam, objective.id]);

  const selectObjective = (nextId: string) => {
    setObjectiveId(nextId);
    setStage("walkthrough");
    setRecallIndex(0);
    setGradedCurrent(false);
    setSessionScores([]);
    openedAt.current = Date.now();
  };

  const recordItemGrade = async (item: Item, g: Grade, response: AnyResponse) => {
    const elapsedMs = Math.max(0, Date.now() - openedAt.current);
    await repo.recordResponse({
      pack,
      examCode: exam.code,
      item,
      mode: "practice",
      response,
      grade: g,
      elapsedMs,
    });
    setSessionScores((s) => [...s, g.score]);
    setGradedCurrent(true);
    await onGraded();
  };

  const advanceFromWalkthrough = () => {
    setGradedCurrent(false);
    openedAt.current = Date.now();
    if (recallItems.length > 0) {
      setRecallIndex(0);
      setStage("recall");
    } else if (appliedItem) {
      setStage("applied");
    } else {
      setStage("done");
    }
  };

  const advanceFromRecall = () => {
    setGradedCurrent(false);
    openedAt.current = Date.now();
    if (recallIndex + 1 < recallItems.length) {
      setRecallIndex(recallIndex + 1);
    } else if (appliedItem) {
      setStage("applied");
    } else {
      setStage("done");
    }
  };

  const avgScore =
    sessionScores.length > 0
      ? Math.round((sessionScores.reduce((a, b) => a + b, 0) / sessionScores.length) * 100)
      : null;

  const nextObjective = useMemo(() => {
    const idx = exam.objectives.findIndex((o) => o.id === objective.id);
    return exam.objectives[(idx + 1) % exam.objectives.length];
  }, [exam.objectives, objective.id]);

  return (
    <div className="learn-page">
      <header className="mastery-head">
        <div>
          <h2>Learn Mode · {exam.code}</h2>
          <p className="k-muted-text">
            Structured lesson flow for new material: Concept walkthrough → Recall checks → Applied challenge.
          </p>
        </div>
        <label className="learn-picker">
          Objective
          <select value={objective.id} onChange={(e) => selectObjective(e.target.value)}>
            {exam.objectives.map((o) => {
              const m = masteryByObj.get(o.id);
              const badge = m && m.attempts > 0 ? ` (${Math.round(m.score * 100)}%)` : " (new)";
              return (
                <option key={o.id} value={o.id}>
                  {o.id} · {o.title}
                  {badge}
                </option>
              );
            })}
          </select>
        </label>
      </header>

      <ol className="learn-stepper" aria-label="Lesson progress">
        <li className={stage === "walkthrough" ? "step-active" : "step-done"}>1. Concept walkthrough</li>
        <li
          className={
            stage === "recall"
              ? "step-active"
              : stage === "applied" || stage === "done"
                ? "step-done"
                : ""
          }
        >
          2. Recall ({recallItems.length})
        </li>
        <li className={stage === "applied" ? "step-active" : stage === "done" ? "step-done" : ""}>
          3. Applied check
        </li>
      </ol>

      {stage === "walkthrough" && (
        <section className="exam-card">
          <h3>
            {objective.id} · {objective.title}
          </h3>
          {concepts.length > 0 && (
            <div className="explain-concepts">
              <span className="k-muted-text">Concepts:</span>
              {concepts.map((c) => (
                <span key={c} className="storage-pill">
                  {c}
                </span>
              ))}
            </div>
          )}
          <div className="learn-notes">
            <strong>Core takeaways</strong>
            {takeaways.length > 0 ? (
              <ul>
                {takeaways.map((t, i) => (
                  <li key={i}>{t}</li>
                ))}
              </ul>
            ) : (
              <p className="k-muted-text">No study items are mapped to this objective yet.</p>
            )}
          </div>
          <button
            type="button"
            className="k-primary"
            disabled={recallItems.length === 0 && !appliedItem}
            onClick={advanceFromWalkthrough}
          >
            Start recall check →
          </button>
        </section>
      )}

      {stage === "recall" && recallItems[recallIndex] && (
        <section className="review-active">
          <div className="review-card-meta">
            <span>
              Recall {recallIndex + 1} of {recallItems.length} ·{" "}
              <strong>{TYPE_LABEL[recallItems[recallIndex]!.type]}</strong>
            </span>
            {gradedCurrent && (
              <button type="button" className="k-primary k-inline-btn" onClick={advanceFromRecall}>
                {recallIndex + 1 < recallItems.length ? "Next recall item →" : "Move to applied check →"}
              </button>
            )}
          </div>
          <ItemView
            key={`learn-recall-${recallItems[recallIndex]!.id}`}
            item={recallItems[recallIndex]!}
            onGraded={(g, r) => void recordItemGrade(recallItems[recallIndex]!, g, r)}
          />
        </section>
      )}

      {stage === "applied" && appliedItem && (
        <section className="review-active">
          <div className="review-card-meta">
            <span>
              Applied challenge · <strong>{TYPE_LABEL[appliedItem.type]}</strong>
            </span>
            {gradedCurrent && (
              <button type="button" className="k-primary k-inline-btn" onClick={() => setStage("done")}>
                Finish lesson →
              </button>
            )}
          </div>
          <ItemView
            key={`learn-applied-${appliedItem.id}`}
            item={appliedItem}
            onGraded={(g, r) => void recordItemGrade(appliedItem, g, r)}
          />
        </section>
      )}

      {stage === "done" && (
        <section className="exam-card">
          <h3>Lesson complete · {objective.id} {objective.title}</h3>
          <p className="k-muted-text">
            Completed {sessionScores.length} check{sessionScores.length === 1 ? "" : "s"}
            {avgScore !== null ? ` · Session average: ${avgScore}%` : ""}. Mastery and FSRS review schedules are updated.
          </p>
          <div className="explain-actions">
            <button type="button" onClick={() => selectObjective(objective.id)}>
              Repeat lesson
            </button>
            {nextObjective && (
              <button
                type="button"
                className="k-primary k-inline-btn"
                onClick={() => selectObjective(nextObjective.id)}
              >
                Next: {nextObjective.id} {nextObjective.title} →
              </button>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
