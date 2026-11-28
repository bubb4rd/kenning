import { useMemo } from "react";
import {
  computeReadiness,
  normalizeObjectiveId,
  summarizeDomainMastery,
  type ExamSession,
  type ObjectiveMastery,
  type Pack,
} from "@kenning/core";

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

  // Multi-exam certification overview (e.g. A+ Core 1 + Core 2)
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

  return (
    <div className="mastery-page">
      <header className="mastery-head">
        <div>
          <h2>Objective Mastery · {exam.code}</h2>
          <p className="k-muted-text">
            Tracks estimated mastery per objective across practice, spaced review, and exam simulations. Prioritize
            high-weight domains with low mastery.
          </p>
        </div>
        <div className="mastery-totals">
          <span>
            <strong>{attemptedObjectives}</strong> / {exam.objectives.length} objectives practiced
          </span>
          <span>
            <strong>{totalAttempts}</strong> total graded attempts
          </span>
        </div>
      </header>

      <section className="exam-card readiness-card">
        <div className="k-section-head">
          <h3>Exam Readiness Estimate · {exam.code}</h3>
          <span className="k-muted-text">
            {readiness.calibrated
              ? `Confidence: ${Math.round(readiness.confidence * 100)}% · ${readiness.completedSims} sim(s)`
              : "Not yet calibrated"}
          </span>
        </div>
        {readiness.calibrated ? (
          <div className="readiness-body">
            <div className="k-scaled-score">
              <strong>{readiness.estimatedScore}</strong>
              <span>
                / {readiness.scaleMax} (band {readiness.lowScore}–{readiness.highScore})
              </span>
            </div>
            <p className="k-muted-text">
              Passing threshold: {readiness.passingScore}.{" "}
              <em>Estimate only — never a pass guarantee; band narrows as you cover more objectives and complete simulations.</em>
            </p>
          </div>
        ) : (
          <p className="k-muted-text">{readiness.reason}</p>
        )}
      </section>

      {pack.exams.length > 1 && (
        <section className="exam-card">
          <h3>
            {pack.certification.name} — Multi-Exam Readiness{" "}
            <span className="k-muted-text">
              ({certExams.every((e) => e.ready) ? "All exams ready" : "Requires passing all exams"})
            </span>
          </h3>
          <div className="cert-exam-grid">
            {certExams.map((ce) => (
              <button
                key={ce.code}
                type="button"
                className={`cert-exam-card ${ce.code === exam.code ? "cert-exam-active" : ""}`}
                onClick={() => onSelectExam(ce.code)}
              >
                <strong>{ce.code}</strong>
                <span className="k-muted-text">
                  {ce.attemptedCount}/{ce.totalObjectives} objectives · Avg: {ce.avgPct === null ? "—" : `${ce.avgPct}%`}
                </span>
                <span className={`k-status-pill ${ce.ready ? "k-pass" : "k-fail"}`}>
                  {ce.ready ? "Ready" : `Target ${ce.passingScore}/900`}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      <section className="domain-cards">
        {domainSummaries.map((d) => {
          const pct = d.averageScore === null ? null : Math.round(d.averageScore * 100);
          return (
            <article key={d.domainId} className="domain-card">
              <div className="domain-card-head">
                <strong>
                  {d.domainId}.0 {d.title}
                </strong>
                <span className="k-muted-text">{Math.round(d.weight * 100)}% of exam</span>
              </div>
              <div className="k-bar-cell">
                <div className="k-bar" aria-hidden="true">
                  <div
                    className={`k-bar-fill ${(pct ?? 0) >= 75 ? "k-bar-pass" : "k-bar-fail"}`}
                    style={{ width: `${pct ?? 0}%` }}
                  />
                </div>
                <span>{pct === null ? "—" : `${pct}%`}</span>
              </div>
              <p className="k-muted-text">
                {d.attemptedObjectives}/{d.objectiveCount} objectives · {d.totalAttempts} attempts
              </p>
            </article>
          );
        })}
      </section>

      {exam.blueprint.domains.map((domain) => {
        const objs = exam.objectives.filter((o) => o.domainId === domain.id);
        return (
          <section key={domain.id} className="exam-card">
            <h3>
              {domain.id}.0 {domain.title} <span className="k-muted-text">({Math.round(domain.weight * 100)}%)</span>
            </h3>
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
                        <strong>{o.id}</strong> {o.title}
                      </td>
                      <td>{count}</td>
                      <td>{m ? `${m.correctCount}/${m.attempts}` : "0"}</td>
                      <td>
                        {pct === null ? (
                          <span className="k-muted-text">Unstarted</span>
                        ) : (
                          <div className="k-bar-cell">
                            <div className="k-bar" aria-hidden="true">
                              <div
                                className={`k-bar-fill ${pct >= 75 ? "k-bar-pass" : "k-bar-fail"}`}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                            <span>{pct}%</span>
                          </div>
                        )}
                      </td>
                      <td>
                        <button type="button" disabled={count === 0} onClick={() => onPracticeObjective(o.id)}>
                          Practice
                        </button>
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
