import { z } from "zod";
import {
  AIPolicyError,
  assertAcpCommandAllowed,
  assertProviderAllowed,
  PROVIDER_CATALOG,
  type AIConfig,
  type AIProvider,
  type CliBridgeProviderId,
  type GenerateRequest,
  type ProviderId,
  type ProviderStatus,
} from "./policy.ts";

export interface CliBridgeRunner {
  detect(provider: CliBridgeProviderId): Promise<ProviderStatus>;
  run(provider: CliBridgeProviderId, prompt: string, jsonSchema: string, model?: string): Promise<string>;
}

export interface AcpClientRunner {
  detect(command: string): Promise<ProviderStatus>;
  prompt(command: string, prompt: string): Promise<string>;
}

export interface SecretResolver {
  getKey(providerId: ProviderId): Promise<string | null>;
}

class JsonExtractionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JsonExtractionError";
  }
}

function extractJsonObject(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1]!.trim() : text.trim();
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end < start) {
    throw new JsonExtractionError("Model output did not contain a JSON object");
  }
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch (err) {
    throw new JsonExtractionError(
      `Model output contained invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

const TRANSIENT_STATUSES = new Set([429, 502, 503, 504]);

async function fetchWithTimeout(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit | undefined,
  timeoutMs: number,
  retries = 0,
): Promise<Response> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchFn(url, { ...init, signal: init?.signal ?? controller.signal });
      clearTimeout(timer);
      if (attempt < retries && TRANSIENT_STATUSES.has(res.status)) {
        await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
        continue;
      }
      return res;
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
      if (err instanceof Error && err.name === "AbortError") {
        throw new Error(`AI request timed out after ${Math.round(timeoutMs / 1000)}s`);
      }
      if (attempt >= retries) throw err;
      await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
    }
  }
  throw lastErr;
}

async function generateWithRetry<T>(
  req: GenerateRequest<T>,
  callModel: (prompt: string, jsonSchema: Record<string, unknown>) => Promise<unknown>,
): Promise<T> {
  const maxRetries = req.maxRetries ?? 2;
  const jsonSchema = z.toJSONSchema(req.schema) as Record<string, unknown>;
  let feedback = "";

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const prompt = feedback
      ? `${req.prompt}\n\nYour previous JSON failed validation. Fix these errors and return valid JSON only:\n${feedback}`
      : req.prompt;
    let raw: unknown;
    try {
      raw = await callModel(prompt, jsonSchema);
    } catch (err) {
      if (err instanceof JsonExtractionError && attempt < maxRetries) {
        feedback = err.message;
        continue;
      }
      throw err;
    }
    const parsed = req.schema.safeParse(raw);
    if (parsed.success) return parsed.data;
    feedback = parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
  }

  throw new Error(`AI output failed schema validation after ${maxRetries + 1} attempts: ${feedback}`);
}

export function createProviderAdapter(
  providerId: ProviderId,
  config: AIConfig,
  deps: {
    secrets: SecretResolver;
    cliBridge?: CliBridgeRunner;
    acp?: AcpClientRunner;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  },
): AIProvider {
  const entry = PROVIDER_CATALOG.find((p) => p.id === providerId);
  if (!entry) throw new Error(`Unknown provider: ${providerId}`);
  const fetchFn = deps.fetchImpl ?? fetch;
  const requestTimeoutMs = deps.timeoutMs ?? 90_000;
  const detectTimeoutMs = Math.min(deps.timeoutMs ?? 5_000, 10_000);
  const model = config.models[providerId] || entry.defaultModel;
  const baseUrl = config.baseUrls[providerId] || entry.defaultBaseUrl;

  if (entry.kind === "local") {
    return {
      id: providerId,
      name: entry.name,
      kind: "local",
      capabilities: {
        structuredOutput: providerId === "ollama",
        vision: false,
        maxContext: 32_000,
        allowPbq: config.allowLocalPbq,
      },
      async detect() {
        try {
          if (providerId === "ollama") {
            const url = `${(baseUrl ?? "http://localhost:11434").replace(/\/$/, "")}/api/tags`;
            const res = await fetchWithTimeout(fetchFn, url, undefined, detectTimeoutMs);
            if (!res.ok) return { available: false, detail: `HTTP ${res.status}` };
            const data = (await res.json()) as { models?: Array<{ name: string }> };
            const models = (data.models ?? []).map((m) => m.name);
            return {
              available: true,
              detail: models.length > 0 ? `Running (${models.length} model${models.length === 1 ? "" : "s"})` : "Running (no models pulled)",
              models,
            };
          } else {
            const url = `${(baseUrl ?? "http://localhost:1234/v1").replace(/\/$/, "")}/models`;
            const res = await fetchWithTimeout(fetchFn, url, undefined, detectTimeoutMs);
            if (!res.ok) return { available: false, detail: `HTTP ${res.status}` };
            const data = (await res.json()) as { data?: Array<{ id: string }> };
            const models = (data.data ?? []).map((m) => m.id);
            return { available: true, detail: `Running (${models.length} model${models.length === 1 ? "" : "s"})`, models };
          }
        } catch {
          return { available: false, detail: "Not running on default localhost port" };
        }
      },
      async generate(req) {
        assertProviderAllowed(providerId, config);
        return generateWithRetry(req, async (prompt, jsonSchema) => {
          if (providerId === "ollama") {
            const url = `${(baseUrl ?? "http://localhost:11434").replace(/\/$/, "")}/api/chat`;
            const res = await fetchWithTimeout(
              fetchFn,
              url,
              {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  model,
                  stream: false,
                  format: "json",
                  messages: [
                    { role: "system", content: req.system },
                    {
                      role: "user",
                      content: `${prompt}\n\nRespond ONLY with JSON matching this schema:\n${JSON.stringify(jsonSchema)}`,
                    },
                  ],
                }),
              },
              requestTimeoutMs,
            );
            if (!res.ok) throw new Error(`Ollama error ${res.status}: ${await res.text()}`);
            const data = (await res.json()) as { message?: { content?: string } };
            return extractJsonObject(data.message?.content ?? "");
          } else {
            const url = `${(baseUrl ?? "http://localhost:1234/v1").replace(/\/$/, "")}/chat/completions`;
            const res = await fetchWithTimeout(
              fetchFn,
              url,
              {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  model,
                  messages: [
                    { role: "system", content: req.system },
                    {
                      role: "user",
                      content: `${prompt}\n\nRespond ONLY with a single JSON object matching:\n${JSON.stringify(jsonSchema)}`,
                    },
                  ],
                }),
              },
              requestTimeoutMs,
            );
            if (!res.ok) throw new Error(`LM Studio error ${res.status}: ${await res.text()}`);
            const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
            return extractJsonObject(data.choices?.[0]?.message?.content ?? "");
          }
        });
      },
    };
  }

  if (entry.kind === "cli_bridge") {
    const bridgeId = providerId as CliBridgeProviderId;
    return {
      id: providerId,
      name: entry.name,
      kind: "cli_bridge",
      capabilities: { structuredOutput: true, vision: false, maxContext: 128_000, allowPbq: true },
      async detect() {
        if (!deps.cliBridge) {
          return { available: false, detail: "Available in the Tauri desktop app (not plain browser)" };
        }
        return deps.cliBridge.detect(bridgeId);
      },
      async generate(req) {
        assertProviderAllowed(providerId, config);
        if (!deps.cliBridge) {
          throw new Error("CLI bridge requires the Tauri desktop runtime.");
        }
        return generateWithRetry(req, async (prompt, jsonSchema) => {
          const { $schema: _ignored, ...cleanSchema } = jsonSchema;
          const cliModel = model && model !== "default" ? model : undefined;
          const stdout = await deps.cliBridge!.run(
            bridgeId,
            `${req.system}\n\n${prompt}`,
            JSON.stringify(cleanSchema),
            cliModel,
          );
          try {
            const parsed = JSON.parse(stdout) as {
              structured_output?: unknown;
              result?: string;
              response?: string;
            };
            if (parsed.structured_output !== undefined) return parsed.structured_output;
            if (typeof parsed.result === "string") return extractJsonObject(parsed.result);
            if (typeof parsed.response === "string") return extractJsonObject(parsed.response);
            return parsed;
          } catch {
            return extractJsonObject(stdout);
          }
        });
      },
    };
  }

  if (entry.kind === "acp") {
    return {
      id: providerId,
      name: entry.name,
      kind: "acp",
      // ACP has no native outputSchema parameter; we put the schema in the prompt and retry with Zod errors (plan §10a).
      capabilities: { structuredOutput: false, vision: false, maxContext: 128_000, allowPbq: true },
      async detect() {
        if (!deps.acp) {
          return { available: false, detail: "Available in the Tauri desktop app (not plain browser)" };
        }
        const cmd = (config.acpCommand ?? "").trim();
        if (!cmd) {
          return { available: false, detail: "Enter an ACP command (e.g. opencode acp)" };
        }
        try {
          assertAcpCommandAllowed(cmd);
        } catch (err) {
          return {
            available: false,
            detail: err instanceof AIPolicyError ? err.message : "Disallowed ACP command",
          };
        }
        return deps.acp.detect(cmd);
      },
      async generate(req) {
        assertProviderAllowed(providerId, config);
        const cmd = (config.acpCommand ?? "").trim();
        assertAcpCommandAllowed(cmd);
        if (!deps.acp) {
          throw new Error("ACP client requires the Tauri desktop runtime.");
        }
        return generateWithRetry(req, async (prompt, jsonSchema) => {
          const fullPrompt = `${req.system}\n\n${prompt}\n\nRespond ONLY with a single JSON object matching this schema:\n${JSON.stringify(jsonSchema)}`;
          const text = await deps.acp!.prompt(cmd, fullPrompt);
          return extractJsonObject(text);
        });
      },
    };
  }

  // API key adapters (anthropic, openai, google, meta, openrouter)
  return {
    id: providerId,
    name: entry.name,
    kind: "api_key",
    capabilities: { structuredOutput: true, vision: true, maxContext: 128_000, allowPbq: true },
    async detect() {
      const key = await deps.secrets.getKey(providerId);
      return key
        ? { available: true, detail: `Key configured · model ${model}` }
        : { available: false, detail: "No API key saved" };
    },
    async generate(req) {
      assertProviderAllowed(providerId, config);
      const apiKey = await deps.secrets.getKey(providerId);
      if (!apiKey) throw new Error(`No API key saved for ${entry.name}`);

      return generateWithRetry(req, async (prompt, jsonSchema) => {
        if (providerId === "anthropic-api") {
          const res = await fetchWithTimeout(
            fetchFn,
            "https://api.anthropic.com/v1/messages",
            {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "x-api-key": apiKey,
                "anthropic-version": "2023-06-01",
              },
              body: JSON.stringify({
                model,
                max_tokens: 4096,
                system: req.system,
                messages: [
                  {
                    role: "user",
                    content: `${prompt}\n\nRespond ONLY with a single JSON object matching:\n${JSON.stringify(jsonSchema)}`,
                  },
                ],
              }),
            },
            requestTimeoutMs,
            2,
          );
          if (!res.ok) throw new Error(`Anthropic API error ${res.status}: ${await res.text()}`);
          const data = (await res.json()) as { content: Array<{ text?: string }> };
          return extractJsonObject(data.content.map((c) => c.text ?? "").join("\n"));
        }

        if (providerId === "google-api") {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
          const res = await fetchWithTimeout(
            fetchFn,
            url,
            {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "x-goog-api-key": apiKey,
              },
              body: JSON.stringify({
                systemInstruction: { parts: [{ text: req.system }] },
                contents: [
                  {
                    parts: [
                      {
                        text: `${prompt}\n\nRespond ONLY with a single JSON object matching:\n${JSON.stringify(jsonSchema)}`,
                      },
                    ],
                  },
                ],
                generationConfig: { responseMimeType: "application/json" },
              }),
            },
            requestTimeoutMs,
            2,
          );
          if (!res.ok) throw new Error(`Gemini API error ${res.status}: ${await res.text()}`);
          const data = (await res.json()) as {
            candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          };
          const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("\n") ?? "";
          return extractJsonObject(text);
        }

        // OpenAI-compatible APIs (OpenAI, Meta Muse, OpenRouter)
        const endpoint = `${(baseUrl ?? "https://api.openai.com/v1").replace(/\/$/, "")}/chat/completions`;
        const res = await fetchWithTimeout(
          fetchFn,
          endpoint,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify({
              model,
              response_format: { type: "json_object" },
              messages: [
                { role: "system", content: req.system },
                {
                  role: "user",
                  content: `${prompt}\n\nRespond ONLY with a single JSON object matching:\n${JSON.stringify(jsonSchema)}`,
                },
              ],
            }),
          },
          requestTimeoutMs,
          2,
        );
        if (!res.ok) throw new Error(`${entry.name} error ${res.status}: ${await res.text()}`);
        const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
        return extractJsonObject(data.choices?.[0]?.message?.content ?? "");
      });
    },
  };
}

export interface ProviderTestResult {
  ok: boolean;
  status: "ok" | "auth_error" | "network_error" | "unavailable";
  latencyMs: number;
  detail: string;
}

/**
 * Verify a provider connection without consuming generation tokens.
 * For API-key providers, pings the provider's lightweight metadata/models endpoint.
 */
export async function testProviderConnection(
  providerId: ProviderId,
  config: AIConfig,
  deps: {
    secrets: SecretResolver;
    cliBridge?: CliBridgeRunner;
    acp?: AcpClientRunner;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    overrideKey?: string;
  },
): Promise<ProviderTestResult> {
  const entry = PROVIDER_CATALOG.find((p) => p.id === providerId);
  if (!entry) {
    return { ok: false, status: "unavailable", latencyMs: 0, detail: `Unknown provider: ${providerId}` };
  }

  const startedAt = Date.now();
  const elapsed = () => Math.max(1, Date.now() - startedAt);

  if (entry.kind !== "api_key") {
    const adapter = createProviderAdapter(providerId, config, deps);
    const st = await adapter.detect();
    const latencyMs = elapsed();
    return st.available
      ? { ok: true, status: "ok", latencyMs, detail: `${st.detail} (${latencyMs} ms)` }
      : { ok: false, status: "unavailable", latencyMs, detail: st.detail };
  }

  const apiKey = (deps.overrideKey ?? (await deps.secrets.getKey(providerId)) ?? "").trim();
  if (!apiKey) {
    return { ok: false, status: "unavailable", latencyMs: elapsed(), detail: "No API key saved" };
  }

  const fetchFn = deps.fetchImpl ?? fetch;
  const timeoutMs = Math.min(deps.timeoutMs ?? 8_000, 15_000);
  const baseUrl = config.baseUrls[providerId] || entry.defaultBaseUrl;

  try {
    let url: string;
    let headers: Record<string, string>;

    if (providerId === "anthropic-api") {
      url = "https://api.anthropic.com/v1/models";
      headers = {
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      };
    } else if (providerId === "google-api") {
      url = "https://generativelanguage.googleapis.com/v1beta/models";
      headers = {
        "x-goog-api-key": apiKey,
      };
    } else if (providerId === "openrouter-api") {
      url = `${(baseUrl ?? "https://openrouter.ai/api/v1").replace(/\/$/, "")}/auth/key`;
      headers = {
        authorization: `Bearer ${apiKey}`,
      };
    } else {
      url = `${(baseUrl ?? "https://api.openai.com/v1").replace(/\/$/, "")}/models`;
      headers = {
        authorization: `Bearer ${apiKey}`,
      };
    }

    const res = await fetchWithTimeout(fetchFn, url, { method: "GET", headers }, timeoutMs, 0);
    const latencyMs = elapsed();

    if (res.ok) {
      return {
        ok: true,
        status: "ok",
        latencyMs,
        detail: `Connection verified (${latencyMs} ms)`,
      };
    }
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        status: "auth_error",
        latencyMs,
        detail: `Invalid API key (${res.status}). Check your key and try again.`,
      };
    }
    return {
      ok: false,
      status: "network_error",
      latencyMs,
      detail: `${entry.shortName} returned HTTP ${res.status}.`,
    };
  } catch {
    return {
      ok: false,
      status: "network_error",
      latencyMs: elapsed(),
      detail: `Could not reach ${entry.shortName} to verify right now.`,
    };
  }
}
