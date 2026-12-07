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

const MS_PER_DAY = 86_400_000;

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
 * priority(objective) = exam_weight × (1 − mastery) × recency_decay × variety_bonus
 */
export function selectNextAdaptiveItem(
  exam: Exam,
  items: Item[],
  masteries: ObjectiveMastery[],
  recentItems: Array<{ id: string; type: ItemType }> = [],
  nowIso = new Date().toISOString(),
): AdaptivePick | null {
  if (items.length === 0) return null;

  const nowMs = Date.parse(nowIso);
  const masteryByObj = new Map(masteries.filter((m) => m.examCode === exam.code).map((m) => [m.objectiveId, m]));
  const weightByDomain = new Map(exam.blueprint.domains.map((d) => [d.id, d.weight]));
  const domainTitleById = new Map(exam.blueprint.domains.map((d) => [d.id, d.title]));
  const recentIds = new Set(recentItems.slice(-4).map((r) => r.id));
  const recentTypes = new Set(recentItems.slice(-2).map((r) => r.type));

  let best: AdaptivePick | null = null;

  for (const item of items) {
    const domainId = primaryDomainForItem(exam, item);
    if (!domainId) continue;
    const objId = item.objectives.map((r) => normalizeObjectiveId(exam, r)).find((x): x is string => x !== null);
    if (!objId) continue;

    const weight = weightByDomain.get(domainId) ?? 0.1;
    const m = masteryByObj.get(objId);
    const daysSinceLast = m ? Math.max(0, (nowMs - Date.parse(m.updatedAt)) / MS_PER_DAY) : 7;
    const basePriority = objectivePriority(weight, m && m.attempts > 0 ? m.score : null, daysSinceLast);

    const varietyBonus = recentTypes.has(item.type) ? 0.85 : 1.25;
    const repeatPenalty = recentIds.has(item.id) ? 0.2 : 1.0;
    const priority = basePriority * varietyBonus * repeatPenalty;

    if (!best || priority > best.priority) {
      const domainPct = Math.round(weight * 100);
      const masteryStr = m && m.attempts > 0 ? `${Math.round(m.score * 100)}% mastery` : "unpracticed";
      best = {
        item,
        objectiveId: objId,
        domainId,
        priority,
        reason: `Objective ${objId} (${masteryStr}) · ${domainTitleById.get(domainId) ?? `Domain ${domainId}`} (${domainPct}% weight)`,
      };
    }
  }

  return best;
}
