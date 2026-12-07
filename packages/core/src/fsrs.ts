import { normalizeObjectiveId, primaryDomainForItem, type AnyResponse } from "./exam.ts";
import type { Grade, ResponseFor } from "./grading.ts";
import type { Item, ItemType } from "./items.ts";
import { objectivePriority, type ObjectiveMastery } from "./mastery.ts";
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

export function gradeToRating(grade: Grade, elapsedMs?: number, response?: AnyResponse): ReviewRating {
  if (grade.type === "flashcard" && response && "confidence" in response) {
    const conf = (response as ResponseFor<"flashcard">).confidence;
    if (conf === "again") return 1;
    if (conf === "hard") return 2;
    if (conf === "good") return 3;
    if (conf === "easy") return 4;
  }
  if (!grade.correct) {
    return grade.score >= 0.5 ? 2 : 1;
  }
  if (elapsedMs !== undefined && elapsedMs > 0 && elapsedMs < 15_000) {
    return 4;
  }
  return 3;
}

/**
 * Lightweight FSRS-style spaced-repetition scheduler (plan §8).
 * Missed items become due shortly (same day / next day); repeated recalls expand intervals smoothly.
 */
export function scheduleReview(
  current: ReviewCard | null,
  packId: string,
  itemId: string,
  rating: ReviewRating,
  nowIso = new Date().toISOString(),
): ReviewCard {
  const nowMs = Date.parse(nowIso);
  let stability = current?.stability ?? 0;
  let difficulty = current?.difficulty ?? 5;
  let reps = current?.reps ?? 0;
  let lapses = current?.lapses ?? 0;

  if (!current || reps === 0) {
    // Initial review
    const initStability: Record<ReviewRating, number> = { 1: 0.25, 2: 0.5, 3: 1.5, 4: 4.0 };
    const initDifficulty: Record<ReviewRating, number> = { 1: 7.2, 2: 6.2, 3: 5.0, 4: 3.8 };
    stability = initStability[rating];
    difficulty = initDifficulty[rating];
    reps = rating === 1 ? 0 : 1;
    lapses = rating === 1 ? 1 : 0;
  } else if (rating === 1) {
    // Lapse: shrink stability and re-queue soon
    lapses += 1;
    stability = Math.max(0.25, stability * 0.35);
    difficulty = Math.min(10, difficulty + 0.8);
  } else {
    // Recall success (Hard / Good / Easy)
    reps += 1;
    const elapsedDays = Math.max(0.1, (nowMs - Date.parse(current.updatedAt)) / MS_PER_DAY);
    const retrievability = Math.exp(-elapsedDays / Math.max(0.25, stability));
    const difficultyFactor = Math.max(0.4, (11 - difficulty) / 6);
    const ratingMult = rating === 2 ? 0.8 : rating === 4 ? 1.45 : 1.0;
    const gain = 1 + difficultyFactor * ratingMult * (1.2 + (1 - retrievability));
    stability = Math.min(365, Math.max(0.5, stability * gain));
    difficulty = Math.min(10, Math.max(1, difficulty + (rating === 2 ? 0.35 : rating === 4 ? -0.45 : -0.1)));
  }

  // Convert stability (days) to next due timestamp. Missed items (rating 1) stay due in 10 minutes.
  const delayMs = rating === 1 ? 10 * 60_000 : Math.round(stability * MS_PER_DAY);
  const dueAt = new Date(nowMs + delayMs).toISOString();

  return {
    packId,
    itemId,
    dueAt,
    stability: Number(stability.toFixed(2)),
    difficulty: Number(difficulty.toFixed(2)),
    reps,
    lapses,
    updatedAt: nowIso,
  };
}

export function isReviewDue(card: ReviewCard, nowIso = new Date().toISOString()): boolean {
  return Date.parse(card.dueAt) <= Date.parse(nowIso);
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
      reason: `Objective ${objId} (${masteryStr}) · ${domainTitleById.get(domainId) ?? `Domain ${domainId}`} (${domainPct}% weight)${statusSuffix}`,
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
