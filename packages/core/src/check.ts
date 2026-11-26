import { compileRules, evaluatePacket, type FirewallRule } from "./firewall.ts";
import type { Item } from "./items.ts";
import type { Pack } from "./pack.ts";

export interface Issue {
  itemId: string;
  message: string;
}

const ANY_RULE = { src: "any", dst: "any", port: "any", proto: "any" } as const;

/** Rulesets that must lose points on every firewall item, or its tests don't test anything. */
const KNOWN_WRONG: [string, FirewallRule[]][] = [
  ["an empty ruleset", []],
  ["allow-all", [{ action: "allow", ...ANY_RULE }]],
  ["deny-all", [{ action: "deny", ...ANY_RULE }]],
];

/**
 * Semantic checks a schema can't express: is the item actually solvable,
 * and does it actually test something? Runs on every item before it ships (plan §9).
 */
export function checkItem(item: Item): Issue[] {
  const issues: Issue[] = [];
  const add = (message: string) => issues.push({ itemId: item.id, message });

  if (item.type === "pbq.firewall") {
    const ref = compileRules(item.referenceSolution);
    if (!ref.ok) {
      for (const e of ref.errors) add(`reference rule ${e.rule + 1}: ${e.message}`);
    } else {
      if (item.referenceSolution.length > item.editor.maxRules) add("reference solution exceeds maxRules");
      item.tests.forEach((t, i) => {
        const r = evaluatePacket(ref.rules, item.editor.defaultPolicy, t);
        if (!r.pass) add(`reference solution fails test ${i + 1} (${t.src} → ${t.dst}:${t.port}/${t.proto})`);
      });
    }
    for (const [label, rules] of KNOWN_WRONG) {
      const c = compileRules(rules);
      if (!c.ok) continue;
      const allPass = item.tests.every((t) => evaluatePacket(c.rules, item.editor.defaultPolicy, t).pass);
      if (allPass) add(`${label} passes every test; add tests that tell it apart`);
    }
    const expects = new Set(item.tests.map((t) => t.expect));
    if (expects.size < 2) add("tests should include both allow and deny expectations");
  }

  if (item.type === "ordering" && item.steps.every((s, i) => s.id === item.correctOrder[i])) {
    add("steps are listed in the correct order; shuffle the authored order");
  }

  return issues;
}

export function checkPack(pack: Pack): Issue[] {
  return pack.items.flatMap(checkItem);
}
