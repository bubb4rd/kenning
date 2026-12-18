import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Item, Pack } from "@kenning/core";
import { selectCrossFamilyProviderName } from "../src/eval/behavioral.ts";
import { canonicalItemHash, createFileEvalCache } from "../src/eval/cache.ts";
import { runPackEval } from "../src/eval/run.ts";
import { checkItemSourceUrls } from "../src/eval/urls.ts";
import type { TextModelProvider } from "../src/generate.ts";

function makeItem(id: string, overrides: Partial<Extract<Item, { type: "mcq.single" }>> = {}): Extract<Item, { type: "mcq.single" }> {
  return {
    id,
    type: "mcq.single",
    objectives: ["1.4"],
    concepts: ["tls"],
    difficulty: 0.5,
    provenance: {
      origin: "kenning_curated",
      method: "ai_generated",
      provider: "antigravity",
      sourceRef: {
        title: "RFC 8446 — TLS 1.3",
        publisher: "IETF",
        url: "https://datatracker.ietf.org/doc/html/rfc8446",
      },
    },
    stem: "Which key exchange method in TLS 1.3 provides forward secrecy across recorded handshakes?",
    choices: [
      { id: "a", text: "Ephemeral ECDHE key agreement", why: "Correct. Discards ephemeral secrets after handshake." },
      { id: "b", text: "Static RSA key transport", why: "Static RSA lacks forward secrecy and was removed in TLS 1.3." },
      { id: "c", text: "Plaintext Diffie-Hellman without certs", why: "Anonymous DH is vulnerable to active on-path spoofing." },
      { id: "d", text: "Pre-shared symmetric DES key", why: "DES is obsolete and static symmetric keys lack forward secrecy." },
    ],
    answer: "a",
    explanation: "RFC 8446 requires ephemeral key exchange (ECDHE/DHE) so later server private-key leaks cannot decrypt past traffic.",
    ...overrides,
  };
}

function makePack(items: Item[]): Pack {
  return {
    id: "tier2-fixture",
    version: "0.1.0",
    title: "Tier 2 Fixture",
    license: "CC-BY-SA-4.0",
    certification: { name: "Test", vendor: "Test" },
    exams: [
      {
        code: "TST-1",
        title: "Test Exam",
        blueprint: {
          maxQuestions: 10,
          minutes: 15,
          scale: { min: 100, max: 900 },
          passingScore: 700,
          pbqFirst: true,
          domains: [{ id: "1", title: "General", weight: 1 }],
        },
        objectives: [{ id: "1.4", domainId: "1", title: "Crypto" }],
      },
    ],
    items,
  };
}

describe("kenning-eval Tier 2: URL verification, caching, and behavioral graders", () => {
  it("selects cross-family judge providers (antigravity -> anthropic/openai, claude-code -> openai/google)", () => {
    expect(
      selectCrossFamilyProviderName("antigravity", { hasAnthropic: true, hasGoogle: true }).provider,
    ).toBe("anthropic");
    expect(
      selectCrossFamilyProviderName("claude-code", { hasAnthropic: true, hasGoogle: true }).provider,
    ).toBe("google");
    expect(
      selectCrossFamilyProviderName("claude-code", { hasAnthropic: true, hasOpenAi: true }).provider,
    ).toBe("openai");
    expect(
      selectCrossFamilyProviderName("claude-code", { hasClaudeCli: true, hasCodexCli: true }),
    ).toEqual({ provider: "codex-cli", crossFamily: true });
    expect(
      selectCrossFamilyProviderName("openai", { hasClaudeCli: true, hasCodexCli: true }),
    ).toEqual({ provider: "claude-cli", crossFamily: true });
    expect(
      selectCrossFamilyProviderName("antigravity", { hasClaudeCli: true, hasCodexCli: true }),
    ).toEqual({ provider: "claude-cli", crossFamily: true });
  });

  it("verifies URLs with HTTP 200 excerpt extraction, 404 detection, soft-404 detection, and caching", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kenning-eval-url-"));
    try {
      const cache = createFileEvalCache(dir);
      let fetchCalls = 0;
      const mockFetch = (async (input: RequestInfo | URL) => {
        fetchCalls++;
        const url = String(input);
        if (url.includes("rfc8446")) {
          return new Response("<html><title>RFC 8446 - TLS 1.3</title><body>Ephemeral ECDHE provides forward secrecy.</body></html>", {
            status: 200,
            headers: { "content-type": "text/html" },
          });
        }
        if (url.includes("missing-doc")) {
          return new Response("Not found", { status: 404 });
        }
        return new Response("<html><title>404 Page Not Found</title><body>Oops</body></html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      }) as typeof fetch;

      const items = [
        makeItem("ok-1"),
        makeItem("ok-2"), // shares same URL -> deduplicated
        makeItem("broken-404", {
          provenance: {
            origin: "kenning_curated",
            method: "ai_generated",
            sourceRef: { title: "Bad RFC", publisher: "IETF", url: "https://datatracker.ietf.org/doc/missing-doc" },
          },
        }),
        makeItem("soft-404", {
          provenance: {
            origin: "kenning_curated",
            method: "ai_generated",
            sourceRef: { title: "Soft 404", publisher: "NIST", url: "https://csrc.nist.gov/pubs/soft-missing" },
          },
        }),
      ];

      const res1 = await checkItemSourceUrls(items, cache, { fetchImpl: mockFetch });
      expect(fetchCalls).toBe(3); // deduplicated ok-1 & ok-2
      expect(res1.cacheHits).toBe(0);
      expect(res1.cacheMisses).toBe(3);
      expect(res1.recordsByUrl.get("https://datatracker.ietf.org/doc/html/rfc8446")?.excerpt).toContain("forward secrecy");
      expect(res1.findings.some((f) => f.ruleId === "source/url-broken" && f.itemId === "broken-404")).toBe(true);
      expect(res1.findings.some((f) => f.ruleId === "source/url-broken" && f.itemId === "soft-404")).toBe(true);

      // Second run hits cache with 0 network requests
      const res2 = await checkItemSourceUrls(items, cache, { fetchImpl: mockFetch });
      expect(fetchCalls).toBe(3);
      expect(res2.cacheHits).toBe(3);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("runs all 4 Tier 2 behavioral graders, flags defects, and caches by canonical item sha256", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kenning-eval-beh-"));
    try {
      const q1 = makeItem("q-flawed");
      const q2 = makeItem("q-clean", {
        stem: "Which protocol secures administrative router CLI sessions with per-command authorization?",
        choices: [
          { id: "a", text: "TACACS+ over TCP 49", why: "Correct. Separates AAA and encrypts full payload." },
          { id: "b", text: "RADIUS over UDP 1812", why: "RADIUS combines authentication and authorization over UDP." },
          { id: "c", text: "SNMPv2c over UDP 161", why: "SNMPv2c is monitoring with plaintext community strings." },
          { id: "d", text: "TFTP over UDP 69", why: "TFTP is unauthenticated file transfer." },
        ],
      });
      // Canonical hash is stable even with different property order
      expect(canonicalItemHash(q1)).toBe(canonicalItemHash({ ...q1 }));

      let llmCalls = 0;
      const mockJudge: TextModelProvider = {
        id: "anthropic:claude-sonnet-4-5",
        async generateJson(req) {
          llmCalls++;
          const isFlawed = req.prompt.includes("Ephemeral ECDHE");
          if (req.system.includes("ONLY the answer choices")) {
            return isFlawed
              ? { choice: "a", confidence: "high", reasoning: "Choice A has exact technical phrasing." }
              : { choice: "b", confidence: "low", reasoning: "Pure guess." };
          }
          if (req.system.includes("solving an exam item cold")) {
            return isFlawed
              ? { response: { choice: "b" }, alternateDefensible: false, reasoning: "Disagreed with key." }
              : { response: { choice: "a" }, alternateDefensible: false, reasoning: "TACACS+ fits cleanly." };
          }
          if (req.system.includes("technical standards auditor")) {
            return isFlawed
              ? { supported: false, deprecatedGuidance: false, issue: "Claim misstates RFC section." }
              : { supported: true, deprecatedGuidance: false, issue: "" };
          }
          // Authenticity rubric
          return isFlawed
            ? {
                scenarioGrounded: false,
                sameConceptualLayerDistractors: true,
                explanationTeachesMentalModel: false,
                notes: "Too trivia-like.",
              }
            : {
                scenarioGrounded: true,
                sameConceptualLayerDistractors: true,
                explanationTeachesMentalModel: true,
                notes: "Solid scenario.",
              };
        },
      };

      const pack = makePack([q1, q2]);
      const report1 = await runPackEval(pack, { solve: true, cacheDir: dir }, { expertJudge: mockJudge });
      expect(llmCalls).toBe(8); // 4 graders * 2 items
      expect(report1.cacheStats).toEqual({ hits: 0, misses: 2 });
      expect(report1.choiceOnlyStats).toMatchObject({ evaluated: 2, correct: 1, highConfidenceCorrect: 1, accuracyPct: 50 });

      expect(report1.findings.some((f) => f.ruleId === "mcq/choice-only-guessable" && f.itemId === "q-flawed")).toBe(true);
      expect(report1.findings.some((f) => f.ruleId === "item/expert-disagreement" && f.itemId === "q-flawed" && f.severity === "error")).toBe(true);
      expect(report1.findings.some((f) => f.ruleId === "source/claim-mismatch" && f.itemId === "q-flawed" && f.severity === "error")).toBe(true);
      expect(report1.findings.some((f) => f.ruleId === "item/low-authenticity" && f.itemId === "q-flawed")).toBe(true);
      expect(report1.findings.filter((f) => f.itemId === "q-clean")).toEqual([]);
      expect(report1.exitCode).toBe(1);

      // Re-run after editing ONLY q1: q2 must hit cache, only q1 re-evaluates!
      const editedPack = makePack([{ ...q1, explanation: `${q1.explanation} (updated)` }, q2]);
      const report2 = await runPackEval(editedPack, { solve: true, cacheDir: dir }, { expertJudge: mockJudge });
      expect(llmCalls).toBe(12); // only +4 calls for edited q1!
      expect(report2.cacheStats).toEqual({ hits: 1, misses: 1 });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
