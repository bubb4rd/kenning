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

function toError(err: unknown, fallback: string): Error {
  if (err instanceof Error) return err;
  if (typeof err === "string" && err.trim()) return new Error(err.trim());
  return new Error(fallback);
}

/**
 * Formats explicitly accepted by OpenAI Responses API strict JSON Schema validation.
 * Unsupported formats like "uri" (from z.string().url()) trigger HTTP 400 invalid_json_schema.
 */
const OPENAI_STRICT_FORMATS = new Set([
  "date-time",
  "time",
  "date",
  "duration",
  "email",
  "hostname",
  "ipv4",
  "ipv6",
  "uuid",
]);

export type StrictNullMask =
  | {
      kind: "object";
      properties: Record<string, { stripNull: boolean; child?: StrictNullMask }>;
    }
  | {
      kind: "array";
      items: StrictNullMask;
    };

export interface PreparedCodexSchema {
  schema: Record<string, unknown>;
  nullMask?: StrictNullMask;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function schemaAllowsNull(node: Record<string, unknown>): boolean {
  if (node.type === "null") return true;
  if (Array.isArray(node.type) && node.type.includes("null")) return true;
  if (Array.isArray(node.anyOf) && node.anyOf.some((b) => isPlainRecord(b) && schemaAllowsNull(b))) {
    return true;
  }
  if (Array.isArray(node.oneOf) && node.oneOf.some((b) => isPlainRecord(b) && schemaAllowsNull(b))) {
    return true;
  }
  if (Array.isArray(node.enum) && node.enum.includes(null)) return true;
  return false;
}

function makeNullableStrictSchema(node: Record<string, unknown>): Record<string, unknown> {
  if (schemaAllowsNull(node)) return node;
  if (Array.isArray(node.anyOf)) {
    return { ...node, anyOf: [...node.anyOf, { type: "null" }] };
  }
  return { anyOf: [node, { type: "null" }] };
}

function transformStrictNode(
  raw: unknown,
): { schema: Record<string, unknown>; mask?: StrictNullMask } | null {
  if (!isPlainRecord(raw)) return null;
  const { $schema: _ignored, ...rest } = raw;
  const out: Record<string, unknown> = { ...rest };

  if (typeof out.format === "string" && !OPENAI_STRICT_FORMATS.has(out.format)) {
    delete out.format;
  }

  // Transform $defs / definitions if emitted by Zod for shared subschemas.
  for (const defsKey of ["$defs", "definitions"] as const) {
    if (isPlainRecord(out[defsKey])) {
      const nextDefs: Record<string, unknown> = {};
      for (const [defName, defNode] of Object.entries(out[defsKey])) {
        const transformed = transformStrictNode(defNode);
        if (!transformed) return null;
        nextDefs[defName] = transformed.schema;
      }
      out[defsKey] = nextDefs;
    }
  }

  // Handle anyOf / oneOf combinators.
  if (Array.isArray(out.anyOf)) {
    const nextBranches: unknown[] = [];
    for (const branch of out.anyOf) {
      const transformed = transformStrictNode(branch);
      if (!transformed) return null;
      nextBranches.push(transformed.schema);
    }
    out.anyOf = nextBranches;
    return { schema: out };
  }
  if (Array.isArray(out.oneOf)) {
    const nextBranches: unknown[] = [];
    for (const branch of out.oneOf) {
      const transformed = transformStrictNode(branch);
      if (!transformed) return null;
      nextBranches.push(transformed.schema);
    }
    delete out.oneOf;
    out.anyOf = nextBranches;
    return { schema: out };
  }

  // Handle objects: OpenAI strict mode forbids dynamic records (z.record / propertyNames / non-false additionalProperties)
  // and requires every key in `properties` to appear in `required`.
  const isObjectNode = out.type === "object" || isPlainRecord(out.properties);
  if (isObjectNode) {
    if (
      !isPlainRecord(out.properties) ||
      out.propertyNames !== undefined ||
      (out.additionalProperties !== undefined && out.additionalProperties !== false)
    ) {
      return null;
    }

    const origRequired = new Set<string>(
      Array.isArray(out.required) ? out.required.filter((k): k is string => typeof k === "string") : [],
    );
    const nextProperties: Record<string, unknown> = {};
    const nextRequired: string[] = [];
    const maskProps: Record<string, { stripNull: boolean; child?: StrictNullMask }> = {};
    let hasMask = false;

    for (const [key, propVal] of Object.entries(out.properties)) {
      const isRequired = origRequired.has(key);
      const transformed = transformStrictNode(propVal);
      if (!transformed) {
        // Optional dynamic-record fields (e.g. Base.variantParams) can be safely omitted
        // rather than disqualifying the whole schema from strict structured output.
        if (!isRequired) continue;
        return null;
      }

      if (isRequired) {
        nextProperties[key] = transformed.schema;
        if (transformed.mask) {
          maskProps[key] = { stripNull: false, child: transformed.mask };
          hasMask = true;
        }
      } else {
        const alreadyNullable = schemaAllowsNull(transformed.schema);
        nextProperties[key] = alreadyNullable
          ? transformed.schema
          : makeNullableStrictSchema(transformed.schema);
        if (!alreadyNullable || transformed.mask) {
          maskProps[key] = { stripNull: !alreadyNullable, child: transformed.mask };
          hasMask = true;
        }
      }
      nextRequired.push(key);
    }

    out.type = "object";
    out.properties = nextProperties;
    out.required = nextRequired;
    out.additionalProperties = false;
    return {
      schema: out,
      mask: hasMask ? { kind: "object", properties: maskProps } : undefined,
    };
  }

  // Handle arrays.
  if (out.type === "array" || out.items !== undefined) {
    if (out.items !== undefined) {
      const transformedItem = transformStrictNode(out.items);
      if (!transformedItem) return null;
      out.items = transformedItem.schema;
      return {
        schema: out,
        mask: transformedItem.mask ? { kind: "array", items: transformedItem.mask } : undefined,
      };
    }
    return { schema: out };
  }

  return { schema: out };
}

/**
 * Converts a Zod-generated JSON Schema into an OpenAI Responses API strict-mode
 * schema suitable for `codex exec --output-schema`, or returns `null` when the
 * schema contains a required dynamic record (`z.record`) that strict mode cannot represent.
 */
export function prepareCodexOutputSchema(
  rawSchema: Record<string, unknown>,
): PreparedCodexSchema | null {
  const transformed = transformStrictNode(rawSchema);
  if (!transformed) return null;
  return { schema: transformed.schema, nullMask: transformed.mask };
}

/**
 * Strips `null` values that OpenAI strict mode emitted for fields that were originally
 * optional (and non-nullable) in the Zod schema, so `schema.safeParse` succeeds cleanly.
 */
export function stripStrictSchemaNulls(value: unknown, mask?: StrictNullMask): unknown {
  if (!mask || value === null || value === undefined) return value;
  if (mask.kind === "array") {
    return Array.isArray(value) ? value.map((el) => stripStrictSchemaNulls(el, mask.items)) : value;
  }
  if (!isPlainRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value)) {
    const rule = mask.properties[key];
    if (val === null && rule?.stripNull) continue;
    out[key] = rule?.child ? stripStrictSchemaNulls(val, rule.child) : val;
  }
  return out;
}

function normalizeLocalBaseUrl(providerId: "ollama" | "lmstudio", raw?: string): string {
  const fallback = providerId === "ollama" ? "http://localhost:11434" : "http://localhost:1234/v1";
  let trimmed = (raw ?? "").trim();
  if (!trimmed) return fallback;
  if (!/^https?:\/\//i.test(trimmed)) {
    trimmed = `http://${trimmed}`;
  }
  trimmed = trimmed.replace(/\/+$/, "");
  if (providerId === "ollama") {
    return trimmed.replace(/\/(?:api\/(?:tags|chat|generate)|api|v1)$/i, "");
  }
  const stripped = trimmed.replace(/\/(?:models|chat\/completions)$/i, "");
  try {
    const parsed = new URL(stripped);
    if (!parsed.pathname || parsed.pathname === "/") {
      return `${stripped}/v1`;
    }
  } catch {
    // Let downstream validation report invalid URL clearly
  }
  return stripped;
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
    const localBase = normalizeLocalBaseUrl(providerId === "ollama" ? "ollama" : "lmstudio", baseUrl);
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
            const url = `${localBase}/api/tags`;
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
            const url = `${localBase}/models`;
            const res = await fetchWithTimeout(fetchFn, url, undefined, detectTimeoutMs);
            if (!res.ok) return { available: false, detail: `HTTP ${res.status}` };
            const data = (await res.json()) as { data?: Array<{ id: string }> };
            const models = (data.data ?? []).map((m) => m.id);
            return { available: true, detail: `Running (${models.length} model${models.length === 1 ? "" : "s"})`, models };
          }
        } catch (err) {
          const configured = (config.baseUrls[providerId] ?? "").trim();
          const detail =
            err instanceof Error && err.message && !/failed to fetch|networkerror|load failed/i.test(err.message)
              ? err.message
              : configured
                ? `Could not reach ${configured}`
                : "Not running on default localhost port";
          return { available: false, detail };
        }
      },
      async generate(req) {
        assertProviderAllowed(providerId, config);
        return generateWithRetry(req, async (prompt, jsonSchema) => {
          if (providerId === "ollama") {
            const url = `${localBase}/api/chat`;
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
            const url = `${localBase}/chat/completions`;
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

          let cliPrompt = `${req.system}\n\n${prompt}`;
          let schemaPayload = JSON.stringify(cleanSchema);
          let strictNullMask: StrictNullMask | undefined;

          if (bridgeId === "codex-cli") {
            const prepared = prepareCodexOutputSchema(cleanSchema);
            if (prepared) {
              schemaPayload = JSON.stringify(prepared.schema);
              strictNullMask = prepared.nullMask;
            } else {
              // Required dynamic records (e.g. Matching.pairs) cannot be expressed in OpenAI strict mode;
              // omit --output-schema and guide Codex via the prompt + Zod retry loop.
              schemaPayload = "";
              cliPrompt = `${cliPrompt}\n\nRespond ONLY with a single JSON object matching this schema:\n${JSON.stringify(cleanSchema)}`;
            }
          }

          let stdout: string;
          try {
            stdout = await deps.cliBridge!.run(bridgeId, cliPrompt, schemaPayload, cliModel);
          } catch (err) {
            throw toError(err, `${entry.name} failed.`);
          }

          let rawOutput: unknown;
          try {
            const parsed = JSON.parse(stdout) as {
              structured_output?: unknown;
              result?: string;
              response?: string;
            };
            if (parsed.structured_output !== undefined) rawOutput = parsed.structured_output;
            else if (typeof parsed.result === "string") rawOutput = extractJsonObject(parsed.result);
            else if (typeof parsed.response === "string") rawOutput = extractJsonObject(parsed.response);
            else rawOutput = parsed;
          } catch {
            rawOutput = extractJsonObject(stdout);
          }

          return strictNullMask ? stripStrictSchemaNulls(rawOutput, strictNullMask) : rawOutput;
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
          let text: string;
          try {
            text = await deps.acp!.prompt(cmd, fullPrompt);
          } catch (err) {
            throw toError(err, `${entry.name} failed.`);
          }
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
      try {
        const key = await deps.secrets.getKey(providerId);
        return key
          ? { available: true, detail: `Key configured · model ${model}` }
          : { available: false, detail: "No API key saved" };
      } catch {
        return { available: false, detail: "Could not access OS keychain" };
      }
    },
    async generate(req) {
      assertProviderAllowed(providerId, config);
      let apiKey: string | null;
      try {
        apiKey = await deps.secrets.getKey(providerId);
      } catch (err) {
        throw toError(err, `Could not read saved API key for ${entry.name}`);
      }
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
  if (config.noAiMode) {
    return {
      ok: false,
      status: "unavailable",
      latencyMs: 0,
      detail: "No-AI mode is active. Turn it off to test connections.",
    };
  }
  if (config.killSwitches[providerId]) {
    return {
      ok: false,
      status: "unavailable",
      latencyMs: 0,
      detail: `${entry.name} is temporarily disabled by policy.`,
    };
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
