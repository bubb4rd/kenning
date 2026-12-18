import { describe, expect, it } from "vitest";
import { grade, kendallScore, Pack, type ItemOf, type ItemType } from "../src/index.ts";
import raw from "../../../packs/secplus-701/pack.json";

const pack = Pack.parse(raw);
function item<T extends ItemType>(id: string, type: T): ItemOf<T> {
  const found = pack.items.find((i) => i.id === id);
  if (!found || found.type !== type) throw new Error(`no ${type} item ${id}`);
  return found as ItemOf<T>;
}

describe("firewall PBQ", () => {
  const fw = item("fw-dmz-web-ssh", "pbq.firewall");

  it("accepts any correct ruleset, not just the reference", () => {
    // Different from the reference: SSH rule first, and a redundant explicit deny at the end.
    const g = grade(fw, {
      rules: [
        { action: "allow", src: "10.0.9.0/24", dst: "10.0.2.10", port: "22", proto: "tcp" },
        { action: "allow", src: "any", dst: "10.0.2.10/32", port: "443", proto: "tcp" },
        { action: "deny", src: "any", dst: "any", port: "any", proto: "any" },
      ],
    });
    expect(g).toMatchObject({ correct: true, score: 1 });
  });

  it("gives partial credit and names the rule that caused a failure", () => {
    const g = grade(fw, {
      rules: [
        { action: "allow", src: "any", dst: "10.0.2.10", port: "443", proto: "tcp" },
        { action: "allow", src: "10.0.0.0/8", dst: "10.0.2.10", port: "22", proto: "tcp" }, // too broad
      ],
    });
    expect(g.correct).toBe(false);
    if (g.type !== "pbq.firewall") throw new Error("wrong grade type");
    const failed = g.results.filter((r) => !r.pass);
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ test: { src: "10.0.5.20" }, matchedRule: 1, actual: "allow" });
    expect(g.score).toBeCloseTo(6 / 7);
  });

  it("scores zero with rule errors when the ruleset doesn't parse", () => {
    const g = grade(fw, { rules: [{ action: "allow", src: "10.0.2", dst: "any", port: "443", proto: "tcp" }] });
    expect(g).toMatchObject({ score: 0, correct: false, ruleErrors: [expect.objectContaining({ field: "src" })] });
  });

  it("ignores rules beyond maxRules", () => {
    const allowAll = { action: "allow", src: "any", dst: "any", port: "any", proto: "any" } as const;
    const filler = { action: "deny", src: "1.1.1.1", dst: "any", port: "any", proto: "any" } as const;
    const g = grade(fw, { rules: [filler, filler, filler, filler, filler, allowAll] });
    expect(g.score).toBeCloseTo(4 / 7); // allow-all is cut off, so only the 4 deny expectations pass
  });
});

describe("standard items", () => {
  it("mcq.single", () => {
    const q = item("mcq-bollards-category", "mcq.single");
    const wrong = q.choices.find((c) => c.id !== q.answer)!.id;
    expect(grade(q, { choice: q.answer }).correct).toBe(true);
    expect(grade(q, { choice: wrong }).score).toBe(0);
  });

  it("mcq.multi is all-or-nothing and reports misses", () => {
    const q = item("mcqm-something-you-have", "mcq.multi");
    const [ans1, ans2] = q.answers;
    const wrong = q.choices.find((c) => !q.answers.includes(c.id))!.id;
    expect(grade(q, { choices: [ans2!, ans1!] }).correct).toBe(true);
    const half = grade(q, { choices: [ans1!, wrong] });
    expect(half).toMatchObject({ score: 0, missed: [ans2!], wrong: [wrong] });
  });

  it("tf", () => {
    const q = item("tf-implicit-deny", "tf");
    expect(grade(q, { answer: false }).correct).toBe(true);
    expect(grade(q, { answer: true }).correct).toBe(false);
  });

  it("matching gives per-pair partial credit", () => {
    const q = item("match-secure-ports", "matching");
    const g = grade(q, { pairs: { ssh: "p22", https: "p443", ldaps: "p389", rdp: "p3389" } });
    expect(g).toMatchObject({ score: 0.75, correct: false, perPair: { ldaps: false, ssh: true } });
  });

  it("ordering uses pairwise order for the score and rejects extra or duplicate items", () => {
    const q = item("ord-incident-response", "ordering");
    expect(grade(q, { order: q.correctOrder }).score).toBe(1);
    const swapped = [...q.correctOrder];
    [swapped[3], swapped[4]] = [swapped[4]!, swapped[3]!];
    const g = grade(q, { order: swapped });
    expect(g.correct).toBe(false);
    expect(g.score).toBeCloseTo(20 / 21);

    const extra = grade(q, { order: [...q.correctOrder, "bogus-step"] });
    expect(extra.correct).toBe(false);
    expect(extra.score).toBeLessThan(1);
  });

  it("normalizes internal whitespace on pbq.log and rejects numeric ports on ICMP firewall rules", () => {
    const logItem = pack.items.find((i): i is ItemOf<"pbq.log"> => i.type === "pbq.log")!;
    const answers: Record<string, string> = {};
    for (const q of logItem.questions) {
      answers[q.id] = q.accepted[0]!.replace(/\s+/g, "   ");
    }
    expect(grade(logItem, { answers }).correct).toBe(true);

    const fw = pack.items.find((i): i is ItemOf<"pbq.firewall"> => i.type === "pbq.firewall")!;
    const fwGrade = grade(fw, {
      rules: [{ action: "allow", src: "any", dst: "any", port: "0", proto: "icmp" }],
    });
    expect(fwGrade.type).toBe("pbq.firewall");
    if (fwGrade.type !== "pbq.firewall") throw new Error("expected pbq.firewall grade");
    expect(fwGrade.correct).toBe(false);
    expect(fwGrade.ruleErrors.length).toBe(1);
    expect(fwGrade.ruleErrors[0]!.field).toBe("port");
  });
});

describe("kendallScore", () => {
  it("is 0 for a full reversal", () => {
    expect(kendallScore(["a", "b", "c"], ["c", "b", "a"])).toBe(0);
  });
});
