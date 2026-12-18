import { describe, expect, it } from "vitest";
import {
  buildExamSimulation,
  buildPackFromCsv,
  buildPackFromNotes,
  canProduceVariant,
  carryOverMastery,
  checkItem,
  checkPack,
  computeReadiness,
  createItemVariant,
  EXAM_ELIGIBLE,
  extractNoteOutline,
  findRelatedItems,
  findSiblingItem,
  grade,
  gradeToRating,
  isNoAiPack,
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
import rawAPlus from "../../../packs/aplus/pack.json";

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

    // Repeated initial misses accumulate lapses and preserve them on first Good recall.
    const miss1 = scheduleReview(null, "p", "q2", 1, t0);
    const miss2 = scheduleReview(miss1, "p", "q2", 1, miss1.dueAt);
    const recovered = scheduleReview(miss2, "p", "q2", 3, miss2.dueAt);
    expect(miss2.lapses).toBe(2);
    expect(recovered.reps).toBe(1);
    expect(recovered.lapses).toBe(2);
    expect(recovered.stability).toBeLessThan(1.5);
  });

  it("maps grades to ratings cleanly", () => {
    expect(gradeToRating({ type: "mcq.single", score: 0, correct: false })).toBe(1);
    expect(gradeToRating({ type: "pbq.config", score: 0.5, correct: false, perField: {} })).toBe(1);
    expect(gradeToRating({ type: "matching", score: 0.75, correct: false, perPair: {} })).toBe(2);
    expect(gradeToRating({ type: "mcq.single", score: 1, correct: true }, 25000)).toBe(3);
    expect(gradeToRating({ type: "mcq.single", score: 1, correct: true }, 5000)).toBe(4);
  });

  it("selects highest-priority adaptive item using domain weight, mastery, and variety", () => {
    const pack = Pack.parse(rawSecPlus);
    const exam = pack.exams[0]!;
    const pick = selectNextAdaptiveItem(exam, pack.items, [], [], "2026-11-26T12:00:00Z", { seed: 42 });
    expect(pick).not.toBeNull();
    // Domain 4 has the highest weight (28%), so unpracticed Domain 4 should win first.
    expect(pick?.domainId).toBe("4");
  });

  it("never repeats seen questions over 60 consecutive adaptive reps while unseen items remain", () => {
    const pack = Pack.parse(rawSecPlus);
    const exam = pack.exams[0]!;
    const now = "2026-11-26T12:00:00Z";
    const latestGrades: Record<string, { correct: boolean; score: number }> = {};
    const recent: Array<{ id: string; type: Item["type"] }> = [];
    const seen = new Set<string>();
    let currentId: string | undefined;

    for (let rep = 0; rep < 60; rep++) {
      const pick = selectNextAdaptiveItem(exam, pack.items, [], recent, now, {
        latestGrades,
        currentItemId: currentId,
        seed: 100 + rep,
      });
      expect(pick).not.toBeNull();
      expect(pick!.item.id).not.toBe(currentId);
      expect(seen.has(pick!.item.id)).toBe(false);
      seen.add(pick!.item.id);
      const ok = rep % 4 !== 0;
      latestGrades[pick!.item.id] = { correct: ok, score: ok ? 1 : 0 };
      recent.push({ id: pick!.item.id, type: pick!.item.type });
      currentId = pick!.item.id;
    }

    expect(seen.size).toBe(60);
  });

  it("surfaces missed and FSRS-due items after unseen items are exhausted, then rotates stale solved items", () => {
    const pack = Pack.parse(rawSecPlus);
    const exam = pack.exams[0]!;
    const subset = pack.items.filter((i) => i.objectives.includes("4.1")).slice(0, 6);
    expect(subset.length).toBeGreaterThanOrEqual(4);

    // Mark all items seen: item[1] missed, item[2] due via FSRS, others solved at different times.
    const latestGrades: Record<string, { correct: boolean; score: number }> = {};
    for (const it of subset) latestGrades[it.id] = { correct: true, score: 1 };
    latestGrades[subset[1]!.id] = { correct: false, score: 0 };

    const reviewCards = subset.map((it, idx) => ({
      packId: pack.id,
      itemId: it.id,
      dueAt: idx === 2 ? "2026-11-25T00:00:00Z" : "2026-12-10T00:00:00Z",
      stability: 5,
      difficulty: 5,
      reps: 1,
      lapses: idx === 1 ? 1 : 0,
      updatedAt: `2026-11-${String(10 + idx).padStart(2, "0")}T00:00:00Z`,
    }));

    const now = "2026-11-26T12:00:00Z";
    const pick1 = selectNextAdaptiveItem(exam, subset, [], [], now, {
      latestGrades,
      reviewCards,
      currentItemId: subset[0]!.id,
      seed: 7,
    });
    expect(pick1).not.toBeNull();
    expect([subset[1]!.id, subset[2]!.id]).toContain(pick1!.item.id);

    // Once missed & due items are on cooldown (in recentItems), selector rotates to the stalest solved item.
    const recent = [
      { id: subset[1]!.id, type: subset[1]!.type },
      { id: subset[2]!.id, type: subset[2]!.type },
    ];
    const pick2 = selectNextAdaptiveItem(exam, subset, [], recent, now, {
      latestGrades,
      reviewCards,
      currentItemId: subset[0]!.id,
      seed: 11,
    });
    expect(pick2).not.toBeNull();
    expect(pick2!.item.id).not.toBe(subset[0]!.id);
    expect(pick2!.item.id).not.toBe(subset[1]!.id);
    expect(pick2!.item.id).not.toBe(subset[2]!.id);
    // subset[3] has the oldest updatedAt among remaining non-current solved items (2026-11-13 vs 14, 15).
    expect(pick2!.item.id).toBe(subset[3]!.id);

    // Malformed card updatedAt falls back cleanly instead of producing NaN priority.
    const badCards = reviewCards.map((c) => ({ ...c, updatedAt: "not-a-date" }));
    const pickBadDate = selectNextAdaptiveItem(exam, subset, [], recent, now, {
      latestGrades,
      reviewCards: badCards,
      currentItemId: subset[0]!.id,
      seed: 11,
    });
    expect(pickBadDate).not.toBeNull();
    expect(Number.isFinite(pickBadDate!.priority)).toBe(true);
  });

  it("varies selection across seeds within an equal-priority objective instead of locking to index 0", () => {
    const pack = Pack.parse(rawSecPlus);
    const exam = pack.exams[0]!;
    const sameObjMcq = pack.items.filter((i) => i.type === "mcq.single" && i.objectives.includes("4.1")).slice(0, 6);
    expect(sameObjMcq.length).toBeGreaterThanOrEqual(4);

    const pickedIds = new Set<string>();
    for (let seed = 1; seed <= 25; seed++) {
      const pick = selectNextAdaptiveItem(exam, sameObjMcq, [], [], "2026-11-26T12:00:00Z", { seed });
      if (pick) pickedIds.add(pick.item.id);
    }
    expect(pickedIds.size).toBeGreaterThanOrEqual(3);
  });

  it("sweeps all unseen A+ Core 1 (220-1201) and Core 2 (220-1202) items with 0% repeats and strict core isolation", () => {
    const aplus = Pack.parse(rawAPlus);
    const now = "2026-11-26T12:00:00Z";

    const countFor = (code: string) =>
      aplus.items.filter((i) => i.objectives.some((ref) => ref.startsWith(`${code}:`))).length;
    const expectations: Array<{ code: string; expectedCount: number; topDomains: string[] }> = [
      { code: "220-1201", expectedCount: countFor("220-1201"), topDomains: ["5"] },
      { code: "220-1202", expectedCount: countFor("220-1202"), topDomains: ["1", "2"] },
    ];

    for (const { code, expectedCount, topDomains } of expectations) {
      const exam = aplus.exams.find((e) => e.code === code)!;
      expect(exam).toBeDefined();
      const prefix = `${code}:`;

      const latestGrades: Record<string, { correct: boolean; score: number }> = {};
      const recent: Array<{ id: string; type: Item["type"] }> = [];
      const seen = new Set<string>();
      let currentId: string | undefined;

      for (let rep = 0; rep < expectedCount; rep++) {
        // Pass the entire multi-exam A+ pack to verify cross-core isolation too.
        const pick = selectNextAdaptiveItem(exam, aplus.items, [], recent, now, {
          latestGrades,
          currentItemId: currentId,
          seed: 500 + rep,
        });
        expect(pick).not.toBeNull();
        if (rep === 0) {
          expect(topDomains).toContain(pick!.domainId);
        }
        expect(pick!.item.objectives.some((ref) => ref.startsWith(prefix))).toBe(true);
        expect(pick!.item.id).not.toBe(currentId);
        expect(seen.has(pick!.item.id)).toBe(false);
        seen.add(pick!.item.id);
        const ok = rep % 5 !== 0;
        latestGrades[pick!.item.id] = { correct: ok, score: ok ? 1 : 0 };
        recent.push({ id: pick!.item.id, type: pick!.item.type });
        currentId = pick!.item.id;
      }

      expect(seen.size).toBe(expectedCount);

      // Once all unseen items are exhausted, next pick must come from missed items outside cooldown (not current).
      const afterSweep = selectNextAdaptiveItem(exam, aplus.items, [], recent, now, {
        latestGrades,
        currentItemId: currentId,
        seed: 999,
      });
      expect(afterSweep).not.toBeNull();
      expect(afterSweep!.item.id).not.toBe(currentId);
      expect(afterSweep!.item.objectives.some((ref) => ref.startsWith(prefix))).toBe(true);
      expect(latestGrades[afterSweep!.item.id]?.correct).toBe(false);
    }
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

  it("stays uncalibrated with insufficient data and calibrates once a substantial sim completes", () => {
    const empty = computeReadiness(exam, [], []);
    expect(empty.calibrated).toBe(false);
    expect(empty.estimatedScore).toBeNull();

    const sim = buildExamSimulation(secPack, exam.code, { seed: 2, maxQuestions: 10 });
    // Abandoned or 1-answer sims must not calibrate or drag down readiness.
    sim.status = "completed";
    sim.report = scoreExamSession(secPack, sim);
    const masteries: ObjectiveMastery[] = [
      { packId: secPack.id, examCode: exam.code, objectiveId: "4.5", score: 0.85, attempts: 6, correctCount: 5, updatedAt: "2026-11-26T00:00:00Z" },
    ];
    expect(computeReadiness(exam, masteries, [sim]).calibrated).toBe(false);

    // Answer at least half of the items to make it a substantial simulation.
    const itemsById = new Map(secPack.items.map((i) => [i.id, i]));
    for (const id of sim.itemIds.slice(0, 6)) {
      const it = itemsById.get(id)!;
      if (it.type === "mcq.single") sim.answers[id] = { choice: it.answer };
      else if (it.type === "mcq.multi") sim.answers[id] = { choices: [...it.answers] };
      else if (it.type === "matching") sim.answers[id] = { pairs: { ...it.pairs } };
      else if (it.type === "ordering") sim.answers[id] = { order: [...it.correctOrder] };
      else if (it.type === "pbq.firewall") sim.answers[id] = { rules: [...it.referenceSolution] };
      else if (it.type === "pbq.config") {
        sim.answers[id] = { selections: Object.fromEntries(it.fields.map((f) => [f.id, f.accepted[0]!])) };
      } else if (it.type === "pbq.log") {
        sim.answers[id] = { answers: Object.fromEntries(it.questions.map((q) => [q.id, q.accepted[0]!])) };
      } else if (it.type === "pbq.topology") {
        sim.answers[id] = {
          placements: Object.fromEntries(it.zones.flatMap((z) => z.slots).map((s) => [s.id, s.accepted[0]!])),
        };
      } else if (it.type === "pbq.terminal") {
        sim.answers[id] = {
          history: [...it.requiredCommands],
          answers: Object.fromEntries(it.questions.map((q) => [q.id, q.accepted[0]!])),
        };
      } else if (it.type === "pbq.hotspot") {
        sim.answers[id] = { assignments: Object.fromEntries(it.hotspots.map((h) => [h.id, h.accepted[0]!])) };
      }
    }
    sim.report = scoreExamSession(secPack, sim);

    const ready = computeReadiness(exam, masteries, [sim]);
    expect(ready.calibrated).toBe(true);
    expect(ready.isEstimate).toBe(true);
    expect(ready.lowScore!).toBeLessThanOrEqual(ready.estimatedScore!);
    expect(ready.highScore!).toBeGreaterThanOrEqual(ready.estimatedScore!);
  });

  it("re-rolls firewall IPs across 10.x, 192.168.x, and 172.16-31.x so variants still pass checkItem", () => {
    const fw = secPack.items.find((i) => i.type === "pbq.firewall")!;
    if (fw.type !== "pbq.firewall") throw new Error("missing firewall");
    const variant = createItemVariant(fw, 12345);
    expect(variant.scenario).not.toBe(fw.scenario);
    expect(checkItem(variant)).toEqual([]);
    expect(grade(variant, { rules: variant.referenceSolution }).correct).toBe(true);

    // 192.168.x.y subnet (as in A+ SOHO firewall PBQ)
    const soho: ItemOf<"pbq.firewall"> = {
      ...fw,
      id: "fw-soho-test",
      scenario: "Allow HTTPS to 192.168.10.20 from 172.16.4.0/24; block everything else.",
      topology: {
        zones: [
          { name: "lan", cidr: "192.168.10.0/24" },
          { name: "mgmt", cidr: "172.16.4.0/24" },
        ],
      },
      tests: [
        { src: "172.16.4.5", dst: "192.168.10.20", port: 443, proto: "tcp", expect: "allow" },
        { src: "203.0.113.5", dst: "192.168.10.20", port: 443, proto: "tcp", expect: "deny" },
      ],
      referenceSolution: [{ action: "allow", src: "172.16.4.0/24", dst: "192.168.10.20", port: "443", proto: "tcp" }],
      explanation: "Permit 172.16.4.0/24 to reach 192.168.10.20:443.",
    };
    expect(canProduceVariant(soho)).toBe(true);
    const sohoVar = createItemVariant(soho, 999);
    expect(sohoVar.scenario).not.toBe(soho.scenario);
    expect(sohoVar.scenario).not.toContain("192.168.10.");
    expect(sohoVar.scenario).not.toContain("172.16.4.");
    expect(checkItem(sohoVar)).toEqual([]);
    expect(grade(sohoVar, { rules: sohoVar.referenceSolution }).correct).toBe(true);
  });

  it("does not label ai_generated_reviewed packs as No-AI Verified", () => {
    const reviewed = {
      ...secPack,
      items: secPack.items.slice(0, 2).map((item) => ({
        ...item,
        provenance: { ...item.provenance, method: "ai_generated_reviewed" as const },
      })),
    };
    expect(isNoAiPack(reviewed)).toBe(false);
  });

  it("preserves explicit flashcard confidence ratings in gradeToRating", () => {
    const goodGrade = grade(
      {
        id: "fc-1",
        type: "flashcard",
        objectives: ["1.1"],
        concepts: ["c"],
        difficulty: 0.3,
        provenance: { origin: "kenning_curated", method: "human" },
        front: "Port 443",
        back: "HTTPS",
        explanation: "TLS over HTTP",
      },
      { confidence: "good" },
    );
    expect(gradeToRating(goodGrade, 2000, { confidence: "good" })).toBe(3);
    expect(gradeToRating(goodGrade, 40000, { confidence: "easy" })).toBe(4);
    expect(gradeToRating({ type: "flashcard", score: 0.6, correct: false }, 2000, { confidence: "hard" })).toBe(2);
    expect(gradeToRating({ type: "flashcard", score: 0, correct: false }, 2000, { confidence: "again" })).toBe(1);
  });

  it("extracts multiple clozes on one line and parses quoted CSV commas", () => {
    const notes = "# Crypto\n==AES== uses symmetric keys while ==RSA== uses asymmetric keys.";
    const { stats } = buildPackFromNotes(notes, { sourceTitle: "crypto.md" });
    expect(stats.cloze).toBe(2);

    const csv = ['Term,Definition', '"TCP, UDP","Transport protocols, layer 4"', '"HTTP, HTTPS","Web protocols"'].join("\n");
    const csvRes = buildPackFromCsv(csv, { sourceTitle: "net.csv" });
    expect(csvRes.pack.items.length).toBeGreaterThan(0);
    const matching = csvRes.pack.items.find((i) => i.type === "matching");
    expect(matching?.type === "matching" && matching.left.some((l) => l.text === "TCP, UDP")).toBe(true);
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

  it("extracts editable topic outlines, cloze cards, and badges No-AI packs", () => {
    expect(isNoAiPack(secPack)).toBe(false);

    const md = `# Access Control
Firewalls enforce ==implicit deny== when no rule matches.
Anki style: {{c1::TLS 1.3::protocol}} removes static RSA key exchange.

# Crypto Basics
AES: Symmetric block cipher
RSA: Asymmetric public-key algorithm
SHA-256: Cryptographic hash function
`;
    expect(extractNoteOutline(md)).toEqual(["Access Control", "Crypto Basics"]);

    const res = buildPackFromNotes(md, {
      sourceTitle: "Week 3.md",
      outlineOverrides: { "Access Control": "Network Access Control" },
    });
    expect(isNoAiPack(res.pack)).toBe(true);
    expect(res.stats.cloze).toBe(2);
    expect(res.pack.exams[0]!.objectives.map((o) => o.title)).toEqual(["Network Access Control", "Crypto Basics"]);

    const clozeItems = res.pack.items.filter((i) => i.type === "short_answer");
    expect(clozeItems).toHaveLength(2);
    expect(grade(clozeItems[0]!, { text: "implicit deny" })).toMatchObject({ correct: true, score: 1 });
    expect(grade(clozeItems[1]!, { text: "TLS 1.3" })).toMatchObject({ correct: true, score: 1 });
  });

  it("carries over objective mastery across versioned exam crosswalks without overwriting fresh data", () => {
    const baseExam = secPack.exams[0]!;
    const successorExam = Pack.shape.exams.element.parse({
      ...baseExam,
      code: "SY0-801",
      title: "CompTIA Security+ (SY0-801)",
      crosswalks: [
        { fromExamCode: "SY0-701", fromObjectiveId: "4.5", toObjectiveId: "4.5", weight: 1 },
        { fromExamCode: "SY0-701", fromObjectiveId: "1.2", toObjectiveId: "1.2", weight: 0.6 },
        { fromExamCode: "SY0-701", fromObjectiveId: "2.2", toObjectiveId: "2.2", weight: 1 },
      ],
    });

    const prior: ObjectiveMastery[] = [
      {
        packId: secPack.id,
        examCode: "SY0-701",
        objectiveId: "4.5",
        score: 0.9,
        attempts: 10,
        correctCount: 9,
        updatedAt: "2026-10-01T00:00:00Z",
      },
      {
        packId: secPack.id,
        examCode: "SY0-701",
        objectiveId: "1.2",
        score: 0.9,
        attempts: 5,
        correctCount: 4,
        updatedAt: "2026-10-01T00:00:00Z",
      },
      {
        packId: secPack.id,
        examCode: "SY0-701",
        objectiveId: "2.2",
        score: 0.4,
        attempts: 4,
        correctCount: 1,
        updatedAt: "2026-10-01T00:00:00Z",
      },
    ];
    const existingNew: ObjectiveMastery[] = [
      {
        packId: "secplus-sy0-801",
        examCode: "SY0-801",
        objectiveId: "2.2",
        score: 0.85,
        attempts: 6,
        correctCount: 5,
        updatedAt: "2026-11-28T00:00:00Z",
      },
    ];

    const carried = carryOverMastery("secplus-sy0-801", successorExam, prior, existingNew);
    const obj45 = carried.find((m) => m.objectiveId === "4.5")!;
    const obj12 = carried.find((m) => m.objectiveId === "1.2")!;
    const obj22 = carried.find((m) => m.objectiveId === "2.2")!;

    expect(obj45.score).toBeCloseTo(0.9);
    // Partial crosswalk weight (0.6) damps toward 0.5: 0.5 + (0.9 - 0.5) * 0.6 = 0.74
    expect(obj12.score).toBeCloseTo(0.74);
    // Existing SY0-801 mastery on 2.2 must NOT be overwritten
    expect(obj22.score).toBeCloseTo(0.85);
  });

  it("guarantees MCQ answer slot changes and shuffles pbq.log dropdown options in createItemVariant", () => {
    const mcq = secPack.items.find((i) => i.type === "mcq.single")!;
    if (mcq.type !== "mcq.single") throw new Error("missing mcq.single");
    const origAnswerIdx = mcq.choices.findIndex((c) => c.id === mcq.answer);
    expect(canProduceVariant(mcq)).toBe(true);

    for (let seed = 1; seed <= 30; seed++) {
      const variant = createItemVariant(mcq, seed);
      expect(checkItem(variant)).toEqual([]);
      expect(variant.choices.findIndex((c) => c.id === variant.answer)).not.toBe(origAnswerIdx);
      expect(grade(variant, { choice: variant.answer }).correct).toBe(true);
    }

    const multi = secPack.items.find((i) => i.type === "mcq.multi");
    if (multi && multi.type === "mcq.multi") {
      const ans = new Set(multi.answers);
      const origMask = multi.choices.map((c) => (ans.has(c.id) ? "1" : "0")).join("");
      for (let seed = 1; seed <= 20; seed++) {
        const variant = createItemVariant(multi, seed);
        expect(checkItem(variant)).toEqual([]);
        const nextMask = variant.choices.map((c) => (ans.has(c.id) ? "1" : "0")).join("");
        expect(nextMask).not.toBe(origMask);
      }
    }

    const logItem = secPack.items.find(
      (i): i is ItemOf<"pbq.log"> => i.type === "pbq.log" && i.questions.some((q) => (q.options?.length ?? 0) > 1),
    );
    if (logItem) {
      expect(canProduceVariant(logItem)).toBe(true);
      const variant = createItemVariant(logItem, 42);
      expect(checkItem(variant)).toEqual([]);
      const qIdx = logItem.questions.findIndex((q) => (q.options?.length ?? 0) > 1);
      expect(variant.questions[qIdx]!.options).not.toEqual(logItem.questions[qIdx]!.options);
    }

    const tfItem = secPack.items.find((i) => i.type === "tf");
    if (tfItem) {
      expect(canProduceVariant({ ...tfItem, variantParams: undefined })).toBe(false);
      if (tfItem.variantParams?.length) expect(canProduceVariant(tfItem)).toBe(true);
    }
  });

  it("finds related sibling questions prioritizing shared concepts and unsolved items", () => {
    const exam = secPack.exams[0]!;
    const base: ItemOf<"mcq.single"> = {
      id: "sib-base",
      type: "mcq.single",
      objectives: ["1.2"],
      concepts: ["least-privilege", "rbac"],
      difficulty: 0.5,
      provenance: { origin: "kenning_curated", method: "human" },
      stem: "Base question",
      choices: [
        { id: "a", text: "A", why: "Right" },
        { id: "b", text: "B", why: "Wrong" },
      ],
      answer: "a",
      explanation: "Base explanation",
    };
    const objOnly: ItemOf<"mcq.single"> = {
      ...base,
      id: "sib-obj-only",
      concepts: ["different-topic"],
    };
    const conceptSolved: ItemOf<"mcq.single"> = {
      ...base,
      id: "sib-concept-solved",
      concepts: ["rbac"],
    };
    const conceptFresh: ItemOf<"mcq.single"> = {
      ...base,
      id: "sib-concept-fresh",
      concepts: ["rbac"],
    };
    const unrelated: ItemOf<"mcq.single"> = {
      ...base,
      id: "sib-unrelated",
      objectives: ["4.5"],
      concepts: ["firewall"],
    };

    const pool = [base, objOnly, conceptSolved, conceptFresh, unrelated];
    const ranked = findRelatedItems(base, pool, {
      exam,
      solvedIds: new Set(["sib-concept-solved"]),
    });
    expect(ranked.map((r) => r.item.id)).toEqual(["sib-concept-fresh", "sib-concept-solved", "sib-obj-only"]);
    expect(ranked[0]!.reason).toBe("Same concept: rbac");

    const nextExcludingFresh = findSiblingItem(base, pool, {
      exam,
      excludeIds: new Set(["sib-concept-fresh"]),
      solvedIds: new Set(["sib-concept-solved"]),
    });
    expect(nextExcludingFresh?.item.id).toBe("sib-concept-solved");
  });
});
