import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { Item, Matching, McqSingle, Pack } from "@kenning/core";
import rawSecPlus from "../../../packs/secplus-701/pack.json";
import {
  AIPolicyError,
  askTutor,
  assertAcpCommandAllowed,
  assertProviderAllowed,
  canRephraseItem,
  checkRephraseOriginality,
  checkRephraseParity,
  createProviderAdapter,
  DEFAULT_AI_CONFIG,
  detectApiKeyProvider,
  formatModelLabel,
  generateItemFromNotes,
  gradeExplainItBack,
  humanizeModelSlug,
  prepareCodexOutputSchema,
  PROVIDER_CATALOG,
  rephraseItemForRetry,
  resolveDetectedModel,
  testProviderConnection,
  TutorReply,
  type AIProvider,
  type DetectedModelEntry,
} from "../src/index.ts";

const SampleSchema = z.object({ answer: z.string(), score: z.number() });

describe("AI policy guardrails", () => {
  it("blocks every provider when global No-AI mode is enabled", () => {
    const cfg = { ...DEFAULT_AI_CONFIG, noAiMode: true };
    expect(() => assertProviderAllowed("openai-api", cfg)).toThrow(AIPolicyError);
    expect(() => assertProviderAllowed("ollama", cfg)).toThrow(AIPolicyError);
  });

  it("requires explicit opt-in for Claude, Codex, and Antigravity CLI bridges", () => {
    expect(() => assertProviderAllowed("claude-cli", DEFAULT_AI_CONFIG)).toThrow(/opt-in/i);
    expect(() => assertProviderAllowed("codex-cli", DEFAULT_AI_CONFIG)).toThrow(/opt-in/i);
    expect(() => assertProviderAllowed("antigravity-cli", DEFAULT_AI_CONFIG)).toThrow(/opt-in/i);

    const optedIn = {
      ...DEFAULT_AI_CONFIG,
      bridgeOptIn: { "claude-cli": true, "antigravity-cli": true },
    };
    expect(() => assertProviderAllowed("claude-cli", optedIn)).not.toThrow();
    expect(() => assertProviderAllowed("antigravity-cli", optedIn)).not.toThrow();
  });

  it("enforces remote kill switches on any provider", () => {
    const killed = {
      ...DEFAULT_AI_CONFIG,
      bridgeOptIn: { "claude-cli": true, "antigravity-cli": true },
      killSwitches: { "claude-cli": "Terms updated", "antigravity-cli": "Bridge paused" },
    };
    expect(() => assertProviderAllowed("claude-cli", killed)).toThrow(/Terms updated/);
    expect(() => assertProviderAllowed("antigravity-cli", killed)).toThrow(/Bridge paused/);
  });

  it("lists Claude, Codex, and Antigravity CLI bridges with versioned presets and documents privacy notices", () => {
    const cliBridges = PROVIDER_CATALOG.filter((p) => p.kind === "cli_bridge");
    expect(cliBridges.map((p) => p.id)).toEqual(["claude-cli", "codex-cli", "antigravity-cli"]);
    for (const bridge of cliBridges) {
      expect(bridge.presetModels.length).toBeGreaterThan(0);
      for (const preset of bridge.presetModels) {
        expect(preset.label).toMatch(/\d/);
      }
    }
    const antigravity = PROVIDER_CATALOG.find((p) => p.id === "antigravity-cli")!;
    expect(antigravity.vendor).toBe("Google");
    expect(antigravity.name).toMatch(/Google \/ Gemini/i);
    const google = PROVIDER_CATALOG.find((p) => p.id === "google-api")!;
    expect(google.notice).toMatch(/free-tier/i);
    const meta = PROVIDER_CATALOG.find((p) => p.id === "meta-api")!;
    expect(meta.notice).toMatch(/Standard mode/i);
  });

  it("formats versioned model labels and resolves CLI aliases to detected versioned models", () => {
    expect(humanizeModelSlug("claude-sonnet-5-5")).toBe("Claude Sonnet 5.5");
    expect(humanizeModelSlug("astra-6.2")).toBe("Astra 6.2");
    expect(humanizeModelSlug("astra-6-2")).toBe("Astra 6.2");
    expect(humanizeModelSlug("gemini-4-neon-high")).toBe("Gemini 4 Neon (High)");
    expect(humanizeModelSlug("gemma3:4b")).toBe("gemma3:4b");

    const claudeEntry = PROVIDER_CATALOG.find((p) => p.id === "claude-cli")!;
    const detected: DetectedModelEntry[] = [
      { id: "claude-opus-5-5", label: "Claude Opus 5.5", aliases: ["opus", "default"] },
      { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", aliases: ["sonnet"] },
    ];
    expect(resolveDetectedModel("sonnet", detected)?.id).toBe("claude-sonnet-5-5");
    expect(formatModelLabel("sonnet", claudeEntry, detected)).toBe("Claude Sonnet 5.5");
    expect(formatModelLabel("default", claudeEntry, detected)).toBe("Claude Opus 5.5");
    expect(formatModelLabel("astra-6.2", claudeEntry, detected)).toBe("Astra 6.2");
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

  it("invokes CLI bridge only when opted in, strips $schema metadata, forwards selected model, and returns structured output", async () => {
    const cfg = { ...DEFAULT_AI_CONFIG, bridgeOptIn: { "claude-cli": true } };
    let capturedSchema = "";
    let capturedModel: string | undefined;
    const adapter = createProviderAdapter("claude-cli", cfg, {
      secrets: { getKey: async () => null },
      cliBridge: {
        detect: async () => ({ available: true, detail: "claude 1.x" }),
        run: async (_bridgeId, _prompt, schema, model) => {
          capturedSchema = schema;
          capturedModel = model;
          return JSON.stringify({ structured_output: { answer: "from-cli", score: 0.9 } });
        },
      },
    });
    expect((await adapter.detect()).available).toBe(true);
    const out = await adapter.generate({ system: "sys", prompt: "hi", schema: SampleSchema });
    expect(out).toEqual({ answer: "from-cli", score: 0.9 });
    expect(JSON.parse(capturedSchema)).not.toHaveProperty("$schema");
    expect(capturedModel).toBe("claude-sonnet-5-5");

    // Explicit "default" omits --model so the CLI uses its own configured default.
    const defaultCfg = {
      ...cfg,
      models: { "claude-cli": "default" },
    };
    let capturedDefaultModel: string | undefined = "sentinel";
    const defaultAdapter = createProviderAdapter("claude-cli", defaultCfg, {
      secrets: { getKey: async () => null },
      cliBridge: {
        detect: async () => ({ available: true, detail: "claude 1.x" }),
        run: async (_bridgeId, _prompt, _schema, model) => {
          capturedDefaultModel = model;
          return JSON.stringify({ structured_output: { answer: "from-default", score: 1 } });
        },
      },
    });
    await defaultAdapter.generate({ system: "sys", prompt: "hi", schema: SampleSchema });
    expect(capturedDefaultModel).toBeUndefined();
  });

  it("supports Antigravity CLI bridge structured_output and response envelopes", async () => {
    const cfg = {
      ...DEFAULT_AI_CONFIG,
      bridgeOptIn: { "antigravity-cli": true },
      models: { "antigravity-cli": "gemini-4-neon-high" },
    };
    let capturedBridge = "";
    let capturedModel: string | undefined;
    let callCount = 0;
    const adapter = createProviderAdapter("antigravity-cli", cfg, {
      secrets: { getKey: async () => null },
      cliBridge: {
        detect: async () => ({
          available: true,
          detail: "agy 1.5.25",
          detectedModels: [{ id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" }],
        }),
        run: async (bridgeId, _prompt, _schema, model) => {
          capturedBridge = bridgeId;
          capturedModel = model;
          callCount++;
          if (callCount === 1) {
            return JSON.stringify({ structured_output: { answer: "from-agy-structured", score: 1 } });
          }
          return JSON.stringify({ response: JSON.stringify({ answer: "from-agy-response", score: 0.85 }) });
        },
      },
    });

    const detected = await adapter.detect();
    expect(detected.available).toBe(true);
    expect(detected.detectedModels?.[0]?.label).toBe("Gemini 4 Neon (High)");

    const first = await adapter.generate({ system: "sys", prompt: "hi", schema: SampleSchema });
    expect(capturedBridge).toBe("antigravity-cli");
    expect(capturedModel).toBe("gemini-4-neon-high");
    expect(first).toEqual({ answer: "from-agy-structured", score: 1 });

    const second = await adapter.generate({ system: "sys", prompt: "hi", schema: SampleSchema });
    expect(second).toEqual({ answer: "from-agy-response", score: 0.85 });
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

  it("retries malformed or non-JSON responses with feedback before succeeding", async () => {
    let calls = 0;
    let lastPrompt = "";
    const cfg = {
      ...DEFAULT_AI_CONFIG,
      acpCommand: "opencode acp",
      bridgeOptIn: { "acp-agent": true },
    };
    const adapter = createProviderAdapter("acp-agent", cfg, {
      secrets: { getKey: async () => null },
      acp: {
        detect: async () => ({ available: true, detail: "ok" }),
        prompt: async (_cmd, prompt) => {
          calls++;
          lastPrompt = prompt;
          if (calls === 1) return "Sorry, here is plain text with no JSON at all.";
          if (calls === 2) return "{not valid json}";
          return "{\"answer\": \"recovered\", \"score\": 0.95}";
        },
      },
    });

    const out = await adapter.generate({ system: "sys", prompt: "hi", schema: SampleSchema });
    expect(out).toEqual({ answer: "recovered", score: 0.95 });
    expect(calls).toBe(3);
    expect(lastPrompt).toContain("previous JSON failed validation");
  });

  it("sends Gemini API key in x-goog-api-key header instead of URL query string", async () => {
    const seenUrls: string[] = [];
    const seenHeaders: Record<string, string>[] = [];
    const mockFetch: typeof fetch = (async (url, init) => {
      seenUrls.push(String(url));
      const headers = new Headers(init?.headers);
      seenHeaders.push(Object.fromEntries(headers.entries()));
      if (String(url).includes("/models?")) {
        return new Response(JSON.stringify({ models: [{ name: "models/gemini-2.5-flash" }] }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ answer: "gemini-ok", score: 1 }) }] } }],
        }),
        { status: 200 },
      );
    }) as typeof fetch;

    const adapter = createProviderAdapter("google-api", DEFAULT_AI_CONFIG, {
      secrets: { getKey: async () => "secret-gem-key" },
      fetchImpl: mockFetch,
    });

    expect((await adapter.detect()).available).toBe(true);
    const out = await adapter.generate({ system: "sys", prompt: "hi", schema: SampleSchema });
    expect(out).toEqual({ answer: "gemini-ok", score: 1 });
    for (const u of seenUrls) {
      expect(u).not.toContain("secret-gem-key");
      expect(u).not.toContain("key=");
    }
    expect(seenHeaders.every((h) => h["x-goog-api-key"] === "secret-gem-key")).toBe(true);
  });

  it("retries transient HTTP 429 errors on OpenAI-compatible and Anthropic adapters", async () => {
    let openaiCalls = 0;
    const openaiFetch: typeof fetch = (async () => {
      openaiCalls++;
      if (openaiCalls === 1) {
        return new Response("rate limited", { status: 429, headers: { "retry-after": "0" } });
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify({ answer: "after-429", score: 0.8 }) } }] }),
        { status: 200 },
      );
    }) as typeof fetch;

    const openai = createProviderAdapter("openai-api", DEFAULT_AI_CONFIG, {
      secrets: { getKey: async () => "sk-test" },
      fetchImpl: openaiFetch,
    });
    expect(await openai.generate({ system: "sys", prompt: "hi", schema: SampleSchema })).toEqual({
      answer: "after-429",
      score: 0.8,
    });
    expect(openaiCalls).toBe(2);

    let anthropicBody = "";
    const anthropicFetch: typeof fetch = (async (_url, init) => {
      anthropicBody = String(init?.body ?? "");
      return new Response(
        JSON.stringify({ content: [{ type: "text", text: JSON.stringify({ answer: "claude-ok", score: 1 }) }] }),
        { status: 200 },
      );
    }) as typeof fetch;
    const anthropic = createProviderAdapter("anthropic-api", DEFAULT_AI_CONFIG, {
      secrets: { getKey: async () => "sk-ant" },
      fetchImpl: anthropicFetch,
    });
    expect(await anthropic.generate({ system: "sys", prompt: "hi", schema: SampleSchema })).toEqual({
      answer: "claude-ok",
      score: 1,
    });
    expect(JSON.parse(anthropicBody).max_tokens).toBeGreaterThanOrEqual(4096);
  });

  it("supports codex-cli bridge and openrouter/lmstudio adapters", async () => {
    const codexCfg = { ...DEFAULT_AI_CONFIG, bridgeOptIn: { "codex-cli": true } };
    const codex = createProviderAdapter("codex-cli", codexCfg, {
      secrets: { getKey: async () => null },
      cliBridge: {
        detect: async () => ({ available: true, detail: "codex 0.1" }),
        run: async () => JSON.stringify({ answer: "from-codex", score: 0.7 }),
      },
    });
    expect(await codex.generate({ system: "sys", prompt: "hi", schema: SampleSchema })).toEqual({
      answer: "from-codex",
      score: 0.7,
    });

    const lmFetch: typeof fetch = (async (url) => {
      if (String(url).endsWith("/v1/models")) {
        return new Response(JSON.stringify({ data: [{ id: "qwen2.5-7b" }] }), { status: 200 });
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify({ answer: "lm-ok", score: 1 }) } }] }),
        { status: 200 },
      );
    }) as typeof fetch;
    const lm = createProviderAdapter("lmstudio", DEFAULT_AI_CONFIG, {
      secrets: { getKey: async () => null },
      fetchImpl: lmFetch,
    });
    const status = await lm.detect();
    expect(status.available).toBe(true);
    expect(status.models).toEqual(["qwen2.5-7b"]);
    expect(await lm.generate({ system: "sys", prompt: "hi", schema: SampleSchema })).toEqual({
      answer: "lm-ok",
      score: 1,
    });
  });

  it("normalizes codex-cli schemas for OpenAI strict mode, strips nulls on optional fields, falls back on dynamic records, and wraps string rejections", async () => {
    const codexCfg = { ...DEFAULT_AI_CONFIG, bridgeOptIn: { "codex-cli": true } };

    // 1. McqSingle strict schema: every property is required, variantParams (dynamic record) is omitted,
    //    unsupported format "uri" is stripped, and optional fields become nullable.
    const rawMcqSchema = z.toJSONSchema(McqSingle) as Record<string, unknown>;
    const preparedMcq = prepareCodexOutputSchema(rawMcqSchema);
    expect(preparedMcq).not.toBeNull();
    const mcqProps = preparedMcq!.schema.properties as Record<string, unknown>;
    expect(mcqProps).not.toHaveProperty("variantParams");
    expect(preparedMcq!.schema.required).toEqual(Object.keys(mcqProps));
    expect(preparedMcq!.schema.additionalProperties).toBe(false);
    const provProps = (mcqProps.provenance as { properties: Record<string, unknown>; required: string[] });
    expect(provProps.required).toEqual(Object.keys(provProps.properties));
    const sourceRefAnyOf = (provProps.properties.sourceRef as { anyOf: Array<Record<string, unknown>> }).anyOf;
    const sourceRefObj = sourceRefAnyOf[0] as { properties: Record<string, Record<string, unknown>>; required: string[] };
    expect(sourceRefObj.required).toEqual(Object.keys(sourceRefObj.properties));
    const urlSchema = (sourceRefObj.properties.url as { anyOf: Array<Record<string, unknown>> }).anyOf[0]!;
    expect(urlSchema).not.toHaveProperty("format");

    // 2. End-to-end codex-cli call with TutorReply: OpenAI returns null for optional fields,
    //    which the adapter strips before Zod validation.
    let seenTutorSchema = "";
    const codexTutor = createProviderAdapter("codex-cli", codexCfg, {
      secrets: { getKey: async () => null },
      cliBridge: {
        detect: async () => ({ available: true, detail: "codex 0.170" }),
        run: async (_bridgeId, _prompt, schema) => {
          seenTutorSchema = schema;
          return JSON.stringify({
            reply: "Preventive blocks threats before they act.",
            keyTakeaway: "Preventive blocks; detective alerts.",
            examTrap: null,
            followUps: null,
          });
        },
      },
    });
    const tutorOut = await codexTutor.generate({ system: "sys", prompt: "hi", schema: TutorReply });
    expect(tutorOut).toEqual({
      reply: "Preventive blocks threats before they act.",
      keyTakeaway: "Preventive blocks; detective alerts.",
    });
    const parsedTutorSchema = JSON.parse(seenTutorSchema) as { properties: Record<string, unknown>; required: string[] };
    expect(parsedTutorSchema.required).toEqual(Object.keys(parsedTutorSchema.properties));

    // 3. Required dynamic record (Matching.pairs): prepareCodexOutputSchema returns null,
    //    so codex-cli omits --output-schema (empty string) and embeds the schema in the prompt.
    expect(prepareCodexOutputSchema(z.toJSONSchema(Matching) as Record<string, unknown>)).toBeNull();
    let seenMatchingSchema = "sentinel";
    let seenMatchingPrompt = "";
    const codexMatching = createProviderAdapter("codex-cli", codexCfg, {
      secrets: { getKey: async () => null },
      cliBridge: {
        detect: async () => ({ available: true, detail: "codex 0.170" }),
        run: async (_bridgeId, prompt, schema) => {
          seenMatchingPrompt = prompt;
          seenMatchingSchema = schema;
          return JSON.stringify({
            id: "match-1",
            type: "matching",
            objectives: ["1.1"],
            concepts: ["controls"],
            difficulty: 0.4,
            provenance: { origin: "kenning_curated", method: "ai_generated" },
            explanation: "Each control matches its category.",
            prompt: "Match each example to its control type.",
            left: [
              { id: "l1", text: "Bollards" },
              { id: "l2", text: "SIEM alert" },
            ],
            right: [
              { id: "r1", text: "Preventive" },
              { id: "r2", text: "Detective" },
            ],
            pairs: { l1: "r1", l2: "r2" },
          });
        },
      },
    });
    const matched = await codexMatching.generate({ system: "sys", prompt: "rewrite", schema: Matching });
    expect(matched.pairs).toEqual({ l1: "r1", l2: "r2" });
    expect(seenMatchingSchema).toBe("");
    expect(seenMatchingPrompt).toContain("Respond ONLY with a single JSON object matching this schema:");

    // 4. Plain string rejections from Tauri invoke are wrapped into Error instances.
    const codexFailing = createProviderAdapter("codex-cli", codexCfg, {
      secrets: { getKey: async () => null },
      cliBridge: {
        detect: async () => ({ available: true, detail: "codex 0.170" }),
        run: async () => {
          throw "Codex CLI error: quota exceeded";
        },
      },
    });
    await expect(
      codexFailing.generate({ system: "sys", prompt: "hi", schema: SampleSchema }),
    ).rejects.toThrow("Codex CLI error: quota exceeded");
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

  it("rephrases a missed item into a genuinely fresh, shuffled variant stamped with AI brand/model provenance", async () => {
    const pack = Pack.parse(rawSecPlus);
    const mcq = pack.items.find((i) => i.type === "mcq.single")!;
    if (mcq.type !== "mcq.single") throw new Error("missing mcq.single");
    const fw = pack.items.find((i) => i.type === "pbq.firewall")!;

    expect(canRephraseItem(mcq)).toBe(true);
    expect(canRephraseItem(fw)).toBe(false);

    const freshChoiceTexts = [
      "Enforce cryptographic verification at boot before loading kernel modules",
      "Deploy an out-of-band console jump host segmented on a management VLAN",
      "Require hardware-backed mutual certificate validation on every session",
      "Rotate ephemeral session keys automatically every fifteen minutes",
    ];

    const provider: AIProvider = {
      id: "openai-api",
      name: "OpenAI",
      kind: "api_key",
      capabilities: { structuredOutput: true, vision: true, maxContext: 128000, allowPbq: false },
      detect: async () => ({ available: true, detail: "ok" }),
      generate: async ({ schema }) =>
        schema.parse({
          ...mcq,
          stem: "During a regional branch outage drill, an architect evaluates how to protect credentials without relying on cached passwords. Which action addresses the underlying requirement?",
          choices: mcq.choices.map((c, idx) => ({
            ...c,
            text: freshChoiceTexts[idx] ?? `Distinct fresh technical action ${idx + 1}`,
          })),
        }),
    };

    const rewritten = await rephraseItemForRetry(provider, mcq, 1337, {
      brandLabel: "OpenAI",
      modelLabel: "GPT-5.4",
      modelId: "gpt-5.4",
      providerLabel: "OpenAI",
    });
    expect(rewritten.type).toBe("mcq.single");
    expect(rewritten.id).not.toBe(mcq.id);
    expect(rewritten.objectives).toEqual(mcq.objectives);
    expect(rewritten.concepts).toEqual(mcq.concepts);
    expect(rewritten.provenance.method).toBe("ai_generated");
    expect(rewritten.provenance.provider).toBe("openai-api");
    expect(rewritten.provenance.rephrased).toBe(true);
    expect(rewritten.provenance.brandLabel).toBe("OpenAI");
    expect(rewritten.provenance.modelLabel).toBe("GPT-5.4");
    expect(rewritten.provenance.modelId).toBe("gpt-5.4");
    if (rewritten.type === "mcq.single") {
      expect(rewritten.stem).toContain("regional branch outage drill");
      const origIdx = mcq.choices.findIndex((c) => c.id === mcq.answer);
      const nextIdx = rewritten.choices.findIndex((c) => c.id === rewritten.answer);
      expect(nextIdx).not.toBe(origIdx);
      expect(checkRephraseOriginality(mcq, rewritten)).toEqual([]);
    }
  });

  it("rejects copy-pasted question/answers and automatically retries with corrective feedback", async () => {
    const pack = Pack.parse(rawSecPlus);
    const mcq = pack.items.find((i) => i.type === "mcq.single")!;
    if (mcq.type !== "mcq.single") throw new Error("missing mcq.single");

    const promptsSeen: string[] = [];
    let calls = 0;

    const provider: AIProvider = {
      id: "anthropic-api",
      name: "Anthropic",
      kind: "api_key",
      capabilities: { structuredOutput: true, vision: true, maxContext: 128000, allowPbq: false },
      detect: async () => ({ available: true, detail: "ok" }),
      generate: async ({ prompt, schema }) => {
        promptsSeen.push(prompt);
        calls += 1;
        if (calls === 1) {
          // Lazy first draft: keeps the exact same stem and answer choices!
          return schema.parse({ ...mcq });
        }
        return schema.parse({
          ...mcq,
          stem: "An enterprise security team audits remote contractor laptops after a phishing campaign. Which preventive measure enforces the core principle being tested?",
          choices: mcq.choices.map((c, idx) => ({
            ...c,
            text: [
              "Inspect outbound packets with a stateful perimeter proxy",
              "Grant time-bounded minimal permissions tied to verified identity",
              "Mirror endpoint logs to an immutable SIEM archive nightly",
              "Disable legacy ciphers across internal load balancers",
            ][idx]!,
          })),
        });
      },
    };

    const rewritten = await rephraseItemForRetry(provider, mcq, 42, {
      brandLabel: "Anthropic",
      modelLabel: "Claude Sonnet 4.6",
      modelId: "claude-sonnet-4-6",
    });

    expect(calls).toBe(2);
    expect(promptsSeen[1]).toContain("previous rewrite was rejected");
    expect(rewritten.provenance.rephrased).toBe(true);
    expect(rewritten.provenance.brandLabel).toBe("Anthropic");
    expect(rewritten.provenance.modelLabel).toBe("Claude Sonnet 4.6");
  });

  it("throws rather than serving the same answer when the AI refuses to rewrite the correct choice", async () => {
    const pack = Pack.parse(rawSecPlus);
    const mcq = pack.items.find((i) => i.type === "mcq.single")!;
    if (mcq.type !== "mcq.single") throw new Error("missing mcq.single");

    const provider: AIProvider = {
      id: "google-api",
      name: "Google Gemini",
      kind: "api_key",
      capabilities: { structuredOutput: true, vision: true, maxContext: 128000, allowPbq: false },
      detect: async () => ({ available: true, detail: "ok" }),
      generate: async ({ schema }) =>
        schema.parse({
          ...mcq,
          stem: "A brand-new hospital clinic scenario asks which control applies in this environment.",
          // Keeps the exact same correct answer text verbatim while changing only distractors!
          choices: mcq.choices.map((c, idx) =>
            c.id === mcq.answer ? c : { ...c, text: `Completely unrelated distractor option ${idx + 1}` },
          ),
        }),
    };

    await expect(rephraseItemForRetry(provider, mcq, 99)).rejects.toThrow(/too similar/i);
  });

  it("strips explanation/why from the rephrase prompt, includes difficulty and length budgets, and allows concise taxonomy shifts", async () => {
    const pack = Pack.parse(rawSecPlus);
    const mcq = pack.items.find((i) => i.id === "mcq-bollards-category")!;
    if (mcq.type !== "mcq.single") throw new Error("missing mcq-bollards-category");

    let capturedPrompt = "";
    const provider: AIProvider = {
      id: "openai-api",
      name: "OpenAI",
      kind: "api_key",
      capabilities: { structuredOutput: true, vision: true, maxContext: 128000, allowPbq: false },
      detect: async () => ({ available: true, detail: "ok" }),
      generate: async ({ prompt, schema }) => {
        capturedPrompt = prompt;
        return schema.parse({
          ...mcq,
          stem: "An organization runs quarterly phishing drills and onboarding awareness briefings for all staff. Which control category does this BEST represent?",
          // Same concise 1-word canonical taxonomy set, but the correct answer shifted from Physical -> Operational.
          answer: "d",
          explanation: "Awareness training and drills are people-driven operational controls.",
        });
      },
    };

    const rewritten = await rephraseItemForRetry(provider, mcq, 77);
    expect(capturedPrompt).toContain("Difficulty tier: 0.25 (foundational / recall)");
    expect(capturedPrompt).toContain("Stem/prompt length target:");
    expect(capturedPrompt).toContain("original choices are concise terms");
    expect(capturedPrompt).not.toContain(mcq.explanation);
    expect(capturedPrompt).not.toContain(mcq.choices[0]!.why);
    expect(checkRephraseOriginality(mcq, rewritten)).toEqual([]);
    expect(checkRephraseParity(mcq, rewritten)).toEqual([]);
    if (rewritten.type === "mcq.single") {
      expect(rewritten.choices.find((c) => c.id === rewritten.answer)?.text).toBe("Operational");
    }
  });

  it("allows crisp 3-token reframings of 1-token answers while still rejecting trivial 2-token wrappers", () => {
    const base = Item.parse({
      id: "dhcp-1",
      type: "mcq.single",
      objectives: ["1.1"],
      concepts: ["dhcp"],
      difficulty: 0.3,
      provenance: { origin: "kenning_curated", method: "human" },
      stem: "Which protocol leases IPv4 addresses automatically to endpoints?",
      choices: [
        { id: "a", text: "DHCP", why: "Leases IP addresses dynamically." },
        { id: "b", text: "DNS", why: "Resolves hostnames." },
        { id: "c", text: "ARP", why: "Maps IPv4 to MAC." },
        { id: "d", text: "NTP", why: "Synchronizes clocks." },
      ],
      answer: "a",
      explanation: "DHCP handles dynamic IPv4 address assignment.",
    });

    const trivialWrapper = Item.parse({
      ...base,
      id: "dhcp-trivial",
      stem: "A new laptop receives an IPv4 lease automatically upon joining Wi-Fi. What provides this service?",
      choices: [
        { id: "a", text: "DHCP server", why: "Hands out leases." },
        { id: "b", text: "Name resolver", why: "Translates domains." },
        { id: "c", text: "Address mapper", why: "Finds MACs." },
        { id: "d", text: "Time daemon", why: "Syncs clocks." },
      ],
    });
    expect(checkRephraseOriginality(base, trivialWrapper).length).toBeGreaterThan(0);

    const crispReframing = Item.parse({
      ...base,
      id: "dhcp-reframed",
      stem: "Workstations on a growing subnet begin receiving 169.254.x.x addresses after noon. What is the likeliest cause?",
      choices: [
        { id: "a", text: "DHCP scope exhaustion", why: "No free addresses remain in the pool." },
        { id: "b", text: "Zone transfer failure", why: "Affects name lookups, not leasing." },
        { id: "c", text: "Broadcast storm loop", why: "Degrades switching rather than issuing APIPA." },
        { id: "d", text: "Clock skew drift", why: "Impacts Kerberos tickets, not IP leases." },
      ],
    });
    expect(checkRephraseOriginality(base, crispReframing)).toEqual([]);
    expect(checkRephraseParity(base, crispReframing)).toEqual([]);
  });

  it("rejects bloated stems, inflated choices, choice-count drift, and correct-answer length tells, then retries concisely", async () => {
    const pack = Pack.parse(rawSecPlus);
    const mcq = pack.items.find((i) => i.id === "mcq-bollards-category")!;
    if (mcq.type !== "mcq.single") throw new Error("missing mcq-bollards-category");

    // Direct parity check for correct-answer length tell and choice-count change.
    const lengthTell = Item.parse({
      ...mcq,
      id: "tell-1",
      stem: "A branch clinic installs badge-locked server racks to stop unauthorized hardware access. Which option fits?",
      choices: [
        {
          id: "a",
          text: "Enforce hardware-enforced physical rack locking with audit-logged proximity badges at every cabinet door",
          why: "Physically restricts rack access.",
        },
        { id: "b", text: "Enable packet filtering", why: "Technical control." },
        { id: "c", text: "Publish audit charter", why: "Managerial control." },
        { id: "d", text: "Run tabletop drills", why: "Operational control." },
      ],
    });
    const tellIssues = checkRephraseParity(mcq, lengthTell);
    expect(tellIssues.some((m) => /longer and more detailed than the distractors/i.test(m))).toBe(true);

    const wrongCount = Item.parse({
      ...mcq,
      id: "count-1",
      stem: "A branch clinic locks server racks behind badge readers. Which control applies?",
      choices: mcq.choices.slice(0, 3),
    });
    expect(checkRephraseParity(mcq, wrongCount).some((m) => /Choice count changed/i.test(m))).toBe(true);

    // End-to-end retry when Attempt 1 returns a bloated essay stem + verbose choices.
    const prompts: string[] = [];
    let calls = 0;
    const provider: AIProvider = {
      id: "anthropic-api",
      name: "Anthropic",
      kind: "api_key",
      capabilities: { structuredOutput: true, vision: true, maxContext: 128000, allowPbq: false },
      detect: async () => ({ available: true, detail: "ok" }),
      generate: async ({ prompt, schema }) => {
        prompts.push(prompt);
        calls += 1;
        if (calls === 1) {
          return schema.parse({
            ...mcq,
            stem:
              "During a comprehensive multi-site enterprise compliance transformation across three regional banking facilities, the chief information security officer, physical facilities director, and external auditors review perimeter defenses, HVAC cages, mantrap interlocks, visitor sign-in ledgers, CCTV retention schedules, and backup generator enclosures after an audit finding highlighted unauthorized tailgating into wiring closets during peak shift changes. Which control action best resolves this finding?",
            choices: [
              {
                id: "a",
                text: "Install biometric mantrap vestibules with anti-tailgating weight sensors at every restricted wiring closet entrance across all regional offices",
                why: "Directly prevents physical tailgating.",
              },
              {
                id: "b",
                text: "Deploy stateful next-generation perimeter firewalls with deep packet inspection and TLS decryption on all outbound branch internet circuits",
                why: "Network control rather than physical entry control.",
              },
              {
                id: "c",
                text: "Draft an annual board-approved enterprise risk management framework documenting vendor assessment criteria and third-party insurance minimums",
                why: "Governance paperwork rather than an entry barrier.",
              },
              {
                id: "d",
                text: "Schedule semiannual security awareness tabletop exercises covering phishing recognition and incident escalation call trees for branch tellers",
                why: "People-focused training rather than physical barriers.",
              },
            ],
          });
        }
        return schema.parse({
          ...mcq,
          stem: "A clinic installs badge-controlled mantrap doors outside its server room to prevent tailgating. Which safeguard is being implemented?",
          choices: [
            { id: "a", text: "Restricted facility entry barrier", why: "Physically blocks unauthorized entry." },
            { id: "b", text: "Automated packet inspection rule", why: "Technical network control." },
            { id: "c", text: "Annual vendor risk assessment", why: "Managerial governance activity." },
            { id: "d", text: "Staff phishing simulation drill", why: "Operational awareness exercise." },
          ],
          explanation: "Mantraps are physical barriers that prevent unauthorized facility access.",
        });
      },
    };

    const rewritten = await rephraseItemForRetry(provider, mcq, 101);
    expect(calls).toBe(2);
    expect(prompts[1]).toContain("Parity:");
    expect(checkRephraseParity(mcq, rewritten)).toEqual([]);
  });

  it("anchors chained rephrases to the base item while preventing repetition of prior rewrites", async () => {
    const pack = Pack.parse(rawSecPlus);
    const base = pack.items.find((i) => i.id === "mcq-bollards-category")!;
    if (base.type !== "mcq.single") throw new Error("missing mcq-bollards-category");

    const priorRewrite = Item.parse({
      ...base,
      id: "mcq-bollards-category-rephrase-1",
      stem: "A clinic places locked steel cages around its wiring closets to stop tampering. Which safeguard applies?",
      choices: [
        { id: "a", text: "Locked hardware enclosure", why: "Physical barrier around equipment." },
        { id: "b", text: "Stateful firewall policy", why: "Technical network filter." },
        { id: "c", text: "Quarterly risk register", why: "Managerial oversight artifact." },
        { id: "d", text: "Guard patrol checklist", why: "Operational procedure." },
      ],
    });

    const prompts: string[] = [];
    let calls = 0;
    const provider: AIProvider = {
      id: "openai-api",
      name: "OpenAI",
      kind: "api_key",
      capabilities: { structuredOutput: true, vision: true, maxContext: 128000, allowPbq: false },
      detect: async () => ({ available: true, detail: "ok" }),
      generate: async ({ prompt, schema }) => {
        prompts.push(prompt);
        calls += 1;
        if (calls === 1) {
          // Repeats the prior rewrite even though it differs from base!
          return schema.parse({ ...priorRewrite });
        }
        return schema.parse({
          ...base,
          stem: "A warehouse deploys badge-only turnstiles at the loading dock to stop unescorted entry. Which control is this?",
          choices: [
            { id: "a", text: "Access-controlled perimeter turnstile", why: "Physically restricts entry." },
            { id: "b", text: "Encrypted VPN gateway", why: "Technical network control." },
            { id: "c", text: "Board compliance charter", why: "Managerial control." },
            { id: "d", text: "Shift handover briefing", why: "Operational control." },
          ],
        });
      },
    };

    const rewritten = await rephraseItemForRetry(provider, base, 202, undefined, {
      previousItems: [priorRewrite],
      slotAnchor: priorRewrite,
    });
    expect(calls).toBe(2);
    expect(prompts[0]).toContain("concrete bollards");
    expect(prompts[0]).toContain("Earlier rewrites already shown");
    expect(prompts[0]).toContain("locked steel cages");
    expect(rewritten.id).toContain(base.id);
    expect(checkRephraseOriginality(base, rewritten)).toEqual([]);
    expect(checkRephraseOriginality(priorRewrite, rewritten)).toEqual([]);
    expect(checkRephraseParity(base, rewritten)).toEqual([]);
  });
});

describe("Provider key detection, disable toggle, and connection verification", () => {
  it("detects provider from official API key prefixes after trimming whitespace", () => {
    expect(detectApiKeyProvider("  sk-ant-api03-abcdef  ")).toBe("anthropic-api");
    expect(detectApiKeyProvider("sk-or-v1-123456")).toBe("openrouter-api");
    expect(detectApiKeyProvider("sk-proj-123456")).toBe("openai-api");
    expect(detectApiKeyProvider("sk-live123456")).toBe("openai-api");
    expect(detectApiKeyProvider("AIzaSyAbc12345")).toBe("google-api");
    expect(detectApiKeyProvider("LLM|12345|abcdef")).toBe("meta-api");
    expect(detectApiKeyProvider("")).toBeNull();
    expect(detectApiKeyProvider("unknown-token")).toBeNull();
  });

  it("blocks providers disabled via disabledProviders without requiring No-AI mode", () => {
    const cfg = {
      ...DEFAULT_AI_CONFIG,
      disabledProviders: { "openai-api": true },
    };
    expect(() => assertProviderAllowed("openai-api", cfg)).toThrow(AIPolicyError);
    expect(() => assertProviderAllowed("anthropic-api", cfg)).not.toThrow();
  });

  it("verifies API keys with zero-cost GET calls and keeps Gemini key in header only", async () => {
    let seenUrl = "";
    let seenHeaders: Record<string, string> = {};
    const okFetch: typeof fetch = (async (url, init) => {
      seenUrl = String(url);
      seenHeaders = (init?.headers as Record<string, string>) ?? {};
      return new Response(JSON.stringify({ models: [] }), { status: 200 });
    }) as typeof fetch;

    const geminiOk = await testProviderConnection("google-api", DEFAULT_AI_CONFIG, {
      secrets: { getKey: async () => null },
      overrideKey: "AIzaSyTestSecretKey",
      fetchImpl: okFetch,
    });
    expect(geminiOk.ok).toBe(true);
    expect(geminiOk.status).toBe("ok");
    expect(seenUrl).not.toContain("AIzaSyTestSecretKey");
    expect(seenHeaders["x-goog-api-key"]).toBe("AIzaSyTestSecretKey");

    const authFailFetch: typeof fetch = (async () =>
      new Response(JSON.stringify({ error: { message: "invalid" } }), { status: 401 })) as typeof fetch;

    const badAnthropic = await testProviderConnection("anthropic-api", DEFAULT_AI_CONFIG, {
      secrets: { getKey: async () => null },
      overrideKey: "sk-ant-invalid",
      fetchImpl: authFailFetch,
    });
    expect(badAnthropic.ok).toBe(false);
    expect(badAnthropic.status).toBe("auth_error");
  });

  it("judges originality of non-Latin rewrites on their content instead of treating them as identical", () => {
    const base = {
      type: "mcq.single" as const,
      objectives: ["1.1"],
      concepts: [],
      difficulty: 0.3,
      provenance: { origin: "personal_upload" as const, method: "human" as const },
      answer: "a",
      explanation: "説明",
    };
    const originalStem = "IPアドレスを自動的に割り当てるプロトコルはどれですか？";
    const original = Item.parse({
      ...base,
      id: "jp-1",
      stem: originalStem,
      choices: [
        { id: "a", text: "動的ホスト構成", why: "アドレスを貸し出す" },
        { id: "b", text: "名前解決サービス", why: "名前を解決する" },
      ],
    });
    const fresh = Item.parse({
      ...base,
      id: "jp-1-rephrase",
      stem: "会議室で接続したノートPCが手動設定なしで通信できた理由として最も適切なものは？",
      choices: [
        { id: "a", text: "ネットワーク上のサーバーが設定を貸与した", why: "自動で配布される" },
        { id: "b", text: "ホスト名の問い合わせに応答した", why: "名前解決のみ" },
      ],
    });
    expect(checkRephraseOriginality(original, fresh)).toEqual([]);
    expect(checkRephraseOriginality(original, Item.parse({ ...fresh, stem: originalStem }))).toContain(
      "Question stem/prompt is identical to the original item.",
    );
  });

  it("blocks testProviderConnection in No-AI mode and isolates keychain errors during detect()", async () => {
    const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
    const res = await testProviderConnection(
      "openai-api",
      { ...DEFAULT_AI_CONFIG, noAiMode: true },
      {
        secrets: { getKey: async () => "sk-test" },
        fetchImpl: fetchSpy as unknown as typeof fetch,
      },
    );
    expect(res.ok).toBe(false);
    expect(res.detail).toContain("No-AI mode");
    expect(fetchSpy).not.toHaveBeenCalled();

    const adapter = createProviderAdapter("anthropic-api", DEFAULT_AI_CONFIG, {
      secrets: {
        getKey: async () => {
          throw new Error("Keychain denied");
        },
      },
    });
    const status = await adapter.detect();
    expect(status.available).toBe(false);
    expect(status.detail).toContain("keychain");
  });
});
