import type { AttemptAssist } from "@kenning/core";
import type { StoredResponse } from "@kenning/storage";
import type { AnswerMoment } from "@kenning/ui";
import { dayKey } from "./studyPlan.ts";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function calendarStats(days: ReadonlySet<string>, today: string) {
  const ordered = [...days].filter((day) => DAY_RE.test(day) && day <= today).sort();
  let longest = 0;
  let run = 0;
  let last = Number.NaN;
  // Compare calendar ordinals, independent of DST and the length of a local day.
  const ordinal = (day: string) => Date.parse(day) / 86400000;
  for (const day of ordered) {
    const index = ordinal(day);
    if (!Number.isInteger(index)) continue;
    run = index === last + 1 ? run + 1 : 1;
    longest = Math.max(longest, run);
    last = index;
  }
  const todayOrdinal = ordinal(today);
  const streak =
    Number.isInteger(last) && Number.isInteger(todayOrdinal) && todayOrdinal - last <= 1 ? run : 0;
  return { longest, streak, from: streak > 0 ? last - streak + 1 : Number.POSITIVE_INFINITY };
}

export function dailyGoal(reviewed: readonly string[], due: readonly string[], limit = 5) {
  const target = Math.min(limit, new Set([...reviewed, ...due]).size);
  const count = Math.min(target, new Set(reviewed).size);
  return { target, count, complete: target > 0 && count === target };
}

const bestPrefix = "kenning.practice.best.v1:";

const goalPrefix = "kenning.review.goal.v1:";

// Once a short daily set is underway, later cards must not move the finish line.
export function reviewTarget(scope: string, today: string) {
  try {
    const saved = JSON.parse(localStorage.getItem(goalPrefix + scope) ?? "null");
    if (saved?.day === today && Number.isInteger(saved.target) && saved.target > 0 && saved.target <= 5) {
      return saved.target as number;
    }
  } catch {
    /* A disabled or corrupt store falls back to the live queue. */
  }
  return 5;
}

export function rememberTarget(scope: string, day: string, target: number) {
  try {
    localStorage.setItem(goalPrefix + scope, JSON.stringify({ day, target }));
  } catch {
    /* The live queue still works without local storage. */
  }
}

export function clearMilestones() {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(bestPrefix) || key.startsWith(goalPrefix)) localStorage.removeItem(key);
    }
  } catch {
    /* Browser storage can be disabled. */
  }
}

export function readBest(scope: string) {
  try {
    const value = Number(localStorage.getItem(bestPrefix + scope));
    return Number.isSafeInteger(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}

export function saveBest(scope: string, run: number) {
  try {
    if (run > readBest(scope)) localStorage.setItem(bestPrefix + scope, String(run));
  } catch {
    /* Progress remains available in this session without local storage. */
  }
}

export interface RunProgress {
  streak: number;
  longest: number;
  previousBest: number;
  recovered: number;
}

export function isRunMilestone(streak: number) {
  return streak > 0 && streak % 5 === 0;
}

export function advanceRun(
  progress: RunProgress,
  correct: boolean,
  repeat: boolean,
  assist: AttemptAssist | undefined,
  last: Pick<StoredResponse, "createdAt" | "correct"> | undefined,
  now = new Date(),
): RunProgress & { moment: AnswerMoment } {
  const assisted = !!assist?.hintOpened || !!assist?.eliminatedCount;
  const independent = correct && !repeat && !assisted;
  const streak = independent ? progress.streak + 1 : 0;
  const recovered =
    independent &&
    last &&
    !last.correct &&
    now.getTime() - Date.parse(last.createdAt) >= 86400000 &&
    dayKey(now) !== dayKey(new Date(last.createdAt));
  const best = progress.previousBest;
  // Only celebrate crossing a prior record once per session.
  const record = best > 0 && streak >= 3 && streak > best && progress.longest <= best;
  const moment: AnswerMoment = {
    kind: !correct
      ? "miss"
      : repeat
        ? "retry"
        : assisted
          ? "assisted"
          : record
            ? "record"
            : recovered
              ? "recovered"
              : isRunMilestone(streak)
                ? "run"
                : "correct",
    streak,
    previousBest: best,
  };
  return {
    streak,
    longest: Math.max(progress.longest, streak),
    previousBest: best,
    recovered: progress.recovered + (recovered ? 1 : 0),
    moment,
  };
}
