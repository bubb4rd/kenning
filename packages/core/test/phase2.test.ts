import { describe, expect, it } from "vitest";
import {
  buildPackFromCsv,
  buildPackFromNotes,
  checkPack,
  grade,
  gradeToRating,
  isReviewDue,
  Item,
  Pack,
  scheduleReview,
  selectNextAdaptiveItem,
  type ItemOf,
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
