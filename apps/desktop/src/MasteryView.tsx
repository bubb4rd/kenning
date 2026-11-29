import { useMemo, useState } from "react";
import {
  computeReadiness,
  normalizeObjectiveId,
  summarizeDomainMastery,
  type ExamSession,
  type ObjectiveMastery,
  type Pack,
} from "@kenning/core";
import { BarStrip, Button, PlayIcon, ScoreRing, StatusBadge } from "@kenning/ui";

const TARGET = 0.75;

export function MasteryView({
  pack,
  examCode,
  masteriesByExam,
  sessions,
  onSelectExam,
  onPracticeObjective,
}: {
  pack: Pack;
  examCode: string;
  masteriesByExam: Record<string, ObjectiveMastery[]>;
  sessions: ExamSession[];
  onSelectExam: (examCode: string) => void;
  onPracticeObjective: (objectiveId: string) => void;
}) {
  const exam = pack.exams.find((e) => e.code === examCode) ?? pack.exams[0]!;
  const masteries = masteriesByExam[exam.code] ?? [];
  const domainSummaries = useMemo(() => summarizeDomainMastery(exam, masteries), [exam, masteries]);
  const readiness = useMemo(() => computeReadiness(exam, masteries, sessions), [exam, masteries, sessions]);
  const masteryByObj = useMemo(() => new Map(masteries.map((m) => [m.objectiveId, m])), [masteries]);
  const [selectedDomainId, setSelectedDomainId] = useState<string | null>(null);

  const itemCountsByObj = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of pack.items) {
      for (const ref of item.objectives) {
        const id = normalizeObjectiveId(exam, ref);
        if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
    return counts;
  }, [pack, exam]);

  const totalAttempts = masteries.reduce((s, m) => s + m.attempts, 0);
  const attemptedObjectives = masteries.filter((m) => m.attempts > 0).length;
  const coverageRatio = exam.objectives.length > 0 ? attemptedObjectives / exam.objectives.length : 0;

  const certExams = useMemo(
    () =>
      pack.exams.map((ex) => {
        const list = masteriesByExam[ex.code] ?? [];
        const attempted = list.filter((m) => m.attempts > 0);
        const avg = attempted.length > 0 ? attempted.reduce((s, m) => s + m.score, 0) / attempted.length : null;
        const ready = attempted.length >= ex.objectives.length && (avg ?? 0) >= 0.75;
        return {
          code: ex.code,
          title: ex.title,
          passingScore: ex.blueprint.passingScore,
          attemptedCount: attempted.length,
          totalObjectives: ex.objectives.length,
          avgPct: avg === null ? null : Math.round(avg * 100),
          ready,
        };
      }),
    [pack.exams, masteriesByExam],
  );

  const visibleDomains = selectedDomainId
    ? exam.blueprint.domains.filter((d) => d.id === selectedDomainId)
    : exam.blueprint.domains;

  // Where the most exam points are being lost: blueprint weight times the gap to the target.
  const fixFirst = useMemo(() => {
    const ranked = domainSummaries
      .map((d) => ({ ...d, loss: d.weight * Math.max(0, TARGET - (d.averageScore ?? 0)) }))
      .filter((d) => d.loss > 0)
      .sort((a, b) => b.loss - a.loss);
    const top = ranked[0];
    if (!top) return null;
    const objective = exam.objectives
      .filter((o) => o.domainId === top.domainId && (itemCountsByObj.get(o.id) ?? 0) > 0)
      .map((o) => ({ o, score: masteryByObj.get(o.id)?.attempts ? masteryByObj.get(o.id)!.score : 0 }))
      .sort((a, b) => a.score - b.score)[0];
    return { domain: top, objective: objective?.o ?? null };
  }, [domainSummaries, exam.objectives, itemCountsByObj, masteryByObj]);

  const calibrated = readiness.calibrated && readiness.estimatedScore !== null;
  const gap = calibrated ? readiness.passingScore - readiness.estimatedScore! : null;

  return (
    <div className="stack-page">
      <header className="screen-head">
        <div>
          <h1 className="screen-title">Mastery</h1>
          <p className="screen-sub tabular">
            {!calibrated
              ? `${attemptedObjectives} of ${exam.objectives.length} objectives started. Not enough answers yet to estimate a score.`
              : gap! > 0
                ? `Estimated ${readiness.estimatedScore}, ${gap} short of ${readiness.passingScore}.`
                : `Estimated ${readiness.estimatedScore}, at or above the ${readiness.passingScore} pass mark.`}
          </p>
        </div>
      </header>

      <div className="mastery-hero-grid">
        <section className="sheet readiness-sheet">
          <h2 className="sheet-title readiness-title">Readiness</h2>

          {calibrated ? (
            <>
              <ScoreRing
                score={readiness.estimatedScore!}
                low={readiness.lowScore ?? undefined}
                high={readiness.highScore ?? undefined}
                min={readiness.scaleMin}
                max={readiness.scaleMax}
                pass={readiness.passingScore}
                size={212}
              />
              <p className="readiness-foot tabular">
                From {readiness.completedSims} simulation{readiness.completedSims === 1 ? "" : "s"} and {totalAttempts}{" "}
                answers. The range narrows as you cover more objectives.
              </p>
            </>
          ) : (
            <div className="uncalibrated-box">
              <span className="uncalibrated-score tabular">– / {exam.blueprint.scale.max}</span>
              <div style={{ width: "100%", display: "flex", alignItems: "center", gap: 8 }}>
                <BarStrip value={coverageRatio} segments={16} tone="cobalt" />
                <span className="k-muted-text tabular">{Math.round(coverageRatio * 100)}%</span>
              </div>
              <p className="readiness-foot">{readiness.reason}</p>
            </div>
          )}
        </section>

        <section className="sheet domain-map-sheet">
          <div className="k-section-head" style={{ marginBottom: 0 }}>
            <h2 className="sheet-title" style={{ margin: 0 }}>
              By domain
            </h2>
            <span className="domain-legend k-muted-text">
              <span className="domain-legend-tick" aria-hidden="true" /> {Math.round(TARGET * 100)}% target
            </span>
          </div>

          <ul className="domain-rows">
            {domainSummaries.map((d) => {
              const pct = d.averageScore === null ? null : Math.round(d.averageScore * 100);
              const tone = pct === null ? "" : pct >= 75 ? "is-good" : pct >= 55 ? "is-mid" : "is-low";
              const isSelected = selectedDomainId === d.domainId;
              const isFix = fixFirst?.domain.domainId === d.domainId;
              return (
                <li key={d.domainId}>
                  <button
                    type="button"
                    className={`domain-row ${isSelected ? "is-selected" : ""}`}
                    aria-pressed={isSelected}
                    onClick={() => setSelectedDomainId(isSelected ? null : d.domainId)}
                  >
                    <span className="domain-row-name">
                      <span className="tabular domain-row-id">{d.domainId}.0</span> {d.title}
                      {isFix && <span className="domain-row-fix">Fix first</span>}
                    </span>
                    <span className="domain-row-weight tabular">{Math.round(d.weight * 100)}% of exam</span>
                    <span
                      className="domain-row-bar"
                      role="meter"
                      aria-label={`${d.title} mastery`}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={pct ?? 0}
                      aria-valuetext={pct === null ? "Not started" : `${pct}%, target ${Math.round(TARGET * 100)}%`}
                    >
                      <span className={`domain-row-fill ${tone}`} style={{ width: `${pct ?? 0}%` }} />
                      <span className="domain-row-target" style={{ left: `${TARGET * 100}%` }} />
                    </span>
                    <span className={`domain-row-pct tabular ${tone}`}>{pct === null ? "–" : `${pct}%`}</span>
                  </button>
                </li>
              );
            })}
          </ul>

          {fixFirst && (
            <div className="fix-first">
              <p>
                <strong>
                  {fixFirst.domain.domainId}.0 {fixFirst.domain.title}
                </strong>{" "}
                is {Math.round(fixFirst.domain.weight * 100)}% of the exam
                {fixFirst.domain.averageScore === null
                  ? " and you haven't started it."
                  : ` and you're at ${Math.round(fixFirst.domain.averageScore * 100)}%.`}
                {fixFirst.objective && (
                  <>
                    {" "}
                    Weakest objective: <span className="tabular">{fixFirst.objective.id}</span> {fixFirst.objective.title}.
                  </>
                )}
              </p>
              {fixFirst.objective && (
                <Button
                  variant="primary"
                  size="sm"
                  icon={<PlayIcon size={12} />}
                  onClick={() => onPracticeObjective(fixFirst.objective!.id)}
                >
                  Practice {fixFirst.objective.id}
                </Button>
              )}
            </div>
          )}
        </section>
      </div>

      {pack.exams.length > 1 && (
        <section className="sheet">
          <div className="k-section-head">
            <h2 className="sheet-title" style={{ margin: 0 }}>
              {pack.certification.name} multi-exam readiness
            </h2>
            <StatusBadge
              status={certExams.every((e) => e.ready) ? "mastered" : "learning"}
              label={certExams.every((e) => e.ready) ? "All exams ready" : "Requires all exams"}
            />
          </div>
          <div className="cert-exam-grid">
            {certExams.map((ce) => (
              <button
                key={ce.code}
                type="button"
                className={`cert-exam-card ${ce.code === exam.code ? "cert-exam-active" : ""}`}
                onClick={() => onSelectExam(ce.code)}
              >
                <strong className="tabular">{ce.code}</strong>
                <span className="k-muted-text tabular">
                  {ce.attemptedCount}/{ce.totalObjectives} objectives, avg {ce.avgPct === null ? "–" : `${ce.avgPct}%`}
                </span>
                <StatusBadge
                  status={ce.ready ? "correct" : "due"}
                  label={ce.ready ? "Ready" : `Target ${ce.passingScore}/900`}
                />
              </button>
            ))}
          </div>
        </section>
      )}

      {visibleDomains.map((domain) => {
        const objs = exam.objectives.filter((o) => o.domainId === domain.id);
        return (
          <section key={domain.id} className="sheet">
            <div className="k-section-head">
              <h2 className="sheet-title" style={{ margin: 0 }}>
                <span className="tabular">{domain.id}.0</span> {domain.title}
              </h2>
              <span className="k-muted-text tabular">{Math.round(domain.weight * 100)}% of exam</span>
            </div>
            <table className="k-table">
              <thead>
                <tr>
                  <th scope="col">Objective</th>
                  <th scope="col">Bank</th>
                  <th scope="col">Attempts</th>
                  <th scope="col">Mastery</th>
                  <th scope="col">Action</th>
                </tr>
              </thead>
              <tbody>
                {objs.map((o) => {
                  const m = masteryByObj.get(o.id);
                  const pct = m && m.attempts > 0 ? Math.round(m.score * 100) : null;
                  const count = itemCountsByObj.get(o.id) ?? 0;
                  return (
                    <tr key={o.id}>
                      <td>
                        <strong className="tabular">{o.id}</strong> {o.title}
                      </td>
                      <td className="tabular">{count}</td>
                      <td className="tabular">{m ? `${m.correctCount}/${m.attempts}` : "0"}</td>
                      <td>
                        {pct === null ? (
                          <span className="k-muted-text">Unstarted</span>
                        ) : (
                          <div className="k-bar-cell">
                            <BarStrip
                              value={pct / 100}
                              segments={18}
                              tone={pct >= 75 ? "emerald" : pct >= 55 ? "amber" : "rose"}
                            />
                            <span className="tabular k-bar-pct">{pct}%</span>
                          </div>
                        )}
                      </td>
                      <td>
                        <Button
                          variant="secondary"
                          size="sm"
                          icon={<PlayIcon size={12} />}
                          disabled={count === 0}
                          onClick={() => onPracticeObjective(o.id)}
                        >
                          Practice
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>
        );
      })}
    </div>
  );
}
