import { useLayoutEffect, useRef, useState } from "react";
import { itemPrompt } from "@kenning/core";
import { Button, CheckIcon, ChevronRightIcon, CloseIcon, ItemView, RefreshIcon, SparkleIcon } from "@kenning/ui";
import type { PracticeActiveSession } from "./PracticeView.tsx";

export function PracticeRecap({
  session,
  examCode,
  onRetry,
  onDone,
  onShuffle,
  onSetup,
}: {
  session: PracticeActiveSession;
  examCode: string;
  onRetry: (ids: string[]) => void;
  onDone: () => void;
  onShuffle: () => void;
  onSetup: () => void;
}) {
  const [selected, select] = useState<number | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const detail = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const target = detail.current ?? heading.current;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "start" });
  }, [selected]);
  const attempts = session.entries.map(
    ({ item }) => session.firstAttempts?.[item.id] ?? session.sessionAttempts?.[item.id],
  );
  const missed = session.entries.flatMap(({ item }, index) =>
    (attempts[index]?.grade ?? session.sessionResults[item.id])?.correct ? [] : [{ item, index }],
  );
  const count = attempts.length;
  const correct = count - missed.length;
  const run = session.progress;
  const initial = selected === null ? null : attempts[selected];
  const percent = count > 0 ? Math.round((correct / count) * 100) : 0;

  return (
    <div className="stack-page session-recap">
      <header className="screen-head">
        <h1 className="screen-title" tabIndex={-1} ref={heading}>
          Session recap
        </h1>
        <span className="k-muted-text">{examCode}</span>
      </header>
      <section className="sheet recap-score">
        <div className="screen-head">
          <div>
            <h2>
              {correct} of {count}
            </h2>
            correct on the first try
          </div>
          <strong>{percent}%</strong>
        </div>
        <div className="recap-answers" aria-label="First attempts">
          {attempts.map((a, i) => {
            const right = (a?.grade ?? session.sessionResults[session.entries[i]!.item.id])?.correct;
            return (
              <button
                key={i}
                type="button"
                className={right ? "right" : "miss"}
                disabled={!a}
                aria-pressed={i === selected}
                aria-label={`Question ${i + 1}, ${right ? "correct" : "missed"}`}
                onClick={() => select(i === selected ? null : i)}
              >
                {right ? <CheckIcon size={16} /> : <CloseIcon size={16} />}
              </button>
            );
          })}
        </div>
      </section>
      {initial && (
        <section className="recap-inspect" ref={detail} tabIndex={-1}>
          <Button variant="quiet" onClick={() => select(null)}>
            Close question
          </Button>
          <ItemView
            key={selected}
            illustrated
            mode="review"
            item={initial.item}
            response={initial.response}
            grade={initial.grade}
          />
        </section>
      )}
      <div className="recap-grid">
        <section className="sheet">
          <h2 className="sheet-title">{missed.length ? "Worth another try" : "Perfect round"}</h2>
          {!missed.length && <p>Every question was correct on the first try.</p>}
          {missed.map(({ item, index }) => (
            <button className="recap-miss" type="button" key={item.id} onClick={() => select(index)}>
              <b>{String(index + 1).padStart(2, "0")}</b>
              <span>{itemPrompt(attempts[index]?.item ?? item)}</span>
              <ChevronRightIcon size={16} />
            </button>
          ))}
        </section>
        <section className="sheet recap-highlights">
          <h2 className="sheet-title">Highlights</h2>
          {(run?.longest ?? session.streak) > 0 ? (
            <div>
              <SparkleIcon size={24} />
              <div>
                <strong>{run?.longest ?? session.streak} correct in a row</strong>
                <p>
                  {run?.previousBest && run.longest > run.previousBest
                    ? `New best, up from ${run.previousBest}.`
                    : "Longest unassisted run this session."}
                </p>
              </div>
            </div>
          ) : (
            <p>You finished the set. Try a missed question again without hints.</p>
          )}
          {!!run?.recovered && (
            <div>
              <RefreshIcon size={22} />
              <div>
                <strong>
                  {run.recovered} earlier {run.recovered === 1 ? "miss" : "misses"} recovered
                </strong>
                <p>First try today, without hints.</p>
              </div>
            </div>
          )}
        </section>
      </div>
      <div className="practice-complete-actions">
        {!!missed.length && (
          <Button variant="primary" onClick={() => onRetry(missed.map((m) => m.item.id))}>
            Practice {missed.length} {missed.length === 1 ? "miss" : "misses"}
          </Button>
        )}
        <Button variant={missed.length ? "secondary" : "primary"} onClick={onDone}>
          Done
        </Button>
        <Button variant="secondary" onClick={onShuffle}>
          New shuffled round
        </Button>
        <Button variant="quiet" onClick={onSetup}>
          Change topics
        </Button>
      </div>
    </div>
  );
}
