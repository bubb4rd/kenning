import { describe, expect, it } from "vitest";
import type { Item, Pack } from "@kenning/core";
import rawAPlus from "../../../packs/aplus/pack.json";
import rawSecPlus from "../../../packs/secplus-701/pack.json";
import { createKpackBundle } from "../src/bundle.ts";
import { formatEvalMarkdown, formatEvalTerminal } from "../src/eval/report.ts";
import { evaluatePackStatic } from "../src/eval/static.ts";

const CLEAN_REF = {
  title: "NIST SP 800-53 Rev. 5 — Security and Privacy Controls",
  publisher: "NIST",
  url: "https://csrc.nist.gov/pubs/sp/800/53/r5/upd1/final",
};

function makeMiniPack(items: Item[]): Pack {
  return {
    id: "eval-fixture-pack",
    version: "0.1.0",
    title: "Eval Fixture Pack",
    license: "CC-BY-SA-4.0",
    certification: { name: "Test Cert", vendor: "Test" },
    exams: [
      {
        code: "TST-101",
        title: "Test Exam",
        blueprint: {
          maxQuestions: 20,
          minutes: 30,
          scale: { min: 100, max: 900 },
          passingScore: 700,
          pbqFirst: true,
          domains: [
            { id: "1", title: "Domain One", weight: 0.5 },
            { id: "2", title: "Domain Two", weight: 0.5 },
          ],
        },
        objectives: [
          { id: "1.1", domainId: "1", title: "Obj 1.1" },
          { id: "2.1", domainId: "2", title: "Obj 2.1" },
        ],
      },
    ],
    items,
  };
}

function cleanMcq(id: string, overrides: Partial<Extract<Item, { type: "mcq.single" }>> = {}): Extract<Item, { type: "mcq.single" }> {
  return {
    id,
    type: "mcq.single",
    objectives: ["1.1"],
    concepts: ["baseline"],
    difficulty: 0.5,
    provenance: {
      origin: "kenning_curated",
      method: "ai_generated",
      sourceRef: CLEAN_REF,
    },
    stem: "A clinic needs to restrict database access so only approved application servers can open TCP 5432. Which defense fits best?",
    choices: [
      { id: "a", text: "Stateful firewall allowlist", why: "Correct. A stateful firewall restricts inbound TCP 5432 to the approved application subnet." },
      { id: "b", text: "Public DNS wildcard record", why: "DNS wildcard records map hostnames and do not filter inbound database ports." },
      { id: "c", text: "Browser cookie SameSite flag", why: "SameSite cookies defend against CSRF in web browsers rather than database port access." },
      { id: "d", text: "Endpoint full-disk encryption", why: "Disk encryption protects data at rest rather than restricting live network connections." },
    ],
    answer: "a",
    explanation: "Stateful firewall allowlists enforce network-layer least privilege on database ports.",
    ...overrides,
  };
}

describe("kenning-eval Tier 1 static rules", () => {
  it("passes cleanly with exitCode 0 on a well-formed fixture pack", () => {
    const pack = makeMiniPack([
      cleanMcq("q-clean-1", { objectives: ["1.1"], difficulty: 0.3 }),
      cleanMcq("q-clean-2", {
        objectives: ["2.1"],
        difficulty: 0.7,
        stem: "An engineer wants to verify whether a server certificate has been revoked during a TLS handshake without sending client IPs to the CA. Which mechanism satisfies this?",
        choices: [
          { id: "a", text: "Key escrow archival", why: "Key escrow stores backup private keys rather than checking revocation status." },
          { id: "b", text: "Stapled revocation proof", why: "Correct. Stapled CA-signed responses prove validity inline without leaking client queries." },
          { id: "c", text: "Split-horizon resolution", why: "Split-horizon DNS separates internal and external name views rather than certificate status." },
          { id: "d", text: "Password key stretching", why: "Key stretching slows offline password cracking and does not verify certificates." },
        ],
        answer: "b",
      }),
    ]);
    const report = evaluatePackStatic(pack, { strict: true });
    expect(report.errorCount).toBe(0);
    expect(report.warningCount).toBe(0);
    expect(report.exitCode).toBe(0);
    expect(report.passed).toBe(true);
  });

  it("catches mcq/lexical-giveaway when correct answer uniquely repeats a rare stem acronym", () => {
    const bad = cleanMcq("q-lex", {
      stem: "A team deploys OCSP infrastructure so servers attach signed revocation proofs. Which feature accomplishes this?",
      choices: [
        { id: "a", text: "OCSP stapling", why: "Correct. Attaches signed status inline." },
        { id: "b", text: "Certificate pinning", why: "Pinning binds expected keys rather than revocation status." },
        { id: "c", text: "Key escrow archival", why: "Key escrow backs up decryption keys for recovery." },
        { id: "d", text: "Wildcard SAN issuance", why: "Wildcard certificates cover subdomains rather than revocation." },
      ],
      answer: "a",
    });
    const report = evaluatePackStatic(makeMiniPack([bad]));
    expect(report.findings.some((f) => f.ruleId === "mcq/lexical-giveaway" && f.itemId === "q-lex")).toBe(true);
  });

  it("catches mcq/absolute-words on all-of-the-above and asymmetric always/never distractors", () => {
    const badAbove = cleanMcq("q-abs-1", {
      choices: [
        { id: "a", text: "All of the above", why: "Correct. All listed options apply here." },
        { id: "b", text: "Network segmentation", why: "Part of the layered defense strategy." },
        { id: "c", text: "Multi-factor login", why: "Part of the layered defense strategy." },
        { id: "d", text: "Endpoint telemetry", why: "Part of the layered defense strategy." },
      ],
      answer: "a",
    });
    const badQualifiers = cleanMcq("q-abs-2", {
      stem: "Which practice best hardens production Linux servers against lateral movement?",
      choices: [
        { id: "a", text: "Enforce least-privilege SSH access", why: "Correct. Scoped SSH limits lateral reach." },
        { id: "b", text: "Always disable every local firewall", why: "Disabling local firewalls removes host-layer isolation." },
        { id: "c", text: "Never apply kernel security patches", why: "Skipping kernel patches leaves known exploits open." },
        { id: "d", text: "Permit unauthenticated guest shells", why: "Guest shells expose unauthorized command execution." },
      ],
      answer: "a",
    });
    const report = evaluatePackStatic(makeMiniPack([badAbove, badQualifiers]));
    expect(report.findings.some((f) => f.ruleId === "mcq/absolute-words" && f.itemId === "q-abs-1")).toBe(true);
    expect(report.findings.some((f) => f.ruleId === "mcq/absolute-words" && f.itemId === "q-abs-2")).toBe(true);
  });

  it("catches mcq/non-parallel on article cueing and sentence-vs-phrase mismatch", () => {
    const badArticle = cleanMcq("q-np-1", {
      stem: "A security analyst investigating unauthorized traffic across internal VLANs deploys an",
      choices: [
        { id: "a", text: "Intrusion detection sensor", why: "Correct. Starts with a vowel sound matching 'an'." },
        { id: "b", text: "Firewall boundary router", why: "Router filters packets rather than passively alerting." },
        { id: "c", text: "Bastion jump appliance", why: "Jump boxes broker admin sessions rather than inspecting VLAN traffic." },
        { id: "d", text: "Tokenization vault node", why: "Vaults replace sensitive data fields rather than alerting on flows." },
      ],
      answer: "a",
    });
    const badMix = cleanMcq("q-np-2", {
      stem: "Which control stops compromised web servers from initiating outbound connections?",
      choices: [
        {
          id: "a",
          text: "Configure strict egress firewall rules that permit only required external destinations.",
          why: "Correct. Egress allowlists block unauthorized outbound C2 channels.",
        },
        { id: "b", text: "DNS wildcarding", why: "DNS wildcards do not restrict outbound connections." },
        { id: "c", text: "Disk mirroring", why: "RAID mirroring provides hardware availability only." },
        { id: "d", text: "Log rotation", why: "Log rotation manages disk usage rather than network flows." },
      ],
      answer: "a",
    });
    const report = evaluatePackStatic(makeMiniPack([badArticle, badMix]));
    expect(report.findings.some((f) => f.ruleId === "mcq/non-parallel" && f.itemId === "q-np-1")).toBe(true);
    expect(report.findings.some((f) => f.ruleId === "mcq/non-parallel" && f.itemId === "q-np-2")).toBe(true);
  });

  it("catches mcq/weak-why when distractor explanation is boilerplate or too short", () => {
    const badWhy = cleanMcq("q-why", {
      choices: [
        { id: "a", text: "Stateful firewall allowlist", why: "Correct. Enforces port-level least privilege." },
        { id: "b", text: "Public DNS wildcard record", why: "Incorrect." },
        { id: "c", text: "Browser cookie SameSite flag", why: "Too short" },
        { id: "d", text: "Endpoint full-disk encryption", why: "Disk encryption protects data at rest rather than network connections." },
      ],
      answer: "a",
    });
    const report = evaluatePackStatic(makeMiniPack([badWhy]));
    expect(report.findings.filter((f) => f.ruleId === "mcq/weak-why" && f.itemId === "q-why")).toHaveLength(2);
  });

  it("catches pack/duplicate-prompt and pack/near-duplicate paraphrased stems", () => {
    const q1 = cleanMcq("q-dup-1", {
      stem: "A financial institution wants to prevent attackers from replaying stolen session cookies across unauthorized browsers after a network capture.",
    });
    const q2 = cleanMcq("q-dup-2", {
      stem: "A financial institution wants to prevent attackers from replaying stolen session cookies across unauthorized browsers after a network capture.",
    });
    const q3 = cleanMcq("q-near-3", {
      stem: "A financial institution wants to prevent attackers from replaying stolen session cookies across unauthorized browsers during a packet capture.",
    });
    const report = evaluatePackStatic(makeMiniPack([q1, q2, q3]));
    expect(report.findings.some((f) => f.ruleId === "pack/duplicate-prompt" && f.itemId === "q-dup-2")).toBe(true);
    expect(report.findings.some((f) => f.ruleId === "pack/near-duplicate" && f.itemId === "q-near-3")).toBe(true);
    expect(report.exitCode).toBe(1);
  });

  it("catches mcq/negative-overuse, mcq/answer-skew, pack/domain-drift, and pack/difficulty-skew", () => {
    // 20 items all in Domain 1, all easy, all answer="a", 4 negative stems (20% > 10%)
    const items = Array.from({ length: 20 }, (_, i) =>
      cleanMcq(`q-bulk-${i + 1}`, {
        objectives: ["1.1"],
        difficulty: 0.25,
        stem:
          i < 4
            ? `Case ${i + 1}: Which control is NOT used to isolate subnet ${i + 10} during maintenance?`
            : `Case ${i + 1}: Which control protects database segment ${i + 10} against unauthorized TCP connections?`,
      }),
    );
    const report = evaluatePackStatic(makeMiniPack(items), { strict: true });
    expect(report.findings.some((f) => f.ruleId === "mcq/negative-overuse")).toBe(true);
    expect(report.findings.some((f) => f.ruleId === "mcq/answer-skew")).toBe(true);
    expect(report.findings.some((f) => f.ruleId === "pack/domain-drift")).toBe(true);
    expect(report.findings.some((f) => f.ruleId === "pack/difficulty-skew")).toBe(true);
    expect(report.exitCode).toBe(2);
  });

  it("catches source/missing-ref, source/untrusted-domain (error vs warning), and source/bare-homepage", () => {
    const missing = cleanMcq("q-src-missing", {
      provenance: { origin: "kenning_curated", method: "ai_generated" },
    });
    const blocked = cleanMcq("q-src-dump", {
      stem: "Scenario two for checking blocked brain-dump and wiki domains in curated sources.",
      provenance: {
        origin: "kenning_curated",
        method: "ai_generated",
        sourceRef: { title: "Wiki Article", publisher: "Wiki", url: "https://en.wikipedia.org/wiki/Firewall" },
      },
    });
    const bare = cleanMcq("q-src-bare", {
      stem: "Scenario three for checking bare homepage URLs on allowed standards hosts.",
      provenance: {
        origin: "kenning_curated",
        method: "ai_generated",
        sourceRef: { title: "MITRE", publisher: "MITRE", url: "https://attack.mitre.org/" },
      },
    });
    const report = evaluatePackStatic(makeMiniPack([missing, blocked, bare]));
    expect(report.findings.some((f) => f.ruleId === "source/missing-ref" && f.itemId === "q-src-missing")).toBe(true);
    expect(
      report.findings.some(
        (f) => f.ruleId === "source/untrusted-domain" && f.severity === "error" && f.itemId === "q-src-dump",
      ),
    ).toBe(true);
    expect(report.findings.some((f) => f.ruleId === "source/bare-homepage" && f.itemId === "q-src-bare")).toBe(true);
    expect(report.exitCode).toBe(1);
    // Bundle gate must reject packs with Tier 1 errors
    expect(() => createKpackBundle(makeMiniPack([blocked]))).toThrow(/kenning-eval Tier 1/);
  });

  it("supports --filter scoping and formats terminal and Markdown reports on secplus-701", () => {
    const full = evaluatePackStatic(rawSecPlus);
    expect(full.errorCount).toBe(0);
    expect(full.exitCode).toBe(0);

    const filtered = evaluatePackStatic(rawSecPlus, { filter: "fw-dmz-web-ssh" });
    expect(filtered.evaluatedItems).toBe(1);
    expect(filtered.errorCount).toBe(0);

    const term = formatEvalTerminal(full);
    const md = formatEvalMarkdown(full);
    expect(term).toContain("kenning-eval · Security+ (SY0-701)");
    expect(md).toContain("# kenning-eval Report");
  });

  it("catches mcq/length-bias above 1.35x (>=12 char delta) without flagging short acronyms", () => {
    const biased = cleanMcq("q-len-bias", {
      choices: [
        {
          id: "a",
          text: "Configure stateful packet filtering allowlist rules on the boundary gateway",
          why: "Correct. Stateful firewall allowlists restrict inbound database ports.",
        },
        { id: "b", text: "Public DNS wildcard record", why: "DNS wildcard records map hostnames and do not filter ports." },
        { id: "c", text: "Browser cookie SameSite flag", why: "SameSite cookies defend against CSRF rather than TCP sockets." },
        { id: "d", text: "Endpoint full-disk encryption", why: "Disk encryption protects data at rest rather than live flows." },
      ],
      answer: "a",
    });
    const shortAcronym = cleanMcq("q-len-acronym", {
      stem: "Which protocol secures standard web traffic over TLS on TCP port 443?",
      choices: [
        { id: "a", text: "HTTPS", why: "Correct. HTTPS wraps HTTP inside TLS on TCP 443." },
        { id: "b", text: "FTP", why: "FTP transfers files over TCP 20/21 without TLS by default." },
        { id: "c", text: "SSH", why: "SSH provides encrypted remote shell sessions on TCP 22." },
        { id: "d", text: "DNS", why: "DNS resolves domain names over UDP/TCP 53." },
      ],
      answer: "a",
    });
    const report = evaluatePackStatic(makeMiniPack([biased, shortAcronym]));
    expect(report.findings.some((f) => f.ruleId === "mcq/length-bias" && f.itemId === "q-len-bias")).toBe(true);
    expect(report.findings.some((f) => f.ruleId === "mcq/length-bias" && f.itemId === "q-len-acronym")).toBe(false);
  });

  it("catches pack-wide mcq/longest-choice-skew when >32% of single MCQs have strictly longest answers", () => {
    const answers = ["a", "b", "c", "d"] as const;
    const skewedItems = Array.from({ length: 12 }, (_, i) => {
      const ans = answers[i % 4]!;
      const choices = answers.map((id) => ({
        id,
        text:
          id === ans
            ? `Targeted policy control option ${i + 1} with extra detail`
            : `Alternative standard control ${id.toUpperCase()} option ${i + 1}`,
        why:
          id === ans
            ? "Correct. Matches the required control for this network scenario."
            : "Does not satisfy the specific technical constraint described in the prompt.",
      }));
      return cleanMcq(`q-skew-${i + 1}`, {
        objectives: [i % 2 === 0 ? "1.1" : "2.1"],
        difficulty: i < 4 ? 0.3 : i < 8 ? 0.5 : 0.75,
        stem: `Scenario ${i + 1}: A branch site needs segmented control ${i + 100} on its internal server subnet. Which measure applies?`,
        choices,
        answer: ans,
      });
    });
    const skewedReport = evaluatePackStatic(makeMiniPack(skewedItems));
    expect(skewedReport.findings.some((f) => f.ruleId === "mcq/longest-choice-skew")).toBe(true);

    const balancedItems = skewedItems.map((item, i) => ({
      ...item,
      id: `q-bal-${i + 1}`,
      choices: item.choices.map((c) => ({
        ...c,
        text:
          c.id === item.answer && i >= 3
            ? `Targeted control option ${i + 1}`
            : c.text,
      })),
    }));
    const balancedReport = evaluatePackStatic(makeMiniPack(balancedItems));
    expect(balancedReport.findings.some((f) => f.ruleId === "mcq/longest-choice-skew")).toBe(false);
  });

  it("passes strict static eval with zero warnings and connected same-exam concepts on aplus pack", () => {
    const report = evaluatePackStatic(rawAPlus, { strict: true });
    expect(report.errorCount).toBe(0);
    expect(report.warningCount).toBe(0);
    expect(report.exitCode).toBe(0);
    expect(report.passed).toBe(true);

    const examConceptCounts = new Map<string, number>();
    for (const item of (rawAPlus as Pack).items) {
      const exam = item.objectives[0]?.split(":")[0] ?? "";
      for (const concept of item.concepts) {
        const key = `${exam}::${concept}`;
        examConceptCounts.set(key, (examConceptCounts.get(key) ?? 0) + 1);
      }
    }
    const orphanItems = (rawAPlus as Pack).items.filter((item) => {
      const exam = item.objectives[0]?.split(":")[0] ?? "";
      return item.concepts.every((c) => (examConceptCounts.get(`${exam}::${c}`) ?? 0) <= 1);
    });
    expect(orphanItems).toHaveLength(0);
  });
});
