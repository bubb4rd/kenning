import {
  createProviderAdapter,
  DEFAULT_AI_CONFIG,
  testProviderConnection,
  type AcpClientRunner,
  type AIConfig,
  type AIProvider,
  type CliBridgeRunner,
  type DetectedModelEntry,
  type ProviderId,
  type ProviderStatus,
  type ProviderTestResult,
  type SecretResolver,
} from "@kenning/ai";

const CONFIG_KEY = "kenning.ai.config.v1";
const DETECTED_MODELS_KEY = "kenning.ai.detectedModels.v1";

/** In-memory fallback for plain browser dev mode (API keys are never written to localStorage). */
const sessionSecrets = new Map<ProviderId, string>();

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function loadDetectedModelsCache(): Partial<Record<ProviderId, DetectedModelEntry[]>> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(DETECTED_MODELS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Partial<Record<ProviderId, DetectedModelEntry[]>>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function saveDetectedModelsCache(
  updates: Partial<Record<ProviderId, DetectedModelEntry[]>>,
): void {
  if (typeof window === "undefined") return;
  try {
    const current = loadDetectedModelsCache();
    let changed = false;
    for (const [id, list] of Object.entries(updates) as Array<[ProviderId, DetectedModelEntry[] | undefined]>) {
      if (list && list.length > 0) {
        current[id] = list;
        changed = true;
      }
    }
    if (changed) {
      window.localStorage.setItem(DETECTED_MODELS_KEY, JSON.stringify(current));
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function loadAIConfig(): AIConfig {
  if (typeof window === "undefined") return { ...DEFAULT_AI_CONFIG };
  try {
    const raw = window.localStorage.getItem(CONFIG_KEY);
    if (!raw) return { ...DEFAULT_AI_CONFIG };
    const parsed = JSON.parse(raw) as Partial<AIConfig>;
    return {
      ...DEFAULT_AI_CONFIG,
      ...parsed,
      models: parsed.models ?? {},
      baseUrls: parsed.baseUrls ?? {},
      bridgeOptIn: parsed.bridgeOptIn ?? {},
      killSwitches: parsed.killSwitches ?? {},
      disabledProviders: parsed.disabledProviders ?? {},
      disabledModels: parsed.disabledModels ?? {},
      customModels: parsed.customModels ?? {},
      configuredProviders: parsed.configuredProviders ?? {},
    };
  } catch {
    return { ...DEFAULT_AI_CONFIG };
  }
}

export function saveAIConfig(config: AIConfig): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
  } catch {
    // Ignore storage quota errors
  }
}

export async function storeApiKey(providerId: ProviderId, secret: string): Promise<void> {
  if (isTauriRuntime()) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("store_api_key", { providerId, secret });
    return;
  }
  sessionSecrets.set(providerId, secret);
}

export async function getApiKey(providerId: ProviderId): Promise<string | null> {
  if (isTauriRuntime()) {
    const { invoke } = await import("@tauri-apps/api/core");
    return (await invoke<string | null>("get_api_key", { providerId })) ?? null;
  }
  return sessionSecrets.get(providerId) ?? null;
}

export async function deleteApiKey(providerId: ProviderId): Promise<void> {
  if (isTauriRuntime()) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("delete_api_key", { providerId });
    return;
  }
  sessionSecrets.delete(providerId);
}

export const desktopSecrets: SecretResolver = {
  getKey: getApiKey,
};

export function getCliBridgeRunner(): CliBridgeRunner | undefined {
  if (!isTauriRuntime()) return undefined;
  return {
    async detect(provider): Promise<ProviderStatus> {
      const { invoke } = await import("@tauri-apps/api/core");
      return invoke<ProviderStatus>("detect_cli_bridge", { provider });
    },
    async run(provider, prompt, jsonSchema, model): Promise<string> {
      const { invoke } = await import("@tauri-apps/api/core");
      return invoke<string>("run_cli_bridge", {
        provider,
        prompt,
        jsonSchema,
        model: model ?? null,
      });
    },
  };
}

export function getAcpClientRunner(): AcpClientRunner | undefined {
  if (!isTauriRuntime()) return undefined;
  return {
    async detect(command): Promise<ProviderStatus> {
      const { invoke } = await import("@tauri-apps/api/core");
      return invoke<ProviderStatus>("detect_acp_agent", { command });
    },
    async prompt(command, prompt): Promise<string> {
      const { invoke } = await import("@tauri-apps/api/core");
      return invoke<string>("run_acp_agent", { command, prompt });
    },
  };
}

function isLocalProviderId(providerId: ProviderId): boolean {
  return providerId === "ollama" || providerId === "lmstudio";
}

/**
 * Routes local-model HTTP requests (localhost, LAN, Tailscale) through Rust in
 * Tauri builds so Tailscale IPs / MagicDNS hosts work without relaxing CSP or
 * hitting Ollama's cross-origin CORS restriction.
 */
const tauriLocalFetch: typeof fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const method = (init?.method ?? "GET").toUpperCase();
  const body = typeof init?.body === "string" ? init.body : undefined;
  const { invoke } = await import("@tauri-apps/api/core");
  let res: { status: number; body: string };
  try {
    res = await invoke<{ status: number; body: string }>("local_ai_fetch", {
      url,
      method,
      body: body ?? null,
      timeoutMs: method === "GET" ? 8_000 : 90_000,
    });
  } catch (err) {
    throw err instanceof Error ? err : new Error(typeof err === "string" ? err : String(err));
  }
  const safeStatus = res.status >= 200 && res.status <= 599 ? res.status : 502;
  const nullBodyStatus = safeStatus === 204 || safeStatus === 205 || safeStatus === 304;
  return new Response(nullBodyStatus ? null : res.body, {
    status: safeStatus,
    headers: { "content-type": "application/json" },
  });
};

export function buildProvider(providerId: ProviderId, config: AIConfig): AIProvider {
  return createProviderAdapter(providerId, config, {
    secrets: desktopSecrets,
    cliBridge: getCliBridgeRunner(),
    acp: getAcpClientRunner(),
    fetchImpl: isLocalProviderId(providerId) && isTauriRuntime() ? tauriLocalFetch : undefined,
  });
}

export async function verifyProviderConnection(
  providerId: ProviderId,
  config: AIConfig,
  overrideKey?: string,
): Promise<ProviderTestResult> {
  return testProviderConnection(providerId, config, {
    secrets: desktopSecrets,
    cliBridge: getCliBridgeRunner(),
    acp: getAcpClientRunner(),
    fetchImpl: isLocalProviderId(providerId) && isTauriRuntime() ? tauriLocalFetch : undefined,
    overrideKey,
  });
}
