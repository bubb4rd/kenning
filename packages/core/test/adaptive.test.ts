import { describe, expect, it } from "vitest";
import {
  advanceDualTrackSessionState,
  buildLearnerProfile,
  computeReadiness,
  computeTrackBudget,
  createDualTrackSessionState,
  detectProbableSlip,
  effectiveAttemptScore,
  effectiveRd,
  extractMultiItemConcepts,
  formatTutorDiagnosticContext,
  GLICKO_MAX_RATING,
  GLICKO_MIN_RATING,
  gradeToRating,
  normalizeFluency,
  orderDueReviewCards,
  Pack,
  scheduleReview,
  selectNextDualTrackItem,
  updateMastery,
  type ConceptMastery,
  type Grade,
  type Item,
  type ObjectiveMastery,
  type ReviewCard,
} from "../src/index.ts";
import rawSecPlus from "../../../packs/secplus-701/pack.json";
import rawAplus from "../../../packs/aplus/pack.json";
import rawNetPlus from "../../../packs/netplus-009/pack.json";

const secPlusPack = Pack.parse(rawSecPlus);
const aplusPack = Pack.parse(rawAplus);
const netPlusPack = Pack.parse(rawNetPlus);

const PROVENANCE = { origin: "kenning_curated" as const, method: "human" as const };

function makeSyntheticPack(): Pack {
  return Pack.parse({
    id: "adaptive-synth",
    version: "1.0.0",
    title: "Synthetic Adaptive Pack",
    license: "CC-BY-SA-4.0",
    certification: { name: "Synthetic Cert", vendor: "Kenning" },
    exams: [
      {
        code: "SYN-101",
        title: "Synthetic Exam",
        blueprint: {
          maxQuestions: 20,
          minutes: 30,
          scale: { min: 100, max: 900 },
          passingScore: 700,
          pbqFirst: false,
          domains: [
            { id: "1", title: "Networking", weight: 0.5 },
            { id: "2", title: "Security", weight: 0.5 },
          ],
        },
        objectives: [
          { id: "1.1", domainId: "1", title: "Subnetting & CIDR", summary: "Address allocation." },
          { id: "1.2", domainId: "1", title: "Routing & DNS", summary: "Path selection." },
          { id: "2.1", domainId: "2", title: "Firewall Policy", summary: "Rule authoring." },
          { id: "2.2", domainId: "2", title: "Cryptography", summary: "Symmetric & asymmetric." },
        ],
      },
    ],
    items: [
      {
        id: "net-1",
        type: "mcq.single",
        objectives: ["1.1"],
        concepts: ["cidr", "singleton-only-tag"],
        difficulty: 0.25,
        provenance: PROVENANCE,
        stem: "Easy CIDR question",
        choices: [
          { id: "a", text: "/24", why: "254 usable hosts." },
          { id: "b", text: "/30", why: "2 usable hosts." },
        ],
        answer: "a",
        explanation: "/24 holds 254 hosts.",
      },
      {
        id: "net-2",
        type: "mcq.single",
        objectives: ["1.1"],
        concepts: ["cidr"],
        difficulty: 0.6,
        provenance: PROVENANCE,
        stem: "Medium CIDR question",
        choices: [
          { id: "a", text: "/26", why: "62 usable hosts." },
          { id: "b", text: "/28", why: "14 usable hosts." },
        ],
        answer: "a",
        explanation: "/26 holds 62 hosts.",
      },
      {
        id: "net-3",
        type: "mcq.single",
        objectives: ["1.1"],
        concepts: ["cidr"],
        difficulty: 0.8,
        provenance: PROVENANCE,
        stem: "Hard CIDR question",
        choices: [
          { id: "a", text: "/27", why: "30 usable hosts." },
          { id: "b", text: "/29", why: "6 usable hosts." },
        ],
        answer: "a",
        explanation: "/27 holds 30 hosts.",
      },
      {
        id: "net-4",
        type: "flashcard",
        objectives: ["1.1"],
        concepts: ["cidr"],
        difficulty: 0.15,
        provenance: PROVENANCE,
        front: "How many usable hosts in /30?",
        back: "2",
        explanation: "4 addresses minus network and broadcast.",
      },
      {
        id: "route-1",
        type: "mcq.single",
        objectives: ["1.2"],
        concepts: ["bgp"],
        difficulty: 0.4,
        provenance: PROVENANCE,
        stem: "Routing base question",
        choices: [
          { id: "a", text: "BGP", why: "Exterior routing." },
          { id: "b", text: "ARP", why: "Layer 2 resolution." },
        ],
        answer: "a",
        explanation: "BGP routes between ASes.",
      },
      {
        id: "route-2",
        type: "mcq.single",
        objectives: ["1.2"],
        concepts: ["bgp"],
        difficulty: 0.85,
        provenance: PROVENANCE,
        stem: "Hard routing scenario (PBQ-free objective)",
        choices: [
          { id: "a", text: "Local Preference", why: "Selects outbound path within AS." },
          { id: "b", text: "TTL", why: "Limits hops." },
        ],
        answer: "a",
        explanation: "Local Preference chooses outbound AS path.",
      },
      {
        id: "sec-1",
        type: "mcq.single",
        objectives: ["2.1"],
        concepts: ["acl"],
        difficulty: 0.35,
        provenance: PROVENANCE,
        stem: "Firewall ordering basics",
        choices: [
          { id: "a", text: "Top-down first match", why: "ACLs evaluate top-down." },
          { id: "b", text: "Bottom-up", why: "Not standard." },
        ],
        answer: "a",
        explanation: "Firewalls match top-down.",
      },
      {
        ...secPlusPack.items.find((i) => i.type === "pbq.firewall")!,
        id: "sec-pbq",
        objectives: ["2.1"],
        concepts: ["acl"],
        difficulty: 0.7,
      },
      {
        id: "cry-1",
        type: "mcq.single",
        objectives: ["2.2"],
        concepts: ["tls"],
        difficulty: 0.4,
        provenance: PROVENANCE,
        stem: "TLS handshake basics",
        choices: [
          { id: "a", text: "Asymmetric key exchange", why: "Establishes session key." },
          { id: "b", text: "Plaintext secret", why: "Insecure." },
        ],
        answer: "a",
        explanation: "TLS negotiates symmetric keys using asymmetric crypto.",
      },
      {
        id: "cry-2",
        type: "mcq.multi",
        objectives: ["2.2"],
        concepts: ["tls"],
        difficulty: 0.65,
        provenance: PROVENANCE,
        stem: "Select two properties of TLS 1.3.",
        selectCount: 2,
        choices: [
          { id: "a", text: "Forward secrecy", why: "Ephemeral key exchange." },
          { id: "b", text: "1-RTT handshake", why: "Faster negotiation." },
          { id: "c", text: "RC4 cipher support", why: "Removed in TLS 1.3." },
        ],
        answers: ["a", "b"],
        explanation: "TLS 1.3 requires forward secrecy and 1-RTT.",
      },
    ],
  });
}

describe("Glicko-2 mastery state", () => {
  it("updates rating/rd/volatility cleanly and upgrades legacy records seamlessly", () => {
    const legacy = { score: 0.62, attempts: 4, correctCount: 3, updatedAt: "2026-11-01T00:00:00Z" };
    const next = updateMastery(legacy, 0.55, 1, true, {
      nowIso: "2026-11-02T00:00:00Z",
      fluency: 0.8,
    });
    expect(next.score).toBeGreaterThan(legacy.score);
    expect(next.rating).toBeGreaterThan(1500);
    expect(next.rd).toBeGreaterThanOrEqual(50);
    expect(next.rd).toBeLessThan(220);
    expect(next.volatility).toBeGreaterThanOrEqual(0.03);
    expect(next.fluency).toBeGreaterThan(0.5);
  });

  it("drifts RD upward over idle days so stale strong topics regain uncertainty", () => {
    const freshRd = effectiveRd(
      { rd: 70, attempts: 8, updatedAt: "2026-11-01T00:00:00Z" },
      "2026-11-01T12:00:00Z",
    );
    const after30Days = effectiveRd(
      { rd: 70, attempts: 8, updatedAt: "2026-11-01T00:00:00Z" },
      "2026-12-01T00:00:00Z",
    );
    expect(after30Days).toBeGreaterThan(freshRd + 30);
    expect(after30Days).toBeLessThanOrEqual(220);
  });

  it("discounts assisted attempts and cushions probable slips", () => {
    expect(effectiveAttemptScore(1, { hintOpened: true })).toBe(0.75);
    expect(effectiveAttemptScore(1, { eliminatedCount: 1 })).toBe(0.65);
    expect(effectiveAttemptScore(1, { eliminatedCount: 2 })).toBe(0.45);
    expect(effectiveAttemptScore(0, { hintOpened: true })).toBe(0);

    const base = {
      score: 0.5,
      attempts: 2,
      correctCount: 1,
      rating: 1500,
      rd: 140,
      volatility: 0.06,
      fluency: 0.5,
      updatedAt: "2026-11-01T00:00:00Z",
    };
    const unassisted = updateMastery(base, 0.5, 1, true);
    const hinted = updateMastery(base, 0.5, 1, true, { assist: { hintOpened: true } });
    const eliminated = updateMastery(base, 0.5, 1, true, { assist: { eliminatedCount: 1 } });

    expect(unassisted.rating).toBeGreaterThan(hinted.rating);
    expect(hinted.rating).toBeGreaterThan(eliminated.rating);

    const strong = {
      score: 0.85,
      attempts: 6,
      correctCount: 5,
      rating: 1800,
      rd: 95,
      volatility: 0.06,
      fluency: 0.72,
      updatedAt: "2026-11-01T00:00:00Z",
    };
    const realMiss = updateMastery(strong, 0.5, 0, false);
    const slipMiss = updateMastery(strong, 0.5, 0, false, { isSlip: true });
    expect(slipMiss.rating).toBeGreaterThan(realMiss.rating);
    expect(slipMiss.volatility).toBe(strong.volatility);
  });

  it("recovers quickly when a learner breaks out of a miss streak into clean solves", () => {
    let state = updateMastery(null, 0.5, 0, false);
    state = updateMastery(state, 0.5, 0, false);
    state = updateMastery(state, 0.5, 0, false);
    const trough = state.score;

    state = updateMastery(state, 0.6, 1, true);
    state = updateMastery(state, 0.6, 1, true);
    state = updateMastery(state, 0.6, 1, true);
    expect(state.score).toBeGreaterThan(trough + 0.2);

    const exam = secPlusPack.exams[0]!;
    const masteries: ObjectiveMastery[] = exam.objectives.slice(0, 4).map((o) => ({
      packId: secPlusPack.id,
      examCode: exam.code,
      objectiveId: o.id,
      score: state.score,
      attempts: 4,
      correctCount: 3,
      rating: state.rating,
      rd: state.rd,
      volatility: state.volatility,
      fluency: state.fluency,
      updatedAt: "2026-11-10T00:00:00Z",
    }));
    const readiness = computeReadiness(exam, masteries, [], secPlusPack.id);
    expect(readiness.calibrated).toBe(true);
    expect(readiness.estimatedScore).not.toBeNull();
  });

  it("clamps rating within [GLICKO_MIN_RATING, GLICKO_MAX_RATING] and never penalizes an assisted correct answer", () => {
    // Repeated clean solves must not build invisible headroom above GLICKO_MAX_RATING
    let high = updateMastery(null, 0.9, 1, true);
    for (let i = 0; i < 40; i++) {
      high = updateMastery(high, 0.95, 1, true, { nowIso: "2026-11-10T00:00:00Z" });
    }
    expect(high.rating).toBeLessThanOrEqual(GLICKO_MAX_RATING);
    expect(high.score).toBeLessThanOrEqual(0.98);
    // A miss immediately reduces score below the ceiling instead of being absorbed by excess rating
    const afterMiss = updateMastery(high, 0.5, 0, false, { nowIso: "2026-11-10T01:00:00Z" });
    expect(afterMiss.score).toBeLessThan(high.score);

    // Repeated misses stay above GLICKO_MIN_RATING
    let low = updateMastery(null, 0.1, 0, false);
    for (let i = 0; i < 40; i++) {
      low = updateMastery(low, 0.05, 0, false, { nowIso: "2026-11-10T00:00:00Z" });
    }
    expect(low.rating).toBeGreaterThanOrEqual(GLICKO_MIN_RATING);
    expect(low.score).toBeGreaterThanOrEqual(0.02);

    // A strong learner answering an easy item correctly WITH assist must not lose rating or score
    const strong = {
      score: 0.93,
      attempts: 12,
      correctCount: 11,
      rating: 1950,
      rd: 80,
      volatility: 0.06,
      fluency: 0.78,
      updatedAt: "2026-11-10T00:00:00Z",
    };
    const withHint = updateMastery(strong, 0.2, 1, true, {
      nowIso: "2026-11-10T01:00:00Z",
      assist: { hintOpened: true },
    });
    const withElim = updateMastery(strong, 0.2, 1, true, {
      nowIso: "2026-11-10T01:00:00Z",
      assist: { eliminatedCount: 2 },
    });
    expect(withHint.rating).toBeGreaterThanOrEqual(strong.rating);
    expect(withHint.score).toBeGreaterThanOrEqual(strong.score);
    expect(withElim.rating).toBeGreaterThanOrEqual(strong.rating);
    expect(withElim.score).toBeGreaterThanOrEqual(strong.score);
  });
});

describe("Normalized fluency, probable-slip guard, and FSRS de-clumping", () => {
  it("normalizes latency by item type and winsorizes AFK spikes", () => {
    const fastMcq = normalizeFluency("mcq.single", 9_000);
    const fastPbq = normalizeFluency("pbq.firewall", 35_000);
    const afkMcq = normalizeFluency("mcq.single", 600_000);

    expect(fastMcq.band).toBe("fluent");
    expect(fastPbq.band).toBe("fluent");
    expect(afkMcq.clampedMs).toBeLessThanOrEqual(22_000 * 2.5);
    expect(afkMcq.band).toBe("hesitant");
  });

  it("caps FSRS rating on hints/eliminations and respects PBQ timing", () => {
    const mcqGrade: Grade = { type: "mcq.single", score: 1, correct: true };
    const pbqGrade: Grade = { type: "pbq.firewall", score: 1, correct: true, ruleErrors: [], results: [] };

    // Fast clean MCQ -> Easy (4)
    expect(gradeToRating(mcqGrade, 8_000, undefined, { itemType: "mcq.single" })).toBe(4);
    // Same fast MCQ with hint opened -> capped at Good (3)
    expect(
      gradeToRating(mcqGrade, 8_000, undefined, {
        itemType: "mcq.single",
        assist: { hintOpened: true },
      }),
    ).toBe(3);
    // Any distractor elimination -> Hard (2)
    expect(
      gradeToRating(mcqGrade, 8_000, undefined, {
        itemType: "mcq.single",
        assist: { eliminatedCount: 1 },
      }),
    ).toBe(2);
    // PBQ solved cleanly in 35s earns Easy (4), whereas old <15s rule would never allow it
    expect(gradeToRating(pbqGrade, 35_000, undefined, { itemType: "pbq.firewall" })).toBe(4);
  });

  it("detects probable fast slips on high-stability cards and cushions FSRS stability", () => {
    const card: ReviewCard = {
      packId: "p",
      itemId: "net-1",
      dueAt: "2026-11-10T00:00:00Z",
      stability: 12,
      difficulty: 4.5,
      reps: 4,
      lapses: 0,
      updatedAt: "2026-11-01T00:00:00Z",
    };
    const missGrade = { correct: false, score: 0 };

    expect(detectProbableSlip(card, missGrade, 6_000, "mcq.single", undefined, 0)).toBe(true);
    // Not a slip when concept already had recent misses or response was slow
    expect(detectProbableSlip(card, missGrade, 6_000, "mcq.single", undefined, 1)).toBe(false);
    expect(detectProbableSlip(card, missGrade, 20_000, "mcq.single", undefined, 0)).toBe(false);

    const lapseCard = scheduleReview(card, "p", "net-1", 1, "2026-11-10T10:00:00Z", { isSlip: false });
    const slipCard = scheduleReview(card, "p", "net-1", 1, "2026-11-10T10:00:00Z", { isSlip: true });
    expect(slipCard.lapses).toBe(0);
    expect(lapseCard.lapses).toBe(1);
    expect(slipCard.stability).toBeGreaterThan(lapseCard.stability);
  });

  it("de-clumps due review cards sharing the same concept", () => {
    const pack = makeSyntheticPack();
    const itemsById = new Map<string, Item>(pack.items.map((i) => [i.id, i]));
    const cards: ReviewCard[] = [
      {
        packId: pack.id,
        itemId: "net-1", // concept: cidr
        dueAt: "2026-11-10T08:00:00Z",
        stability: 1.0,
        difficulty: 5,
        reps: 1,
        lapses: 1,
        updatedAt: "2026-11-08T00:00:00Z",
      },
      {
        packId: pack.id,
        itemId: "net-2", // concept: cidr
        dueAt: "2026-11-10T08:05:00Z",
        stability: 1.0,
        difficulty: 5,
        reps: 1,
        lapses: 1,
        updatedAt: "2026-11-08T00:00:00Z",
      },
      {
        packId: pack.id,
        itemId: "route-1", // concept: bgp
        dueAt: "2026-11-10T08:10:00Z",
        stability: 1.2,
        difficulty: 5,
        reps: 1,
        lapses: 0,
        updatedAt: "2026-11-08T00:00:00Z",
      },
    ];
    const ordered = orderDueReviewCards(cards, itemsById, "2026-11-10T12:00:00Z");
    expect(ordered).toHaveLength(3);
    // route-1 (bgp) should separate the two cidr cards
    expect(ordered[1]?.itemId).toBe("route-1");
  });

  it("never classifies flashcards, blank submissions, or assisted misses as probable slips", () => {
    const pack = makeSyntheticPack();
    const mcq = pack.items.find((i) => i.id === "net-1")!;
    const card: ReviewCard = {
      packId: pack.id,
      itemId: "net-1",
      dueAt: "2026-11-10T00:00:00Z",
      stability: 12,
      difficulty: 4.5,
      reps: 4,
      lapses: 0,
      updatedAt: "2026-11-01T00:00:00Z",
    };
    const missGrade = { correct: false, score: 0 };

    // Flashcard fast "Again" is a genuine recall failure, never a slip
    expect(detectProbableSlip(card, missGrade, 4_000, "flashcard", undefined, 0)).toBe(false);
    // Blank / unanswered submission is not a slip (explicit flag or inspected response)
    expect(detectProbableSlip(card, missGrade, 4_000, "mcq.single", undefined, 0, { answered: false })).toBe(false);
    expect(
      detectProbableSlip(card, missGrade, 4_000, "mcq.single", undefined, 0, { item: mcq, response: undefined }),
    ).toBe(false);
    expect(
      detectProbableSlip(card, missGrade, 4_000, "mcq.single", undefined, 0, { item: mcq, response: { choice: "" } }),
    ).toBe(false);
    // Assisted misses (hint or elimination) are not slips
    expect(
      detectProbableSlip(card, missGrade, 4_000, "mcq.single", undefined, 0, {
        item: mcq,
        response: { choice: "b" },
        assist: { hintOpened: true },
      }),
    ).toBe(false);
    expect(
      detectProbableSlip(card, missGrade, 4_000, "mcq.single", undefined, 0, {
        item: mcq,
        response: { choice: "b" },
        assist: { eliminatedCount: 1 },
      }),
    ).toBe(false);
    // Clean fast answered MCQ miss still qualifies as a slip
    expect(
      detectProbableSlip(card, missGrade, 4_000, "mcq.single", undefined, 0, {
        item: mcq,
        response: { choice: "b" },
      }),
    ).toBe(true);
  });

  it("handles elapsedMs <= 0 in normalizeFluency and prioritizes relearning cards ahead of older overdue cards", () => {
    for (const badMs of [0, -500, Number.NaN]) {
      const f = normalizeFluency("mcq.single", badMs);
      expect(f.clampedMs).toBe(0);
      expect(f.band).toBe("steady");
      expect(f.fluency).toBe(0.55);
    }

    const pack = makeSyntheticPack();
    const itemsById = new Map<string, Item>(pack.items.map((i) => [i.id, i]));
    const overdueCard: ReviewCard = {
      packId: pack.id,
      itemId: "route-1", // bgp
      dueAt: "2026-11-01T00:00:00Z", // 9 days overdue
      stability: 2,
      difficulty: 5,
      reps: 3,
      lapses: 0,
      updatedAt: "2026-10-25T00:00:00Z",
    };
    const relearningCard: ReviewCard = {
      packId: pack.id,
      itemId: "net-1", // cidr, freshly missed 15m ago (10m relearning delay)
      dueAt: "2026-11-10T11:55:00Z",
      stability: 0.4,
      difficulty: 6,
      reps: 0,
      lapses: 1,
      updatedAt: "2026-11-10T11:45:00Z",
    };

    // Even with only 2 due cards, the freshly missed relearning card must lead
    const orderedTwo = orderDueReviewCards([overdueCard, relearningCard], itemsById, "2026-11-10T12:00:00Z");
    expect(orderedTwo.map((c) => c.itemId)).toEqual(["net-1", "route-1"]);

    // With 3 due cards including a second relearning card sharing a concept, relearning stays ahead of overdue
    const secondRelearning: ReviewCard = {
      ...relearningCard,
      itemId: "net-2", // also cidr
      dueAt: "2026-11-10T11:56:00Z",
    };
    const orderedThree = orderDueReviewCards(
      [overdueCard, relearningCard, secondRelearning],
      itemsById,
      "2026-11-10T12:00:00Z",
    );
    expect(orderedThree[0]?.itemId).toBe("net-1");
    expect(orderedThree[1]?.itemId).toBe("net-2");
    expect(orderedThree[2]?.itemId).toBe("route-1");
  });
});

describe("Deterministic Learner Pattern Engine", () => {
  it("tracks non-singleton concepts, detects wheel-spinning, quadrants, format gaps, and strong boosts", () => {
    const pack = makeSyntheticPack();
    const exam = pack.exams[0]!;
    const multi = extractMultiItemConcepts(exam, pack.items, 2);
    expect(multi.has("cidr")).toBe(true);
    expect(multi.has("singleton-only-tag")).toBe(false);

    const masteries: ObjectiveMastery[] = [
      {
        packId: pack.id,
        examCode: exam.code,
        objectiveId: "1.1",
        score: 0.34,
        attempts: 5,
        correctCount: 1,
        rating: 1380,
        rd: 120,
        volatility: 0.07,
        fluency: 0.38,
        updatedAt: "2026-11-10T10:00:00Z",
      },
      {
        packId: pack.id,
        examCode: exam.code,
        objectiveId: "1.2",
        score: 0.88,
        attempts: 5,
        correctCount: 5,
        rating: 1840,
        rd: 85,
        volatility: 0.05,
        fluency: 0.76,
        updatedAt: "2026-11-10T10:00:00Z",
      },
      {
        packId: pack.id,
        examCode: exam.code,
        objectiveId: "2.1",
        score: 0.86,
        attempts: 4,
        correctCount: 4,
        rating: 1810,
        rd: 95,
        volatility: 0.05,
        fluency: 0.4, // accurate_hesitant!
        updatedAt: "2026-11-10T10:00:00Z",
      },
    ];
    const conceptMasteries: ConceptMastery[] = [
      {
        packId: pack.id,
        examCode: exam.code,
        concept: "cidr",
        score: 0.3,
        attempts: 4,
        correctCount: 1,
        lapses: 3,
        updatedAt: "2026-11-10T10:00:00Z",
      },
    ];

    const responses = [
      // Wheel-spinning on 1.1 / cidr (3 recent misses)
      { itemId: "net-1", score: 0, correct: false, elapsedMs: 18_000, createdAt: "2026-11-10T10:05:00Z", hintUsed: true },
      { itemId: "net-2", score: 0, correct: false, elapsedMs: 25_000, createdAt: "2026-11-10T10:04:00Z" },
      { itemId: "net-3", score: 0, correct: false, elapsedMs: 28_000, createdAt: "2026-11-10T10:03:00Z" },
      // High MCQ accuracy on 1.2 & 2.1
      { itemId: "route-1", score: 1, correct: true, elapsedMs: 10_000, createdAt: "2026-11-10T09:55:00Z" },
      { itemId: "route-1", score: 1, correct: true, elapsedMs: 11_000, createdAt: "2026-11-10T09:50:00Z" },
      { itemId: "sec-1", score: 1, correct: true, elapsedMs: 15_000, createdAt: "2026-11-10T09:45:00Z" },
      { itemId: "cry-1", score: 1, correct: true, elapsedMs: 12_000, createdAt: "2026-11-10T09:40:00Z" },
      // Low applied/PBQ accuracy
      { itemId: "cry-2", score: 0, correct: false, elapsedMs: 40_000, createdAt: "2026-11-10T09:35:00Z" },
      { itemId: "cry-2", score: 0, correct: false, elapsedMs: 42_000, createdAt: "2026-11-10T09:30:00Z" },
      { itemId: "cry-2", score: 0.5, correct: false, elapsedMs: 39_000, createdAt: "2026-11-10T09:25:00Z" },
    ];

    const profile = buildLearnerProfile({
      exam,
      items: pack.items,
      masteries,
      conceptMasteries,
      responses,
      latestGrades: {
        "route-1": { correct: true, score: 1 },
        "sec-1": { correct: true, score: 1 },
      },
      nowIso: "2026-11-10T11:00:00Z",
    });

    expect(profile.wheelSpinning.some((w) => w.objectiveId === "1.1")).toBe(true);
    expect(profile.bottleneckConcepts[0]?.concept).toBe("cidr");
    expect(profile.objectiveQuadrants["1.1"]?.quadrant).toBe("conceptual_block");
    expect(profile.objectiveQuadrants["1.2"]?.quadrant).toBe("mastered_fluent");
    expect(profile.objectiveQuadrants["2.1"]?.quadrant).toBe("accurate_hesitant");
    expect(profile.formatGaps.some((g) => g.scope === "exam" && g.weakerBucket === "applied")).toBe(true);

    // 2.1 has an unseen PBQ -> pbq_transfer; 1.2 has no PBQ -> hard_unseen fallback
    const boost21 = profile.strongBoostTargets.find((t) => t.objectiveId === "2.1");
    const boost12 = profile.strongBoostTargets.find((t) => t.objectiveId === "1.2");
    expect(boost21?.action).toBe("pbq_transfer");
    expect(boost12?.action).toBe("hard_unseen");

    const ctx = formatTutorDiagnosticContext(profile, pack.items[0]!, exam);
    expect(ctx).toContain("Objective 1.1 state");
    expect(ctx).toContain("cidr");
    expect(ctx).toContain("wheel-spinning");
  });

  it("scopes wheel-spinning and concept bottlenecks to recent windows so recovered topics clear", () => {
    const pack = makeSyntheticPack();
    const exam = pack.exams[0]!;
    const nowIso = "2026-11-30T12:00:00Z";

    // Misses from 20 days ago must NOT trigger wheel-spinning (7-day window) or recent bottleneck lapses (14-day window)
    const staleResponses = [
      { itemId: "net-1", score: 0, correct: false, elapsedMs: 18_000, createdAt: "2026-11-10T10:05:00Z" },
      { itemId: "net-2", score: 0, correct: false, elapsedMs: 22_000, createdAt: "2026-11-10T10:04:00Z" },
      { itemId: "net-3", score: 0, correct: false, elapsedMs: 25_000, createdAt: "2026-11-10T10:03:00Z" },
      // Recent clean solves show recovery
      { itemId: "net-1", score: 1, correct: true, elapsedMs: 12_000, createdAt: "2026-11-29T10:00:00Z" },
      { itemId: "net-2", score: 1, correct: true, elapsedMs: 12_000, createdAt: "2026-11-29T10:05:00Z" },
    ];
    const conceptMasteries: ConceptMastery[] = [
      {
        packId: pack.id,
        examCode: exam.code,
        concept: "cidr",
        score: 0.85, // recovered above STRONG_MASTERY_THRESHOLD (0.78)
        attempts: 5,
        correctCount: 2,
        lapses: 3, // monotonic historical lapses
        updatedAt: "2026-11-29T10:05:00Z",
      },
    ];

    const profile = buildLearnerProfile({
      exam,
      items: pack.items,
      masteries: [],
      conceptMasteries,
      responses: staleResponses,
      nowIso,
    });

    expect(profile.wheelSpinning).toEqual([]);
    expect(profile.bottleneckConcepts).toEqual([]);
  });
});

describe("Live Dual-Track Policy Engine", () => {
  it("steps down on 2 misses and cools down + pivots to a strong topic on 3 misses", () => {
    const pack = makeSyntheticPack();
    const exam = pack.exams[0]!;
    const masteries: ObjectiveMastery[] = [
      {
        packId: pack.id,
        examCode: exam.code,
        objectiveId: "1.1",
        score: 0.4,
        attempts: 3,
        correctCount: 1,
        rating: 1430,
        rd: 140,
        volatility: 0.06,
        fluency: 0.5,
        updatedAt: "2026-11-10T00:00:00Z",
      },
      {
        packId: pack.id,
        examCode: exam.code,
        objectiveId: "2.1",
        score: 0.88,
        attempts: 5,
        correctCount: 5,
        rating: 1840,
        rd: 90,
        volatility: 0.05,
        fluency: 0.72,
        updatedAt: "2026-11-10T00:00:00Z",
      },
    ];

    const profile = buildLearnerProfile({
      exam,
      items: pack.items,
      masteries,
      nowIso: "2026-11-10T10:00:00Z",
    });

    // Simulate 2 misses on objective 1.1 -> next turn must be scaffold_stepdown on 1.1 (low difficulty)
    let session = createDualTrackSessionState();
    session = advanceDualTrackSessionState(session, {
      item: pack.items.find((i) => i.id === "net-3")!,
      objectiveId: "1.1",
      domainId: "1",
      objectiveTitle: "Subnetting & CIDR",
      track: "weak_zpd",
      score: 0,
      correct: false,
    });
    session = advanceDualTrackSessionState(session, {
      item: pack.items.find((i) => i.id === "net-2")!,
      objectiveId: "1.1",
      domainId: "1",
      objectiveTitle: "Subnetting & CIDR",
      track: "weak_zpd",
      score: 0,
      correct: false,
    });

    const stepDownPick = selectNextDualTrackItem({
      exam,
      candidateItems: pack.items,
      profile,
      masteries,
      session,
      currentItemId: "net-2",
      nowIso: "2026-11-10T10:05:00Z",
      seed: 42,
    });
    expect(stepDownPick?.track).toBe("scaffold_stepdown");
    expect(stepDownPick?.objectiveId).toBe("1.1");
    expect(stepDownPick!.item.difficulty).toBeLessThanOrEqual(0.25);

    // 3rd consecutive miss on 1.1 -> 4-turn cooldown + wheelSpinAlert + pivot to strong_boost!
    session = advanceDualTrackSessionState(session, {
      item: stepDownPick!.item,
      objectiveId: "1.1",
      domainId: "1",
      objectiveTitle: "Subnetting & CIDR",
      track: "scaffold_stepdown",
      score: 0,
      correct: false,
    });
    expect(session.topicCooldowns["1.1"]).toBe(4);
    expect(session.lastWheelSpinAlert?.objectiveId).toBe("1.1");

    const pivotPick = selectNextDualTrackItem({
      exam,
      candidateItems: pack.items,
      profile,
      masteries,
      session,
      currentItemId: stepDownPick!.item.id,
      nowIso: "2026-11-10T10:06:00Z",
      seed: 42,
    });
    expect(pivotPick?.track).toBe("strong_boost");
    expect(pivotPick?.objectiveId).toBe("2.1");
    expect(pivotPick?.wheelSpinAlert?.objectiveId).toBe("1.1");
  });

  it("allocates non-zero strong-topic boost and weak-topic acceleration across real bundled packs", () => {
    const bundles: Array<{ name: string; pack: Pack; examCode: string }> = [
      { name: "secplus-701", pack: secPlusPack, examCode: "SY0-701" },
      { name: "aplus-core1", pack: aplusPack, examCode: "220-1201" },
      { name: "netplus-009", pack: netPlusPack, examCode: "N10-009" },
    ];

    for (const { name, pack, examCode } of bundles) {
      const exam = pack.exams.find((e) => e.code === examCode)!;
      const nowIso = "2026-11-20T12:00:00Z";

      // First 25% of objectives strong (86%), next 40% weak (38%), rest unstarted
      const strongCount = Math.max(2, Math.floor(exam.objectives.length * 0.25));
      const weakEnd = Math.min(exam.objectives.length, strongCount + Math.floor(exam.objectives.length * 0.4));
      const masteries: ObjectiveMastery[] = [];
      exam.objectives.forEach((obj, idx) => {
        if (idx < strongCount) {
          masteries.push({
            packId: pack.id,
            examCode: exam.code,
            objectiveId: obj.id,
            score: 0.86,
            attempts: 6,
            correctCount: 5,
            rating: 1810,
            rd: 95,
            volatility: 0.05,
            fluency: 0.7,
            updatedAt: "2026-11-10T00:00:00Z",
          });
        } else if (idx < weakEnd) {
          masteries.push({
            packId: pack.id,
            examCode: exam.code,
            objectiveId: obj.id,
            score: 0.38,
            attempts: 4,
            correctCount: 1,
            rating: 1415,
            rd: 135,
            volatility: 0.07,
            fluency: 0.42,
            updatedAt: "2026-11-18T00:00:00Z",
          });
        }
      });

      const profile = buildLearnerProfile({ exam, items: pack.items, masteries, nowIso });
      const budget = computeTrackBudget(exam, masteries, createDualTrackSessionState(), profile);
      expect(budget.strongShare, `${name} strongShare`).toBeGreaterThanOrEqual(0.18);
      expect(budget.weakShare, `${name} weakShare`).toBeGreaterThanOrEqual(0.4);

      let session = createDualTrackSessionState();
      let prevItemId: string | null = null;
      const seenTracks = { weak: 0, fluency: 0, strong: 0 };

      for (let turn = 0; turn < 24; turn++) {
        const decision = selectNextDualTrackItem({
          exam,
          candidateItems: pack.items,
          profile,
          masteries,
          session,
          currentItemId: prevItemId,
          nowIso,
          seed: 100 + turn,
        });
        expect(decision, `${name} turn ${turn}`).not.toBeNull();
        if (!decision) break;
        expect(decision.item.id, `${name} no back-to-back repeat`).not.toBe(prevItemId);

        if (decision.track === "weak_zpd" || decision.track === "scaffold_stepdown") seenTracks.weak++;
        else if (decision.track === "fluency_maintenance") seenTracks.fluency++;
        else if (decision.track === "strong_boost") seenTracks.strong++;

        // Simulate realistic outcomes: mostly right on strong, mixed on weak
        const correct = decision.track === "strong_boost" ? true : turn % 3 !== 0;
        session = advanceDualTrackSessionState(session, {
          item: decision.item,
          objectiveId: decision.objectiveId,
          domainId: decision.domainId,
          track: decision.track,
          score: correct ? 1 : 0,
          correct,
        });
        prevItemId = decision.item.id;
      }

      // Zero strong-topic starvation AND strong focus on weak topics
      expect(seenTracks.strong, `${name} strong boost count`).toBeGreaterThanOrEqual(4);
      expect(seenTracks.weak, `${name} weak acceleration count`).toBeGreaterThanOrEqual(10);
    }
  });

  it("ignores other-exam masteries in computeTrackBudget, enforces topicCooldowns across tracks, and scopes wheelSpinAlert", () => {
    const pack = makeSyntheticPack();
    const exam = pack.exams[0]!;
    const nowIso = "2026-11-20T12:00:00Z";

    // Other-exam masteries sharing the same objective IDs must not affect SYN-101's track budget
    const otherExamMasteries: ObjectiveMastery[] = exam.objectives.map((o) => ({
      packId: pack.id,
      examCode: "OTHER-999",
      objectiveId: o.id,
      score: 0.95,
      attempts: 10,
      correctCount: 10,
      rating: 2050,
      rd: 70,
      volatility: 0.05,
      fluency: 0.9,
      updatedAt: nowIso,
    }));
    const emptyProfile = buildLearnerProfile({ exam, items: pack.items, masteries: [], nowIso });
    const budgetWithOtherExam = computeTrackBudget(exam, otherExamMasteries, createDualTrackSessionState(), emptyProfile);
    const budgetBaseline = computeTrackBudget(exam, [], createDualTrackSessionState(), emptyProfile);
    expect(budgetWithOtherExam).toEqual(budgetBaseline);

    // Put 2.1 (strong_boost target) on cooldown and verify strong_boost picks another strong objective (1.2) instead
    const masteries: ObjectiveMastery[] = [
      {
        packId: pack.id,
        examCode: exam.code,
        objectiveId: "1.2",
        score: 0.88,
        attempts: 6,
        correctCount: 5,
        rating: 1840,
        rd: 85,
        volatility: 0.05,
        fluency: 0.78,
        updatedAt: nowIso,
      },
      {
        packId: pack.id,
        examCode: exam.code,
        objectiveId: "2.1",
        score: 0.9,
        attempts: 6,
        correctCount: 6,
        rating: 1880,
        rd: 80,
        volatility: 0.05,
        fluency: 0.8,
        updatedAt: nowIso,
      },
    ];
    const profileWithUnrelatedSpin = buildLearnerProfile({
      exam,
      items: pack.items,
      masteries,
      responses: [
        // 1.1 is wheel-spinning in profile history, unrelated to 1.2 / 2.1
        { itemId: "net-1", score: 0, correct: false, elapsedMs: 20_000, createdAt: "2026-11-20T11:55:00Z" },
        { itemId: "net-2", score: 0, correct: false, elapsedMs: 22_000, createdAt: "2026-11-20T11:54:00Z" },
        { itemId: "net-3", score: 0, correct: false, elapsedMs: 24_000, createdAt: "2026-11-20T11:53:00Z" },
      ],
      nowIso,
    });
    expect(profileWithUnrelatedSpin.wheelSpinning.some((w) => w.objectiveId === "1.1")).toBe(true);

    // Cooldown 2.1 and 1.1; restrict candidate pool to 1.2 and 2.1 so strong_boost / fluency picks must avoid 2.1
    const cooledSession = {
      ...createDualTrackSessionState(),
      topicCooldowns: { "2.1": 3, "1.1": 3 },
      turnIndex: 5,
      trackCounts: { weak: 4, fluency: 1, strong: 0, curveball: 0 },
    };
    const strongCandidates = pack.items.filter((i) => i.objectives.includes("1.2") || i.objectives.includes("2.1"));
    const decision = selectNextDualTrackItem({
      exam,
      candidateItems: strongCandidates,
      profile: profileWithUnrelatedSpin,
      masteries,
      session: cooledSession,
      nowIso,
      seed: 7,
    });
    expect(decision?.objectiveId).toBe("1.2");
    // Unrelated 1.1 wheel-spin from profile history must NOT attach to a 1.2 decision
    expect(decision?.wheelSpinAlert).toBeNull();
  });
});
