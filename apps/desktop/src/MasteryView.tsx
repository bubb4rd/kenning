import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  computeReadiness,
  summarizeDomainMastery,
  type ExamSession,
  type ObjectiveMastery,
  type Pack,
} from "@kenning/core";
import { BarStrip, Button, PlayIcon, ScoreRing, StatusBadge } from "@kenning/ui";
import { countItemsByObjective, findFixFirst, MASTERY_TARGET as TARGET } from "./studyPlan.ts";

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
  const readiness = useMemo(
    () => computeReadiness(exam, masteries, sessions, pack.id),
    [exam, masteries, sessions, pack.id],
  );
  const masteryByObj = useMemo(() => new Map(masteries.map((m) => [m.objectiveId, m])), [masteries]);
  const [selectedDomainId, setSelectedDomainId] = useState<string | null>(null);
  const [filterAnnouncement, setFilterAnnouncement] = useState("");
  const filterInteractedRef = useRef(false);

  const idPrefix = useId();
  const readinessHeadingId = `${idPrefix}-readiness`;
  const domainMapHeadingId = `${idPrefix}-domains`;
  const multiExamHeadingId = `${idPrefix}-multi-exam`;

  useEffect(() => {
    setSelectedDomainId((prev) =>
      prev && exam.blueprint.domains.some((d) => d.id === prev) ? prev : null,
    );
  }, [exam.code, exam.blueprint.domains]);

  useEffect(() => {
    setSelectedDomainId(null);
  }, [pack.id, exam.code]);

  const itemCountsByObj = useMemo(() => countItemsByObjective(pack, exam), [pack, exam]);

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
          scaleMax: ex.blueprint.scale.max,
          attemptedCount: attempted.length,
          totalObjectives: ex.objectives.length,
          avgPct: avg === null ? null : Math.round(avg * 100),
          ready,
        };
      }),
    [pack.exams, masteriesByExam],
  );

  const selectedDomain = selectedDomainId
    ? (exam.blueprint.domains.find((d) => d.id === selectedDomainId) ?? null)
    : null;

  const visibleDomains = selectedDomain ? [selectedDomain] : exam.blueprint.domains;

  const handleSelectDomain = (nextId: string | null) => {
    filterInteractedRef.current = true;
    setSelectedDomainId(nextId);
  };

  useEffect(() => {
    if (!filterInteractedRef.current) return;
    if (selectedDomain) {
      setFilterAnnouncement(`Showing ${selectedDomain.id}.0 ${selectedDomain.title} objectives only.`);
    } else {
      setFilterAnnouncement(`Showing all ${exam.blueprint.domains.length} domains.`);
    }
  }, [selectedDomain, exam.blueprint.domains.length]);

  const fixFirst = useMemo(
    () => findFixFirst(exam, masteries, itemCountsByObj, domainSummaries),
    [exam, masteries, itemCountsByObj, domainSummaries],
  );

  const calibrated = readiness.calibrated && readiness.estimatedScore !== null;
  const gap = calibrated ? readiness.passingScore - readiness.estimatedScore! : null;

  return (
    <div className="stack-page">
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {filterAnnouncement}
      </div>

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
        <section className="sheet readiness-sheet" aria-labelledby={readinessHeadingId}>
          <h2 id={readinessHeadingId} className="sheet-title readiness-title">
            Readiness
          </h2>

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
              <span className="uncalibrated-score tabular">
                <span aria-hidden="true">–</span>
                <span className="sr-only">No score estimate yet</span> / {exam.blueprint.scale.max}
              </span>
              <div
                style={{ width: "100%", display: "flex", alignItems: "center", gap: 8 }}
                role="progressbar"
                aria-label="Objectives started"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(coverageRatio * 100)}
              >
                <BarStrip value={coverageRatio} segments={16} tone="cobalt" />
                <span className="k-muted-text tabular" aria-hidden="true">
                  {Math.round(coverageRatio * 100)}%
                </span>
              </div>
              <p className="readiness-foot">{readiness.reason}</p>
            </div>
          )}
        </section>

        <section className="sheet domain-map-sheet" aria-labelledby={domainMapHeadingId}>
          <div className="k-section-head" style={{ marginBottom: 0 }}>
            <h2 id={domainMapHeadingId} className="sheet-title" style={{ margin: 0 }}>
              By domain
            </h2>
            <span className="domain-legend k-muted-text">
              <span className="domain-legend-tick" aria-hidden="true" /> {Math.round(TARGET * 100)}% target
            </span>
          </div>
          <p className="k-muted-text domain-filter-hint">Select a domain to filter objectives below</p>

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
                    onClick={() => handleSelectDomain(isSelected ? null : d.domainId)}
                  >
                    <span className="domain-row-name">
                      <span className="tabular domain-row-id">{d.domainId}.0</span> {d.title}
                      {isFix && <span className="domain-row-fix">Fix first</span>}
                    </span>
                    <span className="domain-row-weight tabular">{Math.round(d.weight * 100)}% of exam</span>
                    <span className="domain-row-bar" aria-hidden="true">
                      <span className={`domain-row-fill ${tone}`} style={{ width: `${pct ?? 0}%` }} />
                      <span className="domain-row-target" style={{ left: `${TARGET * 100}%` }} />
                    </span>
                    <span className={`domain-row-pct tabular ${tone}`} aria-hidden="true">
                      {pct === null ? "–" : `${pct}%`}
                    </span>
                    <span className="sr-only">
                      {pct === null ? ", not started" : `, ${pct}% mastery, target ${Math.round(TARGET * 100)}%`}
                    </span>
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
        <section className="sheet" aria-labelledby={multiExamHeadingId}>
          <div className="k-section-head">
            <h2 id={multiExamHeadingId} className="sheet-title" style={{ margin: 0 }}>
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
                aria-pressed={ce.code === exam.code}
                className={`cert-exam-card ${ce.code === exam.code ? "cert-exam-active" : ""}`}
                onClick={() => onSelectExam(ce.code)}
              >
                <strong className="tabular">{ce.code}</strong>
                <span className="k-muted-text tabular">
                  {ce.attemptedCount}/{ce.totalObjectives} objectives, avg{" "}
                  {ce.avgPct === null ? (
                    <>
                      <span aria-hidden="true">–</span>
                      <span className="sr-only">not started</span>
                    </>
                  ) : (
                    `${ce.avgPct}%`
                  )}
                </span>
                <StatusBadge
                  status={ce.ready ? "correct" : "due"}
                  label={ce.ready ? "Ready" : `Target ${ce.passingScore}/${ce.scaleMax}`}
                />
              </button>
            ))}
          </div>
        </section>
      )}

      {selectedDomain && (
        <div className="mastery-filter-bar">
          <span className="tabular">
            Showing {selectedDomain.id}.0 {selectedDomain.title} only
          </span>
          <Button variant="quiet" size="sm" onClick={() => handleSelectDomain(null)}>
            Show all domains
          </Button>
        </div>
      )}

      {visibleDomains.map((domain) => {
        const objs = exam.objectives.filter((o) => o.domainId === domain.id);
        const domainHeadingId = `${idPrefix}-domain-${domain.id}`;
        return (
          <section key={domain.id} className="sheet" aria-labelledby={domainHeadingId}>
            <div className="k-section-head">
              <h2 id={domainHeadingId} className="sheet-title" style={{ margin: 0 }}>
                <span className="tabular">{domain.id}.0</span> {domain.title}
              </h2>
              <span className="k-muted-text tabular">{Math.round(domain.weight * 100)}% of exam</span>
            </div>
            <table className="k-table" aria-labelledby={domainHeadingId}>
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
                      <th scope="row" className="mastery-obj-cell">
                        <strong className="tabular">{o.id}</strong> {o.title}
                      </th>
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
                          aria-label={`Practice ${o.id} ${o.title}`}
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
