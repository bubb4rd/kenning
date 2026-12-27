import {
  normalizeObjectiveId,
  summarizeDomainMastery,
  type DomainMasterySummary,
  type Exam,
  type ObjectiveMastery,
  type Pack,
} from "@kenning/core";

/** Mastery level a domain should reach before it stops costing exam points. */
export const MASTERY_TARGET = 0.75;

export interface FixFirst {
  domain: DomainMasterySummary;
  objective: Exam["objectives"][number] | null;
}

/** How many questions the pack holds for each objective of this exam. */
export function countItemsByObjective(pack: Pack, exam: Exam): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of pack.items) {
    for (const ref of item.objectives) {
      const id = normalizeObjectiveId(exam, ref);
      if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  return counts;
}

/**
 * Where the most exam points are being lost: blueprint weight times the gap to the target,
 * and inside that domain, the weakest objective that actually has questions to practice.
 */
export function findFixFirst(
  exam: Exam,
  masteries: ObjectiveMastery[],
  itemCountsByObj: Map<string, number>,
  domainSummaries: DomainMasterySummary[] = summarizeDomainMastery(exam, masteries),
): FixFirst | null {
  const top = domainSummaries
    .map((d) => ({ d, loss: d.weight * Math.max(0, MASTERY_TARGET - (d.averageScore ?? 0)) }))
    .filter((x) => x.loss > 0)
    .sort((a, b) => b.loss - a.loss)[0];
  if (!top) return null;
  const byObj = new Map(masteries.map((m) => [m.objectiveId, m]));
  const objective = exam.objectives
    .filter((o) => o.domainId === top.d.domainId && (itemCountsByObj.get(o.id) ?? 0) > 0)
    .map((o) => {
      const m = byObj.get(o.id);
      return { o, score: m && m.attempts > 0 ? m.score : 0 };
    })
    .sort((a, b) => a.score - b.score)[0];
  return { domain: top.d, objective: objective?.o ?? null };
}

export interface DayActivity {
  /** Local calendar day, yyyy-mm-dd. */
  key: string;
  date: Date;
  answers: number;
  correct: number;
}

export function dayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Answers per local calendar day for the last `days` days, oldest first, ending today. */
export function recentActivity(
  responses: ReadonlyArray<{ createdAt: string; correct: boolean }>,
  days: number,
  now: Date = new Date(),
): DayActivity[] {
  const out: DayActivity[] = [];
  const index = new Map<string, DayActivity>();
  for (let back = days - 1; back >= 0; back--) {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back);
    const entry: DayActivity = { key: dayKey(date), date, answers: 0, correct: 0 };
    out.push(entry);
    index.set(entry.key, entry);
  }
  for (const r of responses) {
    const entry = index.get(dayKey(new Date(r.createdAt)));
    if (!entry) continue;
    entry.answers += 1;
    if (r.correct) entry.correct += 1;
  }
  return out;
}

/** Consecutive study days ending today, or ending yesterday if today is still empty. */
export function studyStreak(activity: DayActivity[]): number {
  let i = activity.length - 1;
  if (i >= 0 && activity[i]!.answers === 0) i -= 1;
  let streak = 0;
  for (; i >= 0 && activity[i]!.answers > 0; i--) streak += 1;
  return streak;
}
