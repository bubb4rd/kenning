import { describe, expect, it } from "vitest";
import {
  assessDrillGrasp,
  orderDrillPool,
  pickInitialDrillObjective,
  pickNextDrillSection,
  type DrillAttempt,
} from "../src/drill.ts";

function makeAttempts(sequence: Array<boolean | number>, opts?: { poolSize?: number; difficulty?: number; sameItem?: boolean }): DrillAttempt[] {
  const pool = opts?.poolSize ?? 10;
  return sequence.map((val, idx) => {
    const score = typeof val === "number" ? val : val ? 1 : 0;
    const correct = typeof val === "number" ? val >= 1 : val;
    return {
      itemId: opts?.sameItem ? "item-0" : `item-${idx % pool}`,
      score,
      correct,
      difficulty: opts?.difficulty ?? 0.5,
    };
  });
}

describe("assessDrillGrasp", () => {
  it("reports starting stage with zero score before any reps", () => {
    const res = assessDrillGrasp([], { poolSize: 10 });
    expect(res.grasped).toBe(false);
    expect(res.stage).toBe("starting");
    expect(res.score).toBe(0);
    expect(res.minReps).toBe(5);
    expect(res.minUniqueItems).toBe(4);
    expect(res.hint).toContain("5 reps");
  });

  it("scales required reps and coverage to small, medium, and large pools", () => {
    // 1-item pool: 2 clean reps suffices
    expect(assessDrillGrasp(makeAttempts([true], { poolSize: 1 }), { poolSize: 1 }).grasped).toBe(false);
    expect(assessDrillGrasp(makeAttempts([true, true], { poolSize: 1 }), { poolSize: 1 }).grasped).toBe(true);

    // 3-item pool: 3 clean distinct reps
    expect(assessDrillGrasp(makeAttempts([true, true], { poolSize: 3 }), { poolSize: 3 }).grasped).toBe(false);
    expect(assessDrillGrasp(makeAttempts([true, true, true], { poolSize: 3 }), { poolSize: 3 }).grasped).toBe(true);

    // 6-item pool: 4 clean distinct reps
    expect(assessDrillGrasp(makeAttempts([true, true, true], { poolSize: 6 }), { poolSize: 6 }).grasped).toBe(false);
    expect(assessDrillGrasp(makeAttempts([true, true, true, true], { poolSize: 6 }), { poolSize: 6 }).grasped).toBe(true);

    // 10-item pool: 5 clean distinct reps
    expect(assessDrillGrasp(makeAttempts([true, true, true, true], { poolSize: 10 }), { poolSize: 10 }).grasped).toBe(false);
    const grasped = assessDrillGrasp(makeAttempts([true, true, true, true, true], { poolSize: 10 }), { poolSize: 10 });
    expect(grasped.grasped).toBe(true);
    expect(grasped.stage).toBe("grasped");
    expect(grasped.score).toBeGreaterThanOrEqual(0.9);
  });

  it("rises monotonically across clean reps", () => {
    let prev = 0;
    for (let n = 1; n <= 5; n++) {
      const res = assessDrillGrasp(makeAttempts(Array(n).fill(true), { poolSize: 10 }), { poolSize: 10 });
      expect(res.score).toBeGreaterThan(prev);
      prev = res.score;
    }
  });

  it("allows recovery after early misses once recent accuracy and streak stabilize", () => {
    // One early miss then 4 right -> grasped on rep 5 (4/5 = 80%, streak 4)
    const earlyMiss = assessDrillGrasp(makeAttempts([false, true, true, true, true]), { poolSize: 10 });
    expect(earlyMiss.grasped).toBe(true);

    // Heavy early struggle: 3 misses then 4 right -> recent 6 is 4/6 = 67% (not yet)
    const recovering = assessDrillGrasp(makeAttempts([false, false, false, true, true, true, true]), { poolSize: 10 });
    expect(recovering.grasped).toBe(false);

    // One more right -> recent 6 is 5/6 = 83%, streak 5 -> grasped
    const recovered = assessDrillGrasp(makeAttempts([false, false, false, true, true, true, true, true]), { poolSize: 10 });
    expect(recovered.grasped).toBe(true);
  });

  it("rejects guessing / alternating patterns and trailing misses", () => {
    const alternating = assessDrillGrasp(makeAttempts([false, true, false, true, false, true]), { poolSize: 10 });
    expect(alternating.grasped).toBe(false);
    expect(alternating.masteryProbability).toBeLessThan(0.5);

    // 4 right then 1 miss must NOT declare grasp right after a miss
    const trailingMiss = assessDrillGrasp(makeAttempts([true, true, true, true, false]), { poolSize: 10 });
    expect(trailingMiss.grasped).toBe(false);
    expect(trailingMiss.streak).toBe(0);
  });

  it("enforces unique-question coverage on multi-item pools", () => {
    const repeated = assessDrillGrasp(makeAttempts([true, true, true, true, true], { sameItem: true }), { poolSize: 10 });
    expect(repeated.grasped).toBe(false);
    expect(repeated.uniqueItems).toBe(1);
    expect(repeated.hint).toContain("unique");
  });

  it("waits for queued re-tests to be cleared before confirming grasp", () => {
    const withQueue = assessDrillGrasp(makeAttempts([true, true, true, true, true]), {
      poolSize: 10,
      pendingRetests: 1,
    });
    expect(withQueue.grasped).toBe(false);
    expect(withQueue.hint).toContain("re-test");
  });

  it("handles partial credit smoothly without falsely counting partials as full-credit streaks", () => {
    const allPartial = assessDrillGrasp(makeAttempts([0.75, 0.75, 0.75, 0.75, 0.75]), { poolSize: 10 });
    expect(allPartial.grasped).toBe(false);
    expect(allPartial.streak).toBe(0);

    const partialThenSolid = assessDrillGrasp(makeAttempts([0.5, true, true, true, true]), { poolSize: 10 });
    expect(partialThenSolid.grasped).toBe(true);
  });

  it("weights harder questions slightly stronger than easy ones on correct answers", () => {
    const easy = assessDrillGrasp(makeAttempts([true], { difficulty: 0.2 }), { poolSize: 10 });
    const hard = assessDrillGrasp(makeAttempts([true], { difficulty: 0.85 }), { poolSize: 10 });
    expect(hard.masteryProbability).toBeGreaterThan(easy.masteryProbability);
  });

  it("uses priorMastery gently without bypassing minimum reps", () => {
    const highPriorOneRep = assessDrillGrasp(makeAttempts([true]), { poolSize: 10, priorMastery: 0.95 });
    const lowPriorOneRep = assessDrillGrasp(makeAttempts([true]), { poolSize: 10, priorMastery: 0.1 });
    expect(highPriorOneRep.grasped).toBe(false);
    expect(highPriorOneRep.masteryProbability).toBeGreaterThan(lowPriorOneRep.masteryProbability);
  });
});

describe("pickNextDrillSection", () => {
  const sections = ["1.1", "1.2", "1.3", "1.4"];

  it("advances in circular order and skips completed and mastered sections", () => {
    expect(pickNextDrillSection(sections, "1.1")).toBe("1.2");
    expect(pickNextDrillSection(sections, "1.1", new Set(["1.2"]))).toBe("1.3");
    expect(pickNextDrillSection(sections, "1.1", new Set(), new Set(["1.2", "1.3"]))).toBe("1.4");
    expect(pickNextDrillSection(sections, "1.4", new Set(["1.4"]))).toBe("1.1");
  });

  it("falls back to uncompleted (even if mastered) and then immediate next when all are done", () => {
    expect(pickNextDrillSection(sections, "1.1", new Set(["1.2"]), new Set(["1.3", "1.4"]))).toBe("1.3");
    expect(pickNextDrillSection(sections, "1.1", new Set(["1.1", "1.2", "1.3", "1.4"]))).toBe("1.2");
  });

  it("returns null when there is no other section to move to", () => {
    expect(pickNextDrillSection(["1.1"], "1.1")).toBeNull();
    expect(pickNextDrillSection([], "1.1")).toBeNull();
  });
});

describe("orderDrillPool", () => {
  const pool = ["a", "b", "c", "d", "e", "f"].map((id) => ({ id }));

  it("orders pass 0 as unseen -> missed -> solved and shuffles deterministically with a seed", () => {
    const latestGrades = {
      a: { correct: true },
      b: { correct: false },
      c: { correct: true },
      d: { correct: false },
    };
    const ordered = orderDrillPool(pool, { latestGrades, seed: 42 });
    const ids = ordered.map((x) => x.id);

    expect(ids).toHaveLength(6);
    expect(new Set(ids).size).toBe(6);
    // Unseen (e, f) come first
    expect(new Set(ids.slice(0, 2))).toEqual(new Set(["e", "f"]));
    // Missed (b, d) come second
    expect(new Set(ids.slice(2, 4))).toEqual(new Set(["b", "d"]));
    // Solved (a, c) come last
    expect(new Set(ids.slice(4, 6))).toEqual(new Set(["a", "c"]));

    // Same seed is reproducible
    expect(orderDrillPool(pool, { latestGrades, seed: 42 }).map((x) => x.id)).toEqual(ids);
  });

  it("avoids repeating the boundary item across consecutive cycles", () => {
    for (let seed = 1; seed <= 30; seed++) {
      const cycle1 = orderDrillPool(pool, { seed });
      const lastId = cycle1[cycle1.length - 1]!.id;
      const cycle2 = orderDrillPool(pool, { avoidFirstId: lastId, seed: seed + 1000 });
      expect(cycle2[0]!.id).not.toBe(lastId);
      expect(new Set(cycle2.map((x) => x.id)).size).toBe(pool.length);
    }
  });
});

describe("pickInitialDrillObjective", () => {
  const objectives = [
    { id: "1.1", domainId: "1" },
    { id: "2.1", domainId: "2" },
    { id: "4.1", domainId: "4" },
  ];
  const weights = new Map([
    ["1", 0.12],
    ["2", 0.22],
    ["4", 0.28],
  ]);

  it("picks the highest-weight unmastered objective when history is empty", () => {
    expect(pickInitialDrillObjective(objectives, weights, new Map())).toBe("4.1");
  });

  it("skips mastered objectives and targets the highest-priority weak objective", () => {
    const mastery = new Map([
      ["4.1", { score: 0.92, attempts: 6 }],
      ["2.1", { score: 0.3, attempts: 4 }],
      ["1.1", { score: 0.5, attempts: 2 }],
    ]);
    expect(pickInitialDrillObjective(objectives, weights, mastery)).toBe("2.1");
  });

  it("falls back gracefully when all objectives are mastered or pool is empty", () => {
    const allMastered = new Map([
      ["4.1", { score: 0.85, attempts: 5 }],
      ["2.1", { score: 0.9, attempts: 5 }],
      ["1.1", { score: 0.95, attempts: 5 }],
    ]);
    // 4.1 has highest weight * (1 - mastery) = 0.28 * 0.15 = 0.042
    expect(pickInitialDrillObjective(objectives, weights, allMastered)).toBe("4.1");
    expect(pickInitialDrillObjective([], weights, allMastered)).toBeNull();
  });
});
