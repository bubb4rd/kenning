import { useMemo, useState } from "react";
import { IS_PBQ, TYPE_LABEL, type ExamSession, type Pack } from "@kenning/core";
import { ItemView } from "./ItemView.tsx";

type ReviewFilter = "all" | "missed" | "flagged" | "pbq";

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}m ${String(s).padStart(2, "0")}s`;
}

export function ExamReportView({
  pack,
  session,
  onBack,
  onStartNew,
}: {
  pack: Pack;
  session: ExamSession;
  onBack?: () => void;
  onStartNew?: () => void;
}) {
  const report = session.report;
  const [filter, setFilter] = useState<ReviewFilter>("all");
  const [selectedItemId, setSelectedItemId] = useState<string | null>(report?.items[0]?.itemId ?? null);

  const itemsById = useMemo(() => new Map(pack.items.map((i) => [i.id, i])), [pack]);

  if (!report) {
    return (
      <section className="k-report">
        <p>This exam session has not been scored yet.</p>
      </section>
    );
  }

  const filteredItems = report.items.filter((r) => {
    if (filter === "missed") return !r.grade.correct;
    if (filter === "flagged") return r.flagged;
    if (filter === "pbq") return IS_PBQ[r.type];
    return true;
  });

  const activeResult =
    filteredItems.find((r) => r.itemId === selectedItemId) ?? filteredItems[0] ?? null;
  const activeItem = activeResult ? itemsById.get(activeResult.itemId) : null;

  return (
    <div className="k-report">
      <header className="k-report-hero">
        <div className="k-report-score-block">
          <span className={`k-status-pill ${report.passed ? "k-pass" : "k-fail"}`}>
            {report.passed ? "Estimated Pass" : "Below Passing"}
          </span>
          <div className="k-scaled-score">
            <strong>{report.estimatedScaledScore}</strong>
            <span>/ {report.scaleMax}</span>
          </div>
          <p className="k-report-note">
            Passing threshold: {report.passingScore}. <em>Estimate</em> — exam vendors do not publish their scaling formula.
          </p>
        </div>

        <dl className="k-report-metrics">
          <div>
            <dt>Raw score</dt>
            <dd>{Math.round(report.rawScore * 100)}%</dd>
          </div>
          <div>
            <dt>Correct</dt>
            <dd>
              {report.correctCount} / {report.totalItems}
            </dd>
          </div>
          <div>
            <dt>Answered</dt>
            <dd>
              {report.answeredCount} / {report.totalItems}
            </dd>
          </div>
          <div>
            <dt>Time used</dt>
            <dd>{formatDuration(report.totalTimeSeconds)}</dd>
          </div>
        </dl>

        <div className="k-report-actions">
          {onBack && (
            <button type="button" onClick={onBack}>
              Exam history
            </button>
          )}
          {onStartNew && (
            <button type="button" className="k-primary k-inline-btn" onClick={onStartNew}>
              New exam sim
            </button>
          )}
        </div>
      </header>

      <section className="k-report-section">
        <h2>Performance by Domain</h2>
        <table className="k-table">
          <thead>
            <tr>
              <th scope="col">Domain</th>
              <th scope="col">Exam weight</th>
              <th scope="col">Items</th>
              <th scope="col">Score</th>
            </tr>
          </thead>
          <tbody>
            {report.byDomain.map((d) => (
              <tr key={d.domainId}>
                <td>
                  <strong>{d.domainId}.0</strong> {d.title}
                </td>
                <td>{Math.round(d.weight * 100)}%</td>
                <td>
                  {d.itemCount === 0 ? "—" : `${d.correctCount}/${d.itemCount}`}
                </td>
                <td>
                  {d.itemCount === 0 ? (
                    <span className="k-muted-text">No items</span>
                  ) : (
                    <div className="k-bar-cell">
                      <div className="k-bar" aria-hidden="true">
                        <div
                          className={`k-bar-fill ${d.scorePct >= 75 ? "k-bar-pass" : "k-bar-fail"}`}
                          style={{ width: `${d.scorePct}%` }}
                        />
                      </div>
                      <span>{d.scorePct}%</span>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <div className="k-report-grid">
        <section className="k-report-section">
          <h2>By Item Type</h2>
          <table className="k-table">
            <thead>
              <tr>
                <th scope="col">Type</th>
                <th scope="col">Correct</th>
                <th scope="col">Score</th>
              </tr>
            </thead>
            <tbody>
              {report.byType.map((t) => (
                <tr key={t.type}>
                  <td>{t.label}</td>
                  <td>
                    {t.correctCount}/{t.itemCount}
                  </td>
                  <td>{t.scorePct}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className="k-report-section">
          <h2>By Objective</h2>
          <table className="k-table">
            <thead>
              <tr>
                <th scope="col">Objective</th>
                <th scope="col">Correct</th>
                <th scope="col">Score</th>
              </tr>
            </thead>
            <tbody>
              {[...report.byObjective]
                .sort((a, b) => a.scorePct - b.scorePct || a.objectiveId.localeCompare(b.objectiveId))
                .map((o) => (
                  <tr key={o.objectiveId}>
                    <td>
                      <strong>{o.objectiveId}</strong> {o.title}
                    </td>
                    <td>
                      {o.correctCount}/{o.itemCount}
                    </td>
                    <td>{o.scorePct}%</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </section>
      </div>

      <section className="k-report-section">
        <div className="k-section-head">
          <h2>Item Review</h2>
          <div className="k-pill-group" role="tablist" aria-label="Filter reviewed items">
            {(
              [
                ["all", `All (${report.items.length})`],
                ["missed", `Missed (${report.items.filter((r) => !r.grade.correct).length})`],
                ["flagged", `Flagged (${report.items.filter((r) => r.flagged).length})`],
                ["pbq", `PBQs (${report.items.filter((r) => IS_PBQ[r.type]).length})`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={filter === key}
                className={filter === key ? "k-pill k-pill-active" : "k-pill"}
                onClick={() => setFilter(key)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="k-review-strip">
          {filteredItems.map((r) => {
            const qNum = report.items.findIndex((x) => x.itemId === r.itemId) + 1;
            const active = activeResult?.itemId === r.itemId;
            return (
              <button
                key={r.itemId}
                type="button"
                className={`k-q-chip ${r.grade.correct ? "k-chip-pass" : "k-chip-fail"} ${active ? "k-chip-active" : ""}`}
                onClick={() => setSelectedItemId(r.itemId)}
                title={`Q${qNum} · ${TYPE_LABEL[r.type]} · Objective ${r.objectives.join(", ")}`}
              >
                <span>Q{qNum}</span>
                {IS_PBQ[r.type] && <small>PBQ</small>}
                {r.flagged && <span aria-label="Flagged">⚑</span>}
              </button>
            );
          })}
        </div>

        {activeItem && activeResult ? (
          <div className="k-review-detail">
            <p className="k-review-meta">
              Question {report.items.findIndex((x) => x.itemId === activeResult.itemId) + 1} · Time spent:{" "}
              {formatDuration(Math.round(activeResult.elapsedMs / 1000))}
              {activeResult.flagged ? " · Flagged for review" : ""}
            </p>
            <ItemView
              key={activeItem.id}
              item={activeItem}
              mode="review"
              response={session.answers[activeItem.id]}
              grade={activeResult.grade}
            />
          </div>
        ) : (
          <p className="k-muted-text">No items match this filter.</p>
        )}
      </section>
    </div>
  );
}
