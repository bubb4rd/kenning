export interface DrillAttempt {
  /** Base item identifier (stable across shuffled variants of the same question). */
  itemId: string;
  /** Continuous item score in [0, 1] (supports partial credit on multi-select and PBQs). */
  score: number;
  /** True only when the attempt earned full credit. */
  correct: boolean;
  /** Item difficulty in [0, 1]; defaults to 0.5. */
  difficulty?: number;
  /** Optional response latency in milliseconds. */
  elapsedMs?: number;
}

export interface DrillGraspOptions {
  /** Number of distinct base questions in the current drill pool. */
  poolSize: number;
  /** Number of missed items still waiting in the drill re-test queue. */
  pendingRetests?: number;
  /** Optional stored objective mastery in [0, 1] used to gently inform the prior. */
  priorMastery?: number | null;
  /** Bayesian posterior mastery threshold in (0, 1). Defaults to 0.82. */
  threshold?: number;
}

export type DrillGraspStage = "starting" | "building" | "close" | "grasped";

export interface DrillGraspAssessment {
  /** True once mastery confidence and all stability/coverage guardrails are satisfied. */
  grasped: boolean;
  /** High-level progress stage for UI messaging and tone. */
  stage: DrillGraspStage;
  /** Evidence-calibrated grasp score in [0, 1] suitable for live progress meters. */
  score: number;
  /** Raw BKT posterior probability P(grasped) in [0, 1]. */
  masteryProbability: number;
  /** Trailing consecutive full-credit streak in this drill section. */
  streak: number;
  /** Average score across the recent sliding window (up to 6 reps). */
  recentAccuracy: number;
  /** Total completed reps in this drill section. */
  attempts: number;
  /** Minimum reps required before declaring grasp for this pool size. */
  minReps: number;
  /** Distinct base questions attempted so far. */
  uniqueItems: number;
  /** Distinct base questions required before declaring grasp for this pool size. */
  minUniqueItems: number;
  /** Minimum trailing correct streak required. */
  minStreak: number;
  /** Concise learner-facing guidance on what remains or readiness to move on. */
  hint: string;
}

export const DRILL_GRASP_THRESHOLD = 0.82;
export const DRILL_RECENT_WINDOW = 6;
export const DRILL_MIN_RECENT_ACCURACY = 0.8;

const DEFAULT_PRIOR = 0.22;
const MIN_POSTERIOR = 0.02;
const MAX_POSTERIOR = 0.98;

function clamp(min: number, max: number, value: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Estimates whether a learner has grasped the current drill section using
 * difficulty-aware Bayesian Knowledge Tracing (BKT) paired with coverage,
 * recency, and streak guardrails so lucky early clicks or repeated single items
 * don't falsely trigger completion.
 */
export function assessDrillGrasp(
  attempts: ReadonlyArray<DrillAttempt>,
  options: DrillGraspOptions,
): DrillGraspAssessment {
  const poolSize = Math.max(0, Math.floor(options.poolSize));
  const pendingRetests = Math.max(0, Math.floor(options.pendingRetests ?? 0));
  const threshold = clamp(0.5, 0.98, options.threshold ?? DRILL_GRASP_THRESHOLD);

  const minReps = poolSize <= 1 ? 2 : poolSize <= 3 ? 3 : poolSize <= 7 ? 4 : 5;
  const minUniqueItems = poolSize === 0 ? 0 : Math.min(poolSize, poolSize <= 2 ? poolSize : Math.min(4, poolSize));
  const minStreak = poolSize <= 2 ? 2 : 3;

  let p =
    options.priorMastery !== undefined && options.priorMastery !== null && Number.isFinite(options.priorMastery)
      ? clamp(0.16, 0.38, 0.16 + clamp(0, 1, options.priorMastery) * 0.22)
      : DEFAULT_PRIOR;

  let streak = 0;
  const uniqueIds = new Set<string>();

  for (const attempt of attempts) {
    const s = clamp(0, 1, Number.isFinite(attempt.score) ? attempt.score : attempt.correct ? 1 : 0);
    const d = clamp(0.1, 0.9, Number.isFinite(attempt.difficulty) ? attempt.difficulty! : 0.5);

    // Harder items are less likely to be guessed right and slightly more prone to slips.
    const guess = clamp(0.16, 0.32, 0.26 - 0.12 * (d - 0.5));
    const slip = clamp(0.06, 0.14, 0.1 + 0.05 * (d - 0.5));

    // Smooth partial-credit likelihood interpolation between correct and incorrect observations.
    const likelihoodKnown = s * (1 - slip) + (1 - s) * slip;
    const likelihoodUnknown = s * guess + (1 - s) * (1 - guess);
    const denom = p * likelihoodKnown + (1 - p) * likelihoodUnknown;
    const pObs = denom > 0 ? (p * likelihoodKnown) / denom : p;

    // Reinforcement transition on strong answers; modest learning from feedback on misses.
    const pLearn = s >= 0.7 ? 0.12 : 0.03;
    p = clamp(MIN_POSTERIOR, MAX_POSTERIOR, pObs + (1 - pObs) * pLearn);

    streak = attempt.correct ? streak + 1 : 0;
    uniqueIds.add(attempt.itemId);
  }

  const recent = attempts.slice(-DRILL_RECENT_WINDOW);
  const recentAccuracy =
    recent.length > 0
      ? recent.reduce((sum, a) => sum + clamp(0, 1, Number.isFinite(a.score) ? a.score : a.correct ? 1 : 0), 0) /
        recent.length
      : 0;

  const uniqueItems = uniqueIds.size;
  const repRatio = Math.min(1, attempts.length / minReps);
  const uniqueRatio = minUniqueItems > 0 ? Math.min(1, uniqueItems / minUniqueItems) : 1;
  const evidenceFactor = repRatio * 0.65 + uniqueRatio * 0.35;
  const score = attempts.length === 0 ? 0 : Number((p * (0.35 + 0.65 * evidenceFactor)).toFixed(3));

  const grasped =
    poolSize > 0 &&
    attempts.length >= minReps &&
    uniqueItems >= minUniqueItems &&
    streak >= minStreak &&
    recentAccuracy >= DRILL_MIN_RECENT_ACCURACY &&
    pendingRetests === 0 &&
    p >= threshold;

  let stage: DrillGraspStage;
  if (attempts.length === 0) {
    stage = "starting";
  } else if (grasped) {
    stage = "grasped";
  } else if (score >= 0.65 && streak >= 1) {
    stage = "close";
  } else {
    stage = "building";
  }

  let hint: string;
  if (attempts.length === 0) {
    hint = `${minReps} reps to gauge grasp`;
  } else if (grasped) {
    hint = "Ready to move on";
  } else if (pendingRetests > 0) {
    hint = `Clear ${pendingRetests} queued re-test${pendingRetests === 1 ? "" : "s"}`;
  } else if (attempts.length < minReps) {
    const left = minReps - attempts.length;
    hint = `${left} more rep${left === 1 ? "" : "s"} to confirm`;
  } else if (uniqueItems < minUniqueItems) {
    const left = minUniqueItems - uniqueItems;
    hint = `${left} more unique question${left === 1 ? "" : "s"} to confirm`;
  } else if (streak < minStreak) {
    const left = minStreak - streak;
    hint = `${left} more right in a row to confirm`;
  } else {
    hint = "Keep building steady accuracy";
  }

  return {
    grasped,
    stage,
    score,
    masteryProbability: Number(p.toFixed(3)),
    streak,
    recentAccuracy: Number(recentAccuracy.toFixed(3)),
    attempts: attempts.length,
    minReps,
    uniqueItems,
    minUniqueItems,
    minStreak,
    hint,
  };
}

/**
 * Picks the next drill section (objective or question format) in circular syllabus order,
 * skipping sections already grasped in this session and (when available) objectives already mastered.
 */
export function pickNextDrillSection(
  sectionIds: ReadonlyArray<string>,
  currentId: string,
  completedIds: ReadonlySet<string> = new Set(),
  masteredIds: ReadonlySet<string> = new Set(),
): string | null {
  if (sectionIds.length <= 1) return null;
  const idx = sectionIds.indexOf(currentId);
  const ordered =
    idx >= 0
      ? [...sectionIds.slice(idx + 1), ...sectionIds.slice(0, idx)]
      : sectionIds.filter((id) => id !== currentId);

  if (ordered.length === 0) return null;

  return (
    ordered.find((id) => !completedIds.has(id) && !masteredIds.has(id)) ??
    ordered.find((id) => !completedIds.has(id)) ??
    ordered[0] ??
    null
  );
}

export interface DrillOrderOptions {
  /** Latest grades from prior sessions; when given, orders unseen -> missed -> solved (each bucket shuffled). */
  latestGrades?: Readonly<Record<string, { correct: boolean }>>;
  /** Avoid placing this item first (prevents back-to-back repeats across cycle boundaries when pool.length > 1). */
  avoidFirstId?: string | null;
  /** Optional PRNG seed for deterministic shuffling in tests. */
  seed?: number;
}

function makeDrillRng(seed?: number): () => number {
  if (seed === undefined) return Math.random;
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleDrill<T>(items: ReadonlyArray<T>, rng: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/**
 * Orders a drill pool for one full pass without repeats:
 * - When `latestGrades` is supplied (cycle 0), puts unseen items first, then missed, then solved,
 *   shuffling within each bucket.
 * - Otherwise (subsequent cycles), freshly shuffles the full pool.
 * - Whenever `pool.length > 1` and `avoidFirstId` matches index 0, swaps it away so cycle
 *   boundaries never repeat the same question back-to-back.
 */
export function orderDrillPool<T extends { id: string }>(
  pool: ReadonlyArray<T>,
  options: DrillOrderOptions = {},
): T[] {
  if (pool.length <= 1) return [...pool];
  const rng = makeDrillRng(options.seed);
  const grades = options.latestGrades;

  let ordered: T[];
  if (grades) {
    const unseen: T[] = [];
    const missed: T[] = [];
    const solved: T[] = [];
    for (const item of pool) {
      const g = grades[item.id];
      if (!g) unseen.push(item);
      else if (!g.correct) missed.push(item);
      else solved.push(item);
    }
    ordered = [...shuffleDrill(unseen, rng), ...shuffleDrill(missed, rng), ...shuffleDrill(solved, rng)];
  } else {
    ordered = shuffleDrill(pool, rng);
  }

  if (options.avoidFirstId && ordered[0]!.id === options.avoidFirstId) {
    const swapIdx = ordered.findIndex((x, idx) => idx > 0 && x.id !== options.avoidFirstId);
    if (swapIdx > 0) {
      [ordered[0], ordered[swapIdx]] = [ordered[swapIdx]!, ordered[0]!];
    }
  }
  return ordered;
}

/**
 * Picks the highest-priority unmastered objective to open Drill on, weighting domain weight and
 * weakness (`exam_weight * (1 - mastery)`). Falls back to the first drillable objective if all are mastered.
 */
export function pickInitialDrillObjective(
  objectives: ReadonlyArray<{ id: string; domainId: string }>,
  domainWeights: ReadonlyMap<string, number>,
  masteryByObjective: ReadonlyMap<string, { score: number; attempts: number }>,
  masteryTarget = 0.8,
): string | null {
  if (objectives.length === 0) return null;

  let bestUnmastered: { id: string; score: number } | null = null;
  let bestAny: { id: string; score: number } | null = null;

  for (const obj of objectives) {
    const w = domainWeights.get(obj.domainId) ?? 0.1;
    const m = masteryByObjective.get(obj.id);
    const mastery = m && m.attempts > 0 ? m.score : 0.35;
    const prio = w * (1 - mastery);
    if (!bestAny || prio > bestAny.score) {
      bestAny = { id: obj.id, score: prio };
    }
    const isMastered = Boolean(m && m.attempts > 0 && m.score >= masteryTarget);
    if (!isMastered && (!bestUnmastered || prio > bestUnmastered.score)) {
      bestUnmastered = { id: obj.id, score: prio };
    }
  }

  return bestUnmastered?.id ?? bestAny?.id ?? objectives[0]!.id;
}
