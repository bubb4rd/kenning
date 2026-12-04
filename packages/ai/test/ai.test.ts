import { describe, expect, it } from "vitest";
import { z } from "zod";
import { Pack } from "@kenning/core";
import rawSecPlus from "../../../packs/secplus-701/pack.json";
import {
  AIPolicyError,
  askTutor,
  assertAcpCommandAllowed,
  assertProviderAllowed,
  canRephraseItem,
  createProviderAdapter,
  DEFAULT_AI_CONFIG,
  generateItemFromNotes,
  gradeExplainItBack,
  PROVIDER_CATALOG,
  rephraseItemForRetry,
  type AIProvider,
} from "../src/index.ts";

const SampleSchema = z.object({ answer: z.string(), score: z.number() });

describe("AI policy guardrails", () => {
  it("blocks every provider when global No-AI mode is enabled", () => {
    const cfg = { ...DEFAULT_AI_CONFIG, noAiMode: true };
    expect(() => assertProviderAllowed("openai-api", cfg)).toThrow(AIPolicyError);
    expect(() => assertProviderAllowed("ollama", cfg)).toThrow(AIPolicyError);
  });

  it("requires explicit opt-in for Claude and Codex CLI bridges", () => {
    expect(() => assertProviderAllowed("claude-cli", DEFAULT_AI_CONFIG)).toThrow(/opt-in/i);
    expect(() => assertProviderAllowed("codex-cli", DEFAULT_AI_CONFIG)).toThrow(/opt-in/i);

    const optedIn = { ...DEFAULT_AI_CONFIG, bridgeOptIn: { "claude-cli": true } };
    expect(() => assertProviderAllowed("claude-cli", optedIn)).not.toThrow();
  });

  it("enforces remote kill switches on any provider", () => {
    const killed = {
      ...DEFAULT_AI_CONFIG,
      bridgeOptIn: { "claude-cli": true },
      killSwitches: { "claude-cli": "Terms updated" },
    };
    expect(() => assertProviderAllowed("claude-cli", killed)).toThrow(/Terms updated/);
  });

  it("never offers Google or Meta subscription bridges and documents privacy notices", () => {
    const bridges = PROVIDER_CATALOG.filter((p) => p.kind === "cli_bridge").map((p) => p.id);
    expect(bridges).toEqual(["claude-cli", "codex-cli"]);
    const google = PROVIDER_CATALOG.find((p) => p.id === "google-api")!;
    expect(google.notice).toMatch(/free-tier/i);
    const meta = PROVIDER_CATALOG.find((p) => p.id === "meta-api")!;
    expect(meta.notice).toMatch(/Standard mode/i);
  });

  it("enforces opt-in, No-AI mode, and Gemini CLI exclusion for the ACP client", () => {
    expect(() => assertProviderAllowed("acp-agent", DEFAULT_AI_CONFIG)).toThrow(/opt-in/i);
    expect(() =>
      assertProviderAllowed("acp-agent", {
        ...DEFAULT_AI_CONFIG,
        noAiMode: true,
        bridgeOptIn: { "acp-agent": true },
      }),
    ).toThrow(AIPolicyError);

    expect(() => assertAcpCommandAllowed("gemini --acp")).toThrow(/Gemini CLI over ACP is excluded/i);
    expect(() => assertAcpCommandAllowed("/usr/local/bin/gemini-cli acp")).toThrow(/Gemini CLI over ACP/i);
    expect(() => assertAcpCommandAllowed("npx @google/gemini-cli --experimental-acp")).toThrow(/Gemini CLI over ACP/i);
    expect(() => assertAcpCommandAllowed("opencode acp; rm -rf /")).toThrow(/metacharacters/i);
    expect(assertAcpCommandAllowed("opencode acp")).toEqual({ bin: "opencode", args: ["acp"] });
  });
});

describe("AI provider adapters", () => {
  it("detects Ollama models and retries Zod schema validation errors", async () => {
    let chatCalls = 0;
    const mockFetch: typeof fetch = (async (url) => {
      if (String(url).endsWith("/api/tags")) {
        return new Response(JSON.stringify({ models: [{ name: "llama3.2:latest" }] }), { status: 200 });
      }
      chatCalls++;
      const payload =
        chatCalls === 1
          ? { message: { content: JSON.stringify({ answer: "only string, missing score" }) } }
          : { message: { content: JSON.stringify({ answer: "ok", score: 1 }) } };
      return new Response(JSON.stringify(payload), { status: 200 });
    }) as typeof fetch;

    const adapter = createProviderAdapter("ollama", DEFAULT_AI_CONFIG, {
      secrets: { getKey: async () => null },
      fetchImpl: mockFetch,
    });
    const status = await adapter.detect();
    expect(status.available).toBe(true);
    expect(status.models).toEqual(["llama3.2:latest"]);
    expect(adapter.capabilities.allowPbq).toBe(false);

    const out = await adapter.generate({
      system: "sys",
      prompt: "test",
      schema: SampleSchema,
    });
    expect(out).toEqual({ answer: "ok", score: 1 });
    expect(chatCalls).toBe(2);
  });

  it("invokes CLI bridge only when opted in, strips $schema metadata, and returns structured output", async () => {
    const cfg = { ...DEFAULT_AI_CONFIG, bridgeOptIn: { "claude-cli": true } };
    let capturedSchema = "";
    const adapter = createProviderAdapter("claude-cli", cfg, {
      secrets: { getKey: async () => null },
      cliBridge: {
        detect: async () => ({ available: true, detail: "claude 1.x" }),
        run: async (_bridgeId, _prompt, schema) => {
          capturedSchema = schema;
          return JSON.stringify({ structured_output: { answer: "from-cli", score: 0.9 } });
        },
      },
    });
    expect((await adapter.detect()).available).toBe(true);
    const out = await adapter.generate({ system: "sys", prompt: "hi", schema: SampleSchema });
    expect(out).toEqual({ answer: "from-cli", score: 0.9 });
    expect(JSON.parse(capturedSchema)).not.toHaveProperty("$schema");
  });

  it("extracts fenced JSON and retries Zod failures over the locked-down ACP client", async () => {
    let calls = 0;
    const cfg = {
      ...DEFAULT_AI_CONFIG,
      acpCommand: "opencode acp",
      bridgeOptIn: { "acp-agent": true },
    };
    const adapter = createProviderAdapter("acp-agent", cfg, {
      secrets: { getKey: async () => null },
      acp: {
        detect: async (cmd) => ({ available: true, detail: `detected ${cmd}` }),
        prompt: async () => {
          calls++;
          if (calls === 1) {
            return "```json\n{\"answer\": \"missing score\"}\n```";
          }
          return "Here is the JSON:\n```json\n{\"answer\": \"from-acp\", \"score\": 1}\n```";
        },
      },
    });
    expect(adapter.capabilities.structuredOutput).toBe(false);
    expect((await adapter.detect()).available).toBe(true);
    const out = await adapter.generate({ system: "sys", prompt: "hi", schema: SampleSchema });
    expect(out).toEqual({ answer: "from-acp", score: 1 });
    expect(calls).toBe(2);
  });
});

describe("runtime AI item generation and Explain-it-Back", () => {
  const secPack = Pack.parse(rawSecPlus);

  it("enforces local allowPbq capability and stamps Personal Upload provenance on generated items", async () => {
    const localNoPbq: AIProvider = {
      id: "ollama",
      name: "Ollama",
      kind: "local",
      capabilities: { structuredOutput: true, vision: false, maxContext: 32000, allowPbq: false },
      detect: async () => ({ available: true, detail: "ok" }),
      generate: async ({ schema }) =>
        schema.parse({
          id: "ignored-by-stamper",
          type: "mcq.single",
          objectives: ["1.1"],
          concepts: ["controls"],
          difficulty: 0.4,
          provenance: { origin: "comptia_objectives", method: "human" }, // overridden by stamper
          stem: "Which control type stops an incident before it happens?",
          choices: [
            { id: "a", text: "Preventive", why: "Correct. Preventive controls block threats proactively." },
            { id: "b", text: "Detective", why: "Detective controls alert after or during an event." },
          ],
          answer: "a",
          explanation: "Preventive controls aim to stop unauthorized actions before they succeed.",
        }),
    };

    await expect(
      generateItemFromNotes({
        provider: localNoPbq,
        pack: secPack,
        examCode: "SY0-701",
        objectiveId: "1.1",
        type: "pbq.config",
        sourceTitle: "Lecture 1.md",
        notes: "Preventive controls stop incidents.",
      }),
    ).rejects.toThrow(AIPolicyError);

    // Works for standard MCQ and stamps personal_upload + ai_generated
    let call = 0;
    const verifyingProvider: AIProvider = {
      ...localNoPbq,
      generate: async ({ schema }) => {
        call++;
        if (call === 1) {
          return schema.parse({
            id: "tmp",
            type: "mcq.single",
            objectives: ["1.1"],
            concepts: ["controls"],
            difficulty: 0.4,
            provenance: { origin: "kenning_curated", method: "human" },
            stem: "Which control type stops an incident before it happens?",
            choices: [
              { id: "a", text: "Preventive", why: "Correct." },
              { id: "b", text: "Detective", why: "Detects rather than stops." },
            ],
            answer: "a",
            explanation: "Preventive controls block threats proactively.",
          });
        }
        return schema.parse({ choice: "a" });
      },
    };

    const res = await generateItemFromNotes({
      provider: verifyingProvider,
      pack: secPack,
      examCode: "SY0-701",
      objectiveId: "1.1",
      type: "mcq.single",
      sourceTitle: "Lecture 1.md",
      notes: "Preventive controls stop incidents.",
      verify: true,
    });
    expect(res.verified).toBe(true);
    expect(res.item.provenance).toMatchObject({
      origin: "personal_upload",
      method: "ai_generated",
      sourceRef: { title: "Lecture 1.md" },
      provider: "ollama",
    });
  });

  it("grounds AI generation in top-ranked uploaded chunks and stamps page + chunkIds provenance", async () => {
    let capturedPrompt = "";
    const provider: AIProvider = {
      id: "openai-api",
      name: "OpenAI",
      kind: "api_key",
      capabilities: { structuredOutput: true, vision: true, maxContext: 128000, allowPbq: true },
      detect: async () => ({ available: true, detail: "ok" }),
      generate: async ({ prompt, schema }) => {
        capturedPrompt = prompt;
        return schema.parse({
          id: "tmp",
          type: "mcq.single",
          objectives: ["1.1"],
          concepts: ["controls"],
          difficulty: 0.45,
          provenance: { origin: "personal_upload", method: "ai_generated" },
          stem: "Which control category is exemplified by a mantrap preventing tailgating?",
          choices: [
            { id: "a", text: "Physical preventive control", why: "Correct. A mantrap physically blocks unauthorized entry." },
            { id: "b", text: "Technical detective control", why: "Mantraps block entry physically rather than logging software events." },
          ],
          answer: "a",
          explanation: "Mantraps are physical preventive controls.",
        });
      },
    };

    const res = await generateItemFromNotes({
      provider,
      pack: secPack,
      examCode: "SY0-701",
      objectiveId: "1.1",
      type: "mcq.single",
      sourceTitle: "Security-Handbook.pdf",
      notes: "fallback notes",
      chunks: [
        {
          id: "handbook-p1-c1",
          sourceTitle: "Security-Handbook.pdf",
          page: 1,
          heading: "Cable Standards",
          text: "Cat6a cabling supports 10 Gbps Ethernet up to 100 meters.",
        },
        {
          id: "handbook-p7-c1",
          sourceTitle: "Security-Handbook.pdf",
          page: 7,
          heading: "Security Controls",
          text: "Compare and contrast various types of security controls: technical, managerial, operational, and physical preventive controls like mantraps.",
        },
      ],
      verify: false,
    });

    expect(capturedPrompt).toContain("[Page 7 · Security Controls]");
    expect(capturedPrompt).toContain("mantraps");
    expect(res.item.provenance.sourceRef).toEqual({
      title: "Security-Handbook.pdf",
      page: 7,
      chunkIds: ["handbook-p7-c1"],
    });
  });

  it("grades Explain-it-Back explanations with structured feedback", async () => {
    const provider: AIProvider = {
      id: "openai-api",
      name: "OpenAI",
      kind: "api_key",
      capabilities: { structuredOutput: true, vision: true, maxContext: 128000, allowPbq: true },
      detect: async () => ({ available: true, detail: "ok" }),
      generate: async ({ schema }) =>
        schema.parse({
          score: 0.85,
          summary: "Clear explanation of implicit deny and rule ordering.",
          covered: ["Top-down first match wins", "Implicit deny blocks unmatched traffic"],
          gaps: ["Did not mention scoping source CIDRs for least privilege"],
          followUpQuestion: "What happens if an allow-any rule is placed above a specific deny rule?",
        }),
    };

    const fb = await gradeExplainItBack(provider, {
      topicTitle: "4.5 Firewall rules",
      referenceFacts: ["Rules evaluate top-down", "First match wins", "Implicit deny blocks unmatched packets"],
      userExplanation: "Firewalls read rules top to bottom and drop anything not matched.",
    });
    expect(fb.score).toBe(0.85);
    expect(fb.gaps).toHaveLength(1);

    const tutorProvider: AIProvider = {
      ...provider,
      generate: async ({ schema }) =>
        schema.parse({
          reply: "Implicit deny drops any packet that falls through every rule without matching.",
          keyTakeaway: "Write explicit allow rules for required traffic and let implicit deny block the rest.",
        }),
    };
    const reply = await askTutor(tutorProvider, {
      contextTitle: "4.5 Firewall rules",
      contextSummary: "Default policy: deny.",
      question: "Why don't I need a deny-all rule at the bottom?",
    });
    expect(reply.keyTakeaway).toContain("implicit deny");
  });

  it("rephrases a missed item into a valid, shuffled variant stamped with AI provenance", async () => {
    const pack = Pack.parse(rawSecPlus);
    const mcq = pack.items.find((i) => i.type === "mcq.single")!;
    if (mcq.type !== "mcq.single") throw new Error("missing mcq.single");
    const fw = pack.items.find((i) => i.type === "pbq.firewall")!;

    expect(canRephraseItem(mcq)).toBe(true);
    expect(canRephraseItem(fw)).toBe(false);

    const provider: AIProvider = {
      id: "openai-api",
      name: "OpenAI",
      kind: "api_key",
      capabilities: { structuredOutput: true, vision: true, maxContext: 128000, allowPbq: false },
      detect: async () => ({ available: true, detail: "ok" }),
      generate: async ({ schema }) =>
        schema.parse({
          ...mcq,
          stem: "A freshly worded scenario testing the exact same concept.",
          choices: mcq.choices.map((c, idx) => ({
            ...c,
            text: `Rephrased option ${idx + 1}: ${c.text}`,
          })),
        }),
    };

    const rewritten = await rephraseItemForRetry(provider, mcq, 1337);
    expect(rewritten.type).toBe("mcq.single");
    expect(rewritten.id).not.toBe(mcq.id);
    expect(rewritten.objectives).toEqual(mcq.objectives);
    expect(rewritten.concepts).toEqual(mcq.concepts);
    expect(rewritten.provenance.method).toBe("ai_generated");
    expect(rewritten.provenance.provider).toBe("openai-api");
    if (rewritten.type === "mcq.single") {
      expect(rewritten.stem).toContain("freshly worded");
      const origIdx = mcq.choices.findIndex((c) => c.id === mcq.answer);
      const nextIdx = rewritten.choices.findIndex((c) => c.id === rewritten.answer);
      expect(nextIdx).not.toBe(origIdx);
    }
  });
});
