import { compileRules, evaluatePacket, type FirewallRule, type PacketResult, type RuleError } from "./firewall.ts";
import type { Item, ItemOf, ItemType } from "./items.ts";
import { historySatisfiesCommand } from "./terminal.ts";

/** What the user submitted, per item type. */
export type ResponseFor<T extends ItemType> = {
  "mcq.single": { choice: string };
  "mcq.multi": { choices: string[] };
  tf: { answer: boolean };
  flashcard: { confidence: "again" | "hard" | "good" | "easy" };
  short_answer: { text: string };
  matching: { pairs: Record<string, string> };
  ordering: { order: string[] };
  "pbq.firewall": { rules: FirewallRule[] };
  "pbq.config": { selections: Record<string, string> };
  "pbq.log": { answers: Record<string, string> };
  "pbq.topology": { placements: Record<string, string> };
  "pbq.terminal": { history: string[]; answers: Record<string, string> };
  "pbq.hotspot": { assignments: Record<string, string> };
}[T];

export type Grade = {
  /** 0..1. Partial credit where the item type allows it. */
  score: number;
  correct: boolean;
} & (
  | { type: "mcq.single" }
  | { type: "tf" }
  | { type: "flashcard" }
  | { type: "short_answer" }
  | { type: "mcq.multi"; missed: string[]; wrong: string[] }
  | { type: "matching"; perPair: Record<string, boolean> }
  | { type: "ordering"; positionCorrect: boolean[] }
  | { type: "pbq.firewall"; ruleErrors: RuleError[]; results: PacketResult[] }
  | { type: "pbq.config"; perField: Record<string, boolean> }
  | { type: "pbq.log"; perQuestion: Record<string, boolean> }
  | { type: "pbq.topology"; perSlot: Record<string, boolean> }
  | { type: "pbq.terminal"; perQuestion: Record<string, boolean>; perCommand: Record<string, boolean> }
  | { type: "pbq.hotspot"; perHotspot: Record<string, boolean> }
);

export function grade<T extends ItemType>(item: ItemOf<T>, response: ResponseFor<T>): Grade {
  // Narrowing on a generic T doesn't flow into the response, so dispatch on the union.
  return gradeAny(item as Item, response as ResponseFor<ItemType>);
}

function gradeAny(item: Item, response: ResponseFor<ItemType>): Grade {
  switch (item.type) {
    case "mcq.single": {
      const r = response as ResponseFor<"mcq.single">;
      const correct = r.choice === item.answer;
      return { type: item.type, score: correct ? 1 : 0, correct };
    }
    case "tf": {
      const r = response as ResponseFor<"tf">;
      const correct = r.answer === item.answer;
      return { type: item.type, score: correct ? 1 : 0, correct };
    }
    case "flashcard": {
      const r = response as ResponseFor<"flashcard">;
      const scoreMap = { again: 0, hard: 0.6, good: 1, easy: 1 } as const;
      const score = scoreMap[r.confidence];
      return { type: item.type, score, correct: r.confidence === "good" || r.confidence === "easy" };
    }
    case "short_answer": {
      const r = response as ResponseFor<"short_answer">;
      const given = r.text.trim().replace(/\s+/g, " ").toLowerCase();
      const correct =
        given.length > 0 && item.accepted.some((a) => a.trim().replace(/\s+/g, " ").toLowerCase() === given);
      return { type: item.type, score: correct ? 1 : 0, correct };
    }
    case "mcq.multi": {
      const r = response as ResponseFor<"mcq.multi">;
      const picked = new Set(r.choices);
      const missed = item.answers.filter((a) => !picked.has(a));
      const wrong = [...picked].filter((c) => !item.answers.includes(c));
      // All-or-nothing, as on the real exam.
      const correct = missed.length === 0 && wrong.length === 0;
      return { type: item.type, score: correct ? 1 : 0, correct, missed, wrong };
    }
    case "matching": {
      const r = response as ResponseFor<"matching">;
      const perPair: Record<string, boolean> = {};
      for (const [l, rId] of Object.entries(item.pairs)) perPair[l] = r.pairs[l] === rId;
      const hits = Object.values(perPair).filter(Boolean).length;
      const total = Object.keys(item.pairs).length;
      return { type: item.type, score: hits / total, correct: hits === total, perPair };
    }
    case "ordering": {
      const r = response as ResponseFor<"ordering">;
      const exactLength = r.order.length === item.correctOrder.length;
      const noDuplicates = new Set(r.order).size === r.order.length;
      const positionCorrect = item.correctOrder.map((id, i) => r.order[i] === id);
      const baseScore = kendallScore(item.correctOrder, r.order);
      const penalty = exactLength && noDuplicates ? 1 : item.correctOrder.length / Math.max(r.order.length, item.correctOrder.length);
      const score = Number((baseScore * penalty).toFixed(4));
      return {
        type: item.type,
        score,
        correct: exactLength && noDuplicates && positionCorrect.every(Boolean),
        positionCorrect,
      };
    }
    case "pbq.firewall": {
      const r = response as ResponseFor<"pbq.firewall">;
      const rules = r.rules.slice(0, item.editor.maxRules);
      const compiled = compileRules(rules);
      if (!compiled.ok) {
        return { type: item.type, score: 0, correct: false, ruleErrors: compiled.errors, results: [] };
      }
      const results = item.tests.map((t) => evaluatePacket(compiled.rules, item.editor.defaultPolicy, t));
      const passed = results.filter((x) => x.pass).length;
      return {
        type: item.type,
        score: passed / results.length,
        correct: passed === results.length,
        ruleErrors: [],
        results,
      };
    }
    case "pbq.config": {
      const r = response as ResponseFor<"pbq.config">;
      const perField: Record<string, boolean> = {};
      for (const f of item.fields) {
        const picked = r.selections[f.id];
        perField[f.id] = picked !== undefined && f.accepted.includes(picked);
      }
      const hits = Object.values(perField).filter(Boolean).length;
      const total = item.fields.length;
      return {
        type: item.type,
        score: hits / total,
        correct: hits === total,
        perField,
      };
    }
    case "pbq.log": {
      const r = response as ResponseFor<"pbq.log">;
      const perQuestion: Record<string, boolean> = {};
      const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
      for (const q of item.questions) {
        const given = norm(r.answers[q.id] ?? "");
        perQuestion[q.id] = given.length > 0 && q.accepted.some((a) => norm(a) === given);
      }
      const hits = Object.values(perQuestion).filter(Boolean).length;
      const total = item.questions.length;
      return {
        type: item.type,
        score: hits / total,
        correct: hits === total,
        perQuestion,
      };
    }
    case "pbq.topology": {
      const r = response as ResponseFor<"pbq.topology">;
      const allSlots = item.zones.flatMap((z) => z.slots);
      const perSlot: Record<string, boolean> = {};
      for (const slot of allSlots) {
        const placed = r.placements[slot.id];
        perSlot[slot.id] = placed !== undefined && slot.accepted.includes(placed);
      }
      const hits = Object.values(perSlot).filter(Boolean).length;
      const total = allSlots.length;
      return {
        type: item.type,
        score: hits / total,
        correct: hits === total,
        perSlot,
      };
    }
    case "pbq.terminal": {
      const r = response as ResponseFor<"pbq.terminal">;
      const perQuestion: Record<string, boolean> = {};
      const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
      for (const q of item.questions) {
        const given = norm(r.answers[q.id] ?? "");
        perQuestion[q.id] = given.length > 0 && q.accepted.some((a) => norm(a) === given);
      }
      const perCommand: Record<string, boolean> = {};
      for (const req of item.requiredCommands) {
        perCommand[req] = historySatisfiesCommand(r.history, req);
      }
      const qHits = Object.values(perQuestion).filter(Boolean).length;
      const cHits = Object.values(perCommand).filter(Boolean).length;
      const total = item.questions.length + item.requiredCommands.length;
      return {
        type: item.type,
        score: total === 0 ? 1 : (qHits + cHits) / total,
        correct: qHits + cHits === total,
        perQuestion,
        perCommand,
      };
    }
    case "pbq.hotspot": {
      const r = response as ResponseFor<"pbq.hotspot">;
      const perHotspot: Record<string, boolean> = {};
      for (const h of item.hotspots) {
        const assigned = r.assignments[h.id];
        perHotspot[h.id] = assigned !== undefined && h.accepted.includes(assigned);
      }
      const hits = Object.values(perHotspot).filter(Boolean).length;
      const total = item.hotspots.length;
      return {
        type: item.type,
        score: hits / total,
        correct: hits === total,
        perHotspot,
      };
    }
  }
}

/**
 * Fraction of step pairs in the right relative order (normalized Kendall tau).
 * Swapping two adjacent steps costs little; reversing everything scores 0.
 */
export function kendallScore(correct: string[], given: string[]): number {
  const pos = new Map(given.map((id, i) => [id, i]));
  let agree = 0;
  let total = 0;
  for (let i = 0; i < correct.length; i++) {
    for (let j = i + 1; j < correct.length; j++) {
      total++;
      const a = pos.get(correct[i]!);
      const b = pos.get(correct[j]!);
      if (a !== undefined && b !== undefined && a < b) agree++;
    }
  }
  return total === 0 ? 1 : agree / total;
}
