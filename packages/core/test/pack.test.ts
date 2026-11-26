import { describe, expect, it } from "vitest";
import { checkItem, checkPack, Item, Pack, provenanceLabel } from "../src/index.ts";
import raw from "../../../packs/secplus-701/pack.json";

describe("secplus-701 pack", () => {
  it("parses", () => {
    const r = Pack.safeParse(raw);
    expect(r.success, r.success ? "" : JSON.stringify(r.error.issues, null, 2)).toBe(true);
  });

  it("passes semantic checks", () => {
    expect(checkPack(Pack.parse(raw))).toEqual([]);
  });
});

describe("schema guards", () => {
  const base = Pack.parse(raw).items.find((i) => i.type === "mcq.single")!;

  it("rejects items claiming CompTIA origin", () => {
    const bad = { ...base, provenance: { ...base.provenance, origin: "comptia_objectives" } };
    expect(Item.safeParse(bad).success).toBe(false);
  });

  it("rejects an answer that isn't a choice", () => {
    expect(Item.safeParse({ ...base, answer: "z" }).success).toBe(false);
  });

  it("rejects items pointing at unknown objectives", () => {
    const pack = Pack.parse(raw);
    const r = Pack.safeParse({ ...pack, items: [{ ...base, objectives: ["9.9"] }] });
    expect(r.success).toBe(false);
  });
});

describe("checkItem on firewall PBQs", () => {
  const fw = Pack.parse(raw).items.find((i) => i.type === "pbq.firewall")!;
  if (fw.type !== "pbq.firewall") throw new Error("unreachable");

  it("flags a reference solution that fails a test", () => {
    const broken = { ...fw, referenceSolution: [fw.referenceSolution[0]!] };
    expect(checkItem(broken).map((i) => i.message)).toContainEqual(expect.stringMatching(/fails test/));
  });

  it("flags tests that allow-all would pass", () => {
    const weak = { ...fw, tests: fw.tests.filter((t) => t.expect === "allow") };
    const messages = checkItem(weak).map((i) => i.message);
    expect(messages).toContainEqual(expect.stringMatching(/allow-all passes every test/));
  });
});

describe("provenanceLabel", () => {
  it("names personal uploads by file", () => {
    expect(
      provenanceLabel({ origin: "personal_upload", method: "ai_generated", sourceRef: { title: "Ch4 Notes.pdf" } }),
    ).toEqual({ badge: "Personal Upload · Ch4 Notes.pdf", method: "AI-generated" });
  });
});
