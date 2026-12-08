import { compileRules, evaluatePacket, type FirewallRule } from "./firewall.ts";
import { grade } from "./grading.ts";
import { Item } from "./items.ts";
import type { Pack } from "./pack.ts";
import { runTerminalCommand } from "./terminal.ts";
import { applyVariantParameterSet } from "./variants.ts";

export type IssueSeverity = "error" | "warning";

export interface Issue {
  itemId: string;
  ruleId: string;
  severity: IssueSeverity;
  message: string;
}

const ANY_RULE = { src: "any", dst: "any", port: "any", proto: "any" } as const;

/** Rulesets that must lose points on every firewall item, or its tests don't test anything. */
const KNOWN_WRONG: [string, FirewallRule[]][] = [
  ["an empty ruleset", []],
  ["allow-all", [{ action: "allow", ...ANY_RULE }]],
  ["deny-all", [{ action: "deny", ...ANY_RULE }]],
];

const EMPTY_SCORE_CEILING = 0.2;
const PLACEHOLDER_PREFIX_RE = /^(?:e\.?\s*g\.?|ex\.?|example|hint)\s*[:,-]?\s*/i;
const IPV4_HOST_PORT_RE = /\b(?:\d{1,3}\.){3}\d{1,3}:\d{1,5}\b/;
const IPV4_HOST_RE = /\b(?:\d{1,3}\.){3}\d{1,3}\b/;

function normalizeAnswerText(s: string): string {
  return s.trim().replace(/\s+/g, " ").toLowerCase();
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * True when a free-text input placeholder reveals one of the question's accepted answers
 * (e.g. `placeholder: "e.g. 203.0.113.44:8443"` when `"203.0.113.44:8443"` is accepted).
 */
export function placeholderLeaksAnswer(
  placeholder: string | undefined,
  accepted: readonly string[],
): boolean {
  if (!placeholder) return false;
  const normPh = normalizeAnswerText(placeholder);
  if (!normPh) return false;
  const stripped = normPh.replace(PLACEHOLDER_PREFIX_RE, "").trim();

  for (const rawAcc of accepted) {
    const acc = normalizeAnswerText(rawAcc);
    if (!acc) continue;
    if (normPh === acc || stripped === acc) return true;
    if (acc.length >= 2) {
      const tokenRe = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(acc)}(?:$|[^a-z0-9])`);
      if (tokenRe.test(normPh)) return true;
    }
    const phIp = normPh.match(IPV4_HOST_RE)?.[0];
    if (phIp && acc.includes(phIp)) return true;
  }
  return false;
}

/**
 * Return a learner-safe placeholder string. If the authored placeholder reveals an accepted
 * answer, replace it with a neutral localhost format example (for IP / IP:port) or fallback.
 */
export function safePlaceholder(
  placeholder: string | undefined,
  accepted: readonly string[],
  fallback: string,
): string {
  const trimmed = placeholder?.trim();
  if (!trimmed) return fallback;
  if (!placeholderLeaksAnswer(trimmed, accepted)) return trimmed;
  if (IPV4_HOST_PORT_RE.test(trimmed)) {
    const candidate = "e.g. 127.0.0.1:8080";
    if (!placeholderLeaksAnswer(candidate, accepted)) return candidate;
  }
  if (IPV4_HOST_RE.test(trimmed)) {
    const candidate = "e.g. 127.0.0.1";
    if (!placeholderLeaksAnswer(candidate, accepted)) return candidate;
    const alt = "e.g. 192.0.2.1";
    if (!placeholderLeaksAnswer(alt, accepted)) return alt;
  }
  return fallback;
}

/**
 * Pure, deterministic semantic checks a schema can't express:
 * is every PBQ / interactive item actually solvable, does an empty/default submission fail,
 * and does mutating any required element lower the score? (plan §9, kenning-eval Tier 1)
 */
export function checkItem(item: Item): Issue[] {
  const issues: Issue[] = [];
  const add = (ruleId: string, message: string, severity: IssueSeverity = "error") =>
    issues.push({ itemId: item.id, ruleId, severity, message });

  switch (item.type) {
    case "pbq.firewall": {
      const ref = compileRules(item.referenceSolution);
      if (!ref.ok) {
        for (const e of ref.errors) {
          add("pbq/ref-invalid", `reference rule ${e.rule + 1}: ${e.message}`);
        }
      } else {
        if (item.referenceSolution.length > item.editor.maxRules) {
          add("pbq/ref-invalid", "reference solution exceeds maxRules");
        }
        const refGrade = grade(item, { rules: item.referenceSolution });
        if (!refGrade.correct || refGrade.score < 1) {
          item.tests.forEach((t, i) => {
            const r = evaluatePacket(ref.rules, item.editor.defaultPolicy, t);
            if (!r.pass) {
              add(
                "pbq/ref-fails-grader",
                `reference solution fails test ${i + 1} (${t.src} → ${t.dst}:${t.port}/${t.proto})`,
              );
            }
          });
        } else if (item.referenceSolution.length > 0) {
          // Mutation check: removing any rule in the reference solution should lower the score
          // (otherwise that rule is redundant or untested).
          for (let i = 0; i < item.referenceSolution.length; i++) {
            const mutated = item.referenceSolution.filter((_, idx) => idx !== i);
            const g = grade(item, { rules: mutated });
            if (g.score >= 1) {
              add(
                "pbq/mutation-no-drop",
                `removing reference rule ${i + 1} still scores 100%; add a test packet covering it or remove the redundant rule`,
              );
            }
          }
        }
      }
      for (const [label, rules] of KNOWN_WRONG) {
        const c = compileRules(rules);
        if (!c.ok) continue;
        const allPass = item.tests.every((t) => evaluatePacket(c.rules, item.editor.defaultPolicy, t).pass);
        if (allPass) {
          add("pbq/empty-passes", `${label} passes every test; add tests that tell it apart`);
        }
      }
      const expects = new Set(item.tests.map((t) => t.expect));
      if (expects.size < 2) {
        add("pbq/firewall-missing-polarity", "tests should include both allow and deny expectations");
      }
      break;
    }

    case "pbq.config": {
      const refSelections = Object.fromEntries(item.fields.map((f) => [f.id, f.accepted[0]!]));
      const refGrade = grade(item, { selections: refSelections });
      if (!refGrade.correct || refGrade.score < 1) {
        add("pbq/ref-fails-grader", `reference selections scored ${Math.round(refGrade.score * 100)}% instead of 100%`);
      }
      const emptyGrade = grade(item, { selections: {} });
      if (emptyGrade.score > EMPTY_SCORE_CEILING) {
        add("pbq/empty-passes", `empty submission scored ${Math.round(emptyGrade.score * 100)}% (>20%)`);
      }
      for (const field of item.fields) {
        const wrongOpt = field.options.find((opt) => !field.accepted.includes(opt));
        if (wrongOpt === undefined) {
          add("pbq/mutation-no-drop", `field "${field.id}" accepts every selectable option`);
          continue;
        }
        const mutated = { ...refSelections, [field.id]: wrongOpt };
        const g = grade(item, { selections: mutated });
        if (g.score >= 1) {
          add("pbq/mutation-no-drop", `mutating field "${field.id}" did not lower score below 100%`);
        }
      }
      break;
    }

    case "pbq.log": {
      const refAnswers = Object.fromEntries(item.questions.map((q) => [q.id, q.accepted[0]!]));
      const refGrade = grade(item, { answers: refAnswers });
      if (!refGrade.correct || refGrade.score < 1) {
        add("pbq/ref-fails-grader", `reference answers scored ${Math.round(refGrade.score * 100)}% instead of 100%`);
      }
      const emptyGrade = grade(item, { answers: {} });
      if (emptyGrade.score > EMPTY_SCORE_CEILING) {
        add("pbq/empty-passes", `empty submission scored ${Math.round(emptyGrade.score * 100)}% (>20%)`);
      }
      for (const q of item.questions) {
        if (!q.options && placeholderLeaksAnswer(q.placeholder, q.accepted)) {
          add(
            "placeholder/leaks-answer",
            `log question "${q.id}" placeholder "${q.placeholder}" reveals an accepted answer; use a neutral format hint (e.g. 127.0.0.1)`,
          );
        }
        const wrong =
          q.options?.find((opt) => !q.accepted.some((a) => a.trim().toLowerCase() === opt.trim().toLowerCase())) ??
          "__kenning_wrong__";
        const mutated = { ...refAnswers, [q.id]: wrong };
        const g = grade(item, { answers: mutated });
        if (g.score >= 1) {
          add("pbq/mutation-no-drop", `mutating log question "${q.id}" did not lower score below 100%`);
        }
      }
      break;
    }

    case "pbq.topology": {
      const allSlots = item.zones.flatMap((z) => z.slots);
      const refPlacements = Object.fromEntries(allSlots.map((s) => [s.id, s.accepted[0]!]));
      const refGrade = grade(item, { placements: refPlacements });
      if (!refGrade.correct || refGrade.score < 1) {
        add("pbq/ref-fails-grader", `reference placements scored ${Math.round(refGrade.score * 100)}% instead of 100%`);
      }
      const emptyGrade = grade(item, { placements: {} });
      if (emptyGrade.score > EMPTY_SCORE_CEILING) {
        add("pbq/empty-passes", `empty submission scored ${Math.round(emptyGrade.score * 100)}% (>20%)`);
      }
      for (const slot of allSlots) {
        const wrongDev = item.devices.find((d) => !slot.accepted.includes(d.id))?.id;
        if (wrongDev === undefined) {
          add("pbq/mutation-no-drop", `topology slot "${slot.id}" accepts every available device`);
          continue;
        }
        const mutated = { ...refPlacements, [slot.id]: wrongDev };
        const g = grade(item, { placements: mutated });
        if (g.score >= 1) {
          add("pbq/mutation-no-drop", `mutating topology slot "${slot.id}" did not lower score below 100%`);
        }
      }
      break;
    }

    case "pbq.terminal": {
      // Every required command must exist in the simulated terminal and return non-empty output
      for (const reqCmd of item.requiredCommands) {
        const exec = runTerminalCommand(item, reqCmd);
        if (!exec.output.trim() || exec.output.startsWith("Command not available in this simulation:")) {
          add(
            "pbq/terminal-cmd-missing",
            `required command "${reqCmd}" does not resolve to non-empty output in simulated terminal`,
          );
        }
      }
      const refAnswers = Object.fromEntries(item.questions.map((q) => [q.id, q.accepted[0]!]));
      const refHistory = [...item.requiredCommands];
      const refGrade = grade(item, { history: refHistory, answers: refAnswers });
      if (!refGrade.correct || refGrade.score < 1) {
        add("pbq/ref-fails-grader", `reference terminal submission scored ${Math.round(refGrade.score * 100)}%`);
      }
      const emptyGrade = grade(item, { history: [], answers: {} });
      if (emptyGrade.score > EMPTY_SCORE_CEILING) {
        add("pbq/empty-passes", `empty terminal submission scored ${Math.round(emptyGrade.score * 100)}% (>20%)`);
      }
      for (let i = 0; i < item.requiredCommands.length; i++) {
        const mutatedHistory = refHistory.filter((_, idx) => idx !== i);
        const g = grade(item, { history: mutatedHistory, answers: refAnswers });
        if (g.score >= 1) {
          add(
            "pbq/mutation-no-drop",
            `removing required command "${item.requiredCommands[i]}" did not lower score below 100%`,
          );
        }
      }
      for (const q of item.questions) {
        if (!q.options && placeholderLeaksAnswer(q.placeholder, q.accepted)) {
          add(
            "placeholder/leaks-answer",
            `terminal question "${q.id}" placeholder "${q.placeholder}" reveals an accepted answer; use a neutral format hint (e.g. 127.0.0.1 or 127.0.0.1:8080)`,
          );
        }
        const wrong =
          q.options?.find((opt) => !q.accepted.some((a) => a.trim().toLowerCase() === opt.trim().toLowerCase())) ??
          "__kenning_wrong__";
        const g = grade(item, { history: refHistory, answers: { ...refAnswers, [q.id]: wrong } });
        if (g.score >= 1) {
          add("pbq/mutation-no-drop", `mutating terminal question "${q.id}" did not lower score below 100%`);
        }
      }
      break;
    }

    case "pbq.hotspot": {
      const refAssignments = Object.fromEntries(item.hotspots.map((h) => [h.id, h.accepted[0]!]));
      const refGrade = grade(item, { assignments: refAssignments });
      if (!refGrade.correct || refGrade.score < 1) {
        add("pbq/ref-fails-grader", `reference assignments scored ${Math.round(refGrade.score * 100)}% instead of 100%`);
      }
      const emptyGrade = grade(item, { assignments: {} });
      if (emptyGrade.score > EMPTY_SCORE_CEILING) {
        add("pbq/empty-passes", `empty submission scored ${Math.round(emptyGrade.score * 100)}% (>20%)`);
      }
      for (const h of item.hotspots) {
        const wrongLabel = item.labels.find((l) => !h.accepted.includes(l.id))?.id;
        if (wrongLabel === undefined) {
          add("pbq/mutation-no-drop", `hotspot "${h.id}" accepts every available label`);
          continue;
        }
        const g = grade(item, { assignments: { ...refAssignments, [h.id]: wrongLabel } });
        if (g.score >= 1) {
          add("pbq/mutation-no-drop", `mutating hotspot "${h.id}" did not lower score below 100%`);
        }
      }
      break;
    }

    case "matching": {
      if (Object.keys(item.pairs).length === 0) {
        add("pbq/ref-fails-grader", "matching item has no answer pairs defined");
        break;
      }
      const refGrade = grade(item, { pairs: { ...item.pairs } });
      if (!refGrade.correct || !(refGrade.score >= 1)) {
        add("pbq/ref-fails-grader", `reference matching pairs scored ${Math.round(refGrade.score * 100)}%`);
      }
      const emptyGrade = grade(item, { pairs: {} });
      if (emptyGrade.score > EMPTY_SCORE_CEILING) {
        add("pbq/empty-passes", `empty matching submission scored ${Math.round(emptyGrade.score * 100)}% (>20%)`);
      }
      for (const left of item.left) {
        const expectedRight = item.pairs[left.id];
        const wrongRight = item.right.find((r) => r.id !== expectedRight)?.id ?? "__kenning_wrong__";
        const g = grade(item, { pairs: { ...item.pairs, [left.id]: wrongRight } });
        if (g.score >= 1) {
          add("pbq/mutation-no-drop", `mutating matching pair "${left.id}" did not lower score below 100%`);
        }
      }
      break;
    }

    case "ordering": {
      if (item.steps.every((s, i) => s.id === item.correctOrder[i])) {
        add("pbq/ordering-not-shuffled", "steps are listed in the correct order; shuffle the authored order");
      }
      const refGrade = grade(item, { order: [...item.correctOrder] });
      if (!refGrade.correct || refGrade.score < 1) {
        add("pbq/ref-fails-grader", `reference ordering scored ${Math.round(refGrade.score * 100)}%`);
      }
      const emptyGrade = grade(item, { order: [] });
      if (emptyGrade.score > EMPTY_SCORE_CEILING) {
        add("pbq/empty-passes", `empty ordering submission scored ${Math.round(emptyGrade.score * 100)}% (>20%)`);
      }
      if (item.correctOrder.length >= 2) {
        const swapped = [...item.correctOrder];
        [swapped[0], swapped[1]] = [swapped[1]!, swapped[0]!];
        const g = grade(item, { order: swapped });
        if (g.score >= 1) {
          add("pbq/mutation-no-drop", "swapping two steps in correctOrder did not lower score below 100%");
        }
      }
      break;
    }

    case "short_answer": {
      if (placeholderLeaksAnswer(item.placeholder, item.accepted)) {
        add(
          "placeholder/leaks-answer",
          `placeholder "${item.placeholder}" reveals an accepted answer; use a neutral format hint (e.g. 127.0.0.1 or "Enter value")`,
        );
      }
      const refGrade = grade(item, { text: item.accepted[0]! });
      if (!refGrade.correct || refGrade.score < 1) {
        add("pbq/ref-fails-grader", `reference short_answer scored ${Math.round(refGrade.score * 100)}%`);
      }
      const emptyGrade = grade(item, { text: "" });
      if (emptyGrade.score > EMPTY_SCORE_CEILING) {
        add("pbq/empty-passes", `empty short_answer scored ${Math.round(emptyGrade.score * 100)}% (>20%)`);
      }
      const mutated = grade(item, { text: "__kenning_wrong_answer__" });
      if (mutated.score >= 1) {
        add("pbq/mutation-no-drop", "mutated short_answer did not lower score below 100%");
      }
      break;
    }

    default:
      break;
  }

  if (item.variantParams && item.variantParams.length > 0) {
    const baseWithoutParams = JSON.stringify({ ...item, variantParams: undefined });
    item.variantParams.forEach((params, idx) => {
      const candidate = applyVariantParameterSet(item, params);
      if (JSON.stringify(candidate) === baseWithoutParams) {
        add(
          "variant/no-effect",
          `variantParams[${idx}] did not match or change any text in the item`,
          "warning",
        );
        return;
      }
      const parsed = Item.safeParse(candidate);
      if (!parsed.success) {
        add(
          "variant/schema-invalid",
          `variantParams[${idx}] produced an invalid item: ${parsed.error.issues[0]?.message ?? "schema error"}`,
        );
        return;
      }
      const subIssues = checkItem(parsed.data);
      for (const sub of subIssues) {
        if (sub.severity === "error") {
          add("variant/check-failed", `variantParams[${idx}]: ${sub.message}`);
        }
      }
    });
  }

  return issues;
}

export function checkPack(pack: Pack): Issue[] {
  return pack.items.flatMap(checkItem);
}
