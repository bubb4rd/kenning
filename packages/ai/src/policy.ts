import type { z } from "zod";

export type ProviderKind = "api_key" | "local" | "cli_bridge" | "acp";

export type ProviderId =
  | "anthropic-api"
  | "openai-api"
  | "google-api"
  | "meta-api"
  | "openrouter-api"
  | "ollama"
  | "lmstudio"
  | "claude-cli"
  | "codex-cli"
  | "acp-agent";

export interface ProviderCapabilities {
  structuredOutput: boolean;
  vision: boolean;
  maxContext: number;
  /** Local models default PBQ generation off unless explicitly enabled (plan §10a). */
  allowPbq: boolean;
}

export interface ProviderStatus {
  available: boolean;
  detail: string;
  models?: string[];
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

export interface ProviderCatalogEntry {
  id: ProviderId;
  name: string;
  kind: ProviderKind;
  defaultModel: string;
  description: string;
  /** Privacy / ToS notice shown in the Connect AI panel (plan §10a). */
  notice?: string;
  /** Subscription bridges require explicit per-provider opt-in. */
  requiresOptIn?: boolean;
  defaultBaseUrl?: string;
}

/**
 * Provider policy catalog (plan §10a).
 * - Subscription bridges exist ONLY for Claude (`claude -p`) and Codex (`codex app-server`).
 * - Google (Gemini) and Meta (Muse) are API-key / local only (no subscription bridges).
 */
export const PROVIDER_CATALOG: ProviderCatalogEntry[] = [
  {
    id: "anthropic-api",
    name: "Anthropic (API Key)",
    kind: "api_key",
    defaultModel: "claude-sonnet-4-5",
    description: "Claude models via your own Anthropic API key stored in the OS keychain.",
  },
  {
    id: "openai-api",
    name: "OpenAI (API Key)",
    kind: "api_key",
    defaultModel: "gpt-4.1-mini",
    description: "OpenAI models via your own API key stored in the OS keychain.",
  },
  {
    id: "google-api",
    name: "Google Gemini (API Key)",
    kind: "api_key",
    defaultModel: "gemini-2.5-flash",
    description: "Gemini models via Google AI Studio / Vertex API key. No subscription bridge.",
    notice:
      "Free-tier Gemini API keys may allow Google to use prompts to improve products and human reviewers may inspect them. Use a paid API tier for private uploaded notes.",
  },
  {
    id: "meta-api",
    name: "Meta Muse (API Key)",
    kind: "api_key",
    defaultModel: "muse-standard",
    description: "OpenAI-compatible Meta Model API. No subscription bridge.",
    notice: "Use Standard mode (does not train on your data); avoid Contributor mode for private notes.",
    defaultBaseUrl: "https://api.meta.ai/v1",
  },
  {
    id: "openrouter-api",
    name: "OpenRouter (API Key)",
    kind: "api_key",
    defaultModel: "anthropic/claude-sonnet-4.5",
    description: "Route to many models through one OpenAI-compatible API key.",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
  },
  {
    id: "ollama",
    name: "Ollama (Local)",
    kind: "local",
    defaultModel: "llama3.2",
    description: "Free, completely private local models running on your machine (auto-detected on localhost:11434).",
    notice: "Weaker local models default to standard MCQs/cards with PBQ generation off by default.",
    defaultBaseUrl: "http://localhost:11434",
  },
  {
    id: "lmstudio",
    name: "LM Studio (Local)",
    kind: "local",
    defaultModel: "local-model",
    description: "Local OpenAI-compatible server auto-detected on localhost:1234.",
    notice: "Weaker local models default to standard MCQs/cards with PBQ generation off by default.",
    defaultBaseUrl: "http://localhost:1234/v1",
  },
  {
    id: "claude-cli",
    name: "Claude Code CLI Bridge (Opt-in)",
    kind: "cli_bridge",
    defaultModel: "default",
    requiresOptIn: true,
    description:
      "Launches your own installed, signed-in `claude -p` binary in an empty temp directory with tools disabled. Kenning never sees, stores, or refreshes tokens.",
    notice: "This uses your Claude plan limits. Usage terms are between you and Anthropic.",
  },
  {
    id: "codex-cli",
    name: "Codex CLI Bridge (Opt-in)",
    kind: "cli_bridge",
    defaultModel: "default",
    requiresOptIn: true,
    description:
      "Launches your own installed, signed-in Codex CLI in an empty temp directory with tools disabled. Open-source (MIT) local project.",
    notice: "This uses your ChatGPT/Codex plan limits. Usage terms are between you and OpenAI.",
  },
  {
    id: "acp-agent",
    name: "ACP Agent Client (Opt-in)",
    kind: "acp",
    defaultModel: "default",
    requiresOptIn: true,
    description:
      "Spawns your own ACP-compatible agent binary (for example: opencode acp or goose acp) over stdio in an empty temp directory with zero filesystem or terminal capabilities advertised.",
    notice:
      "Uses your configured agent's billing and terms. Gemini CLI over ACP is excluded — use Google Gemini (API Key) instead.",
  },
];

export type OptInBridgeId = "claude-cli" | "codex-cli" | "acp-agent";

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
};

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
  const killedReason = config.killSwitches[providerId];
  if (killedReason) {
    throw new AIPolicyError(`Provider "${providerId}" is currently disabled: ${killedReason}`);
  }
  if (providerId === "claude-cli" || providerId === "codex-cli" || providerId === "acp-agent") {
    if (!config.bridgeOptIn[providerId]) {
      throw new AIPolicyError(
        `Provider "${providerId}" requires explicit opt-in acknowledgment in Settings before running.`,
      );
    }
  }
}
