import { isResponseAnswered, normalizeObjectiveId, primaryDomainForItem, type AnyResponse } from "./exam.ts";
import type { Grade, ResponseFor } from "./grading.ts";
import type { Item, ItemType } from "./items.ts";
import { normalizeConceptKey, objectivePriority, type AttemptAssist, type ObjectiveMastery } from "./mastery.ts";
import type { Exam } from "./pack.ts";

/** 1 = Again (missed), 2 = Hard (partial), 3 = Good (correct), 4 = Easy (confident/fast). */
export type ReviewRating = 1 | 2 | 3 | 4;

export interface ReviewCard {
  packId: string;
  itemId: string;
  dueAt: string;
  /** Estimated memory stability in days. */
  stability: number;
  /** Item difficulty in [1, 10]. */
  difficulty: number;
  reps: number;
  lapses: number;
  updatedAt: string;
}

export interface AdaptivePick {
  item: Item;
  objectiveId: string;
  domainId: string;
  reason: string;
  priority: number;
}

export interface AdaptiveSelectOptions {
  /** Latest grade by item id (persisted across sessions). Items absent from grades, review cards, and recent history are treated as unseen. */
  latestGrades?: Readonly<Record<string, Pick<Grade, "correct" | "score">>>;
  /** FSRS review schedule cards (provides last-seen timestamps and due state). */
  reviewCards?: ReadonlyArray<ReviewCard>;
  /** Currently displayed item id; avoided whenever another eligible candidate exists. */
  currentItemId?: string | null;
  /** Optional PRNG seed for deterministic tie-breaking in tests. Defaults to Math.random. */
  seed?: number;
}

export type FluencyBand = "fluent" | "steady" | "hesitant";

export interface FluencyReading {
  /** Normalized fluency in [0, 1]; higher means faster/more automatic relative to item type. */
  fluency: number;
  /** Winsorized response time in ms (guards against AFK / tab-away spikes). */
  clampedMs: number;
  /** Effective target baseline in ms used for normalization. */
  baselineMs: number;
  band: FluencyBand;
}

export interface GradeToRatingOptions {
  itemType?: ItemType;
  userTypeMedianMs?: number;
  assist?: AttemptAssist;
}

export interface DetectProbableSlipOptions {
  /** Optional item + response pair so blank/unanswered submissions are never treated as slips. */
  item?: Item;
  response?: AnyResponse;
  /** Explicit answered flag (alternative to passing `item` and `response`). */
  answered?: boolean;
  /** Hint / distractor-elimination assistance; assisted misses are never treated as slips. */
  assist?: AttemptAssist;
}

export interface ScheduleReviewOptions {
  /** True when the miss looks like a fast slip on a high-stability card; cushions stability drop. */
  isSlip?: boolean;
}

/** Typical unhurried response times by item archetype (ms), used as prior before user pacing stabilizes. */
export const ITEM_TYPE_BASELINE_MS: Record<ItemType, number> = {
  flashcard: 8_000,
  tf: 10_000,
  short_answer: 18_000,
  "mcq.single": 22_000,
  "mcq.multi": 35_000,
  matching: 38_000,
  ordering: 40_000,
  "pbq.config": 65_000,
  "pbq.log": 75_000,
  "pbq.topology": 70_000,
  "pbq.firewall": 85_000,
  "pbq.terminal": 85_000,
  "pbq.hotspot": 55_000,
};

const MS_PER_DAY = 86_400_000;
const MS_PER_HOUR = 3_600_000;

function makeRng(seed?: number): () => number {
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

/**
 * Normalize response latency against item-type baselines blended with the learner's own
 * rolling median for that item type. Winsorizes outliers at 2.5× baseline to neutralize AFK spikes.
 */
export function normalizeFluency(
  itemType: ItemType,
  elapsedMs: number,
  userTypeMedianMs?: number,
): FluencyReading {
  const defaultBase = ITEM_TYPE_BASELINE_MS[itemType] ?? 22_000;
  const blendedBase =
    userTypeMedianMs !== undefined && Number.isFinite(userTypeMedianMs) && userTypeMedianMs > 1_000
      ? Math.min(defaultBase * 1.8, Math.max(defaultBase * 0.45, defaultBase * 0.4 + userTypeMedianMs * 0.6))
      : defaultBase;

  const roundedBase = Math.round(blendedBase);
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) {
    return { fluency: 0.55, clampedMs: 0, baselineMs: roundedBase, band: "steady" };
  }

  const maxMs = blendedBase * 2.5;
  const clampedMs = Math.min(maxMs, Math.max(500, elapsedMs));
  const ratio = clampedMs / blendedBase;
  // ratio = 0.5 -> ~0.80 (fluent), ratio = 1.0 -> ~0.61 (steady), ratio = 2.0 -> ~0.35 (hesitant)
  const fluency = Number(Math.min(0.98, Math.max(0.05, Math.exp(-0.55 * ratio) * 1.05)).toFixed(3));
  const band: FluencyBand = fluency >= 0.72 ? "fluent" : fluency < 0.36 ? "hesitant" : "steady";
  return { fluency, clampedMs, baselineMs: roundedBase, band };
}

/**
 * Detect whether a wrong answer looks like a probable careless slip rather than a conceptual lapse:
 * high existing card stability, low historical lapses, answered unusually quickly, and no recent
 * misses on the same concept. Excludes self-rated flashcards, blank/unanswered submissions, and
 * assisted misses (hint opened or distractors eliminated) so real misses always record a lapse.
 */
export function detectProbableSlip(
  card: ReviewCard | null,
  grade: Pick<Grade, "correct" | "score">,
  elapsedMs: number,
  itemType: ItemType,
  userTypeMedianMs?: number,
  recentConceptMisses = 0,
  options?: DetectProbableSlipOptions,
): boolean {
  if (grade.correct || !card) return false;
  if (itemType === "flashcard") return false;
  if (options?.assist?.hintOpened || (options?.assist?.eliminatedCount ?? 0) > 0) return false;
  if (options?.answered === false) return false;
  if (options?.item && !isResponseAnswered(options.item, options.response)) return false;
  if (card.stability < 4 || card.reps < 2 || card.lapses > 1) return false;
  if (recentConceptMisses > 0) return false;
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return false;
  const { baselineMs } = normalizeFluency(itemType, elapsedMs, userTypeMedianMs);
  return elapsedMs < baselineMs * 0.55;
}

/** Instantaneous estimated probability of recall in [0, 1] for an FSRS card. */
export function cardRetrievability(card: ReviewCard, nowIso = new Date().toISOString()): number {
  const nowMs = Date.parse(nowIso);
  const updMs = Date.parse(card.updatedAt);
  if (!Number.isFinite(nowMs) || !Number.isFinite(updMs)) return 0.5;
  const elapsedDays = Math.max(0, (nowMs - updMs) / MS_PER_DAY);
  return Number(Math.exp(-elapsedDays / Math.max(0.25, card.stability)).toFixed(4));
}

export function gradeToRating(
  grade: Grade,
  elapsedMs?: number,
  response?: AnyResponse,
  options?: GradeToRatingOptions,
): ReviewRating {
  if (grade.type === "flashcard" && response && "confidence" in response) {
    const conf = (response as ResponseFor<"flashcard">).confidence;
    if (conf === "again") return 1;
    if (conf === "hard") return 2;
    if (conf === "good") return 3;
    if (conf === "easy") return 4;
  }
  if (!grade.correct) {
    return grade.score >= 0.75 ? 2 : 1;
  }

  const assist = options?.assist;
  const eliminated = Math.max(0, Math.floor(assist?.eliminatedCount ?? 0));
  if (eliminated >= 1) {
    // Eliminating distractors narrows the choice space; treat as Hard so it returns sooner unassisted.
    return 2;
  }

  let rating: ReviewRating = 3;
  const hasElapsed = elapsedMs !== undefined && Number.isFinite(elapsedMs) && elapsedMs > 0;
  if (options?.itemType && hasElapsed) {
    const { fluency } = normalizeFluency(options.itemType, elapsedMs, options.userTypeMedianMs);
    if (fluency >= 0.72) rating = 4;
    else if (fluency < 0.32) rating = 2;
    else rating = 3;
  } else if (hasElapsed && elapsedMs < 15_000) {
    rating = 4;
  }

  if (assist?.hintOpened && rating > 3) {
    rating = 3;
  }
  return rating;
}

/**
 * Lightweight FSRS-style spaced-repetition scheduler (plan §8) with probable-slip guard.
 * Missed items become due shortly (same day / next day); repeated recalls expand intervals smoothly.
 */
export function scheduleReview(
  current: ReviewCard | null,
  packId: string,
  itemId: string,
  rating: ReviewRating,
  nowIso = new Date().toISOString(),
  options: ScheduleReviewOptions = {},
): ReviewCard {
  const parsedNow = Date.parse(nowIso);
  const nowMs = Number.isFinite(parsedNow) ? parsedNow : Date.now();
  const safeNowIso = Number.isFinite(parsedNow) ? nowIso : new Date(nowMs).toISOString();
  let stability = current?.stability ?? 0;
  let difficulty = current?.difficulty ?? 5;
  let reps = current?.reps ?? 0;
  let lapses = current?.lapses ?? 0;

  const initStability: Record<ReviewRating, number> = { 1: 0.25, 2: 0.5, 3: 1.5, 4: 4.0 };
  const initDifficulty: Record<ReviewRating, number> = { 1: 7.2, 2: 6.2, 3: 5.0, 4: 3.8 };

  if (!current) {
    // Brand-new card: initialize stability, difficulty, and lapse count.
    stability = initStability[rating];
    difficulty = initDifficulty[rating];
    reps = rating === 1 ? 0 : 1;
    lapses = rating === 1 ? 1 : 0;
  } else if (rating === 1) {
    if (reps > 0 && options.isSlip) {
      // Probable slip on a high-stability item: verify quickly (15m) without destroying stability.
      stability = Math.max(1.0, stability * 0.6);
      difficulty = Math.min(10, difficulty + 0.25);
    } else {
      // Real lapse (including repeated misses before first successful recall): accumulate lapses and difficulty.
      lapses += 1;
      stability = Math.max(0.25, stability * 0.35);
      difficulty = Math.min(10, difficulty + 0.8);
    }
  } else if (reps === 0) {
    // First successful recall after one or more initial misses: preserve lapse history and difficulty.
    reps = 1;
    const lapsePenalty = Math.max(0.5, 1 - lapses * 0.15);
    stability = Math.max(0.4, initStability[rating] * lapsePenalty);
    difficulty = Math.min(10, Math.max(1, difficulty + (rating === 2 ? 0.2 : rating === 4 ? -0.35 : -0.1)));
  } else {
    // Recall success (Hard / Good / Easy)
    reps += 1;
    const prevMs = Date.parse(current.updatedAt);
    const elapsedDays =
      Number.isFinite(prevMs)
        ? Math.max(0.1, (nowMs - prevMs) / MS_PER_DAY)
        : 0.1;
    const retrievability = Math.exp(-elapsedDays / Math.max(0.25, stability));
    const difficultyFactor = Math.max(0.4, (11 - difficulty) / 6);
    const ratingMult = rating === 2 ? 0.8 : rating === 4 ? 1.45 : 1.0;
    const gain = 1 + difficultyFactor * ratingMult * (1.2 + (1 - retrievability));
    stability = Math.min(365, Math.max(0.5, stability * gain));
    difficulty = Math.min(10, Math.max(1, difficulty + (rating === 2 ? 0.35 : rating === 4 ? -0.45 : -0.1)));
  }

  // Convert stability (days) to next due timestamp. Missed items stay due quickly (10m lapse / 15m slip check).
  const delayMs =
    rating === 1 ? (options.isSlip ? 15 * 60_000 : 10 * 60_000) : Math.round(stability * MS_PER_DAY);
  const dueAt = new Date(nowMs + delayMs).toISOString();

  return {
    packId,
    itemId,
    dueAt,
    stability: Number(stability.toFixed(2)),
    difficulty: Number(difficulty.toFixed(2)),
    reps,
    lapses,
    updatedAt: safeNowIso,
  };
}

export function isReviewDue(card: ReviewCard, nowIso = new Date().toISOString()): boolean {
  return Date.parse(card.dueAt) <= Date.parse(nowIso);
}

/** True when a card was scheduled for short-interval relearning (freshly missed lapse or slip check). */
function isRelearningCard(card: ReviewCard): boolean {
  const dueMs = Date.parse(card.dueAt);
  const updMs = Date.parse(card.updatedAt);
  if (Number.isFinite(dueMs) && Number.isFinite(updMs) && dueMs > updMs && dueMs - updMs <= MS_PER_HOUR) {
    return true;
  }
  return card.reps === 0 && card.lapses > 0;
}

/**
 * Order due review cards by urgency (freshly missed / relearning cards first, then lowest
 * retrievability / most overdue) while gently de-clumping cards that share the exact same
 * concept back-to-back so recall stays genuine.
 */
export function orderDueReviewCards(
  cards: ReadonlyArray<ReviewCard>,
  itemsById: ReadonlyMap<string, Item>,
  nowIso = new Date().toISOString(),
): ReviewCard[] {
  const due = cards.filter((c) => isReviewDue(c, nowIso));
  if (due.length <= 1) {
    return [...due];
  }

  const remaining = due.map((card) => {
    const item = itemsById.get(card.itemId);
    const concepts = new Set((item?.concepts ?? []).map(normalizeConceptKey).filter(Boolean));
    const retr = cardRetrievability(card, nowIso);
    const relearning = isRelearningCard(card);
    const lapseWeight = card.lapses > 0 ? 1.15 : 1.0;
    // Relearning cards (freshly missed 10m/15m checks) stay ahead of older overdue cards even after de-clump scaling.
    const urgency = relearning ? 2.5 + (1 - retr) * 0.4 : (1.15 - retr) * lapseWeight;
    return { card, concepts, urgency, dueMs: Date.parse(card.dueAt) };
  });

  const ordered: ReviewCard[] = [];
  let lastConcepts = new Set<string>();

  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestScore = -Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const entry = remaining[i]!;
      let overlap = false;
      for (const c of entry.concepts) {
        if (lastConcepts.has(c)) {
          overlap = true;
          break;
        }
      }
      const declumpFactor = overlap && remaining.length > 1 ? 0.55 : 1.0;
      const score = entry.urgency * declumpFactor;
      if (score > bestScore || (score === bestScore && entry.dueMs < remaining[bestIdx]!.dueMs)) {
        bestScore = score;
        bestIdx = i;
      }
    }
    const [picked] = remaining.splice(bestIdx, 1);
    if (!picked) break;
    ordered.push(picked.card);
    lastConcepts = picked.concepts;
  }

  return ordered;
}

/**
 * Adaptive Practice item selector (plan §8):
 * Prioritizes freshness tiers first so learners explore the bank without getting stuck in
 * small repeat loops:
 *   Tier 0: Unseen items (never answered in history or this session)
 *   Tier 1: Missed or FSRS-due items outside the short cooldown window
 *   Tier 2: Previously solved items outside cooldown, weighted by staleness (least-recently-seen first)
 *   Tier 3: Cooldown fallback (oldest recent item first when the filtered pool is tiny)
 * Within the winning tier, scores by exam_weight × (1 − mastery) × recency_decay × gentle variety
 * and breaks near-ties randomly (or via `options.seed`) instead of always picking index 0.
 */
export function selectNextAdaptiveItem(
  exam: Exam,
  items: Item[],
  masteries: ObjectiveMastery[],
  recentItems: Array<{ id: string; type: ItemType }> = [],
  nowIso = new Date().toISOString(),
  options: AdaptiveSelectOptions = {},
): AdaptivePick | null {
  if (items.length === 0) return null;

  const parsedNow = Date.parse(nowIso);
  const nowMs = Number.isFinite(parsedNow) ? parsedNow : Date.now();
  const masteryByObj = new Map(masteries.filter((m) => m.examCode === exam.code).map((m) => [m.objectiveId, m]));
  const weightByDomain = new Map(exam.blueprint.domains.map((d) => [d.id, d.weight]));
  const domainTitleById = new Map(exam.blueprint.domains.map((d) => [d.id, d.title]));
  const reviewByItem = new Map((options.reviewCards ?? []).map((c) => [c.itemId, c]));
  const latestGrades = options.latestGrades;

  // Track each recent item's latest position (0 = oldest, recentItems.length - 1 = most recent).
  const lastRecentRank = new Map<string, number>();
  for (let i = 0; i < recentItems.length; i++) {
    lastRecentRank.set(recentItems[i]!.id, i);
  }
  const recentTypes = new Set(recentItems.slice(-2).map((r) => r.type));

  const eligible: Array<{ item: Item; domainId: string; objId: string }> = [];
  for (const item of items) {
    const domainId = primaryDomainForItem(exam, item);
    if (!domainId) continue;
    const objId = item.objectives.map((r) => normalizeObjectiveId(exam, r)).find((x): x is string => x !== null);
    if (!objId) continue;
    eligible.push({ item, domainId, objId });
  }
  if (eligible.length === 0) return null;

  const currentId = options.currentItemId ?? null;
  const pool =
    currentId && eligible.length > 1 ? eligible.filter((c) => c.item.id !== currentId) : eligible;

  // Short cooldown protects against bouncing right back to an item just answered a few clicks ago.
  const cooldownLen = Math.min(8, Math.max(1, Math.floor((pool.length - 1) / 2)));
  const cooldownIds = new Set(recentItems.slice(-cooldownLen).map((r) => r.id));

  interface ScoredCandidate {
    item: Item;
    domainId: string;
    objId: string;
    tier: 0 | 1 | 2 | 3;
    priority: number;
    reason: string;
  }

  let bestTier: 0 | 1 | 2 | 3 = 3;
  const scored: ScoredCandidate[] = [];

  for (const { item, domainId, objId } of pool) {
    const grade = latestGrades?.[item.id];
    const card = reviewByItem.get(item.id);
    const recentRank = lastRecentRank.get(item.id);
    const inCooldown = cooldownIds.has(item.id);

    const isUnseen = !grade && !card && recentRank === undefined;
    const isMissed = grade !== undefined && !grade.correct;
    const isDue = card !== undefined && isReviewDue(card, nowIso);

    let tier: 0 | 1 | 2 | 3;
    if (isUnseen) {
      tier = 0;
    } else if (inCooldown) {
      tier = 3;
    } else if (isMissed || isDue) {
      tier = 1;
    } else {
      tier = 2;
    }

    if (tier > bestTier) continue;
    if (tier < bestTier) {
      bestTier = tier;
      scored.length = 0;
    }

    const weight = weightByDomain.get(domainId) ?? 0.1;
    const m = masteryByObj.get(objId);
    const parsedObjUpdated = m ? Date.parse(m.updatedAt) : Number.NaN;
    const daysSinceObj = Number.isFinite(parsedObjUpdated) ? Math.max(0, (nowMs - parsedObjUpdated) / MS_PER_DAY) : 7;
    const basePriority = objectivePriority(weight, m && m.attempts > 0 ? m.score : null, daysSinceObj);

    // Gentle format nudge (~12% spread) so rare types don't hijack higher-priority objectives.
    const varietyBonus = recentTypes.has(item.type) ? 0.94 : 1.06;

    let priority: number;
    if (tier === 0) {
      priority = basePriority * varietyBonus;
    } else if (tier === 3) {
      // Tiny pool fallback: strictly prefer the oldest item in recent history.
      const age = recentRank !== undefined ? recentItems.length - recentRank : recentItems.length + 1;
      priority = age + basePriority * 0.01;
    } else {
      // Tier 1 (missed/due) & Tier 2 (stale solved): strongly prefer least-recently-seen items
      // so the learner rotates cleanly through the whole bank before repeating recent items.
      let stalenessFactor: number;
      if (recentRank !== undefined) {
        // Seen earlier in this session: decay sharply by recency (0.15 for newest -> 0.50 for oldest).
        const recencyFrac = (recentRank + 1) / Math.max(1, recentItems.length);
        stalenessFactor = 0.15 + 0.35 * (1 - recencyFrac);
      } else if (card?.updatedAt) {
        const parsedCardUpdated = Date.parse(card.updatedAt);
        if (Number.isFinite(parsedCardUpdated)) {
          const hoursSince = Math.max(0, (nowMs - parsedCardUpdated) / MS_PER_HOUR);
          stalenessFactor = 1.0 + Math.min(2.0, Math.log1p(hoursSince / 6) * 0.65);
        } else {
          stalenessFactor = 1.5;
        }
      } else {
        stalenessFactor = 1.5;
      }
      const missedBoost = tier === 1 && isMissed ? 1.2 : 1.0;
      priority = basePriority * varietyBonus * stalenessFactor * missedBoost;
    }

    const domainPct = Math.round(weight * 100);
    const masteryStr = m && m.attempts > 0 ? `${Math.round(m.score * 100)}% mastery` : "unpracticed";
    const statusSuffix = tier === 1 ? (isMissed ? " · missed earlier" : " · due for review") : "";
    scored.push({
      item,
      domainId,
      objId,
      tier,
      priority,
      reason: `${objId} (${masteryStr}) · ${domainTitleById.get(domainId) ?? `Domain ${domainId}`} (${domainPct}% weight)${statusSuffix}`,
    });
  }

  if (scored.length === 0) return null;

  let maxPriority = -Infinity;
  for (const c of scored) {
    if (c.priority > maxPriority) maxPriority = c.priority;
  }

  // Pick randomly (or deterministically via seed) among candidates within 2% of the top score
  // so items within the winning objective aren't always served in static PBQ-first index order.
  const threshold = maxPriority * 0.98;
  const topBand = scored.filter((c) => c.priority >= threshold);
  const rng = makeRng(options.seed);
  const chosen = topBand[Math.floor(rng() * topBand.length)] ?? scored[0]!;

  return {
    item: chosen.item,
    objectiveId: chosen.objId,
    domainId: chosen.domainId,
    priority: chosen.priority,
    reason: chosen.reason,
  };
}
