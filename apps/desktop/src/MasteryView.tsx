import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  computeReadiness,
  summarizeDomainMastery,
  type DomainMasterySummary,
  type Exam,
  type ExamSession,
  type LearnerProfile,
  type ObjectiveMastery,
  type Pack,
} from "@kenning/core";
import { BarStrip, Button, CheckCircleIcon, ChevronDownIcon, PlayIcon, Select } from "@kenning/ui";
import { LearningPatternsStrip } from "./LearningPatternsStrip.tsx";
import { countItemsByObjective, findFixFirst, MASTERY_TARGET } from "./studyPlan.ts";

/** Target as a whole percent: the line on the chart. */
const TARGET = Math.round(MASTERY_TARGET * 100);
/** Below this card width the columns turn into horizontal bars. */
const NARROW_PX = 720;

const FILL_MS = 520;
const STAGGER_MS = 60;
const SETTLE_MS = 200;

const easeOut = (x: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, x)), 3);

/**
 * The chart starts at 50% so 70 and 90 read as different heights, and drops in steps of 10
 * when a started domain sits lower, so no started domain ever shows an empty column.
 */
function chartFloor(startedPcts: number[]): number {
  if (startedPcts.length === 0) return 50;
  return Math.max(0, Math.min(50, Math.floor((Math.min(...startedPcts) - 10) / 10) * 10));
}

function useReducedMotion() {
  const query = "(prefers-reduced-motion: reduce)";
  const [reduced, setReduced] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const onChange = () => setReduced(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return reduced;
}

/** Milliseconds since `key` changed, ticking until `until`, then Infinity. Reduced motion jumps to the end. */
function useFillClock(key: string, until: number, reduced: boolean) {
  const [elapsed, setElapsed] = useState(reduced ? Infinity : 0);
  useEffect(() => {
    if (reduced) {
      setElapsed(Infinity);
      return;
    }
    setElapsed(0);
    let frame = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const t = now - start;
      if (t < until) {
        setElapsed(t);
        frame = requestAnimationFrame(tick);
      } else {
        setElapsed(Infinity);
      }
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [key, until, reduced]);
  return elapsed;
}

function useNarrow<T extends HTMLElement>(ref: React.RefObject<T | null>) {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setNarrow((entry?.contentRect.width ?? NARROW_PX) < NARROW_PX));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return narrow;
}

interface DomainColumn {
  summary: DomainMasterySummary;
  pct: number | null;
  weightPct: number;
  weakest: { id: string; title: string; pct: number | null } | null;
  /** Share of the exam to the left of this column's midpoint, to keep its tooltip on the card. */
  mid: number;
}

const lineNote = (pct: number) =>
  pct >= TARGET ? `${pct - TARGET} points above the ${TARGET}% target` : `${TARGET - pct} points under the ${TARGET}% target`;

function examReady(exam: Exam, list: ObjectiveMastery[]) {
  const attempted = list.filter((m) => m.attempts > 0);
  const avg = attempted.length > 0 ? attempted.reduce((s, m) => s + m.score, 0) / attempted.length : null;
  return {
    avgPct: avg === null ? null : Math.round(avg * 100),
    ready: attempted.length >= exam.objectives.length && (avg ?? 0) >= MASTERY_TARGET,
  };
}

export function MasteryView({
  pack,
  examCode,
  masteriesByExam,
  learnerProfile = null,
  sessions,
  onSelectExam,
  onPracticeObjective,
}: {
  pack: Pack;
  examCode: string;
  masteriesByExam: Record<string, ObjectiveMastery[]>;
  learnerProfile?: LearnerProfile | null;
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
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [filterAnnouncement, setFilterAnnouncement] = useState("");
  const filterInteractedRef = useRef(false);
  const cardRef = useRef<HTMLElement>(null);
  const narrow = useNarrow(cardRef);
  const reduced = useReducedMotion();

  const idPrefix = useId();
  const cardHeadingId = `${idPrefix}-card`;

  useEffect(() => {
    setSelectedDomainId(null);
    setHoverId(null);
  }, [pack.id, exam.code]);

  const itemCountsByObj = useMemo(() => countItemsByObjective(pack, exam), [pack, exam]);

  const totalAttempts = masteries.reduce((s, m) => s + m.attempts, 0);
  const attemptedObjectives = masteries.filter((m) => m.attempts > 0).length;
  const objectivesAtTarget = masteries.filter((m) => m.attempts > 0 && m.score >= MASTERY_TARGET).length;

  const columns = useMemo<DomainColumn[]>(() => {
    let before = 0;
    return domainSummaries.map((summary) => {
      const weakest = exam.objectives
        .filter((o) => o.domainId === summary.domainId && (itemCountsByObj.get(o.id) ?? 0) > 0)
        .map((o) => {
          const m = masteryByObj.get(o.id);
          return { id: o.id, title: o.title, score: m && m.attempts > 0 ? m.score : null };
        })
        .sort((a, b) => (a.score ?? -1) - (b.score ?? -1))[0];
      const mid = before + summary.weight / 2;
      before += summary.weight;
      return {
        summary,
        pct: summary.averageScore === null ? null : Math.round(summary.averageScore * 100),
        weightPct: Math.round(summary.weight * 100),
        weakest: weakest
          ? { id: weakest.id, title: weakest.title, pct: weakest.score === null ? null : Math.round(weakest.score * 100) }
          : null,
        mid,
      };
    });
  }, [domainSummaries, exam.objectives, itemCountsByObj, masteryByObj]);

  const floor = chartFloor(columns.flatMap((c) => (c.pct === null ? [] : [c.pct])));
  const toScale = (pct: number) => (Math.max(0, pct - floor) / (100 - floor)) * 100;

  const fixFirst = useMemo(
    () => findFixFirst(exam, masteries, itemCountsByObj, domainSummaries),
    [exam, masteries, itemCountsByObj, domainSummaries],
  );

  const certExams = useMemo(
    () => pack.exams.map((ex) => ({ exam: ex, ...examReady(ex, masteriesByExam[ex.code] ?? []) })),
    [pack.exams, masteriesByExam],
  );
  const readyCount = certExams.filter((c) => c.ready).length;

  const selectedDomain = selectedDomainId
    ? (exam.blueprint.domains.find((d) => d.id === selectedDomainId) ?? null)
    : null;
  const visibleDomains = selectedDomain ? [selectedDomain] : exam.blueprint.domains;

  const handleSelectDomain = (nextId: string | null) => {
    filterInteractedRef.current = true;
    setSelectedDomainId(nextId);
  };
  const toggle = (id: string) => handleSelectDomain(selectedDomainId === id ? null : id);
  const dimmed = (id: string) => selectedDomainId !== null && selectedDomainId !== id;

  useEffect(() => {
    if (!filterInteractedRef.current) return;
    if (selectedDomain) {
      setFilterAnnouncement(`Showing ${selectedDomain.id}.0 ${selectedDomain.title} objectives only.`);
    } else {
      setFilterAnnouncement(`Showing all ${exam.blueprint.domains.length} domains.`);
    }
  }, [selectedDomain, exam.blueprint.domains.length]);

  const fillEnd = STAGGER_MS * Math.max(0, columns.length - 1) + FILL_MS;
  const elapsed = useFillClock(`${pack.id}-${exam.code}`, fillEnd + SETTLE_MS, reduced);
  const progress = (i: number) => easeOut((elapsed - i * STAGGER_MS) / FILL_MS);
  const settled = easeOut((elapsed - fillEnd + 40) / SETTLE_MS);

  const calibrated = readiness.calibrated && readiness.estimatedScore !== null;
  const gap = calibrated ? readiness.passingScore - readiness.estimatedScore! : null;
  const readinessNote = !calibrated
    ? "Not enough answers yet"
    : gap! > 0
      ? `${gap} short of the ${readiness.passingScore} pass`
      : gap === 0
        ? `Right at the ${readiness.passingScore} pass`
        : `${-gap!} above the ${readiness.passingScore} pass`;

  const isFix = (c: DomainColumn) => fixFirst?.domain.domainId === c.summary.domainId;
  const describe = (c: DomainColumn) =>
    `${c.summary.domainId}.0 ${c.summary.title}, ${c.weightPct}% of the exam, ` +
    (c.pct === null ? "not started" : `${c.pct}% mastery, ${lineNote(c.pct)}`) +
    (isFix(c) ? ", fix first" : "");
  const startedNote = (c: DomainColumn) =>
    `${c.summary.attemptedObjectives} of ${c.summary.objectiveCount} objectives started`;
  const fixNote = (c: DomainColumn) =>
    c.pct === null
      ? `${c.weightPct}% of the exam, not started`
      : `${c.weightPct}% of the exam, ${TARGET - c.pct} points under ${TARGET}%`;

  return (
    <div className="stack-page">
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {filterAnnouncement}
      </div>

      <header className="screen-head">
        <div>
          <h1 className="screen-title">Mastery</h1>
          <p className="screen-sub">
            Column width is each domain's share of the exam. Select one to filter the objectives below.
          </p>
        </div>
      </header>

      <section ref={cardRef} className={`mx-card ${narrow ? "is-narrow" : ""}`} aria-labelledby={cardHeadingId}>
        <div className="mx-head">
          <div className="mx-head-left">
            {pack.exams.length > 1 ? (
              <>
                <h2 id={cardHeadingId} className="sr-only">
                  {exam.title}
                </h2>
                <Select
                  value={exam.code}
                  onChange={(code) => onSelectExam(code)}
                  aria-label="Exam"
                  triggerClassName="mx-picker"
                  options={certExams.map((c) => ({
                    value: c.exam.code,
                    label: c.exam.title,
                    textValue: c.exam.title,
                    meta: c.ready ? "Ready" : c.avgPct === null ? "Not started" : `${c.avgPct}% average`,
                  }))}
                  renderTrigger={(selected) => (
                    <>
                      <span className="mx-picker-text">{selected?.textValue ?? exam.title}</span>
                      <ChevronDownIcon size={16} />
                    </>
                  )}
                />
                <p className="mx-sub tabular">
                  {pack.certification.name} needs all {pack.exams.length} exams. {readyCount} of {pack.exams.length}{" "}
                  ready.
                </p>
              </>
            ) : (
              <>
                <h2 id={cardHeadingId} className="mx-title">
                  {exam.title}
                </h2>
                <p className="mx-sub tabular">
                  {attemptedObjectives} of {exam.objectives.length} objectives started
                </p>
              </>
            )}
          </div>

          <div className="mx-head-right">
            <div className="mx-ready">
              <p className="mx-ready-label">Estimated score</p>
              <p className="mx-ready-value tabular">
                {calibrated ? (
                  readiness.estimatedScore
                ) : (
                  <>
                    <span aria-hidden="true">–</span>
                    <span className="sr-only">No estimate yet</span>
                  </>
                )}
                <span className="mx-ready-of"> / {readiness.scaleMax}</span>
              </p>
              <p className={`mx-ready-note tabular ${!calibrated ? "is-muted" : gap! > 0 ? "is-short" : "is-good"}`}>
                {readinessNote}
              </p>
            </div>
            <dl className="mx-readouts">
              <div>
                <dt>Likely range</dt>
                <dd className="tabular">
                  {calibrated && readiness.lowScore !== null && readiness.highScore !== null ? (
                    `${readiness.lowScore}–${readiness.highScore}`
                  ) : (
                    <>
                      <span aria-hidden="true">–</span>
                      <span className="sr-only">Not available yet</span>
                    </>
                  )}
                </dd>
              </div>
              <div>
                <dt>Objectives at {TARGET}%</dt>
                <dd className="tabular">
                  {objectivesAtTarget}
                  <span className="mx-readout-of"> of {exam.objectives.length}</span>
                </dd>
              </div>
              <div>
                <dt>Practice</dt>
                <dd className="tabular">
                  {totalAttempts}
                  <span className="mx-readout-of">
                    {" "}
                    answers, {readiness.completedSims} sim{readiness.completedSims === 1 ? "" : "s"}
                  </span>
                </dd>
              </div>
            </dl>
          </div>
        </div>

        {!calibrated && readiness.reason && <p className="mx-calib">{readiness.reason}</p>}

        {narrow ? (
          <div className="mx-hbars" role="group" aria-label="Mastery by domain">
            {columns.map((c, i) => {
              const id = c.summary.domainId;
              const weak = c.pct !== null && c.pct < TARGET;
              const isSel = selectedDomainId === id;
              const fill = c.pct === null ? 0 : toScale(c.pct) * progress(i);
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={isSel}
                  aria-label={describe(c)}
                  className={`mx-hbar ${dimmed(id) ? "is-dim" : ""} ${isSel ? "is-selected" : ""}`}
                  onClick={() => toggle(id)}
                >
                  <span className="mx-hbar-top">
                    <span className="mx-hbar-name">
                      <span className="tabular">{id}.0</span> {c.summary.title}
                      <small className="tabular">{c.weightPct}% of exam</small>
                    </span>
                    <strong className={`tabular ${weak ? "is-weak" : ""} ${c.pct === null ? "is-empty" : ""}`}>
                      {c.pct === null ? "Not started" : `${c.pct}%`}
                    </strong>
                  </span>
                  <span
                    className={`mx-hbar-track ${weak ? "is-weak" : ""}`}
                    style={{ height: Math.max(8, Math.round(c.weightPct * 0.6)) }}
                  >
                    <i style={{ width: `${fill}%` }} />
                    <b style={{ left: `${toScale(TARGET)}%` }} />
                  </span>
                  <span className="mx-hbar-meta">
                    <span className="tabular">{startedNote(c)}</span>
                    {isFix(c) && (
                      <span className="mx-hbar-fix" style={{ opacity: settled }}>
                        Fix first
                      </span>
                    )}
                  </span>
                </button>
              );
            })}
            <div className="mx-hbar-scale tabular" aria-hidden="true">
              <span style={{ left: 0 }}>{floor}%</span>
              <span className="is-line" style={{ left: `${toScale(TARGET)}%` }}>
                {TARGET}%
              </span>
              <span style={{ right: 0 }}>100%</span>
            </div>
          </div>
        ) : (
          <>
            <div className="mx-plot">
              <div className="mx-axis tabular" aria-hidden="true">
                <span style={{ top: 0 }}>100%</span>
                <span className="is-line" style={{ top: `${100 - toScale(TARGET)}%` }}>
                  {TARGET}%
                </span>
                <span style={{ top: "100%" }}>{floor}%</span>
              </div>
              <div
                className="mx-chart"
                role="group"
                aria-label="Mastery by domain. Column width is the domain's share of the exam."
              >
                {columns.map((c, i) => {
                  const id = c.summary.domainId;
                  const weak = c.pct !== null && c.pct < TARGET;
                  const isSel = selectedDomainId === id;
                  const e = progress(i);
                  const h = c.pct === null ? 0 : toScale(c.pct) * e;
                  const showTag = isFix(c) && !isSel && toScale(c.pct ?? 0) < 60;
                  const valueInside = h > 84;
                  const cls = [
                    "mx-col",
                    weak && "is-weak",
                    c.pct === null && "is-empty",
                    isFix(c) && !isSel && settled > 0.5 && "is-fix",
                    isSel && "is-selected",
                    dimmed(id) && "is-dim",
                  ];
                  return (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={isSel}
                      aria-label={describe(c)}
                      className={cls.filter(Boolean).join(" ")}
                      style={{ flexGrow: c.summary.weight }}
                      onClick={() => toggle(id)}
                      onPointerEnter={() => setHoverId(id)}
                      onPointerLeave={() => setHoverId((cur) => (cur === id ? null : cur))}
                    >
                      {showTag && (
                        <span className="mx-col-tag" style={{ opacity: settled }}>
                          Fix first
                          <span>{fixNote(c)}</span>
                        </span>
                      )}
                      <span className="mx-col-fill" style={{ height: `${h}%` }} />
                      {c.pct === null ? (
                        <span className="mx-col-value is-empty" style={{ bottom: 8 }}>
                          Not started
                        </span>
                      ) : (
                        <span
                          className={`mx-col-value tabular ${valueInside ? "is-inside" : ""}`}
                          style={{ bottom: valueInside ? `calc(${h}% - 40px)` : `calc(${h}% + 8px)` }}
                        >
                          {Math.round(floor + (c.pct - floor) * e)}%
                          {isSel && (
                            <span className={weak ? "is-weak" : ""}>
                              {weak ? `${TARGET - c.pct} under ${TARGET}%` : `${c.pct - TARGET} over ${TARGET}%`}
                            </span>
                          )}
                        </span>
                      )}
                      {hoverId === id && !isSel && (
                        <span
                          className={`mx-tip ${c.mid < 0.5 ? "is-left" : "is-right"}`}
                          style={{ top: `${Math.min(62, Math.max(4, 100 - h + 6))}%` }}
                        >
                          <strong>
                            {id}.0 {c.summary.title}
                          </strong>
                          <span className="tabular">
                            {c.pct === null ? (
                              "Not started"
                            ) : (
                              <>
                                <b>{c.pct}%</b> mastery, {c.weightPct}% of the exam
                              </>
                            )}
                          </span>
                          {c.pct !== null && <span className="tabular">{lineNote(c.pct)}</span>}
                          <span className="mx-tip-foot tabular">{startedNote(c)}</span>
                        </span>
                      )}
                    </button>
                  );
                })}
                <span className="mx-grid-top" aria-hidden="true" />
                <span className="mx-line" style={{ top: `${100 - toScale(TARGET)}%` }} aria-hidden="true" />
              </div>
            </div>

            <div
              className="mx-below"
              style={{ gridTemplateColumns: columns.map((c) => `minmax(0, ${c.summary.weight}fr)`).join(" ") }}
            >
              {columns.map((c) => (
                <div key={c.summary.domainId} className={`mx-dom ${dimmed(c.summary.domainId) ? "is-dim" : ""}`}>
                  <div className="mx-dom-name">
                    <h3>
                      <span className="tabular">{c.summary.domainId}.0</span> {c.summary.title}
                    </h3>
                    <p className="tabular">
                      {c.weightPct}% of exam
                      {c.summary.attemptedObjectives < c.summary.objectiveCount &&
                        `, ${c.summary.attemptedObjectives}/${c.summary.objectiveCount} started`}
                    </p>
                  </div>
                  {c.weakest ? (
                    <button
                      type="button"
                      className="mx-weak"
                      aria-label={`Practice ${c.weakest.id} ${c.weakest.title}`}
                      onClick={() => onPracticeObjective(c.weakest!.id)}
                    >
                      <span className="mx-weak-head">
                        <span>{c.weakest.pct === null ? "Start with" : "Weakest"}</span>
                        {c.weakest.pct !== null && (
                          <b className={`tabular ${c.weakest.pct < TARGET ? "is-weak" : ""}`}>{c.weakest.pct}%</b>
                        )}
                      </span>
                      <span className="mx-weak-title">
                        <span className="tabular">{c.weakest.id}</span> {c.weakest.title}
                      </span>
                      <span className="mx-weak-go">
                        <PlayIcon size={11} /> Practice
                      </span>
                    </button>
                  ) : (
                    <p className="mx-weak is-empty">No questions in this pack yet</p>
                  )}
                </div>
              ))}
            </div>
          </>
        )}

        {fixFirst ? (
          <div className="mx-foot">
            <p>
              <strong>Fix first:</strong> <span className="tabular">{fixFirst.domain.domainId}.0</span>{" "}
              {fixFirst.domain.title} is {Math.round(fixFirst.domain.weight * 100)}% of the exam
              {fixFirst.domain.averageScore === null
                ? " and you haven't started it."
                : ` and you're at ${Math.round(fixFirst.domain.averageScore * 100)}%.`}
              {fixFirst.objective && (
                <>
                  {" "}
                  Start with <span className="tabular">{fixFirst.objective.id}</span> {fixFirst.objective.title}.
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
        ) : (
          <div className="mx-foot is-clear">
            <CheckCircleIcon size={16} />
            <p>Every domain is at or above {TARGET}%. Keep reviewing to hold it there.</p>
          </div>
        )}
      </section>

      <LearningPatternsStrip profile={learnerProfile} onPracticeObjective={onPracticeObjective} />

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
                              tone={pct >= TARGET ? "emerald" : pct >= 55 ? "amber" : "rose"}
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
