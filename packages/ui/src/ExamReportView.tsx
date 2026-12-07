import { useMemo, useState } from "react";
import { IS_PBQ, TYPE_LABEL, type ExamSession, type Pack } from "@kenning/core";
import { CelebrationBurst } from "./Celebration.tsx";
import { ChevronLeftIcon, ChevronRightIcon, FlagIcon, PlayIcon } from "./Icons.tsx";
import { ItemView } from "./ItemView.tsx";
import { BarStrip, Button, ScoreRing, Segmented, StatusBadge } from "./Primitives.tsx";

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
  // Open on what went wrong: that is what the report is read for.
  const firstMissed = report?.items.find((r) => !r.grade.correct);
  const [filter, setFilter] = useState<ReviewFilter>(firstMissed ? "missed" : "all");
  const [selectedItemId, setSelectedItemId] = useState<string | null>(
    (firstMissed ?? report?.items[0])?.itemId ?? null,
  );

  const itemsById = useMemo(() => new Map(pack.items.map((i) => [i.id, i])), [pack]);

  if (!report) {
    return (
      <section className="k-report">
        <div className="k-report-section">
          <p className="k-muted-text">This exam session has not been scored yet.</p>
        </div>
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
  const activePos = activeResult ? filteredItems.indexOf(activeResult) : -1;
  const step = (delta: number) => {
    const next = filteredItems[activePos + delta];
    if (next) setSelectedItemId(next.itemId);
  };

  return (
    <div className="k-report">
      <header className={`k-report-hero ${report.passed ? "is-celebrate" : ""}`}>
        <CelebrationBurst active={report.passed} triggerKey={session.id} tone="emerald" count={32} spread={1.25} />
        <div className="k-report-ring">
          <ScoreRing
            score={report.estimatedScaledScore}
            min={report.scaleMin}
            max={report.scaleMax}
            pass={report.passingScore}
            size={200}
          />
        </div>

        <div className="k-report-summary">
          <div className="k-report-status-row">
            <StatusBadge
              status={report.passed ? "correct" : "incorrect"}
              label={report.passed ? "Estimated pass" : "Below passing"}
            />
            <span className="k-muted-text tabular">Passing threshold {report.passingScore}/{report.scaleMax}</span>
          </div>

          <dl className="k-report-metrics">
            <div>
              <dt>Raw score</dt>
              <dd className="tabular">{Math.round(report.rawScore * 100)}%</dd>
            </div>
            <div>
              <dt>Correct</dt>
              <dd className="tabular">
                {report.correctCount} / {report.totalItems}
              </dd>
            </div>
            <div>
              <dt>Answered</dt>
              <dd className="tabular">
                {report.answeredCount} / {report.totalItems}
              </dd>
            </div>
            <div>
              <dt>Time used</dt>
              <dd className="tabular">{formatDuration(report.totalTimeSeconds)}</dd>
            </div>
          </dl>

          <p className="k-report-note">
            Scaled score is an estimate; exam vendors do not publish their exact scaling formula.
          </p>
        </div>

        <div className="k-report-actions">
          {onStartNew && (
            <Button variant="primary" icon={<PlayIcon size={14} />} onClick={onStartNew}>
              New exam sim
            </Button>
          )}
          {onBack && (
            <Button variant="secondary" icon={<ChevronLeftIcon size={14} />} onClick={onBack}>
              Exam history
            </Button>
          )}
        </div>
      </header>

      <section className="k-report-section">
        <h2>By domain</h2>
        <table className="k-table">
          <thead>
            <tr>
              <th scope="col">Domain</th>
              <th scope="col">Weight</th>
              <th scope="col">Items</th>
              <th scope="col">Score</th>
            </tr>
          </thead>
          <tbody>
            {report.byDomain.map((d) => (
              <tr key={d.domainId}>
                <td>
                  <strong className="tabular">{d.domainId}.0</strong> {d.title}
                </td>
                <td className="tabular">{Math.round(d.weight * 100)}%</td>
                <td className="tabular">
                  {d.itemCount === 0 ? "–" : `${d.correctCount}/${d.itemCount}`}
                </td>
                <td>
                  {d.itemCount === 0 ? (
                    <span className="k-muted-text">No items</span>
                  ) : (
                    <div className="k-bar-cell">
                      <BarStrip
                        value={d.scorePct / 100}
                        segments={20}
                        tone={d.scorePct >= 75 ? "emerald" : d.scorePct >= 55 ? "amber" : "rose"}
                      />
                      <span className="tabular k-bar-pct">{d.scorePct}%</span>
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
          <h2>By question type</h2>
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
                  <td className="tabular">
                    {t.correctCount}/{t.itemCount}
                  </td>
                  <td className="tabular">{t.scorePct}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className="k-report-section">
          <h2>By objective</h2>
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
                      <strong className="tabular">{o.objectiveId}</strong> {o.title}
                    </td>
                    <td className="tabular">
                      {o.correctCount}/{o.itemCount}
                    </td>
                    <td className="tabular">{o.scorePct}%</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </section>
      </div>

      <section className="k-report-section">
        <div className="k-section-head">
          <h2>Question review</h2>
          <Segmented
            size="sm"
            label="Filter reviewed items"
            value={filter}
            onChange={setFilter}
            options={[
              { value: "all", label: `All (${report.items.length})` },
              { value: "missed", label: `Missed (${report.items.filter((r) => !r.grade.correct).length})` },
              { value: "flagged", label: `Flagged (${report.items.filter((r) => r.flagged).length})` },
              { value: "pbq", label: `PBQs (${report.items.filter((r) => IS_PBQ[r.type]).length})` },
            ]}
          />
        </div>

        <div className="k-review-strip">
          {filteredItems.map((r) => {
            const qNum = report.items.findIndex((x) => x.itemId === r.itemId) + 1;
            const active = activeResult?.itemId === r.itemId;
            return (
              <button
                key={r.itemId}
                type="button"
                className={`k-q-chip tabular ${r.grade.correct ? "k-chip-pass" : "k-chip-fail"} ${active ? "k-chip-active" : ""}`}
                onClick={() => setSelectedItemId(r.itemId)}
                title={`Q${qNum} · ${TYPE_LABEL[r.type]} · Objective ${r.objectives.join(", ")}`}
              >
                <span>Q{qNum}</span>
                {IS_PBQ[r.type] && <small>PBQ</small>}
                {r.flagged && <FlagIcon size={12} />}
              </button>
            );
          })}
        </div>

        {activeItem && activeResult ? (
          <div className="k-review-detail">
            <div className="k-review-meta-row">
              <p className="k-review-meta tabular">
                Question {report.items.findIndex((x) => x.itemId === activeResult.itemId) + 1} · Time spent{" "}
                {formatDuration(Math.round(activeResult.elapsedMs / 1000))}
                {activeResult.flagged ? " · Flagged for review" : ""}
              </p>
              <div className="k-review-step">
                <button
                  type="button"
                  className="k-icon-btn"
                  aria-label="Previous question"
                  disabled={activePos <= 0}
                  onClick={() => step(-1)}
                >
                  <ChevronLeftIcon size={15} />
                </button>
                <span className="k-muted-text tabular">
                  {activePos + 1} of {filteredItems.length}
                </span>
                <button
                  type="button"
                  className="k-icon-btn"
                  aria-label="Next question"
                  disabled={activePos >= filteredItems.length - 1}
                  onClick={() => step(1)}
                >
                  <ChevronRightIcon size={15} />
                </button>
              </div>
            </div>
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
