import { useMemo, useState } from "react";
import {
  computeReadiness,
  normalizeObjectiveId,
  summarizeDomainMastery,
  type ExamSession,
  type ObjectiveMastery,
  type Pack,
} from "@kenning/core";
import {
  BarStrip,
  Button,
  MasteryRing,
  PlayIcon,
  ScoreRing,
  StatusBadge,
} from "@kenning/ui";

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

  return (
    <div className="stack-page">
      <header className="screen-head">
        <div>
          <h1 className="screen-title">Mastery</h1>
          <p className="screen-sub">
            {exam.code}: Exam readiness and domain mastery across practice, FSRS review, and simulations.
          </p>
        </div>
        <div className="head-stats tabular">
          <span>
            <strong>{attemptedObjectives}</strong> / {exam.objectives.length} objectives
          </span>
          <span>
            <strong>{totalAttempts}</strong> attempts
          </span>
        </div>
      </header>

      <div className="mastery-hero-grid">
        <section className="sheet readiness-sheet">
          <div className="readiness-sheet-head">
            <h2 className="sheet-title" style={{ margin: 0 }}>
              Readiness
            </h2>
            <StatusBadge
              status={
                readiness.calibrated && readiness.estimatedScore !== null
                  ? readiness.estimatedScore >= readiness.passingScore
                    ? "correct"
                    : "partial"
                  : "unanswered"
              }
              label={
                readiness.calibrated && readiness.estimatedScore !== null
                  ? `${Math.round(readiness.confidence * 100)}% conf.`
                  : "Uncalibrated"
              }
            />
          </div>

          {readiness.calibrated && readiness.estimatedScore !== null ? (
            <>
              <ScoreRing
                score={readiness.estimatedScore}
                low={readiness.lowScore ?? undefined}
                high={readiness.highScore ?? undefined}
                min={100}
                max={readiness.scaleMax}
                pass={readiness.passingScore}
                size={212}
              />
              <p className="readiness-foot tabular">
                {readiness.completedSims} sim{readiness.completedSims === 1 ? "" : "s"}, passing{" "}
                {readiness.passingScore}/{readiness.scaleMax}. Estimate narrows as coverage grows.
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
              Exam domain map
            </h2>
            {selectedDomainId && (
              <Button variant="quiet" size="sm" onClick={() => setSelectedDomainId(null)}>
                Show all domains
              </Button>
            )}
          </div>

          <div className="domain-tile-grid">
            {domainSummaries.map((d) => {
              const pct = d.averageScore === null ? null : Math.round(d.averageScore * 100);
              const tone = pct === null ? "cobalt" : pct >= 75 ? "emerald" : pct >= 55 ? "amber" : "rose";
              const isSelected = selectedDomainId === d.domainId;
              return (
                <button
                  key={d.domainId}
                  type="button"
                  className={`domain-tile ${isSelected ? "is-selected" : ""}`}
                  onClick={() => setSelectedDomainId(isSelected ? null : d.domainId)}
                >
                  <div className="domain-tile-top">
                    <span className="domain-weight tabular">
                      {d.domainId}.0 ({Math.round(d.weight * 100)}%)
                    </span>
                    <MasteryRing value={d.averageScore ?? 0} size={36} stroke={4} tone={tone} />
                  </div>
                  <span className="domain-tile-name">{d.title}</span>
                  <span className="domain-tile-meta tabular">
                    {d.attemptedObjectives}/{d.objectiveCount} objectives, {d.totalAttempts} attempts
                  </span>
                </button>
              );
            })}
          </div>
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
                  {ce.attemptedCount}/{ce.totalObjectives} objectives · Avg {ce.avgPct === null ? "–" : `${ce.avgPct}%`}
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
