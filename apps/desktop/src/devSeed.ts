import {
  buildExamSimulation,
  grade,
  normalizeObjectiveId,
  scoreExamSession,
  type AnyResponse,
  type Item,
  type Pack,
} from "@kenning/core";
import type { Repository } from "@kenning/storage";

/**
 * Dev-only study history for screenshots and audits (`pnpm dev`, then open `/?demo#/mastery`).
 * Records three weeks of practice and one finished exam through the real Repository,
 * so mastery, FSRS due dates and readiness are computed the same way a learner's would be.
 * Strong on domains 1 and 2, weak on 4, so every screen has something to say.
 */
export async function seedDemoHistory(repo: Repository, pack: Pack): Promise<void> {
  const exam = pack.exams[0]!;
  const rng = mulberry32(701);
  const accuracyByDomain: Record<string, number> = { "1": 0.9, "2": 0.8, "3": 0.65, "4": 0.4, "5": 0.7 };
  const domainOf = (item: Item) => {
    const obj = item.objectives.map((o) => normalizeObjectiveId(exam, o)).find(Boolean);
    return obj ? obj.split(".")[0]! : "1";
  };

  const simple = pack.items.filter((i) => i.type === "mcq.single" || i.type === "mcq.multi" || i.type === "tf");
  const now = Date.now();
  const day = 86_400_000;
  const plan = simple.slice(0, 70);
  for (let n = 0; n < plan.length; n++) {
    const item = plan[n]!;
    const p = accuracyByDomain[domainOf(item)] ?? 0.7;
    const response = answerFor(item, rng() < p);
    if (!response) continue;
    const daysAgo = 20 - Math.floor((n / plan.length) * 18);
    await repo.recordResponse({
      pack,
      examCode: exam.code,
      item,
      mode: "practice",
      response,
      grade: grade(item as never, response as never),
      elapsedMs: 20_000 + Math.floor(rng() * 50_000),
      createdAt: new Date(now - daysAgo * day - Math.floor(rng() * day * 0.5)).toISOString(),
    });
  }

  const session = buildExamSimulation(pack, exam.code, {
    maxQuestions: 40,
    seed: 7,
    now: new Date(now - 4 * day).toISOString(),
  });
  for (const id of session.itemIds) {
    const item = pack.items.find((i) => i.id === id)!;
    const p = accuracyByDomain[domainOf(item)] ?? 0.7;
    const response = answerFor(item, rng() < p);
    if (response) session.answers[id] = response;
    session.timePerItemMs[id] = 30_000 + Math.floor(rng() * 60_000);
  }
  session.status = "completed";
  session.completedAt = new Date(now - 4 * day + 52 * 60_000).toISOString();
  session.updatedAt = session.completedAt;
  session.remainingSeconds = session.durationSeconds - 52 * 60;
  session.report = scoreExamSession(pack, session);
  await repo.saveExamSession(session);
}

function answerFor(item: Item, correct: boolean): AnyResponse | null {
  switch (item.type) {
    case "mcq.single": {
      const wrong = item.choices.find((c) => c.id !== item.answer)!.id;
      return { choice: correct ? item.answer : wrong };
    }
    case "mcq.multi":
      return { choices: correct ? item.answers : item.answers.slice(0, 1) };
    case "tf":
      return { answer: correct ? item.answer : !item.answer };
    default:
      return null;
  }
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
