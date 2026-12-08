import type { z } from "zod";

export type ProviderKind = "api_key" | "local" | "cli_bridge" | "acp";

export type CliBridgeProviderId = "claude-cli" | "codex-cli" | "antigravity-cli";

export type ProviderId =
  | "anthropic-api"
  | "openai-api"
  | "google-api"
  | "meta-api"
  | "openrouter-api"
  | "ollama"
  | "lmstudio"
  | CliBridgeProviderId
  | "acp-agent";

export interface ProviderCapabilities {
  structuredOutput: boolean;
  vision: boolean;
  maxContext: number;
  /** Local models default PBQ generation off unless explicitly enabled (plan §10a). */
  allowPbq: boolean;
}

export interface DetectedModelEntry {
  id: string;
  label?: string;
  meta?: string;
  /** Optional CLI aliases (e.g. "sonnet", "opus", "default") that resolve to this versioned model. */
  aliases?: string[];
}

export interface ProviderStatus {
  available: boolean;
  detail: string;
  models?: string[];
  /** Richer detected model metadata with versioned display labels and CLI alias mappings. */
  detectedModels?: DetectedModelEntry[];
}

export interface GenerateRequest<T> {
  system: string;
  prompt: string;
  schema: z.ZodType<T>;
  maxRetries?: number;
}

/** Unified AI provider interface (plan §10a). */
export interface AIProvider {
  id: ProviderId;
  name: string;
  kind: ProviderKind;
  capabilities: ProviderCapabilities;
  detect(): Promise<ProviderStatus>;
  generate<T>(req: GenerateRequest<T>): Promise<T>;
}

export type ModelBrandId =
  | "anthropic"
  | "claude"
  | "openai"
  | "codex"
  | "gemini"
  | "gemma"
  | "meta"
  | "openrouter"
  | "ollama"
  | "lmstudio"
  | "acp"
  | "qwen";

/** Official brand display name for each model brand glyph. */
export const MODEL_BRAND_LABEL: Record<ModelBrandId, string> = {
  anthropic: "Anthropic",
  claude: "Anthropic",
  openai: "OpenAI",
  codex: "OpenAI",
  gemini: "Google",
  gemma: "Google",
  meta: "Meta",
  openrouter: "OpenRouter",
  ollama: "Ollama",
  lmstudio: "LM Studio",
  acp: "ACP Agent",
  qwen: "Qwen",
};

export interface PresetModelEntry {
  id: string;
  label: string;
  meta: string;
  brand: ModelBrandId;
}

export interface ProviderCatalogEntry {
  id: ProviderId;
  name: string;
  /** Clean brand display name without parenthetical suffixes (e.g. "Anthropic", "OpenAI"). */
  shortName: string;
  /** Official company or project name. */
  vendor: string;
  /** Human-readable official console or documentation domain. */
  portalLabel: string;
  /** Official provider key console or homepage URL. */
  portalUrl: string;
  /** Short category badge label. */
  kindLabel: string;
  /** Example API key placeholder for api_key providers. */
  keyPlaceholder?: string;
  kind: ProviderKind;
  defaultModel: string;
  /** Curated preset models shown in the provider drawer. */
  presetModels: PresetModelEntry[];
  description: string;
  /** Privacy / ToS notice shown in the Connect AI panel (plan §10a). */
  notice?: string;
  /** Subscription bridges require explicit per-provider opt-in. */
  requiresOptIn?: boolean;
  defaultBaseUrl?: string;
}

/**
 * Provider policy catalog (plan §10a).
 * - Opt-in signed-in CLI bridges exist for Claude (`claude -p`), Codex (`codex exec`), and Antigravity (`agy -p`).
 * - Meta (Muse) is API-key / local only (no subscription bridge).
 */
export const PROVIDER_CATALOG: ProviderCatalogEntry[] = [
  {
    id: "anthropic-api",
    name: "Anthropic (API Key)",
    shortName: "Anthropic",
    vendor: "Anthropic, PBC",
    portalLabel: "console.anthropic.com",
    portalUrl: "https://console.anthropic.com/settings/keys",
    kindLabel: "Cloud API",
    keyPlaceholder: "sk-ant-api03-...",
    kind: "api_key",
    defaultModel: "claude-sonnet-4-5",
    presetModels: [
      { id: "claude-sonnet-4-5", label: "Claude Sonnet 4.5", meta: "Anthropic, Balanced", brand: "claude" },
      { id: "claude-haiku-4-5", label: "Claude Haiku 4.5", meta: "Anthropic, Fast", brand: "claude" },
      { id: "claude-opus-4-6", label: "Claude Opus 4.6", meta: "Anthropic, Reasoning", brand: "claude" },
    ],
    description: "Claude models via your own Anthropic API key stored in the OS keychain.",
  },
  {
    id: "openai-api",
    name: "OpenAI (API Key)",
    shortName: "OpenAI",
    vendor: "OpenAI",
    portalLabel: "platform.openai.com/api-keys",
    portalUrl: "https://platform.openai.com/api-keys",
    kindLabel: "Cloud API",
    keyPlaceholder: "sk-proj-...",
    kind: "api_key",
    defaultModel: "gpt-4.1-mini",
    presetModels: [
      { id: "gpt-4.1-mini", label: "GPT-4.1 mini", meta: "OpenAI, Fast default", brand: "openai" },
      { id: "gpt-4.1", label: "GPT-4.1", meta: "OpenAI, Balanced", brand: "openai" },
      { id: "o4-mini", label: "o4-mini", meta: "OpenAI, Reasoning", brand: "openai" },
    ],
    description: "OpenAI models via your own API key stored in the OS keychain.",
  },
  {
    id: "google-api",
    name: "Google Gemini (API Key)",
    shortName: "Google Gemini",
    vendor: "Google AI Studio",
    portalLabel: "aistudio.google.com/apikey",
    portalUrl: "https://aistudio.google.com/apikey",
    kindLabel: "Cloud API",
    keyPlaceholder: "AIzaSy...",
    kind: "api_key",
    defaultModel: "gemini-2.5-flash",
    presetModels: [
      { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash", meta: "Google, Fast default", brand: "gemini" },
      { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro", meta: "Google, Deep reasoning", brand: "gemini" },
    ],
    description: "Gemini models via your own Google AI Studio API key stored in the OS keychain.",
    notice:
      "Free-tier Gemini API keys may allow Google to use prompts to improve products and human reviewers may inspect them. Use a paid API tier for private uploaded notes.",
  },
  {
    id: "openrouter-api",
    name: "OpenRouter (API Key)",
    shortName: "OpenRouter",
    vendor: "OpenRouter",
    portalLabel: "openrouter.ai/keys",
    portalUrl: "https://openrouter.ai/keys",
    kindLabel: "Cloud API",
    keyPlaceholder: "sk-or-v1-...",
    kind: "api_key",
    defaultModel: "anthropic/claude-sonnet-4.5",
    presetModels: [
      { id: "anthropic/claude-sonnet-4.5", label: "Claude Sonnet 4.5", meta: "Anthropic, routed", brand: "claude" },
      { id: "openai/gpt-4.1-mini", label: "GPT-4.1 mini", meta: "OpenAI, routed", brand: "openai" },
      { id: "google/gemini-2.5-flash", label: "Gemini 2.5 Flash", meta: "Google, routed", brand: "gemini" },
    ],
    description: "Route to many models through one OpenAI-compatible API key.",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
  },
  {
    id: "meta-api",
    name: "Meta Muse (API Key)",
    shortName: "Meta Model API",
    vendor: "Meta",
    portalLabel: "dev.meta.ai",
    portalUrl: "https://dev.meta.ai",
    kindLabel: "Cloud API",
    keyPlaceholder: "LLM|...",
    kind: "api_key",
    defaultModel: "muse-standard",
    presetModels: [
      { id: "muse-standard", label: "Muse Standard", meta: "Meta, No training", brand: "meta" },
      { id: "llama-4-maverick", label: "Llama 4 Maverick", meta: "Meta, Large context", brand: "meta" },
    ],
    description: "OpenAI-compatible Meta Model API. No subscription bridge.",
    notice: "Use Standard mode (does not train on your data); avoid Contributor mode for private notes.",
    defaultBaseUrl: "https://api.meta.ai/v1",
  },
  {
    id: "ollama",
    name: "Ollama (Local)",
    shortName: "Ollama",
    vendor: "Ollama",
    portalLabel: "ollama.com",
    portalUrl: "https://ollama.com",
    kindLabel: "Local",
    kind: "local",
    defaultModel: "llama3.2",
    presetModels: [
      { id: "llama3.2", label: "Llama 3.2", meta: "Meta, Local default", brand: "meta" },
    ],
    description: "Free, private local models running on your machine (auto-detected on localhost:11434).",
    notice: "Weaker local models default to standard MCQs/cards with PBQ generation off by default.",
    defaultBaseUrl: "http://localhost:11434",
  },
  {
    id: "lmstudio",
    name: "LM Studio (Local)",
    shortName: "LM Studio",
    vendor: "LM Studio",
    portalLabel: "lmstudio.ai",
    portalUrl: "https://lmstudio.ai",
    kindLabel: "Local",
    kind: "local",
    defaultModel: "local-model",
    presetModels: [
      { id: "local-model", label: "Loaded server model", meta: "LM Studio, Auto-selected", brand: "lmstudio" },
    ],
    description: "Local OpenAI-compatible server auto-detected on localhost:1234.",
    notice: "Weaker local models default to standard MCQs/cards with PBQ generation off by default.",
    defaultBaseUrl: "http://localhost:1234/v1",
  },
  {
    id: "claude-cli",
    name: "Claude Code CLI Bridge (Opt-in)",
    shortName: "Claude Code CLI",
    vendor: "Anthropic",
    portalLabel: "claude.ai/code",
    portalUrl: "https://claude.ai/code",
    kindLabel: "Signed-in CLI",
    kind: "cli_bridge",
    defaultModel: "claude-sonnet-4-6",
    presetModels: [
      { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6", meta: "Anthropic, Balanced", brand: "claude" },
      { id: "claude-opus-4-6", label: "Claude Opus 4.6", meta: "Anthropic, Reasoning", brand: "claude" },
      { id: "claude-haiku-4-5", label: "Claude Haiku 4.5", meta: "Anthropic, Fast", brand: "claude" },
    ],
    requiresOptIn: true,
    description:
      "Launches your installed, signed-in `claude -p` binary in an empty temp directory with tools disabled. Kenning never sees, stores, or refreshes tokens.",
    notice: "This uses your Claude plan limits. Usage terms are between you and Anthropic.",
  },
  {
    id: "codex-cli",
    name: "Codex CLI Bridge (Opt-in)",
    shortName: "OpenAI Codex CLI",
    vendor: "OpenAI",
    portalLabel: "openai.com/codex",
    portalUrl: "https://openai.com/codex",
    kindLabel: "Signed-in CLI",
    kind: "cli_bridge",
    defaultModel: "gpt-5.3-codex",
    presetModels: [
      { id: "gpt-5.3-codex", label: "GPT-5.3 Codex", meta: "OpenAI, Reasoning", brand: "codex" },
      { id: "gpt-5.2-codex", label: "GPT-5.2 Codex", meta: "OpenAI, Balanced", brand: "codex" },
      { id: "o4-mini", label: "o4-mini", meta: "OpenAI, Fast", brand: "openai" },
    ],
    requiresOptIn: true,
    description:
      "Launches your installed, signed-in Codex CLI in an empty temp directory with tools disabled. Open-source (MIT) local project.",
    notice: "This uses your ChatGPT/Codex plan limits. Usage terms are between you and OpenAI.",
  },
  {
    id: "antigravity-cli",
    name: "Antigravity CLI Bridge (Google / Gemini)",
    shortName: "Antigravity CLI",
    vendor: "Google",
    portalLabel: "antigravity.google",
    portalUrl: "https://antigravity.google",
    kindLabel: "Signed-in CLI",
    kind: "cli_bridge",
    defaultModel: "gemini-4-neon-high",
    presetModels: [
      { id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)", meta: "Google, Reasoning", brand: "gemini" },
      { id: "gemini-4-carbon-medium", label: "Gemini 4 Carbon (Medium)", meta: "Google, Balanced", brand: "gemini" },
      { id: "gemini-4-hydrogen-high", label: "Gemini 4 Hydrogen (High)", meta: "Google, Fast", brand: "gemini" },
    ],
    requiresOptIn: true,
    description:
      "Launches your installed, signed-in Antigravity (`agy -p`) binary in an empty temp directory with sandbox restrictions enabled. Kenning never sees, stores, or refreshes tokens.",
    notice: "This uses your Google / Antigravity plan limits. Usage terms are between you and Google.",
  },
  {
    id: "acp-agent",
    name: "ACP Agent Client (Opt-in)",
    shortName: "Agent Client Protocol (ACP)",
    vendor: "Agent Client Protocol",
    portalLabel: "agentclientprotocol.com",
    portalUrl: "https://agentclientprotocol.com",
    kindLabel: "ACP protocol",
    kind: "acp",
    defaultModel: "default",
    presetModels: [
      { id: "default", label: "ACP agent default", meta: "Agent Client Protocol, stdio", brand: "acp" },
    ],
    requiresOptIn: true,
    description:
      "Spawns your own ACP-compatible agent binary (for example: opencode acp or goose acp) over stdio in an empty temp directory with zero filesystem or terminal capabilities advertised.",
    notice:
      "Uses your configured agent's billing and terms. Gemini CLI over ACP is excluded — use Google Gemini (API Key) or Antigravity CLI instead.",
  },
];

export type OptInBridgeId = CliBridgeProviderId | "acp-agent";

export interface AIConfig {
  /** Global No-AI mode: blocks all AI calls everywhere in the app (plan §10b). */
  noAiMode: boolean;
  activeProviderId: ProviderId | null;
  models: Partial<Record<ProviderId, string>>;
  baseUrls: Partial<Record<ProviderId, string>>;
  /** Command line for the locked-down ACP agent client (e.g. "opencode acp"). */
  acpCommand?: string;
  /** Explicit per-bridge opt-in flags (default false). */
  bridgeOptIn: Partial<Record<OptInBridgeId, boolean>>;
  /** Remote kill switches that can disable a bridge without an app release (plan §10a). */
  killSwitches: Partial<Record<ProviderId, string>>;
  /** Allow PBQ generation on local models (default false). */
  allowLocalPbq: boolean;
  /** User-toggled disabled state per provider without deleting saved keys or settings. */
  disabledProviders?: Partial<Record<ProviderId, boolean>>;
  /** Model IDs hidden/disabled from the quick switcher per provider. */
  disabledModels?: Partial<Record<ProviderId, string[]>>;
  /** User-added custom model IDs per provider. */
  customModels?: Partial<Record<ProviderId, string[]>>;
  /** Providers explicitly connected into the "Your providers" list (local / bridge / saved). */
  configuredProviders?: Partial<Record<ProviderId, boolean>>;
}

export const DEFAULT_AI_CONFIG: AIConfig = {
  noAiMode: false,
  activeProviderId: null,
  models: {},
  baseUrls: {},
  acpCommand: "",
  bridgeOptIn: {},
  killSwitches: {},
  allowLocalPbq: false,
  disabledProviders: {},
  disabledModels: {},
  customModels: {},
  configuredProviders: {},
};

/**
 * Inspect an API key's well-known prefix to warn when a user pastes a key
 * into the wrong provider drawer.
 */
export function detectApiKeyProvider(rawKey: string): ProviderId | null {
  const trimmed = rawKey.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("sk-ant-")) return "anthropic-api";
  if (trimmed.startsWith("sk-or-")) return "openrouter-api";
  if (trimmed.startsWith("AIza")) return "google-api";
  if (trimmed.startsWith("LLM|")) return "meta-api";
  if (trimmed.startsWith("sk-proj-") || trimmed.startsWith("sk-")) return "openai-api";
  return null;
}

export class AIPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AIPolicyError";
  }
}

const DISALLOWED_ACP_METACHARS = /[;|&`$><\r\n]/;

/**
 * Validates the user-supplied ACP command (plan §10a).
 * - Rejects empty commands and shell metacharacters.
 * - Excludes Gemini CLI over ACP to honor Google's OAuth/CLI ToS restriction.
 */
export function assertAcpCommandAllowed(command: string): { bin: string; args: string[] } {
  const trimmed = command.trim();
  if (!trimmed) {
    throw new AIPolicyError("Enter an ACP agent command in Settings (for example: opencode acp or goose acp).");
  }
  if (DISALLOWED_ACP_METACHARS.test(trimmed)) {
    throw new AIPolicyError("ACP command cannot contain shell metacharacters (;, |, &, `, $, <, >).");
  }
  const parts = trimmed.split(/\s+/);
  const bin = parts[0]!;
  const args = parts.slice(1);
  const base = bin
    .split(/[\\/]/)
    .pop()!
    .toLowerCase()
    .replace(/\.(exe|cmd|bat)$/i, "");

  if (
    base === "gemini" ||
    base === "gemini-cli" ||
    args.some((a) => a.toLowerCase().includes("gemini-cli"))
  ) {
    throw new AIPolicyError(
      "Gemini CLI over ACP is excluded by Kenning policy. Use the Google Gemini (API Key) provider instead.",
    );
  }
  return { bin, args };
}

export function assertProviderAllowed(providerId: ProviderId, config: AIConfig): void {
  if (config.noAiMode) {
    throw new AIPolicyError("No-AI mode is enabled. Disable No-AI mode in Settings to call an AI provider.");
  }
  if (config.disabledProviders?.[providerId]) {
    throw new AIPolicyError(`Provider "${providerId}" is disabled in Settings. Enable it to continue.`);
  }
  const killedReason = config.killSwitches[providerId];
  if (killedReason) {
    throw new AIPolicyError(`Provider "${providerId}" is currently disabled: ${killedReason}`);
  }
  if (
    providerId === "claude-cli" ||
    providerId === "codex-cli" ||
    providerId === "antigravity-cli" ||
    providerId === "acp-agent"
  ) {
    if (!config.bridgeOptIn[providerId]) {
      throw new AIPolicyError(
        `Provider "${providerId}" requires explicit opt-in acknowledgment in Settings before running.`,
      );
    }
  }
}

/**
 * Resolves a model ID or CLI alias (such as "sonnet", "opus", or "default")
 * against live detected models for a provider.
 */
export function resolveDetectedModel(
  modelId: string,
  detectedModels?: DetectedModelEntry[],
): DetectedModelEntry | undefined {
  if (!detectedModels || detectedModels.length === 0) return undefined;
  const trimmed = modelId.trim();
  if (!trimmed) return undefined;
  const exact = detectedModels.find((m) => m.id === trimmed);
  if (exact) return exact;
  const lower = trimmed.toLowerCase();
  return detectedModels.find((m) => m.aliases?.some((a) => a.toLowerCase() === lower));
}

const EFFORT_LABELS: Record<string, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "XHigh",
  max: "Max",
};

/**
 * Formats a raw model slug into a readable display name that preserves version numbers
 * (e.g. "claude-sonnet-5-5" -> "Claude Sonnet 5.5", "astra-6.2" -> "Astra 6.2").
 */
export function humanizeModelSlug(slug: string): string {
  const trimmed = slug.trim();
  if (!trimmed) return trimmed;
  if (!trimmed.includes("/") && trimmed.includes(":")) return trimmed;

  const base = trimmed.includes("/") ? trimmed.slice(trimmed.indexOf("/") + 1) : trimmed;
  let cleaned = base.replace(/-\d{8}$/, "");

  let effortLabel: string | null = null;
  const effortMatch = cleaned.match(/^(.*)-(low|medium|high|xhigh|max)$/i);
  if (effortMatch && effortMatch[1]) {
    cleaned = effortMatch[1];
    effortLabel = EFFORT_LABELS[effortMatch[2]!.toLowerCase()] ?? effortMatch[2]!;
  }

  // Collapse hyphenated minor version numbers like sonnet-5-5 -> sonnet-5.5 or astra-6-2 -> astra-6.2
  cleaned = cleaned.replace(/([a-zA-Z])-(\d+)-(\d+)(?=-|$)/g, "$1-$2.$3");

  const parts = cleaned.split("-").filter(Boolean);
  if (parts.length === 0) return trimmed;

  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const token = parts[i]!;
    const lower = token.toLowerCase();

    if (lower === "gpt" && parts[i + 1] && /^\d/.test(parts[i + 1]!)) {
      out.push(`GPT-${parts[i + 1]}`);
      i++;
      continue;
    }
    if (/^o\d+$/i.test(token) && parts[i + 1] && /^(mini|pro|preview)$/i.test(parts[i + 1]!)) {
      out.push(`${lower}-${parts[i + 1]!.toLowerCase()}`);
      i++;
      continue;
    }

    if (lower === "gpt") out.push("GPT");
    else if (lower === "ai") out.push("AI");
    else if (lower === "xl") out.push("XL");
    else if (lower === "mini" || lower === "nano") out.push(lower);
    else if (/^\d+(\.\d+)*$/.test(token)) out.push(token);
    else out.push(token[0]!.toUpperCase() + token.slice(1));
  }

  const label = out.join(" ");
  return effortLabel ? `${label} (${effortLabel})` : label;
}

/**
 * Returns the user-facing display label for a model ID, preferring live detected
 * versioned labels, then catalog presets, then a humanized versioned slug.
 */
export function formatModelLabel(
  modelId: string,
  entry?: ProviderCatalogEntry,
  detectedModels?: DetectedModelEntry[],
): string {
  const trimmed = modelId.trim();
  if (!trimmed) return "";

  const detected = resolveDetectedModel(trimmed, detectedModels);
  if (detected?.label?.trim()) return detected.label.trim();

  const preset = entry?.presetModels.find((m) => m.id === trimmed);
  if (preset) return preset.label;

  // Preserve exact local model tags (e.g. "gemma3:4b", "llama3.2:latest") for Ollama / LM Studio.
  if (entry?.kind === "local") return trimmed;

  if (trimmed === "default" && entry) {
    const fallbackPreset = entry.presetModels.find((m) => m.id === entry.defaultModel);
    if (fallbackPreset) return fallbackPreset.label;
  }

  return humanizeModelSlug(detected?.id ?? trimmed);
}

