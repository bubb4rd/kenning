import { describe, expect, it } from "vitest";
import { legacyPack, Pack } from "@kenning/core";
import raw from "../../../packs/secplus-701/pack.json";
import rawAplus from "../../../packs/aplus/pack.json";
import { createKpackBundle, verifyKpackBundle } from "../src/bundle.ts";
import { generateItems, type TextModelProvider } from "../src/generate.ts";
import { approveItems, listUnreviewed } from "../src/review.ts";
import { analyzePack } from "../src/validate.ts";

const pack = Pack.parse(raw);

describe("packgen validate", () => {
  it("validates secplus-701 and summarizes domain coverage", () => {
    const analysis = analyzePack(raw);
    expect(analysis.ok).toBe(true);
    expect(analysis.schemaErrors).toEqual([]);
    expect(analysis.semanticIssues).toEqual([]);
    expect(analysis.summary?.totalItems).toBe(pack.items.length);
    expect(analysis.summary?.domains).toHaveLength(5);
  });

  it("reports schema errors on malformed input", () => {
    const analysis = analyzePack({ id: "BAD ID" });
    expect(analysis.ok).toBe(false);
    expect(analysis.schemaErrors.length).toBeGreaterThan(0);
  });
});

describe("packgen review", () => {
  it("lists unreviewed items and promotes selected ones to ai_generated_reviewed", () => {
    const pending = listUnreviewed(pack);
    expect(pending.length).toBeGreaterThan(0);

    const target = pending[0]!.id;
    const { pack: updated, approved } = approveItems(pack, [target]);
    expect(approved).toEqual([target]);
    expect(updated.items.find((i) => i.id === target)?.provenance.method).toBe("ai_generated_reviewed");
    // Unselected items remain ai_generated
    if (pending.length > 1) {
      expect(updated.items.find((i) => i.id === pending[1]!.id)?.provenance.method).toBe("ai_generated");
    }
  });
});

describe("packgen bundle", () => {
  it("creates a verified .kpack bundle and detects tampering", () => {
    const bundle = createKpackBundle(pack);
    expect(bundle.format).toBe("kenning.kpack.v2");
    expect(verifyKpackBundle(JSON.parse(JSON.stringify(bundle))).ok).toBe(true);
    expect(verifyKpackBundle({ ...bundle, format: "kenning.kpack.v1" }).ok).toBe(false);
    expect(verifyKpackBundle({ ...bundle, manifest: { ...bundle.manifest, id: "other" } }).ok).toBe(false);
    const legacy = createKpackBundle(legacyPack(pack));
    expect(legacy.format).toBe("kenning.kpack.v1");
    expect(verifyKpackBundle(legacy).ok).toBe(true);

    const tampered = {
      ...bundle,
      pack: { ...bundle.pack, title: "Tampered Pack" },
    };
    const res = verifyKpackBundle(tampered);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors[0]).toMatch(/sha256 mismatch/);
    }
  });
});

describe("packgen generate", () => {
  it("retries after validation errors, stamps provenance, and runs independent-solve verification", async () => {
    let call = 0;
    const mockProvider: TextModelProvider = {
      id: "mock-model",
      async generateJson() {
        call++;
        if (call === 1) {
          // Invalid first attempt: answer not in choices
          return {
            id: "mcq-zero-trust-1",
            type: "mcq.single",
            objectives: ["1.2"],
            concepts: ["zero-trust"],
            difficulty: 0.4,
            stem: "Which principle assumes every request must be verified regardless of network location?",
            choices: [
              { id: "a", text: "Zero Trust", why: "Correct. Zero Trust requires continuous verification." },
              { id: "b", text: "Implicit trust", why: "Implicit trust assumes internal networks are safe." },
            ],
            answer: "z",
            explanation: "Zero Trust enforces explicit verification for every access request.",
          };
        }
        if (call === 2) {
          // Valid generation attempt (even if model tried to spoof CompTIA origin, packgen overrides it)
          return {
            id: "mcq-zero-trust-1",
            type: "mcq.single",
            objectives: ["1.2"],
            concepts: ["zero-trust"],
            difficulty: 0.4,
            provenance: { origin: "comptia_objectives", method: "human" },
            stem: "Which principle assumes every request must be verified regardless of network location?",
            choices: [
              { id: "a", text: "Zero Trust", why: "Correct. Zero Trust requires continuous verification." },
              { id: "b", text: "Implicit trust", why: "Implicit trust assumes internal networks are safe." },
            ],
            answer: "a",
            explanation: "Zero Trust enforces explicit verification for every access request.",
          };
        }
        // Call 3: independent solver agrees with "a"
        return { choice: "a" };
      },
    };

    const outcome = await generateItems(pack, mockProvider, {
      objectiveId: "1.2",
      type: "mcq.single",
      count: 1,
      verify: true,
    });
    expect(outcome.items).toHaveLength(1);
    expect(outcome.rejected).toHaveLength(1);
    expect(outcome.items[0]?.provenance).toMatchObject({
      origin: "kenning_curated",
      method: "ai_generated",
      provider: "mock-model",
    });
  });

  it("rejects generated items when independent solver disagrees", async () => {
    let call = 0;
    const disagreeingProvider: TextModelProvider = {
      id: "mock-disagree",
      async generateJson() {
        call++;
        if (call % 2 === 1) {
          return {
            id: "tf-bad-key",
            type: "tf",
            objectives: ["1.2"],
            concepts: ["cia"],
            difficulty: 0.2,
            statement: "Availability ensures authorized users have reliable access to systems.",
            answer: true,
            explanation: "Availability keeps systems accessible to authorized users.",
          };
        }
        return { answer: false }; // solver disagrees
      },
    };

    const outcome = await generateItems(pack, disagreeingProvider, {
      objectiveId: "1.2",
      type: "tf",
      count: 1,
      verify: true,
      maxRetries: 0,
    });
    expect(outcome.items).toHaveLength(0);
    expect(outcome.rejected[0]?.reason).toMatch(/verify:/);
  });

  it("stamps qualified objective IDs on multi-exam packs (A+ Core 2)", async () => {
    const aplus = Pack.parse(rawAplus);
    const core2 = aplus.exams.find((e) => e.code === "220-1202")!;
    const objId = core2.objectives[0]!.id;

    const mockProvider: TextModelProvider = {
      id: "mock-aplus",
      async generateJson() {
        return {
          id: "mcq-aplus-core2-test",
          type: "mcq.single",
          objectives: [objId], // unqualified on purpose; generateItems must qualify it
          concepts: ["os-fundamentals"],
          difficulty: 0.4,
          stem: "Which Windows utility is used to view system error logs and application crash events?",
          choices: [
            { id: "a", text: "Event Viewer", why: "Correct. Event Viewer inspects Windows System, Security, and Application logs." },
            { id: "b", text: "Disk Defragmenter", why: "Disk Defragmenter optimizes storage blocks rather than displaying logs." },
          ],
          answer: "a",
          explanation: "Event Viewer (`eventvwr.msc`) displays structured system and application event logs.",
        };
      },
    };

    const outcome = await generateItems(aplus, mockProvider, {
      examCode: "220-1202",
      objectiveId: objId,
      type: "mcq.single",
      count: 1,
      verify: false,
    });
    expect(outcome.items).toHaveLength(1);
    expect(outcome.items[0]!.objectives).toEqual([`220-1202:${objId}`]);
    expect(() => Pack.parse({ ...aplus, items: [...aplus.items, ...outcome.items] })).not.toThrow();
  });
});
