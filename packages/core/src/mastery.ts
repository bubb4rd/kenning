import { isSubstantialExamReport, normalizeObjectiveId, type ExamSession } from "./exam.ts";
import type { Item } from "./items.ts";
import type { Exam } from "./pack.ts";

export interface AttemptAssist {
  /** True if the learner opened the progressive hint box before submitting. */
  hintOpened?: boolean;
  /** Number of wrong MCQ distractors the learner eliminated before submitting. */
  eliminatedCount?: number;
}

export interface ObjectiveMastery {
  packId: string;
  examCode: string;
  objectiveId: string;
  /** Estimated mastery in [0, 1], projected from Glicko-2 rating for readiness & UI compatibility. */
  score: number;
  attempts: number;
  correctCount: number;
  /** Internal Glicko-2 skill rating (centered at 1500). */
  rating?: number;
  /** Glicko-2 rating deviation (uncertainty in [50, 220]); drops with evidence and grows with idle days. */
  rd?: number;
  /** Glicko-2 volatility sigma in [0.03, 0.14]; rises on erratic hit/miss streaks and enables faster breakthroughs. */
  volatility?: number;
  /** Exponentially weighted moving average of normalized response fluency in [0, 1]. */
  fluency?: number;
  updatedAt: string;
}

export interface ConceptMastery {
  packId: string;
  examCode: string;
  /** Normalized lowercase concept key (tracked only for non-singleton concepts appearing on >= 2 items). */
  concept: string;
  /** Estimated concept mastery in [0, 1]. */
  score: number;
  attempts: number;
  correctCount: number;
  lapses: number;
  rating?: number;
  rd?: number;
  volatility?: number;
  fluency?: number;
  updatedAt: string;
}

export interface MasteryUpdate {
  score: number;
  attempts: number;
  correctCount: number;
  rating: number;
  rd: number;
  volatility: number;
  fluency: number;
}

export interface UpdateMasteryOptions {
  /** Timestamp of the current attempt (used to inflate RD over idle days). */
  nowIso?: string;
  /** Timestamp of the previous mastery update if not present on `current`. */
  prevUpdatedAt?: string;
  /** Hint / distractor-elimination assistance used on this attempt. */
  assist?: AttemptAssist;
  /** Normalized response fluency in [0, 1] (updates fluency EWMA on correct/partial attempts). */
  fluency?: number;
  /** True when the miss looks like a fast one-off slip on a high-stability item; cushions rating drop. */
  isSlip?: boolean;
  /** Optional hierarchical prior rating (e.g., parent objective rating when initializing a concept). */
  priorRating?: number;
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

export const GLICKO_DEFAULT_RATING = 1500;
export const GLICKO_DEFAULT_RD = 220;
export const GLICKO_MIN_RD = 50;
export const GLICKO_MAX_RD = 220;
export const GLICKO_DEFAULT_VOLATILITY = 0.06;
const GLICKO_MIN_VOLATILITY = 0.03;
const GLICKO_MAX_VOLATILITY = 0.14;
const GLICKO_SCALE = 173.7178;
const GLICKO_TAU = 0.5;
/** Rating bounds mapping to MIN_MASTERY (0.02) and MAX_MASTERY (0.98) so learners don't accrue invisible headroom. */
export const GLICKO_MIN_RATING = Number(
  (GLICKO_DEFAULT_RATING + GLICKO_SCALE * Math.log(MIN_MASTERY / (1 - MIN_MASTERY))).toFixed(2),
);
export const GLICKO_MAX_RATING = Number(
  (GLICKO_DEFAULT_RATING + GLICKO_SCALE * Math.log(MAX_MASTERY / (1 - MAX_MASTERY))).toFixed(2),
);
/** Opponent RD assigned to authored item difficulty to cushion miscalibrated difficulty tags. */
const ITEM_OPPONENT_RD = 110;
/** Daily RD drift constant: ~16 per sqrt(day), so 30 idle days moves RD 70 -> ~112. */
const RD_DRIFT_PER_SQRT_DAY = 16;
const MAX_SINGLE_RATING_STEP = 130;
const MS_PER_DAY = 86_400_000;

function clamp(min: number, max: number, value: number): number {
  return Math.min(max, Math.max(min, value));
}

export function scoreFromRating(rating: number): number {
  if (!Number.isFinite(rating)) return DEFAULT_PRIOR;
  const raw = 1 / (1 + Math.exp(-(rating - GLICKO_DEFAULT_RATING) / GLICKO_SCALE));
  return Number(clamp(MIN_MASTERY, MAX_MASTERY, raw).toFixed(4));
}

export function ratingFromScore(score: number): number {
  const s = clamp(MIN_MASTERY, MAX_MASTERY, Number.isFinite(score) ? score : DEFAULT_PRIOR);
  return clamp(
    GLICKO_MIN_RATING,
    GLICKO_MAX_RATING,
    GLICKO_DEFAULT_RATING + GLICKO_SCALE * Math.log(s / (1 - s)),
  );
}

/**
 * Discount credit when the learner opened a hint or eliminated MCQ distractors.
 * Incorrect (0) stays 0; assisted correct answers earn partial mastery credit so
 * unassisted recall remains clearly distinguished from scaffolded recall.
 */
export function effectiveAttemptScore(rawScore: number, assist?: AttemptAssist): number {
  const s = clamp(0, 1, Number.isFinite(rawScore) ? rawScore : 0);
  if (!assist || s <= 0) return s;
  const eliminated = Math.max(0, Math.floor(assist.eliminatedCount ?? 0));
  let mult = 1;
  if (eliminated >= 2) mult = 0.45;
  else if (eliminated === 1) mult = 0.65;
  else if (assist.hintOpened) mult = 0.75;
  return Number((s * mult).toFixed(4));
}

/**
 * Effective rating deviation after idle time since the last update.
 * Uncertainty grows smoothly with sqrt(idleDays), signaling when a strong or
 * previously practiced topic is ready for a high-value verification check-in.
 */
export function effectiveRd(
  mastery: Pick<ObjectiveMastery, "rd" | "attempts" | "updatedAt"> | null | undefined,
  nowIso = new Date().toISOString(),
): number {
  if (!mastery || mastery.attempts <= 0) return GLICKO_DEFAULT_RD;
  const baseRd =
    mastery.rd !== undefined && Number.isFinite(mastery.rd)
      ? clamp(GLICKO_MIN_RD, GLICKO_MAX_RD, mastery.rd)
      : clamp(GLICKO_MIN_RD, GLICKO_MAX_RD, GLICKO_DEFAULT_RD / Math.sqrt(1 + mastery.attempts * 0.45));
  const nowMs = Date.parse(nowIso);
  const prevMs = Date.parse(mastery.updatedAt);
  if (!Number.isFinite(nowMs) || !Number.isFinite(prevMs) || nowMs <= prevMs) return baseRd;
  const idleDays = Math.min(180, (nowMs - prevMs) / MS_PER_DAY);
  const drifted = Math.sqrt(baseRd * baseRd + RD_DRIFT_PER_SQRT_DAY * RD_DRIFT_PER_SQRT_DAY * idleDays);
  return Number(clamp(GLICKO_MIN_RD, GLICKO_MAX_RD, drifted).toFixed(2));
}

function glickoG(phi: number): number {
  return 1 / Math.sqrt(1 + (3 * phi * phi) / (Math.PI * Math.PI));
}

function glickoE(mu: number, muJ: number, phiJ: number): number {
  return 1 / (1 + Math.exp(-glickoG(phiJ) * (mu - muJ)));
}

function computeNewVolatility(sigma: number, phi: number, v: number, delta: number): number {
  const a = Math.log(sigma * sigma);
  const tau2 = GLICKO_TAU * GLICKO_TAU;
  const phi2 = phi * phi;
  const delta2 = delta * delta;
  const f = (x: number) => {
    const ex = Math.exp(x);
    const num = ex * (delta2 - phi2 - v - ex);
    const den = 2 * Math.pow(phi2 + v + ex, 2);
    return num / den - (x - a) / tau2;
  };

  let A = a;
  let B: number;
  if (delta2 > phi2 + v) {
    B = Math.log(delta2 - phi2 - v);
  } else {
    let k = 1;
    while (f(a - k * GLICKO_TAU) < 0 && k < 25) k++;
    B = a - k * GLICKO_TAU;
  }

  let fA = f(A);
  let fB = f(B);
  const eps = 1e-6;
  for (let iter = 0; iter < 30 && Math.abs(B - A) > eps; iter++) {
    const denom = fB - fA;
    if (!Number.isFinite(denom) || Math.abs(denom) < 1e-12) break;
    const C = A + ((A - B) * fA) / denom;
    if (!Number.isFinite(C)) break;
    const fC = f(C);
    if (!Number.isFinite(fC)) break;
    if (fC * fB <= 0) {
      A = B;
      fA = fB;
    } else {
      fA /= 2;
    }
    B = C;
    fB = fC;
  }

  const nextSigma = Number.isFinite(A) ? Math.exp(A / 2) : sigma;
  return clamp(GLICKO_MIN_VOLATILITY, GLICKO_MAX_VOLATILITY, Number.isFinite(nextSigma) ? nextSigma : sigma);
}

/**
 * Glicko-2 skill update with time-based uncertainty drift, volatility tracking,
 * assist-credit discounting, slip cushioning, and fluency EWMA.
 * Backward compatible with legacy records that only have `score`/`attempts`/`correctCount`.
 */
export function updateMastery(
  current: Pick<
    ObjectiveMastery,
    "score" | "attempts" | "correctCount" | "rating" | "rd" | "volatility" | "fluency"
  > & { updatedAt?: string } | null,
  difficulty: number,
  itemScore: number,
  correct: boolean,
  options: UpdateMasteryOptions = {},
): MasteryUpdate {
  const attempts = current ? current.attempts : 0;
  const correctCount = current ? current.correctCount : 0;

  const rawPriorRating =
    current?.rating !== undefined && Number.isFinite(current.rating)
      ? current.rating
      : current && current.attempts > 0
        ? ratingFromScore(current.score)
        : options.priorRating !== undefined && Number.isFinite(options.priorRating)
          ? options.priorRating
          : GLICKO_DEFAULT_RATING;
  const priorRating = clamp(GLICKO_MIN_RATING, GLICKO_MAX_RATING, rawPriorRating);

  const prevUpdatedAt = options.prevUpdatedAt ?? current?.updatedAt;
  const driftedRd =
    current && current.attempts > 0 && prevUpdatedAt && options.nowIso
      ? effectiveRd({ rd: current.rd, attempts: current.attempts, updatedAt: prevUpdatedAt }, options.nowIso)
      : current?.rd !== undefined && Number.isFinite(current.rd)
        ? clamp(GLICKO_MIN_RD, GLICKO_MAX_RD, current.rd)
        : GLICKO_DEFAULT_RD;

  const priorSigma =
    current?.volatility !== undefined && Number.isFinite(current.volatility)
      ? clamp(GLICKO_MIN_VOLATILITY, GLICKO_MAX_VOLATILITY, current.volatility)
      : GLICKO_DEFAULT_VOLATILITY;

  const prevFluency =
    current?.fluency !== undefined && Number.isFinite(current.fluency)
      ? clamp(0, 1, current.fluency)
      : 0.5;

  const effectiveScore = effectiveAttemptScore(itemScore, options.assist);
  const clampedDiff = clamp(0.05, 0.95, Number.isFinite(difficulty) ? difficulty : 0.5);
  const itemRating = GLICKO_DEFAULT_RATING + (clampedDiff - 0.5) * 420;

  const mu = (priorRating - GLICKO_DEFAULT_RATING) / GLICKO_SCALE;
  const phi = driftedRd / GLICKO_SCALE;
  const muJ = (itemRating - GLICKO_DEFAULT_RATING) / GLICKO_SCALE;
  const phiJ = ITEM_OPPONENT_RD / GLICKO_SCALE;

  const gJ = glickoG(phiJ);
  const eJ = glickoE(mu, muJ, phiJ);
  const v = 1 / Math.max(1e-6, gJ * gJ * eJ * (1 - eJ));
  const delta = v * gJ * (effectiveScore - eJ);

  let nextSigma = computeNewVolatility(priorSigma, phi, v, delta);
  const phiStar = Math.sqrt(phi * phi + nextSigma * nextSigma);
  const nextPhi = 1 / Math.sqrt(1 / (phiStar * phiStar) + 1 / v);
  const rawMuNext = mu + nextPhi * nextPhi * gJ * (effectiveScore - eJ);

  const rawRatingNext = GLICKO_DEFAULT_RATING + rawMuNext * GLICKO_SCALE;
  const clampedDelta = clamp(-MAX_SINGLE_RATING_STEP, MAX_SINGLE_RATING_STEP, rawRatingNext - priorRating);
  let nextRating = priorRating + clampedDelta;
  let nextRd = clamp(GLICKO_MIN_RD, GLICKO_MAX_RD, nextPhi * GLICKO_SCALE);

  // Assisted correct answers earn reduced (or zero) gain rather than penalizing a strong learner's rating.
  const hasAssist = Boolean(options.assist?.hintOpened || (options.assist?.eliminatedCount ?? 0) > 0);
  if (correct && hasAssist && nextRating < priorRating) {
    nextRating = priorRating;
    nextSigma = priorSigma;
  }

  // Probable fast slip on a high-stability item: cushion rating drop and keep volatility calm.
  if (options.isSlip && effectiveScore < 0.5 && nextRating < priorRating) {
    nextRating = priorRating + (nextRating - priorRating) * 0.45;
    nextSigma = priorSigma;
    nextRd = driftedRd;
  }

  nextRating = clamp(GLICKO_MIN_RATING, GLICKO_MAX_RATING, nextRating);

  let nextFluency = prevFluency;
  if (options.fluency !== undefined && Number.isFinite(options.fluency)) {
    const f = clamp(0, 1, options.fluency);
    if (correct && !options.assist?.hintOpened && (options.assist?.eliminatedCount ?? 0) === 0) {
      nextFluency = attempts === 0 ? f : prevFluency * 0.7 + f * 0.3;
    } else if (!correct) {
      // Gentle downward tug on misses without collapsing fluency on one error.
      nextFluency = prevFluency * 0.88 + 0.12 * Math.min(f, 0.35);
    }
  }

  const nextScore = scoreFromRating(nextRating);
  return {
    score: nextScore,
    attempts: attempts + 1,
    correctCount: correctCount + (correct ? 1 : 0),
    rating: Number(nextRating.toFixed(2)),
    rd: Number(nextRd.toFixed(2)),
    volatility: Number(nextSigma.toFixed(4)),
    fluency: Number(clamp(0, 1, nextFluency).toFixed(3)),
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

/**
 * Glicko-aware remediation need score for an objective: weights exam impact, weakness,
 * uncertainty drift (RD), and instability (volatility).
 */
export function objectiveNeedScore(
  weight: number,
  mastery: ObjectiveMastery | null | undefined,
  nowIso = new Date().toISOString(),
): number {
  const hasAttempts = Boolean(mastery && mastery.attempts > 0);
  const score = hasAttempts ? mastery!.score : 0.35;
  const rd = effectiveRd(mastery, nowIso);
  const rdNorm = clamp(0, 1, (rd - GLICKO_MIN_RD) / (GLICKO_MAX_RD - GLICKO_MIN_RD));
  const vol = mastery?.volatility ?? GLICKO_DEFAULT_VOLATILITY;
  const volNorm = clamp(0, 1, (vol - GLICKO_MIN_VOLATILITY) / (GLICKO_MAX_VOLATILITY - GLICKO_MIN_VOLATILITY));
  const weakness = 1 - score;
  return weight * weakness * (1 + 0.35 * rdNorm + 0.25 * volNorm);
}

/** Normalize a concept tag to a stable lowercase lookup key. */
export function normalizeConceptKey(concept: string): string {
  return concept.trim().toLowerCase();
}

/**
 * Return the set of normalized concept keys that appear on at least `minItems` items in `exam`.
 * Enforces the sparsity guardrail so singleton concept tags (61–89% of pack concepts) do not
 * create redundant, noisy concept-mastery rows.
 */
export function extractMultiItemConcepts(
  exam: Exam,
  items: ReadonlyArray<Item>,
  minItems = 2,
): Set<string> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const belongsToExam = item.objectives.some((ref) => normalizeObjectiveId(exam, ref) !== null);
    if (!belongsToExam) continue;
    const seen = new Set<string>();
    for (const raw of item.concepts) {
      const key = normalizeConceptKey(raw);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  const result = new Set<string>();
  for (const [key, count] of counts) {
    if (count >= minItems) result.add(key);
  }
  return result;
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
  const effectivePackId =
    packId ??
    masteries.find((m) => m.examCode === exam.code)?.packId ??
    examSessions.find((s) => s.examCode === exam.code)?.packId;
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
  const examObjectiveIds = new Set(exam.objectives.map((o) => o.id));
  const coveredObjectives = new Set(
    scopedMasteries.filter((m) => m.attempts > 0 && examObjectiveIds.has(m.objectiveId)).map((m) => m.objectiveId),
  ).size;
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
