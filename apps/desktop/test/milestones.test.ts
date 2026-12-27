import { describe, expect, it } from "vitest";
import { advanceRun, calendarStats, dailyGoal, rememberTarget, reviewTarget } from "../src/milestones.ts";

describe("desktop milestones", () => {
  const state = { streak: 9, previousBest: 10, longest: 9, recovered: 0 };
  it("celebrates a tie, then a new record only once", () => {
    const tied = advanceRun(state, true, false, undefined, undefined);
    expect(tied.moment.kind).toBe("run");
    const record = advanceRun(tied, true, false, undefined, undefined);
    expect(record.moment.kind).toBe("record");
    expect(advanceRun(record, true, false, undefined, undefined).moment.kind).toBe("correct");
  });
  it("does not reward hints, repeats or same-day correction as independent recall", () => {
    const old = { correct: false, createdAt: "2026-11-20T12:00:00Z" };
    const now = new Date("2026-11-23T14:00:00Z");
    expect(advanceRun(state, true, false, undefined, old, now).recovered).toBe(1);
    expect(advanceRun(state, true, true, undefined, old, now)).toMatchObject({ streak: 0, recovered: 0 });
    expect(advanceRun(state, true, false, { hintOpened: true, eliminatedCount: 0 }, old, now)).toMatchObject({
      streak: 0,
      recovered: 0,
    });
    expect(advanceRun(state, true, false, undefined, old, new Date("2026-11-20T14:00:00Z")).recovered).toBe(0);
    expect(advanceRun(state, false, false, undefined, old, now).streak).toBe(0);
  });
  it("keeps yesterday’s streak until the end of today, including across DST", () => {
    const days = new Set(["2026-03-07", "2026-03-08", "2026-03-09"]);
    expect(calendarStats(days, "2026-03-10").streak).toBe(3);
    expect(calendarStats(days, "2026-03-11")).toMatchObject({ streak: 0, longest: 3, from: Number.POSITIVE_INFINITY });
    expect(calendarStats(new Set(), "2026-03-11")).toEqual({ streak: 0, longest: 0, from: Number.POSITIVE_INFINITY });
    expect(calendarStats(new Set(["", "bad-date", "2026-03-09", "2026-03-10"]), "2026-03-10")).toMatchObject({
      streak: 2,
      longest: 2,
    });
  });
  it("keeps the short goal when more cards come due, until the next local day", () => {
    const day = "2026-12-26";
    rememberTarget("short-set", day, 2);
    expect(dailyGoal(["a", "b"], ["c"], reviewTarget("short-set", day)).complete).toBe(true);
    expect(reviewTarget("other-exam", day)).toBe(5);
    expect(reviewTarget("short-set", "2026-12-27")).toBe(5);
  });
  it("counts unique reviews, caps at five and accommodates a short queue", () => {
    expect(dailyGoal([], []).complete).toBe(false);
    expect(dailyGoal(["a", "a"], ["a", "b"])).toEqual({ target: 2, count: 1, complete: false });
    expect(dailyGoal(["a", "b"], ["a"]).complete).toBe(true);
    expect(dailyGoal(["a", "b", "c", "d", "e"], ["f"])).toEqual({ target: 5, count: 5, complete: true });
  });
});
