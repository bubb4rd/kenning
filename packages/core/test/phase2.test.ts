import { describe, expect, it } from "vitest";
import {
  buildExamSimulation,
  buildPackFromCsv,
  buildPackFromNotes,
  checkItem,
  checkPack,
  computeReadiness,
  createItemVariant,
  EXAM_ELIGIBLE,
  grade,
  gradeToRating,
  isReviewDue,
  Item,
  Pack,
  runTerminalCommand,
  scheduleReview,
  scoreExamSession,
  selectNextAdaptiveItem,
  type ItemOf,
  type ObjectiveMastery,
} from "../src/index.ts";
import rawSecPlus from "../../../packs/secplus-701/pack.json";

describe("pbq.config archetype", () => {
  const sampleConfig: ItemOf<"pbq.config"> = {
    id: "cfg-enterprise-wifi",
    type: "pbq.config",
    objectives: ["4.1"],
    concepts: ["wpa3", "eap-tls", "radius"],
    difficulty: 0.6,
    provenance: { origin: "kenning_curated", method: "ai_generated" },
    scenario: "Configure the corporate access point for certificate-based authentication and strong encryption.",
    panelTitle: "Corporate WLAN Security Settings",
    fields: [
      {
        id: "security",
        label: "Security Mode",
        options: ["WEP", "WPA2-Personal", "WPA3-Enterprise", "Open"],
        accepted: ["WPA3-Enterprise"],
        why: "Enterprise mode integrates with RADIUS for per-user/device authentication.",
      },
      {
        id: "eap",
        label: "EAP Method",
        options: ["EAP-TLS", "PEAP-MSCHAPv2", "LEAP", "None"],
        accepted: ["EAP-TLS"],
        why: "EAP-TLS enforces mutual certificate authentication.",
      },
    ],
    explanation: "WPA3-Enterprise with EAP-TLS provides strong encryption and mutual X.509 authentication.",
  };

  it("validates and grades per-field with partial credit", () => {
    expect(Item.safeParse(sampleConfig).success).toBe(true);
    const full = grade(sampleConfig, { selections: { security: "WPA3-Enterprise", eap: "EAP-TLS" } });
    expect(full).toMatchObject({ correct: true, score: 1, perField: { security: true, eap: true } });

    const half = grade(sampleConfig, { selections: { security: "WPA3-Enterprise", eap: "LEAP" } });
    expect(half).toMatchObject({ correct: false, score: 0.5, perField: { security: true, eap: false } });
  });

  it("rejects config fields where accepted isn't in options", () => {
    const bad = {
      ...sampleConfig,
      fields: [{ ...sampleConfig.fields[0]!, accepted: ["NotAnOption"] }, sampleConfig.fields[1]!],
    };
    expect(Item.safeParse(bad).success).toBe(false);
  });
});

describe("pbq.log and pbq.topology archetypes", () => {
  const secPack = Pack.parse(rawSecPlus);

  it("grades pbq.log case-insensitively with per-question partial credit", () => {
    const logItem = secPack.items.find((i) => i.type === "pbq.log")!;
    if (logItem.type !== "pbq.log") throw new Error("missing pbq.log");

    const full = grade(logItem, {
      answers: {
        attackType: "sql injection",
        sourceIp: " 203.0.113.88 ",
        endpoint: "/api/v1/orders",
        impact: "Yes — HTTP 200 with 184,920 bytes returned",
      },
    });
    expect(full).toMatchObject({ correct: true, score: 1 });

    const partial = grade(logItem, {
      answers: {
        attackType: "SQL injection",
        sourceIp: "198.51.100.24",
        endpoint: "/api/v1/orders",
        impact: "No — blocked with HTTP 403",
      },
    });
    expect(partial).toMatchObject({ correct: false, score: 0.5, perQuestion: { sourceIp: false, attackType: true } });
  });

  it("grades pbq.topology per-slot with partial credit", () => {
    const topo = secPack.items.find((i) => i.type === "pbq.topology")!;
    if (topo.type !== "pbq.topology") throw new Error("missing pbq.topology");

    const full = grade(topo, {
      placements: { "dmz-edge": "waf", "dmz-app": "web", "int-data": "db", "mgmt-access": "jump" },
    });
    expect(full).toMatchObject({ correct: true, score: 1 });

    const wrongDb = grade(topo, {
      placements: { "dmz-edge": "waf", "dmz-app": "db", "int-data": "web", "mgmt-access": "jump" },
    });
    expect(wrongDb).toMatchObject({ correct: false, score: 0.5, perSlot: { "dmz-edge": true, "dmz-app": false } });
  });
});

describe("FSRS scheduler and adaptive selector", () => {
  it("expands intervals on Good/Easy recalls and resets quickly on Again", () => {
    const t0 = "2026-11-26T12:00:00.000Z";
    const first = scheduleReview(null, "p", "q1", 3, t0);
    expect(first.reps).toBe(1);
    expect(first.stability).toBeGreaterThan(1);
    expect(isReviewDue(first, t0)).toBe(false);

    const t1 = first.dueAt;
    const second = scheduleReview(first, "p", "q1", 3, t1);
    expect(second.reps).toBe(2);
    expect(second.stability).toBeGreaterThan(first.stability);

    const lapse = scheduleReview(second, "p", "q1", 1, second.dueAt);
    expect(lapse.lapses).toBe(1);
    expect(lapse.stability).toBeLessThan(second.stability);
  });

  it("maps grades to ratings cleanly", () => {
    expect(gradeToRating({ type: "mcq.single", score: 0, correct: false })).toBe(1);
    expect(gradeToRating({ type: "matching", score: 0.75, correct: false, perPair: {} })).toBe(2);
    expect(gradeToRating({ type: "mcq.single", score: 1, correct: true }, 25000)).toBe(3);
    expect(gradeToRating({ type: "mcq.single", score: 1, correct: true }, 5000)).toBe(4);
  });

  it("selects highest-priority adaptive item using domain weight, mastery, and variety", () => {
    const pack = Pack.parse(rawSecPlus);
    const exam = pack.exams[0]!;
    const pick = selectNextAdaptiveItem(exam, pack.items, [], [], "2026-11-26T12:00:00Z");
    expect(pick).not.toBeNull();
    // Domain 4 has the highest weight (28%), so unpracticed Domain 4 should win first.
    expect(pick?.domainId).toBe("4");
  });
});

describe("No-AI rule-based pack generator", () => {
  it("parses Markdown headings, tables, term lists, numbered lists, and T/F into a valid pack", () => {
    const md = `
# Networking Basics
| Term | Definition |
| --- | --- |
| DNS | Resolves domain names to IP addresses |
| DHCP | Dynamically assigns IP configuration |
| NTP | Synchronizes system clocks |

# Troubleshooting Process
1. Identify the problem
2. Establish a theory of probable cause
3. Test the theory to determine cause
4. Establish a plan of action

True: TCP is connection-oriented and guarantees ordered delivery.
`;
    const { pack, stats } = buildPackFromNotes(md, { sourceTitle: "Week 2 Notes.md" });
    expect(stats.matching).toBe(1);
    expect(stats.mcq).toBe(3);
    expect(stats.ordering).toBe(1);
    expect(stats.tf).toBe(1);
    expect(checkPack(pack)).toEqual([]);
    expect(pack.items.every((i) => i.provenance.origin === "personal_upload")).toBe(true);
    expect(pack.items.every((i) => i.provenance.method === "rule_generated")).toBe(true);
    expect(pack.items[0]?.provenance.sourceRef?.title).toBe("Week 2 Notes.md");
  });

  it("parses CSV/TSV flashcard exports into matching and MCQ items", () => {
    const csv = [
      "Term,Definition",
      "CIA Triad,Confidentiality Integrity Availability",
      "RPO,Maximum acceptable amount of data loss",
      "RTO,Maximum acceptable downtime duration",
    ].join("\n");
    const { pack, stats } = buildPackFromCsv(csv, { sourceTitle: "midterm.csv" });
    expect(stats.matching).toBe(1);
    expect(stats.mcq).toBe(3);
    expect(checkPack(pack)).toEqual([]);
  });
});

describe("readiness estimate and No-AI variants", () => {
  const secPack = Pack.parse(rawSecPlus);
  const exam = secPack.exams[0]!;

  it("stays uncalibrated with insufficient data and calibrates once a sim completes", () => {
    const empty = computeReadiness(exam, [], []);
    expect(empty.calibrated).toBe(false);
    expect(empty.estimatedScore).toBeNull();

    const sim = buildExamSimulation(secPack, exam.code, { seed: 2, maxQuestions: 10 });
    sim.status = "completed";
    sim.report = scoreExamSession(secPack, sim);
    const masteries: ObjectiveMastery[] = [
      { packId: secPack.id, examCode: exam.code, objectiveId: "4.5", score: 0.85, attempts: 6, correctCount: 5, updatedAt: "2026-11-26T00:00:00Z" },
    ];
    const ready = computeReadiness(exam, masteries, [sim]);
    expect(ready.calibrated).toBe(true);
    expect(ready.isEstimate).toBe(true);
    expect(ready.lowScore!).toBeLessThanOrEqual(ready.estimatedScore!);
    expect(ready.highScore!).toBeGreaterThanOrEqual(ready.estimatedScore!);
  });

  it("re-rolls firewall IPs consistently so the variant still passes checkItem", () => {
    const fw = secPack.items.find((i) => i.type === "pbq.firewall")!;
    if (fw.type !== "pbq.firewall") throw new Error("missing firewall");
    const variant = createItemVariant(fw, 12345);
    expect(variant.scenario).not.toBe(fw.scenario);
    expect(checkItem(variant)).toEqual([]);
    expect(grade(variant, { rules: variant.referenceSolution }).correct).toBe(true);
  });

  it("shuffles ordering steps without landing on the already-solved order", () => {
    const ord = secPack.items.find((i) => i.type === "ordering")!;
    if (ord.type !== "ordering") throw new Error("missing ordering");
    const variant = createItemVariant(ord, 77);
    expect(checkItem(variant)).toEqual([]);
    expect(variant.steps.every((s, i) => s.id === variant.correctOrder[i])).toBe(false);
  });

  it("simulates pbq.terminal commands and grades required commands + answers", () => {
    const term = secPack.items.find((i) => i.type === "pbq.terminal")!;
    if (term.type !== "pbq.terminal") throw new Error("missing pbq.terminal");

    const help = runTerminalCommand(term, "help");
    expect(help.output).toContain("nmap");
    const nmap = runTerminalCommand(term, "nmap -sV 10.30.4.22");
    expect(nmap.output).toContain("6379/tcp");

    // Answering right without running required commands gives partial credit only
    const noCmds = grade(term, {
      history: [],
      answers: {
        roguePort: "6379",
        processName: "redis-server",
        remediation: "Bind Redis to 127.0.0.1 and require authentication/ACL",
      },
    });
    expect(noCmds.correct).toBe(false);
    expect(noCmds.score).toBeCloseTo(3 / 5);

    const full = grade(term, {
      history: ["nmap -sV 10.30.4.22", "netstat -tulpn"],
      answers: {
        roguePort: "6379",
        processName: "redis-server",
        remediation: "Bind Redis to 127.0.0.1 and require authentication/ACL",
      },
    });
    expect(full).toMatchObject({ correct: true, score: 1 });
  });

  it("grades flashcard and short_answer items and excludes them from exam simulation", () => {
    expect(EXAM_ELIGIBLE.flashcard).toBe(false);
    expect(EXAM_ELIGIBLE.short_answer).toBe(false);

    const card = secPack.items.find((i) => i.type === "flashcard")!;
    if (card.type !== "flashcard") throw new Error("missing flashcard");
    expect(grade(card, { confidence: "again" })).toMatchObject({ correct: false, score: 0 });
    expect(grade(card, { confidence: "good" })).toMatchObject({ correct: true, score: 1 });

    const sa = secPack.items.find((i) => i.type === "short_answer")!;
    if (sa.type !== "short_answer") throw new Error("missing short_answer");
    expect(grade(sa, { text: "  636 " })).toMatchObject({ correct: true, score: 1 });
    expect(grade(sa, { text: "389" })).toMatchObject({ correct: false, score: 0 });
  });
});
