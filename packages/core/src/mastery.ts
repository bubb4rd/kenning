import { isSubstantialExamReport, type ExamSession } from "./exam.ts";
import type { Exam } from "./pack.ts";

export interface ObjectiveMastery {
  packId: string;
  examCode: string;
  objectiveId: string;
  /** Estimated mastery in [0, 1]. */
  score: number;
  attempts: number;
  correctCount: number;
  updatedAt: string;
}

export interface MasteryUpdate {
  score: number;
  attempts: number;
  correctCount: number;
}

export interface DomainMasterySummary {
  domainId: string;
  title: string;
  weight: number;
  objectiveCount: number;
  attemptedObjectives: number;
  totalAttempts: number;
  /** Average mastery across attempted objectives, or null if none attempted. */
  averageScore: number | null;
}

export interface ReadinessEstimate {
  /** Only true once enough practice or simulation signal exists (plan §8). */
  calibrated: boolean;
  /** Human-readable guidance when not yet calibrated. */
  reason?: string;
  estimatedScore: number | null;
  lowScore: number | null;
  highScore: number | null;
  passingScore: number;
  scaleMin: number;
  scaleMax: number;
  /** Confidence in [0, 1] reflecting objective coverage, attempts, and exam sims. */
  confidence: number;
  completedSims: number;
  totalAttempts: number;
  coveredObjectives: number;
  totalObjectives: number;
  isEstimate: true;
}

const DEFAULT_PRIOR = 0.5;
const MIN_MASTERY = 0.02;
const MAX_MASTERY = 0.98;

/**
 * Simple Elo/IRT-style mastery update (plan §8).
 * Harder items reward more on success and penalize less on misses.
 */
export function updateMastery(
  current: Pick<ObjectiveMastery, "score" | "attempts" | "correctCount"> | null,
  difficulty: number,
  itemScore: number,
  correct: boolean,
): MasteryUpdate {
  const prior = current ? current.score : DEFAULT_PRIOR;
  const attempts = current ? current.attempts : 0;
  const correctCount = current ? current.correctCount : 0;
  const expected = 1 / (1 + Math.exp(-(prior - difficulty) * 4));
  const k = attempts < 5 ? 0.25 : 0.12;
  const next = Math.min(MAX_MASTERY, Math.max(MIN_MASTERY, prior + k * (itemScore - expected)));
  return {
    score: next,
    attempts: attempts + 1,
    correctCount: correctCount + (correct ? 1 : 0),
  };
}

/**
 * Practice priority for an objective: exam_weight × (1 − mastery) × recency_decay (plan §8).
 */
export function objectivePriority(weight: number, mastery: number | null, daysSinceLast = 0): number {
  const weakness = 1 - (mastery ?? 0.35);
  const recency = 1 + Math.min(Math.max(daysSinceLast, 0), 14) * 0.05;
  return weight * weakness * recency;
}

/** Aggregate per-objective mastery into domain summaries for an exam. */
export function summarizeDomainMastery(exam: Exam, masteries: ObjectiveMastery[]): DomainMasterySummary[] {
  const byObj = new Map(masteries.map((m) => [m.objectiveId, m]));
  return exam.blueprint.domains.map((domain) => {
    const objs = exam.objectives.filter((o) => o.domainId === domain.id);
    const attempted = objs.map((o) => byObj.get(o.id)).filter((m): m is ObjectiveMastery => !!m && m.attempts > 0);
    const totalAttempts = attempted.reduce((sum, m) => sum + m.attempts, 0);
    const averageScore =
      attempted.length > 0 ? attempted.reduce((sum, m) => sum + m.score, 0) / attempted.length : null;
    return {
      domainId: domain.id,
      title: domain.title,
      weight: domain.weight,
      objectiveCount: objs.length,
      attemptedObjectives: attempted.length,
      totalAttempts,
      averageScore,
    };
  });
}

/**
 * Predicted exam score from domain-weighted mastery + completed exam simulations,
 * with a confidence band that narrows as coverage grows (plan §8).
 * Never implies a guarantee; remains uncalibrated until enough data exists.
 */
export function computeReadiness(
  exam: Exam,
  masteries: ObjectiveMastery[],
  examSessions: ExamSession[],
  packId?: string,
): ReadinessEstimate {
  const effectivePackId = packId ?? masteries[0]?.packId;
  const scopedMasteries = masteries.filter(
    (m) => m.examCode === exam.code && (!effectivePackId || m.packId === effectivePackId),
  );
  const summaries = summarizeDomainMastery(exam, scopedMasteries);
  const completedSims = examSessions
    .filter(
      (s) =>
        s.examCode === exam.code &&
        (!effectivePackId || s.packId === effectivePackId) &&
        s.status === "completed" &&
        isSubstantialExamReport(s.report),
    )
    .sort((a, b) => Date.parse(b.completedAt ?? b.startedAt) - Date.parse(a.completedAt ?? a.startedAt));
  const totalAttempts = scopedMasteries.reduce((sum, m) => sum + m.attempts, 0);
  const coveredObjectives = scopedMasteries.filter((m) => m.attempts > 0).length;
  const totalObjectives = exam.objectives.length;
  const { min, max } = exam.blueprint.scale;
  const passingScore = exam.blueprint.passingScore;

  // Require at least 1 substantial completed exam sim OR >= 10 attempts across >= 3 objectives before showing a band.
  const hasEnoughSignal = completedSims.length >= 1 || (totalAttempts >= 10 && coveredObjectives >= 3);
  if (!hasEnoughSignal) {
    return {
      calibrated: false,
      reason: `Complete 1 exam simulation or at least 10 practice attempts across 3+ objectives to unlock your readiness band (${totalAttempts}/10 attempts, ${coveredObjectives}/3 objectives, ${completedSims.length} sims).`,
      estimatedScore: null,
      lowScore: null,
      highScore: null,
      passingScore,
      scaleMin: min,
      scaleMax: max,
      confidence: 0,
      completedSims: completedSims.length,
      totalAttempts,
      coveredObjectives,
      totalObjectives,
      isEstimate: true,
    };
  }

  // Domain-weighted mastery (unpracticed domains use a conservative 0.45 prior).
  const weightedMastery = summaries.reduce((sum, d) => sum + d.weight * (d.averageScore ?? 0.45), 0);
  const recentSims = completedSims.slice(0, 3);
  const avgSimRaw =
    recentSims.length > 0
      ? recentSims.reduce((s, x) => s + (x.report?.rawScore ?? 0), 0) / recentSims.length
      : null;

  // Blend mastery and actual sim performance when sims exist.
  const blended = avgSimRaw !== null ? weightedMastery * 0.6 + avgSimRaw * 0.4 : weightedMastery;
  const estimatedScore = Math.round(min + blended * (max - min));

  const coverageRatio = totalObjectives > 0 ? coveredObjectives / totalObjectives : 0;
  const volumeRatio = Math.min(1, totalAttempts / 60);
  const simBonus = Math.min(0.25, completedSims.length * 0.125);
  const confidence = Math.min(0.95, Math.max(0.2, coverageRatio * 0.45 + volumeRatio * 0.3 + simBonus));

  // Wider margin when confidence is low; tightens to ~±25 points at high confidence.
  const span = max - min;
  const margin = Math.round(span * (0.14 * (1 - confidence) + 0.025));

  return {
    calibrated: true,
    estimatedScore,
    lowScore: Math.max(min, estimatedScore - margin),
    highScore: Math.min(max, estimatedScore + margin),
    passingScore,
    scaleMin: min,
    scaleMax: max,
    confidence: Number(confidence.toFixed(2)),
    completedSims: completedSims.length,
    totalAttempts,
    coveredObjectives,
    totalObjectives,
    isEstimate: true,
  };
}

/**
 * Carry over objective mastery from a retired exam version into a new exam blueprint
 * using its declared `crosswalks` (plan §7 Version risk).
 * Existing mastery records on `targetExam` are preserved untouched; carried-over scores
 * are damped slightly toward the prior (0.5) when crosswalk weight < 1.
 */
export function carryOverMastery(
  targetPackId: string,
  targetExam: Exam,
  priorMasteries: ObjectiveMastery[],
  existingTargetMasteries: ObjectiveMastery[] = [],
  nowIso = new Date().toISOString(),
): ObjectiveMastery[] {
  const crosswalks = targetExam.crosswalks ?? [];
  if (crosswalks.length === 0) return [...existingTargetMasteries];

  const existingByObj = new Map(existingTargetMasteries.map((m) => [m.objectiveId, m]));
  const priorByKey = new Map(priorMasteries.map((m) => [`${m.examCode}:${m.objectiveId}`, m]));

  // Group crosswalk entries by target objective id.
  const incomingByTarget = new Map<string, Array<{ mastery: ObjectiveMastery; weight: number }>>();
  for (const cw of crosswalks) {
    if (existingByObj.has(cw.toObjectiveId)) continue;
    const prev = priorByKey.get(`${cw.fromExamCode}:${cw.fromObjectiveId}`);
    if (!prev || prev.attempts <= 0) continue;
    const list = incomingByTarget.get(cw.toObjectiveId) ?? [];
    list.push({ mastery: prev, weight: cw.weight });
    incomingByTarget.set(cw.toObjectiveId, list);
  }

  const carried: ObjectiveMastery[] = [...existingTargetMasteries];
  for (const [toObjId, sources] of incomingByTarget) {
    const totalWeight = sources.reduce((s, x) => s + x.weight, 0);
    if (totalWeight <= 0) continue;
    const weightedScore =
      sources.reduce((s, x) => {
        const damped = DEFAULT_PRIOR + (x.mastery.score - DEFAULT_PRIOR) * x.weight;
        return s + damped * x.weight;
      }, 0) / totalWeight;
    const attempts = sources.reduce((s, x) => s + x.mastery.attempts, 0);
    const correctCount = sources.reduce((s, x) => s + x.mastery.correctCount, 0);
    carried.push({
      packId: targetPackId,
      examCode: targetExam.code,
      objectiveId: toObjId,
      score: Math.min(MAX_MASTERY, Math.max(MIN_MASTERY, Number(weightedScore.toFixed(4)))),
      attempts,
      correctCount,
      updatedAt: nowIso,
    });
  }

  return carried;
}
