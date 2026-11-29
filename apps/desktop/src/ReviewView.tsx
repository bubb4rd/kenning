import { useMemo, useRef, useState } from "react";
import {
  createItemVariant,
  isReviewDue,
  primaryDomainForItem,
  TYPE_LABEL,
  type AnyResponse,
  type Grade,
  type Pack,
  type ReviewCard,
} from "@kenning/core";
import type { Repository } from "@kenning/storage";
import { Button, CheckCircleIcon, ChevronRightIcon, ItemView, StatusBadge } from "@kenning/ui";

function formatDue(iso: string): string {
  const diffMs = Date.parse(iso) - Date.now();
  if (diffMs <= 0) return "Due now";
  const mins = Math.round(diffMs / 60_000);
  if (mins < 60) return `In ${mins}m`;
  const hrs = Math.round(mins / 60);
  if (hrs < 48) return `In ${hrs}h`;
  return `In ${Math.round(hrs / 24)}d`;
}

export function ReviewView({
  pack,
  examCode,
  repo,
  schedule,
  onReviewed,
}: {
  pack: Pack;
  examCode: string;
  repo: Repository;
  schedule: ReviewCard[];
  onReviewed: () => Promise<void>;
}) {
  const exam = pack.exams.find((e) => e.code === examCode) ?? pack.exams[0]!;
  const itemsById = useMemo(() => new Map(pack.items.map((i) => [i.id, i])), [pack]);

  const examCards = useMemo(
    () =>
      schedule.filter((c) => {
        const item = itemsById.get(c.itemId);
        return item ? primaryDomainForItem(exam, item) !== null : false;
      }),
    [schedule, itemsById, exam],
  );

  const dueCards = useMemo(() => examCards.filter((c) => isReviewDue(c)), [examCards]);
  const [activeItemId, setActiveItemId] = useState<string | null>(dueCards[0]?.itemId ?? null);
  const [gradedCurrent, setGradedCurrent] = useState(false);
  const openedAt = useRef(Date.now());

  const currentCard =
    dueCards.find((c) => c.itemId === activeItemId) ??
    (gradedCurrent ? examCards.find((c) => c.itemId === activeItemId) : dueCards[0]) ??
    null;
  const currentItem = currentCard ? itemsById.get(currentCard.itemId) : null;
  const isVariantRequeue = Boolean(
    currentCard &&
      currentItem &&
      currentCard.lapses > 0 &&
      currentItem.type !== "flashcard" &&
      currentItem.type !== "short_answer" &&
      currentItem.type !== "tf",
  );
  const renderedItem = useMemo(() => {
    if (!currentItem || !currentCard || !isVariantRequeue) return currentItem;
    const seed = currentCard.reps * 31 + currentCard.lapses * 97 + 13;
    return createItemVariant(currentItem, seed);
  }, [currentItem, currentCard, isVariantRequeue]);

  const handleGraded = async (g: Grade, response: AnyResponse) => {
    if (!currentItem) return;
    const elapsedMs = Math.max(0, Date.now() - openedAt.current);
    await repo.recordResponse({
      pack,
      examCode: exam.code,
      item: currentItem,
      mode: "review",
      response,
      grade: g,
      elapsedMs,
    });
    setGradedCurrent(true);
    await onReviewed();
  };

  const goNext = () => {
    const next = dueCards.find((c) => c.itemId !== currentCard?.itemId) ?? dueCards[0] ?? null;
    setActiveItemId(next?.itemId ?? null);
    setGradedCurrent(false);
    openedAt.current = Date.now();
  };

  return (
    <div className="stack-page">
      <header className="screen-head">
        <div>
          <h1 className="screen-title">Spaced review</h1>
          <p className="screen-sub">
            {exam.code} · FSRS scheduling brings back missed items quickly and spaces mastered ones further apart.
          </p>
        </div>
        <div className="head-stats tabular">
          <span>
            <strong>{dueCards.length}</strong> due now
          </span>
          <span>
            <strong>{examCards.length}</strong> tracked
          </span>
        </div>
      </header>

      {renderedItem && currentCard ? (
        <section className="stage-active">
          <div className="stage-meta-bar">
            <span className="tabular" style={{ display: "inline-flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <span>
                Stability <strong>{currentCard.stability}d</strong> · Reps <strong>{currentCard.reps}</strong> · Lapses{" "}
                <strong>{currentCard.lapses}</strong>
              </span>
              {isVariantRequeue && (
                <StatusBadge
                  status="learning"
                  label="Variant · re-queued after miss"
                  title="Missed applied items return as shuffled or re-parameterized variants"
                />
              )}
            </span>
            {gradedCurrent && (
              <Button variant="primary" size="sm" icon={<ChevronRightIcon size={14} />} onClick={goNext}>
                {dueCards.length > 0 ? "Next due card" : "Finish queue"}
              </Button>
            )}
          </div>
          <ItemView
            key={`${renderedItem.id}-${currentCard.reps}-${currentCard.lapses}`}
            item={renderedItem}
            onGraded={(g, r) => void handleGraded(g, r)}
          />
        </section>
      ) : (
        <section className="sheet">
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
            <CheckCircleIcon size={18} />
            <h2 className="sheet-title" style={{ margin: 0 }}>
              You are caught up
            </h2>
          </div>
          <p className="k-muted-text">
            {examCards.length === 0
              ? "Practice or complete an exam simulation first. Every graded attempt feeds your FSRS review queue automatically."
              : "No cards are due right now. Upcoming scheduled reviews appear below."}
          </p>
        </section>
      )}

      {examCards.length > 0 && (
        <section className="sheet">
          <h2 className="sheet-title">Scheduled cards</h2>
          <table className="k-table">
            <thead>
              <tr>
                <th scope="col">Item</th>
                <th scope="col">Type</th>
                <th scope="col">Stability</th>
                <th scope="col">Reps / Lapses</th>
                <th scope="col">Next due</th>
              </tr>
            </thead>
            <tbody>
              {examCards.slice(0, 20).map((c) => {
                const it = itemsById.get(c.itemId);
                const due = isReviewDue(c);
                return (
                  <tr key={c.itemId}>
                    <td>
                      <code>{c.itemId}</code>
                    </td>
                    <td>{it ? TYPE_LABEL[it.type] : "–"}</td>
                    <td className="tabular">{c.stability}d</td>
                    <td className="tabular">
                      {c.reps} / {c.lapses}
                    </td>
                    <td>
                      {due ? (
                        <StatusBadge status="due" label="Due now" />
                      ) : (
                        <span className="k-muted-text tabular">{formatDue(c.dueAt)}</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}
