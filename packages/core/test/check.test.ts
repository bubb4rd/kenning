import { describe, expect, it } from "vitest";
import { checkItem, checkPack, Pack, placeholderLeaksAnswer, safePlaceholder, type ItemOf } from "../src/index.ts";
import rawSecPlus from "../../../packs/secplus-701/pack.json";

const secPack = Pack.parse(rawSecPlus);
const baseProv = { origin: "kenning_curated" as const, method: "ai_generated" as const };

describe("checkItem PBQ solvability, empty-submission, and mutation checks", () => {
  it("passes cleanly on every item in secplus-701", () => {
    expect(checkPack(secPack)).toEqual([]);
  });

  it("flags firewall PBQ with redundant rule (pbq/mutation-no-drop) and broken reference (pbq/ref-fails-grader)", () => {
    const fw = structuredClone(secPack.items.find((i) => i.id === "fw-dmz-web-ssh") as ItemOf<"pbq.firewall">);
    // Add an extra redundant allow rule for an untested port -> removing it still passes 100%
    fw.referenceSolution.push({
      action: "allow",
      src: "10.99.0.0/24",
      dst: "10.0.2.10",
      port: "8443",
      proto: "tcp",
    });
    const issues = checkItem(fw);
    expect(issues.some((i) => i.ruleId === "pbq/mutation-no-drop")).toBe(true);

    // Corrupt reference so it fails grader
    const broken = structuredClone(secPack.items.find((i) => i.id === "fw-dmz-web-ssh") as ItemOf<"pbq.firewall">);
    broken.referenceSolution[0]!.action = "deny";
    expect(checkItem(broken).some((i) => i.ruleId === "pbq/ref-fails-grader")).toBe(true);
  });

  it("flags pbq.terminal when requiredCommand is missing from simulated terminal environment", () => {
    const term = structuredClone(
      secPack.items.find((i) => i.type === "pbq.terminal") as ItemOf<"pbq.terminal">,
    );
    term.requiredCommands.push("tcpdump -i eth0");
    const issues = checkItem(term);
    expect(issues.some((i) => i.ruleId === "pbq/terminal-cmd-missing")).toBe(true);
  });

  it("flags pbq.config when every option is accepted (pbq/mutation-no-drop)", () => {
    const cfg: ItemOf<"pbq.config"> = {
      id: "bad-cfg",
      type: "pbq.config",
      objectives: ["4.1"],
      concepts: ["tls"],
      difficulty: 0.5,
      provenance: baseProv,
      scenario: "Bad config where all options are accepted.",
      panelTitle: "Bad Panel",
      fields: [
        {
          id: "mode",
          label: "Mode",
          options: ["A", "B"],
          accepted: ["A", "B"],
          why: "Both accepted by mistake",
        },
      ],
      explanation: "Test fixture.",
    };
    const issues = checkItem(cfg);
    expect(issues.some((i) => i.ruleId === "pbq/mutation-no-drop")).toBe(true);
  });

  it("flags pbq.log when accepted option does not match grader or empty passes", () => {
    const logItem: ItemOf<"pbq.log"> = {
      id: "bad-log",
      type: "pbq.log",
      objectives: ["4.9"],
      concepts: ["logs"],
      difficulty: 0.5,
      provenance: baseProv,
      scenario: "Log check fixture",
      artifactTitle: "auth.log",
      artifact: "Failed password for root from 203.0.113.5",
      questions: [
        {
          id: "ip",
          prompt: "Source IP",
          accepted: [""],
          why: "Invalid empty accepted string",
        },
      ],
      explanation: "Test fixture.",
    };
    const issues = checkItem(logItem);
    expect(issues.some((i) => i.ruleId === "pbq/ref-fails-grader")).toBe(true);
  });

  it("flags pbq.topology when a slot accepts every device (pbq/mutation-no-drop)", () => {
    const topo: ItemOf<"pbq.topology"> = {
      id: "bad-topo",
      type: "pbq.topology",
      objectives: ["3.2"],
      concepts: ["dmz"],
      difficulty: 0.5,
      provenance: baseProv,
      scenario: "Broken topology fixture",
      devices: [
        { id: "d1", text: "WAF" },
        { id: "d2", text: "DB" },
      ],
      zones: [
        {
          id: "z1",
          name: "DMZ",
          slots: [{ id: "s1", label: "Slot 1", accepted: ["d1", "d2"], why: "Too permissive" }],
        },
      ],
      explanation: "Test fixture.",
    };
    expect(checkItem(topo).some((i) => i.ruleId === "pbq/mutation-no-drop")).toBe(true);
  });

  it("flags pbq.hotspot when a pin accepts every label (pbq/mutation-no-drop)", () => {
    const hs: ItemOf<"pbq.hotspot"> = {
      id: "bad-hotspot",
      type: "pbq.hotspot",
      objectives: ["3.2"],
      concepts: ["dmz"],
      difficulty: 0.5,
      provenance: baseProv,
      scenario: "Broken hotspot fixture",
      diagramTitle: "Diagram",
      viewBox: { width: 400, height: 200 },
      shapes: [{ x: 10, y: 10, w: 380, h: 180, tone: "board" }],
      labels: [
        { id: "l1", text: "NGFW" },
        { id: "l2", text: "WAF" },
      ],
      hotspots: [{ id: "h1", marker: "A", x: 100, y: 100, accepted: ["l1", "l2"], why: "Too permissive" }],
      explanation: "Test fixture.",
    };
    expect(checkItem(hs).some((i) => i.ruleId === "pbq/mutation-no-drop")).toBe(true);
  });

  it("flags ordering when steps are not shuffled (pbq/ordering-not-shuffled)", () => {
    const ord = structuredClone(secPack.items.find((i) => i.type === "ordering") as ItemOf<"ordering">);
    ord.steps = ord.correctOrder.map((id) => ord.steps.find((s) => s.id === id)!);
    expect(checkItem(ord).some((i) => i.ruleId === "pbq/ordering-not-shuffled")).toBe(true);
  });

  it("validates matching and short_answer solvability and mutation", () => {
    const match = secPack.items.find((i) => i.type === "matching") as ItemOf<"matching">;
    expect(checkItem(match)).toEqual([]);

    const badMatch = structuredClone(match);
    // Point left item to a non-existent pair key mismatch -> ref fails
    badMatch.pairs = {};
    expect(checkItem(badMatch).some((i) => i.ruleId === "pbq/ref-fails-grader")).toBe(true);

    const sa = secPack.items.find((i) => i.type === "short_answer") as ItemOf<"short_answer">;
    expect(checkItem(sa)).toEqual([]);

    const badSa = structuredClone(sa);
    badSa.accepted = [""];
    expect(checkItem(badSa).some((i) => i.ruleId === "pbq/ref-fails-grader")).toBe(true);
  });

  it("flags placeholders that leak accepted answers across short_answer, pbq.log, and pbq.terminal", () => {
    const sa = structuredClone(secPack.items.find((i) => i.type === "short_answer") as ItemOf<"short_answer">);
    sa.placeholder = `e.g. ${sa.accepted[0]}`;
    expect(checkItem(sa).some((i) => i.ruleId === "placeholder/leaks-answer")).toBe(true);

    const logItem = structuredClone(secPack.items.find((i) => i.id === "log-d2-ssh-bruteforce") as ItemOf<"pbq.log">);
    logItem.questions[0]!.placeholder = `e.g. ${logItem.questions[0]!.accepted[0]}`;
    expect(checkItem(logItem).some((i) => i.ruleId === "placeholder/leaks-answer")).toBe(true);

    const termItem = structuredClone(
      secPack.items.find((i) => i.id === "term-d4-incident-triage") as ItemOf<"pbq.terminal">,
    );
    termItem.questions[0]!.placeholder = `e.g. ${termItem.questions[0]!.accepted[0]}`;
    expect(checkItem(termItem).some((i) => i.ruleId === "placeholder/leaks-answer")).toBe(true);

    // Helper behavior
    expect(placeholderLeaksAnswer("e.g. 203.0.113.44:8443", ["203.0.113.44:8443", "203.0.113.44"])).toBe(true);
    expect(placeholderLeaksAnswer("e.g. 203.0.113.44", ["203.0.113.44:8443"])).toBe(true);
    expect(placeholderLeaksAnswer("Enter port (e.g. 636)", ["636"])).toBe(true);
    expect(placeholderLeaksAnswer("e.g. 127.0.0.1:8080", ["203.0.113.44:8443", "203.0.113.44"])).toBe(false);
    expect(placeholderLeaksAnswer("Enter meters", ["100", "100m", "100 meters"])).toBe(false);

    expect(safePlaceholder("e.g. 203.0.113.44:8443", ["203.0.113.44:8443"], "Enter value…")).toBe(
      "e.g. 127.0.0.1:8080",
    );
    expect(safePlaceholder("e.g. 198.51.100.91", ["198.51.100.91"], "Enter value…")).toBe("e.g. 127.0.0.1");
    expect(safePlaceholder("e.g. 127.0.0.1", ["127.0.0.1"], "Enter value…")).toBe("e.g. 192.0.2.1");
    expect(safePlaceholder("e.g. 636", ["636"], "Type your answer…")).toBe("Type your answer…");
    expect(safePlaceholder("e.g. 127.0.0.1:8080", ["203.0.113.44:8443"], "Enter value…")).toBe(
      "e.g. 127.0.0.1:8080",
    );
  });
});
