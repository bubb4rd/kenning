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
import {
  Button,
  CheckCircleIcon,
  ChevronRightIcon,
  ItemView,
  PlayIcon,
  RefreshIcon,
} from "@kenning/ui";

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

    const pbqs = objItems.filter((i) => IS_PBQ[i.type]);
    const mcqs = objItems.filter((i) => i.type === "mcq.single" || i.type === "mcq.multi");
    const applied = pbqs[0] ?? mcqs[0] ?? objItems[0] ?? null;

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

  const walkthroughDone = stage !== "walkthrough";
  const recallDone = stage === "applied" || stage === "done";
  const appliedDone = stage === "done";

  return (
    <div className="stack-page">
      <header className="screen-head">
        <div>
          <h1 className="screen-title">Learn</h1>
          <p className="screen-sub">
            {exam.code} · Walkthrough, recall checks, and an applied challenge per objective.
          </p>
        </div>
        <label className="field-label">
          <span>Objective</span>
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
        <li className={stage === "walkthrough" ? "step-active" : "step-done"}>
          {walkthroughDone && <CheckCircleIcon size={15} />}
          <span className="tabular">1. Concept walkthrough</span>
        </li>
        <li className={stage === "recall" ? "step-active" : recallDone ? "step-done" : ""}>
          {recallDone && <CheckCircleIcon size={15} />}
          <span className="tabular">2. Recall ({recallItems.length})</span>
        </li>
        <li className={stage === "applied" ? "step-active" : appliedDone ? "step-done" : ""}>
          {appliedDone && <CheckCircleIcon size={15} />}
          <span>3. Applied check</span>
        </li>
      </ol>

      {stage === "walkthrough" && (
        <section className="sheet">
          <h2 className="sheet-title">
            <span className="tabular">{objective.id}</span> · {objective.title}
          </h2>
          {concepts.length > 0 && (
            <div className="concept-row">
              {concepts.map((c) => (
                <span key={c} className="concept-tag">
                  {c}
                </span>
              ))}
            </div>
          )}
          <div className="learn-notes">
            <strong>Core takeaways</strong>
            {takeaways.length > 0 ? (
              <ul className="learn-notes-list">
                {takeaways.map((t, i) => (
                  <li key={i}>{t}</li>
                ))}
              </ul>
            ) : (
              <p className="k-muted-text">No study items are mapped to this objective yet.</p>
            )}
          </div>
          <Button
            variant="primary"
            icon={<PlayIcon size={14} />}
            disabled={recallItems.length === 0 && !appliedItem}
            onClick={advanceFromWalkthrough}
          >
            Start recall check
          </Button>
        </section>
      )}

      {stage === "recall" && recallItems[recallIndex] && (
        <section className="stage-active">
          <div className="stage-meta-bar">
            <span className="tabular">
              Recall {recallIndex + 1} of {recallItems.length} ·{" "}
              <strong>{TYPE_LABEL[recallItems[recallIndex]!.type]}</strong>
            </span>
            {gradedCurrent && (
              <Button variant="primary" size="sm" icon={<ChevronRightIcon size={14} />} onClick={advanceFromRecall}>
                {recallIndex + 1 < recallItems.length ? "Next recall item" : "Move to applied check"}
              </Button>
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
        <section className="stage-active">
          <div className="stage-meta-bar">
            <span>
              Applied challenge · <strong>{TYPE_LABEL[appliedItem.type]}</strong>
            </span>
            {gradedCurrent && (
              <Button variant="primary" size="sm" icon={<CheckCircleIcon size={14} />} onClick={() => setStage("done")}>
                Finish lesson
              </Button>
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
        <section className="sheet">
          <h2 className="sheet-title">
            Lesson complete · {objective.id} {objective.title}
          </h2>
          <p className="k-muted-text" style={{ marginBottom: 16 }}>
            Completed <span className="tabular">{sessionScores.length}</span> check
            {sessionScores.length === 1 ? "" : "s"}
            {avgScore !== null ? ` · Session average ${avgScore}%` : ""}. Mastery and FSRS schedules updated.
          </p>
          <div className="form-actions">
            <Button variant="secondary" icon={<RefreshIcon size={14} />} onClick={() => selectObjective(objective.id)}>
              Repeat lesson
            </Button>
            {nextObjective && (
              <Button
                variant="primary"
                icon={<ChevronRightIcon size={14} />}
                onClick={() => selectObjective(nextObjective.id)}
              >
                Next: {nextObjective.id} {nextObjective.title}
              </Button>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
