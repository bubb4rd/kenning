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
