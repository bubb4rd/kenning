import { describe, expect, it } from "vitest";
import {
  acronymReviewItemId,
  buildConfusableChoices,
  buildPackFromNotes,
  classifyAcronymStatus,
  extractAcronymRoleKeywords,
  extractRecognizedAcronyms,
  gradeAcronymExpansion,
  gradeAcronymTerm,
  isAcronymReviewItemId,
  scheduleReview,
  selectNextAcronym,
  type AcronymEntry,
  type ReviewCard,
} from "../src/index.ts";

const SAMPLE_ACRONYMS: AcronymEntry[] = [
  {
    term: "SIEM",
    expansion: "Security Information and Event Management",
    summary: "Aggregates, normalizes, and correlates security logs across devices for centralized alerting.",
    examCue: "Centralizes logs from firewalls, endpoints, and servers to correlate alerts and detect incidents.",
    objectives: ["4.4"],
    confusables: ["SOAR", "EDR", "XDR"],
  },
  {
    term: "SOAR",
    expansion: "Security Orchestration, Automation, and Response",
    summary: "Automates repeatable incident response playbooks across security tools.",
    examCue: "Runs automated containment playbooks when high-severity alerts fire.",
    objectives: ["4.4"],
    confusables: ["SIEM", "EDR", "XDR"],
  },
  {
    term: "EDR",
    expansion: "Endpoint Detection and Response",
    summary: "Monitors endpoint behavior continuously to detect and isolate host-level threats.",
    objectives: ["4.1"],
    confusables: ["XDR", "SIEM", "MDR"],
  },
  {
    term: "XDR",
    expansion: "Extended Detection and Response",
    summary: "Correlates detection and automated response across endpoints, network, email, and cloud.",
    objectives: ["4.1"],
    confusables: ["EDR", "SIEM", "SOAR"],
  },
  {
    term: "CI/CD",
    expansion: "Continuous Integration and Continuous Delivery",
    aliases: ["Continuous Integration and Continuous Deployment"],
    summary: "Automates building, testing, and deploying application code safely.",
    objectives: ["3.2"],
    confusables: ["IaC", "SDLC"],
  },
];

describe("Acronym Trainer engine", () => {
  it("grades write-in expansions tolerantly with typo forgiveness, alias support, and word diff", () => {
    const siem = SAMPLE_ACRONYMS[0]!;
    expect(gradeAcronymExpansion(siem, "Security Information and Event Management").correct).toBe(true);
    // Case/punctuation & minor typo tolerance + omitted connector word
    expect(gradeAcronymExpansion(siem, "security informaton event managment").correct).toBe(true);

    // Partial recall gives partial credit and flags missing words
    const partial = gradeAcronymExpansion(siem, "Security Information");
    expect(partial.correct).toBe(false);
    expect(partial.partial).toBe(true);
    expect(partial.tokenFeedback.some((t) => t.expected === "Event" && !t.matched)).toBe(true);

    // Alias support on CI/CD
    const cicd = SAMPLE_ACRONYMS[4]!;
    expect(gradeAcronymExpansion(cicd, "Continuous Integration and Continuous Deployment").correct).toBe(true);
  });

  it("grades reverse-cue bare acronyms ignoring slashes/punctuation", () => {
    const cicd = SAMPLE_ACRONYMS[4]!;
    expect(gradeAcronymTerm(cicd, "CI/CD").correct).toBe(true);
    expect(gradeAcronymTerm(cicd, "cicd").correct).toBe(true);
    expect(gradeAcronymTerm(cicd, "SIEM").correct).toBe(false);
  });

  it("builds 4 bare-acronym confusable choices prioritizing curated confusables", () => {
    const choices = buildConfusableChoices(SAMPLE_ACRONYMS[0]!, SAMPLE_ACRONYMS, 7);
    expect(choices).toHaveLength(4);
    expect(new Set(choices)).toEqual(new Set(["SIEM", "SOAR", "EDR", "XDR"]));
  });

  it("namespaces FSRS acronym review cards and prioritizes pinned+due -> pinned+unseen -> due -> unseen", () => {
    const now = "2026-12-17T12:00:00.000Z";
    const siemId = acronymReviewItemId("SY0-701", "SIEM");
    const soarId = acronymReviewItemId("SY0-701", "SOAR");
    expect(isAcronymReviewItemId(siemId)).toBe(true);
    expect(isAcronymReviewItemId("mcq-d1-cia")).toBe(false);

    const masteredCard: ReviewCard = {
      ...scheduleReview(scheduleReview(null, "sec", siemId, 4, now), "sec", siemId, 4, now),
      stability: 12,
      reps: 3,
      dueAt: "2026-12-30T12:00:00.000Z",
    };
    const dueCard: ReviewCard = {
      ...scheduleReview(null, "sec", soarId, 1, "2026-12-10T12:00:00.000Z"),
      reps: 1,
      stability: 2,
      dueAt: "2026-12-15T12:00:00.000Z",
    };
    expect(classifyAcronymStatus(masteredCard, now)).toBe("mastered");
    expect(classifyAcronymStatus(dueCard, now)).toBe("due");

    const cards = new Map<string, ReviewCard>([
      [siemId, masteredCard],
      [soarId, dueCard],
    ]);

    // Due SOAR beats unseen/mastered
    const nextDue = selectNextAcronym(SAMPLE_ACRONYMS, cards, { examCode: "SY0-701", now, seed: 1 });
    expect(nextDue?.term).toBe("SOAR");

    // Pinned unseen EDR beats non-pinned due SOAR
    const nextPinned = selectNextAcronym(SAMPLE_ACRONYMS, cards, {
      examCode: "SY0-701",
      pinnedTerms: new Set(["EDR"]),
      now,
      seed: 1,
    });
    expect(nextPinned?.term).toBe("EDR");

    // Pinned due SOAR beats pinned unseen EDR
    const nextPinnedDue = selectNextAcronym(SAMPLE_ACRONYMS, cards, {
      examCode: "SY0-701",
      pinnedTerms: new Set(["EDR", "SOAR"]),
      now,
      seed: 1,
    });
    expect(nextPinnedDue?.term).toBe("SOAR");
  });

  it("respects FSRS dueAt instead of ping-ponging between two learning cards", () => {
    const start = "2026-12-17T12:00:00.000Z";
    const siemId = acronymReviewItemId("SY0-701", "SIEM");
    const soarId = acronymReviewItemId("SY0-701", "SOAR");

    // Two freshly answered cards (Hard/Partial & Good) are in "learning" with future dueAt
    const siemLearning = scheduleReview(null, "sec", siemId, 2, start);
    const soarLearning = scheduleReview(null, "sec", soarId, 3, start);
    expect(classifyAcronymStatus(siemLearning, start)).toBe("learning");
    expect(classifyAcronymStatus(soarLearning, start)).toBe("learning");

    const cards = new Map<string, ReviewCard>([
      [siemId, siemLearning],
      [soarId, soarLearning],
    ]);

    // Even if both learning cards are pinned, unseen cards win until dueAt arrives
    const picked = selectNextAcronym(SAMPLE_ACRONYMS, cards, {
      examCode: "SY0-701",
      pinnedTerms: new Set(["SIEM", "SOAR"]),
      excludeTerm: "SOAR",
      recentTerms: ["SIEM", "SOAR"],
      now: start,
      seed: 2,
    });
    expect(picked).not.toBeNull();
    expect(["SIEM", "SOAR"]).not.toContain(picked!.term);

    // A first-time miss (rating 1 -> reps 0, lapses 1, due in 10m) is learning before dueAt and due after 10m
    const edrId = acronymReviewItemId("SY0-701", "EDR");
    const missedNew = scheduleReview(null, "sec", edrId, 1, start);
    expect(classifyAcronymStatus(missedNew, start)).toBe("learning");
    const after11Min = "2026-12-17T12:11:00.000Z";
    expect(classifyAcronymStatus(missedNew, after11Min)).toBe("due");

    cards.set(edrId, missedNew);
    const dueRecheck = selectNextAcronym(SAMPLE_ACRONYMS, cards, {
      examCode: "SY0-701",
      excludeTerm: "SOAR",
      now: after11Min,
      seed: 3,
    });
    expect(dueRecheck?.term).toBe("EDR");
  });

  it("uses session cooldown to rotate through not-yet-due cards instead of looping on two learning terms", () => {
    const start = "2026-12-17T12:00:00.000Z";
    const cards = new Map<string, ReviewCard>();
    // 2 learning cards + 3 mastered cards, none due yet
    cards.set(acronymReviewItemId("SY0-701", "SIEM"), scheduleReview(null, "sec", acronymReviewItemId("SY0-701", "SIEM"), 2, start));
    cards.set(acronymReviewItemId("SY0-701", "SOAR"), scheduleReview(null, "sec", acronymReviewItemId("SY0-701", "SOAR"), 2, start));
    for (const term of ["EDR", "XDR", "CI/CD"]) {
      const id = acronymReviewItemId("SY0-701", term);
      const twice = scheduleReview(scheduleReview(null, "sec", id, 4, start), "sec", id, 4, start);
      cards.set(id, twice);
    }

    const seen: string[] = [];
    let current: string | null = null;
    for (let step = 0; step < 5; step++) {
      const pick = selectNextAcronym(SAMPLE_ACRONYMS, cards, {
        examCode: "SY0-701",
        excludeTerm: current,
        recentTerms: seen,
        now: start,
        seed: step + 1,
      });
      expect(pick).not.toBeNull();
      seen.push(pick!.term);
      current = pick!.term;
    }

    // All 5 terms should be visited once before repeating any of them
    expect(new Set(seen).size).toBe(5);
  });

  it("extracts recognized acronyms from study text and role keywords for offline self-check", () => {
    const found = extractRecognizedAcronyms(
      "Forward firewall alerts into a SIEM and trigger automated containment via SOAR in our CI/CD pipeline.",
      SAMPLE_ACRONYMS,
    );
    expect(found.map((a) => a.term)).toEqual(["SIEM", "SOAR", "CI/CD"]);

    const keywords = extractAcronymRoleKeywords(SAMPLE_ACRONYMS[0]!);
    expect(keywords.length).toBeGreaterThanOrEqual(3);
    expect(keywords).toContain("logs");
  });

  it("auto-extracts acronym entries when building a pack from Personal Upload notes", () => {
    const notes = [
      "# Network Security",
      "- **SIEM (Security Information and Event Management)**: Aggregates and correlates logs from sensors.",
      "- **Dynamic ARP Inspection (DAI)**: Validates ARP replies against DHCP Snooping bindings.",
      "- **NAC**: Enforces 802.1X posture checks before granting LAN access.",
    ].join("\n");

    const result = buildPackFromNotes(notes, { sourceTitle: "Sec Notes" });
    const acronyms = result.pack.exams[0]!.acronyms ?? [];
    expect(acronyms.map((a) => a.term)).toEqual(["SIEM", "DAI"]);
    expect(acronyms[0]!.expansion).toBe("Security Information and Event Management");
    expect(acronyms[1]!.expansion).toBe("Dynamic ARP Inspection");
  });
});
