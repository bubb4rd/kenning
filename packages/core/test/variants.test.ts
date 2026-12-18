import { describe, expect, it } from "vitest";
import rawAPlus from "../../../packs/aplus/pack.json";
import rawNetPlus from "../../../packs/netplus-009/pack.json";
import rawSecPlus from "../../../packs/secplus-701/pack.json";
import { checkItem } from "../src/check.ts";
import { grade } from "../src/grading.ts";
import { Item, type ItemOf } from "../src/items.ts";
import { Pack } from "../src/pack.ts";
import { applyVariantParameterSet, canProduceVariant, createItemVariant } from "../src/variants.ts";

const aplusPack = Pack.parse(rawAPlus);
const netPack = Pack.parse(rawNetPlus);
const secPack = Pack.parse(rawSecPlus);

describe("parameterized No-AI variations engine", () => {
  it("re-rolls APIPA host addresses while preserving 169.254.0.0/16 and cloud IMDS 169.254.169.254", () => {
    const apipaItem = aplusPack.items.find((i) => i.id === "aplus-c1-mcq-apipa")!;
    if (apipaItem.type !== "mcq.single") throw new Error("expected mcq.single");
    const variant = createItemVariant(apipaItem, 4242);
    expect(variant.stem).not.toContain("169.254.42.19");
    expect(variant.stem).toMatch(/169\.254\.\d{1,3}\.\d{1,3}/);
    expect(variant.stem).not.toContain("169.254.169.254");
    expect(variant.explanation).toContain("169.254.0.0/16");
    expect(checkItem(variant)).toEqual([]);

    const imdsItem = secPack.items.find((i) => i.id === "mcq-d2-race-condition-toctou")!;
    const imdsVariant = createItemVariant(imdsItem, 4242);
    expect(JSON.stringify(imdsVariant)).toContain("169.254.169.254");
  });

  it("re-rolls RFC 1918 private IPs consistently across MCQs and config PBQs while keeping canonical class boundaries", () => {
    const portFwd = aplusPack.items.find((i) => i.id === "aplus-v4-c1-d2-soho-port-forwarding")!;
    if (portFwd.type !== "mcq.single") throw new Error("expected mcq.single");
    const portFwdVar = createItemVariant(portFwd, 777);
    expect(portFwdVar.stem).not.toContain("192.168.1.40");
    const newIp = portFwdVar.stem.match(/192\.168\.\d+\.40/)?.[0];
    expect(newIp).toBeTruthy();
    const correctChoice = portFwdVar.choices.find((c) => c.id === portFwdVar.answer)!;
    expect(correctChoice.text).toContain(newIp!);
    expect(checkItem(portFwdVar)).toEqual([]);

    const rfcRanges = aplusPack.items.find((i) => i.id === "aplus-v4-c1-d2-rfc1918-private-ranges")!;
    const rfcRangesVar = createItemVariant(rfcRanges, 888);
    const blob = JSON.stringify(rfcRangesVar);
    expect(blob).toContain("10.0.0.0/8");
    expect(blob).toContain("172.16.0.0/12");
    expect(blob).toContain("192.168.0.0/16");
    expect(blob).toContain("172.31.255.255");

    const cfg = netPack.items.find((i) => i.id === "net-cfg-d5-dns-dhcp-fix")!;
    if (cfg.type !== "pbq.config") throw new Error("expected pbq.config");
    const cfgVar = createItemVariant(cfg, 919);
    expect(cfgVar.scenario).not.toContain("10.20.4.55");
    expect(checkItem(cfgVar)).toEqual([]);
    const refSelections = Object.fromEntries(cfgVar.fields.map((f) => [f.id, f.accepted[0]!]));
    expect(grade(cfgVar, { selections: refSelections }).correct).toBe(true);
  });

  it("supports pbq.terminal variants by re-rolling private & RFC 5737 C2 IPs and shuffling dropdown options", () => {
    const gwTerm = aplusPack.items.find((i) => i.id === "aplus-v4-c1-d5-term-gateway-triage")!;
    if (gwTerm.type !== "pbq.terminal") throw new Error("expected pbq.terminal");
    expect(canProduceVariant(gwTerm)).toBe(true);

    const gwVar = createItemVariant(gwTerm, 2026);
    expect(gwVar.questions[0]!.accepted[0]).not.toBe("10.30.10.254");
    expect(gwVar.questions[0]!.accepted[0]).toMatch(/^10\.\d+\.10\.254$/);
    expect(gwVar.commands.some((c) => c.output.includes(gwVar.questions[0]!.accepted[0]!))).toBe(true);
    expect(gwVar.questions[1]!.options).not.toEqual(gwTerm.questions[1]!.options);
    expect(checkItem(gwVar)).toEqual([]);

    const irTerm = secPack.items.find((i) => i.id === "term-d4-incident-triage")!;
    if (irTerm.type !== "pbq.terminal") throw new Error("expected pbq.terminal");
    expect(canProduceVariant(irTerm)).toBe(true);

    const irVar = createItemVariant(irTerm, 3030);
    const newC2 = irVar.questions[0]!.accepted[0]!;
    expect(newC2).not.toBe("203.0.113.44:8443");
    expect(newC2).toMatch(/^203\.0\.113\.\d+:8443$/);
    // Every command output referencing the C2 indicator must stay consistent
    expect(irVar.commands.every((c) => c.output.includes(newC2))).toBe(true);
    expect(irVar.explanation).toContain(newC2);
    // Placeholder must stay a neutral localhost format hint and never mirror the re-rolled C2 answer
    expect(irVar.questions[0]!.placeholder).toBe("e.g. 127.0.0.1:8080");
    expect(irVar.questions[0]!.placeholder).not.toContain(newC2);
    expect(checkItem(irVar)).toEqual([]);
  });

  it("applies author-defined variantParams in a single non-colliding pass and validates them in checkItem", () => {
    const raidBase = aplusPack.items.find((i) => i.id === "aplus-c1-cfg-raid-storage")!;
    if (raidBase.type !== "pbq.config") throw new Error("expected pbq.config");

    const parameterized: ItemOf<"pbq.config"> = {
      ...raidBase,
      variantParams: [
        {
          "four identical 4 TB": "four identical 6 TB",
          "4 × 4 TB": "4 × 6 TB",
          "16 TB": "24 TB",
          "12 TB": "18 TB",
          "8 TB": "12 TB",
          "4 TB": "6 TB",
        },
        {
          "four identical 4 TB": "four identical 8 TB",
          "4 × 4 TB": "4 × 8 TB",
          "16 TB": "32 TB",
          "12 TB": "24 TB",
          "8 TB": "16 TB",
          "4 TB": "8 TB",
        },
      ],
    };

    expect(Item.safeParse(parameterized).success).toBe(true);
    expect(checkItem(parameterized)).toEqual([]);

    const v6 = applyVariantParameterSet(parameterized, parameterized.variantParams![0]!);
    expect(v6.scenario).toContain("four identical 6 TB");
    const capField = v6.fields.find((f) => f.id === "usableCapacity")!;
    expect(capField.options).toEqual(["6 TB", "12 TB", "18 TB", "24 TB"]);
    expect(capField.accepted).toEqual(["12 TB"]);
    expect(v6.explanation).toContain("12 TB out of 24 TB");
    expect(v6.variantParams).toBeUndefined();

    // Non-matching variantParams produce a warning in checkItem
    const noopItem: ItemOf<"pbq.config"> = {
      ...raidBase,
      variantParams: [{ "__does_not_exist__": "replacement" }],
    };
    expect(checkItem(noopItem).some((i) => i.ruleId === "variant/no-effect")).toBe(true);

    // Parameterized short_answer enables variants even though plain short_answer does not
    const sa: ItemOf<"short_answer"> = {
      id: "sa-param-test",
      type: "short_answer",
      objectives: ["220-1201:2.3"],
      concepts: ["subnetting"],
      difficulty: 0.5,
      provenance: { origin: "kenning_curated", method: "human" },
      prompt: "How many usable host IPv4 addresses exist in a /26 subnet?",
      accepted: ["62"],
      explanation: "A /26 subnet leaves 6 host bits, giving 2^6 - 2 = 62 usable hosts.",
      variantParams: [
        { "/26": "/27", "6 host bits": "5 host bits", "2^6 - 2 = 62": "2^5 - 2 = 30", "62": "30" },
      ],
    };
    expect(canProduceVariant(sa)).toBe(true);
    expect(checkItem(sa)).toEqual([]);
    const saVar = createItemVariant(sa, 123);
    expect(saVar.prompt).toContain("/27");
    expect(saVar.accepted).toEqual(["30"]);
    expect(grade(saVar, { text: "30" }).correct).toBe(true);
  });

  it("preserves non-octet-aligned supernet CIDRs, avoids double-mutating variantParams, and tolerates missing requiredCommands", () => {
    const supernetFw: ItemOf<"pbq.firewall"> = {
      id: "fw-supernet-23-test",
      type: "pbq.firewall",
      objectives: ["4.1"],
      concepts: ["firewall-rules", "cidr"],
      difficulty: 0.6,
      provenance: { origin: "kenning_curated", method: "human" },
      scenario: "Allow HTTPS from internal staff subnet 192.168.10.0/23 to web server 192.168.10.50.",
      topology: {
        zones: [{ name: "Staff", cidr: "192.168.10.0/23" }],
      },
      editor: { maxRules: 3, defaultPolicy: "deny" },
      scoring: "fraction_of_tests_passed",
      tests: [
        { src: "192.168.11.20", dst: "192.168.10.50", port: 443, proto: "tcp", expect: "allow" },
        { src: "192.168.11.20", dst: "192.168.10.50", port: 22, proto: "tcp", expect: "deny" },
      ],
      referenceSolution: [
        { action: "allow", src: "192.168.10.0/23", dst: "192.168.10.50", port: "443", proto: "tcp" },
      ],
      explanation: "Permit TCP 443 from 192.168.10.0/23 to 192.168.10.50.",
    };
    const fwVar = createItemVariant(supernetFw, 555);
    expect(fwVar.referenceSolution[0]!.src).toBe("192.168.10.0/23");
    expect(fwVar.referenceSolution[0]!.dst).toBe("192.168.10.50");
    expect(grade(fwVar, { rules: fwVar.referenceSolution }).score).toBe(1);

    const paramIpItem: ItemOf<"mcq.single"> = {
      id: "mcq-param-no-double-reroll",
      type: "mcq.single",
      objectives: ["2.1"],
      concepts: ["routing"],
      difficulty: 0.5,
      provenance: { origin: "kenning_curated", method: "human" },
      stem: "Packet is sent to 10.40.12.45 on subnet 10.40.12.0/24.",
      choices: [
        { id: "a", text: "Match 10.40.12.0/24", why: "Exact subnet match." },
        { id: "b", text: "Drop packet", why: "Wrong." },
      ],
      answer: "a",
      explanation: "10.40.12.45 matches 10.40.12.0/24.",
      variantParams: [{ "10.40.12.45": "172.20.5.33", "10.40.12.0/24": "172.20.5.0/24" }],
    };
    const paramVar = createItemVariant(paramIpItem, 99);
    // Exact author-supplied replacement should not be re-rolled a second time
    expect(paramVar.stem).toBe("Packet is sent to 172.20.5.33 on subnet 172.20.5.0/24.");

    const rawTerm = {
      id: "term-missing-req-cmds",
      type: "pbq.terminal",
      objectives: ["4.1"],
      concepts: ["ir"],
      difficulty: 0.5,
      provenance: { origin: "kenning_curated", method: "human" },
      scenario: "Check outbound socket to 203.0.113.44:8443.",
      promptLabel: "analyst@web-01:~$",
      commands: [{ match: "ss -tulpn", output: "ESTAB 10.20.1.5:44012 203.0.113.44:8443" }],
      questions: [
        { id: "q1", prompt: "Remote IP:port?", accepted: ["203.0.113.44:8443"], why: "From ss output." },
      ],
      explanation: "Matches 203.0.113.44:8443.",
    } as unknown as ItemOf<"pbq.terminal">;
    expect(() => createItemVariant(rawTerm, 77)).not.toThrow();
  });

  it("produces schema-valid, checkItem-clean variants across every item in A+, Network+, and Security+", () => {
    for (const pack of [aplusPack, netPack, secPack]) {
      for (let i = 0; i < pack.items.length; i++) {
        const item = pack.items[i]!;
        const variant = createItemVariant(item, 1000 + i * 17);
        const parsed = Item.safeParse(variant);
        expect(parsed.success, `${pack.id}/${item.id} failed Item.parse`).toBe(true);
        const errors = checkItem(variant).filter((issue) => issue.severity === "error");
        expect(errors, `${pack.id}/${item.id} failed checkItem: ${JSON.stringify(errors)}`).toEqual([]);
      }
    }
  });
});
