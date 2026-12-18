import { spawn } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import {
  checkItem,
  ConfigPbq,
  FirewallPbq,
  Flashcard,
  grade,
  HotspotPbq,
  Item,
  LogPbq,
  Matching,
  McqMulti,
  McqSingle,
  normalizeObjectiveId,
  Ordering,
  ShortAnswer,
  TerminalPbq,
  TopologyPbq,
  TrueFalse,
  type ItemType,
  type Pack,
} from "@kenning/core";

function spawnNoStdin(cmd: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, env: env ?? process.env, stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (d: Buffer) => out.push(d));
    child.stderr.on("data", (d: Buffer) => err.push(d));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(Buffer.concat(out).toString("utf8"));
      else {
        const errText = Buffer.concat(err).toString("utf8").trim();
        const outText = Buffer.concat(out).toString("utf8").trim().slice(0, 400);
        reject(new Error(`${cmd} exited ${code}: ${errText || outText}`));
      }
    });
  });
}

function stripJsonSchemaMeta(schema: Record<string, unknown>): Record<string, unknown> {
  const { $schema: _ignored, ...rest } = schema;
  return rest;
}

/**
 * Normalize a JSON Schema for OpenAI/Codex strict structured output (`--output-schema`).
 * Returns null if the schema contains dynamic records (`z.record`, `propertyNames`, or
 * non-false `additionalProperties`), signaling callers to embed the schema in the prompt instead.
 */
function prepareCodexStrictSchema(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const { $schema: _ignored, ...rest } = raw as Record<string, unknown>;
  const out: Record<string, unknown> = { ...rest };

  if (Array.isArray(out.anyOf)) {
    const next: unknown[] = [];
    for (const branch of out.anyOf) {
      const t = prepareCodexStrictSchema(branch);
      if (!t) return null;
      next.push(t);
    }
    out.anyOf = next;
    return out;
  }

  const isObj = out.type === "object" || (typeof out.properties === "object" && out.properties !== null);
  if (isObj) {
    if (
      typeof out.properties !== "object" ||
      out.properties === null ||
      Array.isArray(out.properties) ||
      out.propertyNames !== undefined ||
      (out.additionalProperties !== undefined && out.additionalProperties !== false)
    ) {
      return null;
    }
    const nextProps: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(out.properties as Record<string, unknown>)) {
      const t = prepareCodexStrictSchema(v);
      if (!t) return null;
      nextProps[k] = t;
    }
    out.type = "object";
    out.properties = nextProps;
    out.required = Object.keys(nextProps);
    out.additionalProperties = false;
    return out;
  }

  if (out.type === "array" && out.items !== undefined) {
    const t = prepareCodexStrictSchema(out.items);
    if (!t) return null;
    out.items = t;
  }

  return out;
}

export interface StructuredRequest {
  system: string;
  prompt: string;
  jsonSchema: Record<string, unknown>;
}

/** Minimal provider interface matching plan §10a. */
export interface TextModelProvider {
  id: string;
  generateJson(req: StructuredRequest): Promise<unknown>;
}

const SCHEMA_BY_TYPE: Record<ItemType, z.ZodType> = {
  "mcq.single": McqSingle,
  "mcq.multi": McqMulti,
  tf: TrueFalse,
  flashcard: Flashcard,
  short_answer: ShortAnswer,
  matching: Matching,
  ordering: Ordering,
  "pbq.firewall": FirewallPbq,
  "pbq.config": ConfigPbq,
  "pbq.log": LogPbq,
  "pbq.topology": TopologyPbq,
  "pbq.terminal": TerminalPbq,
  "pbq.hotspot": HotspotPbq,
};

function extractJsonBlock(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1]!.trim() : text.trim();
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1) {
    throw new Error("Model output did not contain a JSON object");
  }
  return JSON.parse(candidate.slice(start, end + 1));
}

/** Build a provider adapter for CLI usage (anthropic, openai, ollama, claude-cli). */
export function createProvider(name: string, model?: string): TextModelProvider {
  switch (name) {
    case "anthropic": {
      const apiKey = process.env.ANTHROPIC_API_KEY;
      if (!apiKey) throw new Error("ANTHROPIC_API_KEY environment variable is required for provider=anthropic");
      const targetModel = model ?? "claude-sonnet-4-5";
      return {
        id: `anthropic:${targetModel}`,
        async generateJson(req) {
          const res = await fetch("https://api.anthropic.com/v1/messages", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-api-key": apiKey,
              "anthropic-version": "2023-06-01",
            },
            body: JSON.stringify({
              model: targetModel,
              max_tokens: 2048,
              system: req.system,
              messages: [
                {
                  role: "user",
                  content: `${req.prompt}\n\nRespond with a single JSON object matching this JSON Schema:\n\`\`\`json\n${JSON.stringify(req.jsonSchema)}\n\`\`\``,
                },
              ],
            }),
          });
          if (!res.ok) throw new Error(`Anthropic API error ${res.status}: ${await res.text()}`);
          const data = (await res.json()) as { content: Array<{ type: string; text?: string }> };
          const text = data.content.map((c) => c.text ?? "").join("\n");
          return extractJsonBlock(text);
        },
      };
    }

    case "openai": {
      const apiKey = process.env.OPENAI_API_KEY;
      if (!apiKey) throw new Error("OPENAI_API_KEY environment variable is required for provider=openai");
      const targetModel = model ?? "gpt-4.1-mini";
      return {
        id: `openai:${targetModel}`,
        async generateJson(req) {
          const res = await fetch("https://api.openai.com/v1/chat/completions", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify({
              model: targetModel,
              response_format: { type: "json_object" },
              messages: [
                { role: "system", content: req.system },
                {
                  role: "user",
                  content: `${req.prompt}\n\nRespond ONLY with JSON matching this schema:\n${JSON.stringify(req.jsonSchema)}`,
                },
              ],
            }),
          });
          if (!res.ok) throw new Error(`OpenAI API error ${res.status}: ${await res.text()}`);
          const data = (await res.json()) as { choices: Array<{ message: { content: string } }> };
          return extractJsonBlock(data.choices[0]?.message.content ?? "");
        },
      };
    }

    case "ollama": {
      const baseUrl = process.env.OLLAMA_URL ?? "http://localhost:11434";
      const targetModel = model ?? "llama3.2";
      return {
        id: `ollama:${targetModel}`,
        async generateJson(req) {
          const res = await fetch(`${baseUrl}/api/chat`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              model: targetModel,
              stream: false,
              format: "json",
              messages: [
                { role: "system", content: req.system },
                {
                  role: "user",
                  content: `${req.prompt}\n\nRespond ONLY with JSON matching this schema:\n${JSON.stringify(req.jsonSchema)}`,
                },
              ],
            }),
          });
          if (!res.ok) throw new Error(`Ollama API error ${res.status}: ${await res.text()}`);
          const data = (await res.json()) as { message?: { content?: string } };
          return extractJsonBlock(data.message?.content ?? "");
        },
      };
    }

    case "claude-cli": {
      // Runs user's own signed-in `claude -p` in an empty temp dir with tools disabled (plan §10a).
      const targetModel = model;
      return {
        id: targetModel ? `claude-cli:${targetModel}` : "claude-cli",
        async generateJson(req) {
          let lastErr: unknown;
          for (let attempt = 0; attempt < 2; attempt++) {
            const sandboxDir = await mkdtemp(join(tmpdir(), "kenning-packgen-"));
            try {
              const args = [
                "-p",
                `${req.system}\n\n${req.prompt}`,
                "--output-format",
                "json",
                "--json-schema",
                JSON.stringify(stripJsonSchemaMeta(req.jsonSchema)),
                "--tools",
                "",
              ];
              if (targetModel) args.push("--model", targetModel);
              const stdout = await spawnNoStdin("claude", args, sandboxDir);
              const envelope = JSON.parse(stdout) as { structured_output?: unknown; result?: string };
              if (envelope.structured_output !== undefined) return envelope.structured_output;
              if (envelope.result) return extractJsonBlock(envelope.result);
              throw new Error("claude CLI returned neither structured_output nor result");
            } catch (err) {
              lastErr = err;
            } finally {
              await rm(sandboxDir, { recursive: true, force: true });
            }
          }
          throw lastErr;
        },
      };
    }

    case "codex-cli": {
      // Runs user's own signed-in `codex exec` in an empty temp dir with read-only sandbox (plan §10a).
      const targetModel = model;
      return {
        id: targetModel ? `codex-cli:${targetModel}` : "codex-cli",
        async generateJson(req) {
          let lastErr: unknown;
          const cleanSchema = stripJsonSchemaMeta(req.jsonSchema);
          const strictSchema = prepareCodexStrictSchema(cleanSchema);
          for (let attempt = 0; attempt < 2; attempt++) {
            const sandboxDir = await mkdtemp(join(tmpdir(), "kenning-packgen-codex-"));
            try {
              const sourceCodexHome = process.env.CODEX_HOME ?? join(homedir(), ".codex");
              let env: NodeJS.ProcessEnv | undefined;
              try {
                const isolatedHome = join(sandboxDir, "codex-home");
                await mkdir(isolatedHome, { recursive: true });
                await copyFile(join(sourceCodexHome, "auth.json"), join(isolatedHome, "auth.json"));
                env = { ...process.env, CODEX_HOME: isolatedHome };
              } catch {
                // Fall back to default CODEX_HOME when auth.json is absent (e.g. API-key auth).
              }
              const args = [
                "exec",
                "--skip-git-repo-check",
                "--sandbox",
                "read-only",
                "--ephemeral",
                "-c",
                "mcp_servers={}",
                "-c",
                'web_search="disabled"',
                "-c",
                'model_reasoning_effort="low"',
              ];
              if (targetModel) args.push("--model", targetModel);
              let prompt = `${req.system}\n\n${req.prompt}`;
              if (strictSchema) {
                const schemaPath = join(sandboxDir, "schema.json");
                await writeFile(schemaPath, JSON.stringify(strictSchema), "utf8");
                args.push("--output-schema", schemaPath);
              } else {
                prompt = `${prompt}\n\nRespond ONLY with a single JSON object matching this JSON Schema:\n\`\`\`json\n${JSON.stringify(cleanSchema)}\n\`\`\``;
              }
              args.push(prompt);
              const stdout = await spawnNoStdin("codex", args, sandboxDir, env);
              return extractJsonBlock(stdout);
            } catch (err) {
              lastErr = err;
            } finally {
              await rm(sandboxDir, { recursive: true, force: true });
            }
          }
          throw lastErr;
        },
      };
    }

    case "google": {
      const apiKey = process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY;
      if (!apiKey) throw new Error("GEMINI_API_KEY environment variable is required for provider=google");
      const targetModel = model ?? "gemini-2.5-flash";
      return {
        id: `google:${targetModel}`,
        async generateJson(req) {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(targetModel)}:generateContent`;
          const res = await fetch(url, {
            method: "POST",
            headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: req.system }] },
              contents: [
                {
                  parts: [
                    {
                      text: `${req.prompt}\n\nRespond ONLY with a single JSON object matching:\n${JSON.stringify(req.jsonSchema)}`,
                    },
                  ],
                },
              ],
              generationConfig: { responseMimeType: "application/json" },
            }),
          });
          if (!res.ok) throw new Error(`Gemini API error ${res.status}: ${await res.text()}`);
          const data = (await res.json()) as {
            candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          };
          const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("\n") ?? "";
          return extractJsonBlock(text);
        },
      };
    }

    default:
      throw new Error(`Unknown provider "${name}". Supported: anthropic, openai, google, ollama, claude-cli, codex-cli`);
  }
}

/** Remove answer keys and explanations before an independent cold solve (plan §9). */
export function stripAnswerKey(item: Item): Record<string, unknown> {
  switch (item.type) {
    case "mcq.single":
      return {
        type: item.type,
        stem: item.stem,
        choices: item.choices.map((c) => ({ id: c.id, text: c.text })),
      };
    case "mcq.multi":
      return {
        type: item.type,
        chooseCount: item.answers.length,
        stem: item.stem,
        choices: item.choices.map((c) => ({ id: c.id, text: c.text })),
      };
    case "tf":
      return { type: item.type, statement: item.statement };
    case "flashcard":
      return { type: item.type, front: item.front };
    case "short_answer":
      return {
        type: item.type,
        prompt: item.prompt,
        ...(item.placeholder ? { placeholder: item.placeholder } : {}),
      };
    case "matching":
      return { type: item.type, prompt: item.prompt, left: item.left, right: item.right };
    case "ordering":
      return { type: item.type, prompt: item.prompt, steps: item.steps };
    case "pbq.firewall":
      return {
        type: item.type,
        scenario: item.scenario,
        topology: item.topology,
        editor: item.editor,
      };
    case "pbq.config":
      return {
        type: item.type,
        scenario: item.scenario,
        panelTitle: item.panelTitle,
        fields: item.fields.map((f) => ({ id: f.id, label: f.label, options: f.options })),
      };
    case "pbq.log":
      return {
        type: item.type,
        scenario: item.scenario,
        artifactTitle: item.artifactTitle,
        artifact: item.artifact,
        questions: item.questions.map((q) => ({
          id: q.id,
          prompt: q.prompt,
          options: q.options,
          ...(q.placeholder ? { placeholder: q.placeholder } : {}),
        })),
      };
    case "pbq.topology":
      return {
        type: item.type,
        scenario: item.scenario,
        devices: item.devices,
        zones: item.zones.map((z) => ({
          id: z.id,
          name: z.name,
          cidr: z.cidr,
          slots: z.slots.map((s) => ({ id: s.id, label: s.label })),
        })),
      };
    case "pbq.terminal":
      return {
        type: item.type,
        scenario: item.scenario,
        commands: item.commands.map((c) => ({ match: c.match, hint: c.hint, output: c.output })),
        questions: item.questions.map((q) => ({
          id: q.id,
          prompt: q.prompt,
          options: q.options,
          ...(q.placeholder ? { placeholder: q.placeholder } : {}),
        })),
      };
    case "pbq.hotspot":
      return {
        type: item.type,
        scenario: item.scenario,
        diagramTitle: item.diagramTitle,
        labels: item.labels,
        hotspots: item.hotspots.map((h) => ({ id: h.id, marker: h.marker, x: h.x, y: h.y })),
      };
  }
}

const SolveSchemas: Record<ItemType, z.ZodType> = {
  "mcq.single": z.object({ choice: z.string() }),
  "mcq.multi": z.object({ choices: z.array(z.string()) }),
  tf: z.object({ answer: z.boolean() }),
  flashcard: z.object({ confidence: z.enum(["again", "hard", "good", "easy"]) }),
  short_answer: z.object({ text: z.string() }),
  matching: z.object({ pairs: z.record(z.string(), z.string()) }),
  ordering: z.object({ order: z.array(z.string()) }),
  "pbq.firewall": z.object({
    rules: z.array(
      z.object({
        action: z.enum(["allow", "deny"]),
        src: z.string(),
        dst: z.string(),
        port: z.string(),
        proto: z.enum(["tcp", "udp", "icmp", "any"]),
      }),
    ),
  }),
  "pbq.config": z.object({ selections: z.record(z.string(), z.string()) }),
  "pbq.log": z.object({ answers: z.record(z.string(), z.string()) }),
  "pbq.topology": z.object({ placements: z.record(z.string(), z.string()) }),
  "pbq.terminal": z.object({ history: z.array(z.string()), answers: z.record(z.string(), z.string()) }),
  "pbq.hotspot": z.object({ assignments: z.record(z.string(), z.string()) }),
};

export interface IndependentSolveResult {
  agreed: boolean;
  score: number;
  reason?: string;
}

/**
 * Ask a model to solve an item cold without seeing the answer key (plan §9).
 * If it disagrees with the key, flag or reject the item.
 */
export async function independentSolveCheck(
  item: Item,
  provider: TextModelProvider,
): Promise<IndependentSolveResult> {
  const solveSchema = SolveSchemas[item.type];
  const raw = await provider.generateJson({
    system: "You are an exam subject-matter expert solving a certification question cold. Return only JSON.",
    prompt: `Solve this question accurately:\n${JSON.stringify(stripAnswerKey(item), null, 2)}`,
    jsonSchema: z.toJSONSchema(solveSchema) as Record<string, unknown>,
  });
  const parsed = solveSchema.safeParse(raw);
  if (!parsed.success) {
    return { agreed: false, score: 0, reason: `solver output failed schema: ${parsed.error.message}` };
  }
  const g = grade(item as never, parsed.data as never);
  return {
    agreed: g.correct,
    score: g.score,
    reason: g.correct ? undefined : `independent solver scored ${Math.round(g.score * 100)}% instead of 100%`,
  };
}

export interface GenerateItemOptions {
  examCode?: string;
  objectiveId: string;
  type: ItemType;
  count?: number;
  verify?: boolean;
  maxRetries?: number;
  now?: string;
}

export interface GeneratedOutcome {
  items: Item[];
  rejected: Array<{ attempt: number; reason: string }>;
}

export async function generateItems(
  pack: Pack,
  provider: TextModelProvider,
  options: GenerateItemOptions,
): Promise<GeneratedOutcome> {
  const inferredCode = options.objectiveId.includes(":") ? options.objectiveId.split(":")[0] : undefined;
  const targetCode = options.examCode ?? inferredCode;
  const exam = targetCode
    ? pack.exams.find((e) => e.code === targetCode)
    : pack.exams[0];
  if (!exam) {
    throw new Error(
      `Unknown exam "${targetCode ?? "(none)"}". Available: ${pack.exams.map((e) => e.code).join(", ")}`,
    );
  }
  const objId = normalizeObjectiveId(exam, options.objectiveId);
  if (!objId) {
    throw new Error(`Unknown objective "${options.objectiveId}" in exam ${exam.code}`);
  }
  const stampedObjective = pack.exams.length > 1 ? `${exam.code}:${objId}` : objId;
  const objective = exam.objectives.find((o) => o.id === objId)!;
  const domain = exam.blueprint.domains.find((d) => d.id === objective.domainId)!;
  const count = options.count ?? 1;
  const maxRetries = options.maxRetries ?? 2;
  const itemSchema = SCHEMA_BY_TYPE[options.type];
  const jsonSchema = z.toJSONSchema(itemSchema) as Record<string, unknown>;
  const existingIds = new Set(pack.items.map((i) => i.id));
  const now = options.now ?? new Date().toISOString();

  const items: Item[] = [];
  const rejected: Array<{ attempt: number; reason: string }> = [];

  for (let n = 0; n < count; n++) {
    let feedback = "";
    let accepted: Item | null = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const system = [
        "You are authoring original practice items for the Kenning study engine.",
        "HARD RULE: Never reproduce real exam questions or brain dumps. Write original, realistic scenarios.",
        "Every MCQ choice MUST include a clear `why` explaining why it is right or wrong.",
        "Never put an accepted answer in any input `placeholder`; use a neutral format hint (e.g. `e.g. 127.0.0.1`, `e.g. 127.0.0.1:8080`, or `Enter port number`).",
        `Always set provenance.origin to "kenning_curated" and provenance.method to "ai_generated".`,
      ].join("\n");

      const prompt = [
        `Exam: ${exam.title} (${exam.code})`,
        `Domain ${domain.id}: ${domain.title}`,
        `Objective ${objective.id}: ${objective.title}`,
        `Target item type: ${options.type}`,
        `Existing IDs to avoid: ${[...existingIds].slice(-12).join(", ") || "(none)"}`,
        feedback ? `Previous attempt failed validation — fix these issues:\n${feedback}` : "",
      ]
        .filter(Boolean)
        .join("\n");

      let raw: unknown;
      try {
        raw = await provider.generateJson({ system, prompt, jsonSchema });
      } catch (err) {
        feedback = err instanceof Error ? err.message : String(err);
        rejected.push({ attempt: attempt + 1, reason: feedback });
        continue;
      }

      // Stamp authoritative provenance fields so the model can never forge them (plan §13).
      const stamped =
        typeof raw === "object" && raw !== null
          ? {
              ...(raw as Record<string, unknown>),
              objectives: [stampedObjective],
              provenance: {
                origin: "kenning_curated",
                method: "ai_generated",
                provider: provider.id,
                packVersion: `${pack.id}@${pack.version}`,
                createdAt: now,
              },
            }
          : raw;

      const parsed = Item.safeParse(stamped);
      if (!parsed.success) {
        feedback = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
        rejected.push({ attempt: attempt + 1, reason: `schema: ${feedback}` });
        continue;
      }

      const candidate = parsed.data;
      if (candidate.type !== options.type) {
        feedback = `expected type ${options.type}, got ${candidate.type}`;
        rejected.push({ attempt: attempt + 1, reason: feedback });
        continue;
      }
      if (existingIds.has(candidate.id)) {
        feedback = `duplicate id ${candidate.id}; choose a unique slug`;
        rejected.push({ attempt: attempt + 1, reason: feedback });
        continue;
      }

      const semantic = checkItem(candidate);
      if (semantic.length > 0) {
        feedback = semantic.map((s) => s.message).join("; ");
        rejected.push({ attempt: attempt + 1, reason: `semantic: ${feedback}` });
        continue;
      }

      if (options.verify) {
        const solve = await independentSolveCheck(candidate, provider);
        if (!solve.agreed) {
          feedback = solve.reason ?? "independent solver disagreed with answer key";
          rejected.push({ attempt: attempt + 1, reason: `verify: ${feedback}` });
          continue;
        }
      }

      accepted = candidate;
      break;
    }

    if (accepted) {
      existingIds.add(accepted.id);
      items.push(accepted);
    }
  }

  return { items, rejected };
}
