import { describe, expect, it } from "vitest";
import {
  buildPracticeQueue,
  DEFAULT_PRACTICE_CONFIG,
  filterPracticeItems,
  pickUnseenOrMissedObjectives,
  pickWeakestObjectives,
  summarizePracticeTopics,
  type Exam,
  type Grade,
  type Item,
  type ObjectiveMastery,
} from "../src/index.ts";

const TEST_EXAM: Exam = {
  code: "TST-101",
  title: "Test Exam",
  blueprint: {
    maxQuestions: 40,
    minutes: 60,
    scale: { min: 100, max: 900 },
    passingScore: 700,
    pbqFirst: true,
    domains: [
      { id: "1", title: "Networking Fundamentals", weight: 0.4 },
      { id: "2", title: "Routing & Switching", weight: 0.35 },
      { id: "3", title: "Security & Hardening", weight: 0.25 },
    ],
  },
  objectives: [
    { id: "1.1", domainId: "1", title: "OSI model" },
    { id: "1.2", domainId: "1", title: "Ports & protocols" },
    { id: "2.1", domainId: "2", title: "VLANs & trunks" },
    { id: "2.2", domainId: "2", title: "OSPF & BGP" },
    { id: "3.1", domainId: "3", title: "Firewalls & ACLs" },
  ],
};

function makeMcq(id: string, objective: string, difficulty = 0.5, origin: "kenning_curated" | "personal_upload" = "kenning_curated"): Item {
  return {
    id,
    type: "mcq.single",
    objectives: [objective],
    concepts: [objective],
    difficulty,
    provenance: { origin, method: "human" },
    stem: `Question ${id} for ${objective}`,
    choices: [
      { id: "a", text: "Choice A", why: "Right" },
      { id: "b", text: "Choice B", why: "Wrong" },
      { id: "c", text: "Choice C", why: "Wrong" },
      { id: "d", text: "Choice D", why: "Wrong" },
    ],
    answer: "a",
    explanation: `Explanation for ${id}`,
  };
}

function makeBank(): Item[] {
  return [
    makeMcq("q-3.1-b", "3.1", 0.7),
    makeMcq("q-1.1-b", "1.1", 0.6),
    makeMcq("q-1.1-a", "1.1", 0.3),
    makeMcq("q-1.1-c", "1.1", 0.8),
    makeMcq("q-1.2-a", "1.2", 0.4),
    makeMcq("q-1.2-b", "1.2", 0.5),
    makeMcq("q-1.2-c", "1.2", 0.6),
    makeMcq("q-2.1-a", "2.1", 0.3),
    makeMcq("q-2.1-b", "2.1", 0.6),
    makeMcq("q-2.1-c", "2.1", 0.7),
    makeMcq("q-2.2-a", "2.2", 0.4),
    makeMcq("q-2.2-b", "2.2", 0.5),
    makeMcq("q-3.1-a", "3.1", 0.2, "personal_upload"),
    makeMcq("q-3.1-c", "3.1", 0.8),
  ];
}

const PASS_GRADE: Grade = { type: "mcq.single", correct: true, score: 1 };
const FAIL_GRADE: Grade = { type: "mcq.single", correct: false, score: 0 };

describe("practice session engine", () => {
  it("filters by multiple selected subtopics, status, and source", () => {
    const bank = makeBank();
    const grades: Record<string, Grade> = {
      "q-1.1-a": PASS_GRADE,
      "q-1.1-b": FAIL_GRADE,
      "q-2.1-a": PASS_GRADE,
    };

    const selectedTwo = filterPracticeItems(
      TEST_EXAM,
      bank,
      { objectiveIds: ["1.1", "2.1"], statusFilter: "all", source: "all" },
      grades,
    );
    expect(selectedTwo.map((i) => i.id).sort()).toEqual([
      "q-1.1-a",
      "q-1.1-b",
      "q-1.1-c",
      "q-2.1-a",
      "q-2.1-b",
      "q-2.1-c",
    ]);

    const unseenOrMissed = filterPracticeItems(
      TEST_EXAM,
      bank,
      { objectiveIds: ["1.1", "2.1"], statusFilter: "unseen_or_missed", source: "all" },
      grades,
    );
    expect(unseenOrMissed.map((i) => i.id).sort()).toEqual(["q-1.1-b", "q-1.1-c", "q-2.1-b", "q-2.1-c"]);

    const missedOnly = filterPracticeItems(
      TEST_EXAM,
      bank,
      { objectiveIds: ["1.1", "2.1"], statusFilter: "missed", source: "all" },
      grades,
    );
    expect(missedOnly.map((i) => i.id)).toEqual(["q-1.1-b"]);

    const empty = filterPracticeItems(
      TEST_EXAM,
      bank,
      { objectiveIds: [], statusFilter: "all", source: "all" },
      grades,
    );
    expect(empty).toHaveLength(0);

    const uploadOnly = filterPracticeItems(
      TEST_EXAM,
      bank,
      { objectiveIds: ["3.1"], statusFilter: "all", source: "personal_upload" },
      grades,
    );
    expect(uploadOnly.map((i) => i.id)).toEqual(["q-3.1-a"]);
  });

  it("orders strictly by syllabus domain -> objective -> difficulty in in_order mode", () => {
    const bank = makeBank();
    const plan = buildPracticeQueue(
      TEST_EXAM,
      bank,
      {
        ...DEFAULT_PRACTICE_CONFIG,
        objectiveIds: ["1.1", "1.2", "3.1"],
        order: "in_order",
        memoryCurveballs: false,
        shuffleVariants: false,
      },
      { seed: 42 },
    );

    expect(plan.curveballCount).toBe(0);
    expect(plan.entries.map((e) => e.item.id)).toEqual([
      "q-1.1-a",
      "q-1.1-b",
      "q-1.1-c",
      "q-1.2-a",
      "q-1.2-b",
      "q-1.2-c",
      "q-3.1-a",
      "q-3.1-b",
      "q-3.1-c",
    ]);
    expect(plan.entries.every((e) => e.variantSeed === null)).toBe(true);
  });

  it("shuffles items unpredictably across different seeds and assigns variant seeds when enabled", () => {
    const bank = makeBank();
    const run1 = buildPracticeQueue(
      TEST_EXAM,
      bank,
      {
        ...DEFAULT_PRACTICE_CONFIG,
        objectiveIds: ["1.1", "1.2", "2.1", "2.2"],
        order: "shuffle",
        memoryCurveballs: false,
        shuffleVariants: true,
      },
      { seed: 101 },
    );
    const run2 = buildPracticeQueue(
      TEST_EXAM,
      bank,
      {
        ...DEFAULT_PRACTICE_CONFIG,
        objectiveIds: ["1.1", "1.2", "2.1", "2.2"],
        order: "shuffle",
        memoryCurveballs: false,
        shuffleVariants: true,
      },
      { seed: 202 },
    );

    expect(run1.entries).toHaveLength(11);
    expect(run1.entries.map((e) => e.item.id).sort()).toEqual(run2.entries.map((e) => e.item.id).sort());
    expect(run1.entries.map((e) => e.item.id)).not.toEqual(run2.entries.map((e) => e.item.id));
    expect(run1.entries.every((e) => e.variantSeed !== null)).toBe(true);
  });

  it("interleaves across selected subtopics and puts unseen before missed before solved", () => {
    const bank = makeBank();
    const grades: Record<string, Grade> = {
      "q-1.1-a": PASS_GRADE,
      "q-1.2-a": PASS_GRADE,
      "q-2.1-a": FAIL_GRADE,
      "q-2.2-a": FAIL_GRADE,
    };

    const plan = buildPracticeQueue(
      TEST_EXAM,
      bank,
      {
        ...DEFAULT_PRACTICE_CONFIG,
        objectiveIds: ["1.1", "1.2", "2.1", "2.2"],
        order: "interleaved",
        memoryCurveballs: false,
      },
      { latestGrades: grades, seed: 77 },
    );

    expect(plan.entries).toHaveLength(11);
    // First 7 items should all be unseen (tier 0), next 2 missed (tier 1), last 2 solved (tier 2).
    const first7Ids = plan.entries.slice(0, 7).map((e) => e.item.id);
    expect(first7Ids.every((id) => !grades[id])).toBe(true);
    const next2Ids = new Set(plan.entries.slice(7, 9).map((e) => e.item.id));
    expect(next2Ids).toEqual(new Set(["q-2.1-a", "q-2.2-a"]));
    const last2Ids = new Set(plan.entries.slice(9, 11).map((e) => e.item.id));
    expect(last2Ids).toEqual(new Set(["q-1.1-a", "q-1.2-a"]));

    // Anti-clustering: count adjacent same-objective pairs in the unseen run; should be minimal.
    let sameObjAdjacent = 0;
    for (let i = 1; i < 7; i++) {
      if (plan.entries[i]!.objectiveId === plan.entries[i - 1]!.objectiveId) sameObjAdjacent++;
    }
    expect(sameObjAdjacent).toBeLessThanOrEqual(1);
  });

  it("weaves external memory curveballs from missed/seen topics outside the chosen focus", () => {
    const bank = makeBank();
    const grades: Record<string, Grade> = {
      "q-3.1-a": FAIL_GRADE,
      "q-3.1-b": PASS_GRADE,
      "q-2.2-a": FAIL_GRADE,
    };

    const plan = buildPracticeQueue(
      TEST_EXAM,
      bank,
      {
        ...DEFAULT_PRACTICE_CONFIG,
        objectiveIds: ["1.1", "1.2"], // 6 matching items in Domain 1
        order: "in_order",
        limit: null,
        memoryCurveballs: true,
      },
      { latestGrades: grades, seed: 9 },
    );

    expect(plan.curveballCount).toBeGreaterThanOrEqual(1);
    // Opens on the user's chosen topics (first 3 items are never curveballs).
    expect(plan.entries.slice(0, 3).every((e) => !e.isCurveball)).toBe(true);
    const curveballs = plan.entries.filter((e) => e.isCurveball);
    expect(curveballs.length).toBe(plan.curveballCount);
    // Missed items outside focus are prioritized first for curveballs.
    expect(["q-3.1-a", "q-2.2-a"]).toContain(curveballs[0]!.item.id);
    expect(curveballs[0]!.variantSeed).not.toBeNull();
    // No duplicate item IDs in the queue.
    const ids = plan.entries.map((e) => e.item.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("respects numeric session limit even when weaving external curveballs", () => {
    const bank = makeBank();
    const grades: Record<string, Grade> = {
      "q-3.1-a": FAIL_GRADE,
      "q-3.1-b": FAIL_GRADE,
      "q-3.1-c": PASS_GRADE,
    };

    const plan = buildPracticeQueue(
      TEST_EXAM,
      bank,
      {
        ...DEFAULT_PRACTICE_CONFIG,
        objectiveIds: ["1.1", "1.2", "2.1", "2.2"],
        order: "interleaved",
        limit: 8,
        memoryCurveballs: true,
      },
      { latestGrades: grades, seed: 13 },
    );

    expect(plan.entries).toHaveLength(8);
    expect(plan.curveballCount).toBeGreaterThanOrEqual(1);
  });

  it("pulls out-of-sequence surprise switches in multi-subtopic in_order mode when no prior history exists", () => {
    const bank = makeBank();
    const plan = buildPracticeQueue(
      TEST_EXAM,
      bank,
      {
        ...DEFAULT_PRACTICE_CONFIG,
        objectiveIds: ["1.1", "1.2", "2.1", "2.2"],
        order: "in_order",
        memoryCurveballs: true,
      },
      { seed: 5 },
    );

    expect(plan.entries).toHaveLength(11);
    expect(plan.curveballCount).toBeGreaterThanOrEqual(1);
    const ids = plan.entries.map((e) => e.item.id);
    expect(new Set(ids).size).toBe(11);
  });

  it("summarizes topics and suggests weakest and unseen/missed objective presets", () => {
    const bank = makeBank();
    const masteries: ObjectiveMastery[] = [
      { packId: "p", examCode: "TST-101", objectiveId: "1.1", score: 0.9, attempts: 5, correctCount: 5, updatedAt: "2026-01-01T00:00:00Z" },
      { packId: "p", examCode: "TST-101", objectiveId: "1.2", score: 0.45, attempts: 4, correctCount: 2, updatedAt: "2026-01-01T00:00:00Z" },
    ];
    const grades: Record<string, Grade> = {
      "q-1.1-a": PASS_GRADE,
      "q-1.1-b": PASS_GRADE,
      "q-1.1-c": PASS_GRADE,
      "q-2.2-a": FAIL_GRADE,
    };

    const topics = summarizePracticeTopics(TEST_EXAM, bank, masteries, grades);
    expect(topics).toHaveLength(3);
    expect(topics[0]!.domainId).toBe("1");
    expect(topics[0]!.total).toBe(6);
    expect(topics[0]!.subtopics[0]!.solved).toBe(3);
    expect(topics[0]!.subtopics[0]!.unseen).toBe(0);

    const weakest = pickWeakestObjectives(topics);
    expect(weakest.sort()).toEqual(["1.2", "2.2"]);

    const unseenOrMissed = pickUnseenOrMissedObjectives(topics);
    expect(unseenOrMissed).not.toContain("1.1");
    expect(unseenOrMissed).toContain("1.2");
    expect(unseenOrMissed).toContain("2.2");
  });
});
