import { describe, expect, it } from "vitest";
import {
  buildExamSimulation,
  IS_PBQ,
  objectivePriority,
  Pack,
  primaryDomainForItem,
  scoreExamSession,
  summarizeDomainMastery,
  summarizeExamExposure,
  updateMastery,
  type ObjectiveMastery,
} from "../src/index.ts";
import raw from "../../../packs/secplus-701/pack.json";
import rawAPlus from "../../../packs/aplus/pack.json";

const pack = Pack.parse(raw);
const aplusPack = Pack.parse(rawAPlus);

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

  it("avoids repeating questions across consecutive 90-question SY0-701 simulations using priorExposure", () => {
    const exam = pack.exams[0]!;
    const sessions = [];

    const sim1 = buildExamSimulation(pack, "SY0-701", {
      seed: 101,
      now: "2026-11-01T10:00:00Z",
    });
    sessions.push(sim1);

    const sim2 = buildExamSimulation(pack, "SY0-701", {
      seed: 202,
      now: "2026-11-05T10:00:00Z",
      priorExposure: summarizeExamExposure(sessions),
    });
    sessions.push(sim2);

    const sim3 = buildExamSimulation(pack, "SY0-701", {
      seed: 303,
      now: "2026-11-10T10:00:00Z",
      priorExposure: summarizeExamExposure(sessions),
    });
    sessions.push(sim3);

    const s1 = new Set(sim1.itemIds);
    const s2 = new Set(sim2.itemIds);
    const s3 = new Set(sim3.itemIds);
    const union12 = new Set([...s1, ...s2]);
    const union = new Set([...s1, ...s2, ...s3]);

    // Exams 1 & 2 have zero overlap (180/180 distinct). Exam 3 draws every remaining unseen item per domain
    // (Domain 4 has 73 standard items vs ~75 needed across 3 exams), yielding >= 265/270 distinct items,
    // and any domain backfill on Exam 3 comes from Exam 1 (oldest) before Exam 2.
    expect(sim1.itemIds).toHaveLength(90);
    expect(sim2.itemIds).toHaveLength(90);
    expect(sim3.itemIds).toHaveLength(90);
    expect(union12.size).toBe(180);
    expect(union.size).toBeGreaterThanOrEqual(265);
    const sim3FromSim2 = sim3.itemIds.filter((id) => s2.has(id));
    expect(sim3FromSim2).toHaveLength(0);

    // Domain weights remain faithful to the SY0-701 blueprint on every exam.
    for (const sim of [sim1, sim2, sim3]) {
      const counts = new Map<string, number>();
      for (const id of sim.itemIds) {
        const item = pack.items.find((i) => i.id === id)!;
        const domainId = primaryDomainForItem(exam, item);
        if (domainId) counts.set(domainId, (counts.get(domainId) ?? 0) + 1);
      }
      for (const domain of exam.blueprint.domains) {
        const share = (counts.get(domain.id) ?? 0) / sim.itemIds.length;
        expect(Math.abs(share - domain.weight)).toBeLessThanOrEqual(0.06);
      }
    }

    // Exam 4 draws all 22 remaining unseen items first, then backfills from Exam 1 (oldest) before Exam 3 (newest).
    const exposureBefore4 = summarizeExamExposure(sessions);
    const sim4 = buildExamSimulation(pack, "SY0-701", {
      seed: 404,
      priorExposure: exposureBefore4,
    });
    const unseenBefore4 = pack.items
      .filter((i) => !["tf", "flashcard", "short_answer"].includes(i.type) && !union.has(i.id))
      .map((i) => i.id);
    const drawnFromUnseen = unseenBefore4.filter((id) => sim4.itemIds.includes(id));
    expect(drawnFromUnseen.length).toBeGreaterThanOrEqual(Math.min(18, unseenBefore4.length));

    const fromSim1 = sim4.itemIds.filter((id) => s1.has(id)).length;
    const fromSim3 = sim4.itemIds.filter((id) => s3.has(id)).length;
    expect(fromSim1).toBeGreaterThan(fromSim3);
  });

  it("maximizes unseen coverage across consecutive simulations on A+ Core 1 (220-1201) and Core 2 (220-1202)", () => {
    // Derive bank sizes from the pack so content updates don't break the coverage math.
    const EXCLUDED = ["tf", "flashcard", "short_answer"];
    const cores = ["220-1201", "220-1202"].map((code) => {
      const eligible = aplusPack.items.filter(
        (i) => !EXCLUDED.includes(i.type) && i.objectives.some((r) => r.startsWith(`${code}:`)),
      );
      return { code, totalEligible: eligible.length, totalPbqs: eligible.filter((i) => IS_PBQ[i.type]).length };
    });

    const sessionsByCore = new Map<string, ReturnType<typeof buildExamSimulation>[]>();

    for (const { code, totalEligible, totalPbqs } of cores) {
      const exam = aplusPack.exams.find((e) => e.code === code)!;
      const prefix = `${code}:`;
      const sessions = [];

      const sim1 = buildExamSimulation(aplusPack, code, {
        seed: 111,
        now: "2026-11-01T10:00:00Z",
      });
      sessions.push(sim1);

      const sim2 = buildExamSimulation(aplusPack, code, {
        seed: 222,
        now: "2026-11-05T10:00:00Z",
        priorExposure: summarizeExamExposure(sessions),
      });
      sessions.push(sim2);

      const sim3 = buildExamSimulation(aplusPack, code, {
        seed: 333,
        now: "2026-11-10T10:00:00Z",
        priorExposure: summarizeExamExposure(sessions),
      });
      sessions.push(sim3);
      sessionsByCore.set(code, sessions);

      const s1 = new Set(sim1.itemIds);
      const s2 = new Set(sim2.itemIds);
      const s3 = new Set(sim3.itemIds);
      const union12 = new Set([...s1, ...s2]);
      const union123 = new Set([...s1, ...s2, ...s3]);

      expect(sim1.itemIds).toHaveLength(90);
      expect(sim2.itemIds).toHaveLength(90);
      expect(sim3.itemIds).toHaveLength(90);

      // Every item drawn belongs strictly to this core, with 5 PBQs first on every simulation.
      for (const sim of [sim1, sim2, sim3]) {
        const items = sim.itemIds.map((id) => aplusPack.items.find((i) => i.id === id)!);
        expect(items.every((i) => i.objectives.some((r) => r.startsWith(prefix)))).toBe(true);
        expect(items.slice(0, 5).every((i) => IS_PBQ[i.type])).toBe(true);
        expect(items.slice(5).every((i) => !IS_PBQ[i.type])).toBe(true);

        const counts = new Map<string, number>();
        for (const item of items) {
          const domainId = primaryDomainForItem(exam, item);
          if (domainId) counts.set(domainId, (counts.get(domainId) ?? 0) + 1);
        }
        for (const domain of exam.blueprint.domains) {
          const share = (counts.get(domain.id) ?? 0) / items.length;
          expect(Math.abs(share - domain.weight)).toBeLessThanOrEqual(0.06);
        }
      }

      // Exam 2 may repeat an Exam 1 MCQ only when its domain has no unseen MCQ left to meet the
      // blueprint weight; PBQs never repeat while unseen PBQs remain. Enough exams cover the bank.
      const domainOf = (id: string) => primaryDomainForItem(exam, aplusPack.items.find((i) => i.id === id)!);
      const unseenAfter2 = aplusPack.items.filter(
        (i) =>
          !EXCLUDED.includes(i.type) &&
          !IS_PBQ[i.type] &&
          i.objectives.some((r) => r.startsWith(prefix)) &&
          !union12.has(i.id),
      );
      for (const id of [...s2].filter((x) => s1.has(x))) {
        expect(unseenAfter2.some((i) => primaryDomainForItem(exam, i) === domainOf(id))).toBe(false);
      }
      const pbqUnion12 = new Set(
        [...union12].filter((id) => IS_PBQ[aplusPack.items.find((i) => i.id === id)!.type]),
      );
      expect(pbqUnion12.size).toBe(Math.min(totalPbqs, 10));
      // Keep sitting exams until PBQs (5 per exam) and MCQs (85 per exam) could all have been seen.
      const needed = Math.max(3, Math.ceil(totalPbqs / 5), Math.ceil((totalEligible - totalPbqs) / 85));
      const seen = new Set(union123);
      for (let n = 4; n <= needed; n++) {
        const sim = buildExamSimulation(aplusPack, code, {
          seed: 111 * n,
          now: `2026-11-${String(10 + n).padStart(2, "0")}T10:00:00Z`,
          priorExposure: summarizeExamExposure(sessions),
        });
        sessions.push(sim);
        for (const id of sim.itemIds) seen.add(id);
      }
      expect(seen.size).toBe(totalEligible);

      // Exam 3 must backfill from single-exposure items (oldest Exam 1-only items) before twice-seen items.
      const seenTwiceBefore3 = new Set([...s1].filter((id) => s2.has(id)));
      const sim1Only = new Set([...s1].filter((id) => !s2.has(id)));
      const sim3FromOldest = sim3.itemIds.filter((id) => sim1Only.has(id)).length;
      const sim3FromTwiceSeen = sim3.itemIds.filter((id) => seenTwiceBefore3.has(id)).length;
      expect(sim3FromOldest).toBeGreaterThan(sim3FromTwiceSeen);
    }

    // Passing 220-1201 exposure into a 220-1202 draw does not alter 220-1202 selection.
    const core1Exposure = summarizeExamExposure(sessionsByCore.get("220-1201")!);
    const core2Fresh = buildExamSimulation(aplusPack, "220-1202", { seed: 777, now: "2026-11-12T10:00:00Z" });
    const core2WithCore1Exposure = buildExamSimulation(aplusPack, "220-1202", {
      seed: 777,
      now: "2026-11-12T10:00:00Z",
      priorExposure: core1Exposure,
    });
    expect(core2WithCore1Exposure.itemIds).toEqual(core2Fresh.itemIds);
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

  it("scales exam duration proportionally when eligible pool is smaller than blueprint maxQuestions and respects pbqLimit", () => {
    const tinyPack = Pack.parse({
      ...pack,
      items: pack.items.slice(0, 20),
    });
    const sim = buildExamSimulation(tinyPack, "SY0-701", { pbqLimit: 0, seed: 7 });
    const pbqsInSim = sim.itemIds.filter((id) => IS_PBQ[tinyPack.items.find((i) => i.id === id)!.type]);
    expect(pbqsInSim).toHaveLength(0);
    expect(sim.durationSeconds).toBeLessThan(tinyPack.exams[0]!.blueprint.minutes * 60);
  });

  it("guards NaN priorRating in updateMastery", () => {
    const res = updateMastery(null, 0.5, 1, true, { priorRating: Number.NaN });
    expect(Number.isFinite(res.score)).toBe(true);
    expect(Number.isFinite(res.rating)).toBe(true);
    expect(Number.isFinite(res.rd)).toBe(true);
  });
});
