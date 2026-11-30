import { describe, expect, it } from "vitest";
import {
  buildExamSimulation,
  IS_PBQ,
  objectivePriority,
  Pack,
  primaryDomainForItem,
  scoreExamSession,
  summarizeDomainMastery,
  updateMastery,
  type ObjectiveMastery,
} from "../src/index.ts";
import raw from "../../../packs/secplus-701/pack.json";

const pack = Pack.parse(raw);

describe("exam simulation", () => {
  it("builds a full 90-question, 90-minute SY0-701 exam with 5 PBQs first and domain weighting", () => {
    const session = buildExamSimulation(pack, "SY0-701", { seed: 42 });
    const items = session.itemIds.map((id) => pack.items.find((i) => i.id === id)!);
    expect(session.durationSeconds).toBe(90 * 60);
    expect(items).toHaveLength(90);
    expect(items.some((i) => i.type === "tf" || i.type === "flashcard" || i.type === "short_answer")).toBe(false);

    // 5 PBQs at the start, followed by 85 standard items.
    const pbqs = items.filter((i) => IS_PBQ[i.type]);
    expect(pbqs).toHaveLength(5);
    expect(items.slice(0, 5).every((i) => IS_PBQ[i.type])).toBe(true);
    expect(items.slice(5).every((i) => !IS_PBQ[i.type])).toBe(true);

    // Every Security+ domain is represented close to blueprint target (12/22/18/28/20).
    const exam = pack.exams[0]!;
    const counts = new Map<string, number>();
    for (const item of items) {
      const domainId = primaryDomainForItem(exam, item);
      if (domainId) counts.set(domainId, (counts.get(domainId) ?? 0) + 1);
    }
    for (const domain of exam.blueprint.domains) {
      const share = (counts.get(domain.id) ?? 0) / items.length;
      expect(Math.abs(share - domain.weight)).toBeLessThanOrEqual(0.05);
    }
  });

  it("excludes practice-only T/F items and puts PBQs first", () => {
    const session = buildExamSimulation(pack, "SY0-701", { seed: 42 });
    const items = session.itemIds.map((id) => pack.items.find((i) => i.id === id)!);
    expect(items.some((i) => i.type === "tf")).toBe(false);
    expect(items.length).toBeGreaterThan(0);

    // Every PBQ must appear before the first non-PBQ item.
    const firstNonPbq = items.findIndex((i) => !IS_PBQ[i.type]);
    if (firstNonPbq !== -1) {
      expect(items.slice(firstNonPbq).every((i) => !IS_PBQ[i.type])).toBe(true);
    }
  });

  it("scores answered and unanswered items accurately (unanswered firewall scores 0)", () => {
    const session = buildExamSimulation(pack, "SY0-701", { seed: 7 });
    // Leave firewall PBQ unanswered, answer an MCQ single present in this exam session correctly.
    const mcq = session.itemIds
      .map((id) => pack.items.find((i) => i.id === id)!)
      .find((i) => i.type === "mcq.single")!;
    if (mcq.type !== "mcq.single") throw new Error("unreachable");
    session.answers[mcq.id] = { choice: mcq.answer };
    session.remainingSeconds = session.durationSeconds - 125;

    const report = scoreExamSession(pack, session);
    expect(report.isEstimate).toBe(true);
    expect(report.answeredCount).toBe(1);
    expect(report.totalTimeSeconds).toBe(125);

    const fwResult = report.items.find((r) => r.type === "pbq.firewall");
    if (fwResult) {
      expect(fwResult.answered).toBe(false);
      expect(fwResult.grade.score).toBe(0);
    }

    const mcqResult = report.items.find((r) => r.itemId === mcq.id)!;
    expect(mcqResult.answered).toBe(true);
    expect(mcqResult.grade.correct).toBe(true);
    expect(report.byDomain).toHaveLength(pack.exams[0]!.blueprint.domains.length);
  });

  it("produces scaled score 900 and passed=true when all items are answered perfectly", () => {
    const session = buildExamSimulation(pack, "SY0-701", { seed: 1 });
    for (const id of session.itemIds) {
      const item = pack.items.find((i) => i.id === id)!;
      switch (item.type) {
        case "mcq.single":
          session.answers[id] = { choice: item.answer };
          break;
        case "mcq.multi":
          session.answers[id] = { choices: [...item.answers] };
          break;
        case "matching":
          session.answers[id] = { pairs: { ...item.pairs } };
          break;
        case "ordering":
          session.answers[id] = { order: [...item.correctOrder] };
          break;
        case "pbq.firewall":
          session.answers[id] = { rules: item.referenceSolution.map((r) => ({ ...r })) };
          break;
        case "pbq.config":
          session.answers[id] = {
            selections: Object.fromEntries(item.fields.map((f) => [f.id, f.accepted[0]!])),
          };
          break;
        case "pbq.log":
          session.answers[id] = {
            answers: Object.fromEntries(item.questions.map((q) => [q.id, q.accepted[0]!])),
          };
          break;
        case "pbq.topology":
          session.answers[id] = {
            placements: Object.fromEntries(
              item.zones.flatMap((z) => z.slots).map((s) => [s.id, s.accepted[0]!]),
            ),
          };
          break;
        case "pbq.terminal":
          session.answers[id] = {
            history: [...item.requiredCommands],
            answers: Object.fromEntries(item.questions.map((q) => [q.id, q.accepted[0]!])),
          };
          break;
        case "pbq.hotspot":
          session.answers[id] = {
            assignments: Object.fromEntries(item.hotspots.map((h) => [h.id, h.accepted[0]!])),
          };
          break;
      }
    }
    const report = scoreExamSession(pack, session);
    expect(report.rawScore).toBe(1);
    expect(report.estimatedScaledScore).toBe(900);
    expect(report.passed).toBe(true);
  });
});

describe("mastery model", () => {
  it("increases mastery on correct answers and decreases on misses", () => {
    const up = updateMastery(null, 0.5, 1, true);
    expect(up.score).toBeGreaterThan(0.5);
    expect(up.attempts).toBe(1);
    expect(up.correctCount).toBe(1);

    const down = updateMastery(up, 0.5, 0, false);
    expect(down.score).toBeLessThan(up.score);
    expect(down.attempts).toBe(2);
    expect(down.correctCount).toBe(1);
  });

  it("prioritizes higher-weight, weaker, and staler objectives", () => {
    const highWeightWeak = objectivePriority(0.28, 0.2, 5);
    const lowWeightStrong = objectivePriority(0.12, 0.9, 0);
    expect(highWeightWeak).toBeGreaterThan(lowWeightStrong);
  });

  it("summarizes mastery per domain", () => {
    const exam = pack.exams[0]!;
    const masteries: ObjectiveMastery[] = [
      {
        packId: pack.id,
        examCode: exam.code,
        objectiveId: "4.5",
        score: 0.8,
        attempts: 3,
        correctCount: 2,
        updatedAt: "2026-11-26T00:00:00Z",
      },
    ];
    const summary = summarizeDomainMastery(exam, masteries);
    const d4 = summary.find((d) => d.domainId === "4")!;
    expect(d4.attemptedObjectives).toBe(1);
    expect(d4.averageScore).toBeCloseTo(0.8);
    const d2 = summary.find((d) => d.domainId === "2")!;
    expect(d2.averageScore).toBeNull();
  });
});
