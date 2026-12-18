import { VideoSettings } from "./LessonVideos.tsx";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  detectApiKeyProvider,
  formatModelLabel,
  PROVIDER_CATALOG,
  resolveDetectedModel,
  type AIConfig,
  type DetectedModelEntry,
  type ModelBrandId,
  type OptInBridgeId,
  type ProviderCatalogEntry,
  type ProviderId,
  type ProviderKind,
  type ProviderStatus,
} from "@kenning/ai";
import type { Pack } from "@kenning/core";
import type { Repository } from "@kenning/storage";
import {
  AlertCircleIcon,
  Button,
  CheckCircleIcon,
  ChevronDownIcon,
  ChevronUpDownIcon,
  DownloadIcon,
  Kbd,
  Markdown,
  MonitorIcon,
  MoonIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  Segmented,
  Select,
  ShieldCheckIcon,
  SunIcon,
  Switch,
  TerminalIcon,
  UploadIcon,
  useToast,
  WifiOffIcon,
  StatusBadge,
  type SelectGroup,
} from "@kenning/ui";
import {
  buildProvider,
  deleteApiKey,
  isTauriRuntime,
  loadDetectedModelsCache,
  saveDetectedModelsCache,
  storeApiKey,
  verifyProviderConnection,
} from "./aiRuntime.ts";
import {
  BrandGlyph,
  inferModelBrand,
  MiniBrandChip,
  ModelBrandChip,
  PROVIDER_TO_BRAND,
  ProviderLogoTile,
  RouteFlowDiagram,
} from "./ProviderBrandLogos.tsx";
import type { ResolvedTheme, ThemePreference } from "./theme.ts";
import {
  DEFAULT_UI_SCALE,
  formatUiScale,
  UI_SCALES,
  type UiScale,
} from "./scale.ts";
import {
  checkForAppUpdate,
  getAppVersion,
  relaunchApp,
  type UpdateCheckResult,
} from "./updater.ts";
import { DevSettingsPanel, type DevDiagnosticsInfo } from "./DevSettingsPanel.tsx";
import {
  buildSimulatedUpdateResult,
  DEFAULT_DEV_SETTINGS,
  type DevPersistScope,
  type DevSettingsState,
} from "./devSettings.ts";

type SettingsTabId = "ai" | "privacy" | "study" | "updates" | "dev";
type CatalogFilter = "all" | ProviderKind;

interface ProviderModelItem {
  id: string;
  label: string;
  meta: string;
  brand: ModelBrandId;
  custom?: boolean;
}

interface InlineFeedback {
  tone: "ok" | "error" | "warn" | "muted";
  text: string;
}

const IS_MAC =
  typeof navigator !== "undefined" &&
  /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);
const MOD_GLYPH = IS_MAC ? "⌘" : "Ctrl+";

const BRIDGE_IDS = new Set<ProviderId>(["claude-cli", "codex-cli", "antigravity-cli", "acp-agent"]);

function isBridgeId(id: ProviderId): id is OptInBridgeId {
  return BRIDGE_IDS.has(id);
}

function osKeychainLabel(): string {
  const nav = typeof navigator !== "undefined" ? `${navigator.platform} ${navigator.userAgent}` : "";
  if (/win/i.test(nav)) return "Windows Credential Manager";
  if (/mac/i.test(nav)) return "macOS Keychain";
  return "your OS keychain";
}

function EyeIcon({ open }: { open: boolean }) {
  return open ? (
    <svg width="15" height="15" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path d="M3 3l14 14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <path
        d="M8.5 8.6a2.3 2.3 0 0 0 2.9 2.9M5.2 6.5C3.5 7.7 2.4 9.2 2 10c1.4 2.8 4.4 5 8 5 1.4 0 2.7-.3 3.9-.9M8.3 5.2c.5-.1 1.1-.2 1.7-.2 3.6 0 6.6 2.2 8 5-.5 1-1.3 2-2.2 2.8"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  ) : (
    <svg width="15" height="15" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path
        d="M2 10c1.4-2.8 4.4-5 8-5s6.6 2.2 8 5c-1.4 2.8-4.4 5-8 5s-6.6-2.2-8-5z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <circle cx="10" cy="10" r="2.3" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

function ExternalLinkIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M6.5 3.5H4a1.5 1.5 0 0 0-1.5 1.5v7A1.5 1.5 0 0 0 4 13.5h7a1.5 1.5 0 0 0 1.5-1.5V9.5M9.5 2.5h4v4M13.2 2.8L7.5 8.5"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function KeyIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <circle cx="7" cy="10" r="3.4" stroke="currentColor" strokeWidth="1.6" />
      <path d="M10.4 10H17M14.5 10v2.5M17 10v2" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function getEffectiveDetectedModels(
  status?: ProviderStatus,
  cachedDetected?: DetectedModelEntry[],
): DetectedModelEntry[] | undefined {
  if (status?.detectedModels && status.detectedModels.length > 0) return status.detectedModels;
  if (cachedDetected && cachedDetected.length > 0) return cachedDetected;
  return undefined;
}

function getProviderModels(
  entry: ProviderCatalogEntry,
  config: AIConfig,
  status?: ProviderStatus,
  cachedDetected?: DetectedModelEntry[],
): ProviderModelItem[] {
  const map = new Map<string, ProviderModelItem>();
  const detectedModels = getEffectiveDetectedModels(status, cachedDetected);

  // 1. Live detected models with versioned display names (e.g. Claude CLI, Codex CLI, Antigravity CLI).
  if (detectedModels && detectedModels.length > 0) {
    for (const dm of detectedModels) {
      const label = dm.label?.trim() || formatModelLabel(dm.id, entry);
      map.set(dm.id, {
        id: dm.id,
        label,
        meta: dm.meta?.trim() || `${entry.vendor}, Detected`,
        brand: inferModelBrand(dm.id, entry.id),
      });
    }
  } else if (entry.kind === "local" && status?.models && status.models.length > 0) {
    // 1b. Live detected local server models (e.g. Ollama / LM Studio).
    for (const slug of status.models) {
      map.set(slug, {
        id: slug,
        label: slug,
        meta: "Detected locally",
        brand: inferModelBrand(slug, entry.id),
      });
    }
  }

  // 2. Curated versioned preset models when no live models were detected.
  if (map.size === 0) {
    for (const m of entry.presetModels) {
      if (!map.has(m.id)) {
        map.set(m.id, { id: m.id, label: m.label, meta: m.meta, brand: m.brand });
      }
    }
  }

  // 3. User-added custom model IDs (rendered with readable version numbers while preserving the slug).
  for (const customId of config.customModels?.[entry.id] ?? []) {
    const trimmed = customId.trim();
    if (trimmed && !map.has(trimmed)) {
      const label = formatModelLabel(trimmed, entry, detectedModels);
      map.set(trimmed, {
        id: trimmed,
        label,
        meta: label !== trimmed ? `Custom · ${trimmed}` : "Custom model ID",
        brand: inferModelBrand(trimmed, entry.id),
        custom: true,
      });
    }
  }

  // 4. Keep any previously saved model visible unless it is a CLI alias resolved to a live versioned model.
  const saved = config.models[entry.id]?.trim();
  if (saved && !map.has(saved)) {
    const resolved = resolveDetectedModel(saved, detectedModels);
    if (!resolved || !map.has(resolved.id)) {
      const label = formatModelLabel(saved, entry, detectedModels);
      map.set(saved, {
        id: saved,
        label,
        meta: label !== saved ? `Saved · ${saved}` : "Saved model",
        brand: inferModelBrand(saved, entry.id),
      });
    }
  }

  return Array.from(map.values());
}

function getSelectedModelId(
  entry: ProviderCatalogEntry,
  config: AIConfig,
  models: ProviderModelItem[],
  status?: ProviderStatus,
  cachedDetected?: DetectedModelEntry[],
): string {
  const detectedModels = getEffectiveDetectedModels(status, cachedDetected);
  const disabled = new Set(config.disabledModels?.[entry.id] ?? []);
  const saved = config.models[entry.id]?.trim();
  if (saved) {
    if (models.some((m) => m.id === saved)) return saved;
    const resolved = resolveDetectedModel(saved, detectedModels);
    if (resolved && models.some((m) => m.id === resolved.id)) return resolved.id;
    return saved;
  }
  const defaultDetected = resolveDetectedModel("default", detectedModels);
  if (defaultDetected && !disabled.has(defaultDetected.id) && models.some((m) => m.id === defaultDetected.id)) {
    return defaultDetected.id;
  }
  const firstEnabled = models.find((m) => !disabled.has(m.id));
  return firstEnabled?.id ?? models[0]?.id ?? entry.defaultModel;
}

export function SettingsView({
  config,
  onChange,
  singleKeyShortcuts = true,
  onSingleKeyShortcutsChange,
  theme = "system",
  resolvedTheme = "light",
  onThemeChange,
  uiScale = DEFAULT_UI_SCALE,
  onUiScaleChange,
  repo = null,
  onStudyDataChanged,
  onDetectedModels,
  devMode = import.meta.env.DEV,
  devSettings,
  devPersistScope = "global",
  onUpdateDevSettings,
  onResetAllDevSettings,
  devIconSyncStatus = null,
  activePack = null,
  devDiagnostics,
}: {
  config: AIConfig;
  onChange: (next: AIConfig) => void;
  singleKeyShortcuts?: boolean;
  onSingleKeyShortcutsChange?: (v: boolean) => void;
  theme?: ThemePreference;
  resolvedTheme?: ResolvedTheme;
  onThemeChange?: (next: ThemePreference) => void;
  uiScale?: UiScale;
  onUiScaleChange?: (next: UiScale) => void;
  repo?: Repository | null;
  onStudyDataChanged?: () => Promise<void>;
  onDetectedModels?: (updates: Partial<Record<ProviderId, DetectedModelEntry[]>>) => void;
  devMode?: boolean;
  devSettings?: DevSettingsState;
  devPersistScope?: DevPersistScope;
  onUpdateDevSettings?: (next: DevSettingsState, nextScope?: DevPersistScope) => void;
  onResetAllDevSettings?: () => void;
  devIconSyncStatus?: { tone: "ok" | "warn" | "muted"; text: string } | null;
  activePack?: Pack | null;
  devDiagnostics?: DevDiagnosticsInfo;
}) {
  const noAiId = useId();
  const noAiLabelId = useId();
  const privacyNoAiId = useId();
  const privacyNoAiLabelId = useId();
  const shortcutsId = useId();
  const shortcutsLabelId = useId();
  const shortcutsDescId = useId();
  const localPbqId = useId();
  const localPbqLabelId = useId();
  const localPbqDescId = useId();
  const tabBaseId = useId();

  const [activeTab, setActiveTab] = useState<SettingsTabId>("ai");
  const [statuses, setStatuses] = useState<Partial<Record<ProviderId, ProviderStatus>>>({});
  const [cachedDetected, setCachedDetected] = useState<Partial<Record<ProviderId, DetectedModelEntry[]>>>(() =>
    typeof loadDetectedModelsCache === "function" ? loadDetectedModelsCache() : {},
  );
  const [draftKeys, setDraftKeys] = useState<Partial<Record<ProviderId, string>>>({});
  const [showKey, setShowKey] = useState<Partial<Record<ProviderId, boolean>>>({});
  const [testingId, setTestingId] = useState<ProviderId | null>(null);
  const [removingId, setRemovingId] = useState<ProviderId | null>(null);
  const { pushError } = useToast();
  const [feedbackByProvider, setFeedbackByProvider] = useState<Partial<Record<ProviderId, InlineFeedback>>>({});
  const [confirmRemoveId, setConfirmRemoveId] = useState<ProviderId | null>(null);
  const [openDrawerId, setOpenDrawerId] = useState<ProviderId | null>(null);

  const [catalogOpen, setCatalogOpen] = useState(false);
  const [catalogFilter, setCatalogFilter] = useState<CatalogFilter>("all");
  const [catalogSearch, setCatalogSearch] = useState("");
  const [customModelOpen, setCustomModelOpen] = useState<Partial<Record<ProviderId, boolean>>>({});
  const [customModelDraft, setCustomModelDraft] = useState<Partial<Record<ProviderId, string>>>({});
  const [modelFilterByProvider, setModelFilterByProvider] = useState<Partial<Record<ProviderId, string>>>({});

  const [message, setMessage] = useState<string | null>(null);
  const [detecting, setDetecting] = useState(false);
  const [appVersion, setAppVersion] = useState<string>("…");
  const [updateState, setUpdateState] = useState<UpdateCheckResult | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [installProgress, setInstallProgress] = useState<number | null>(null);
  const [installedVersion, setInstalledVersion] = useState<string | null>(null);
  const [dataBusy, setDataBusy] = useState(false);
  const [dataFeedback, setDataFeedback] = useState<InlineFeedback | null>(null);
  const [confirmResetProgress, setConfirmResetProgress] = useState(false);
  const [fallbackDevSettings, setFallbackDevSettings] = useState<DevSettingsState>(DEFAULT_DEV_SETTINGS);
  const [fallbackDevScope, setFallbackDevScope] = useState<DevPersistScope>("global");
  const backupInputRef = useRef<HTMLInputElement | null>(null);

  const effectiveDevSettings = devSettings ?? fallbackDevSettings;
  const effectiveDevScope = devSettings ? devPersistScope : fallbackDevScope;
  const handleUpdateDevSettings = (next: DevSettingsState, nextScope?: DevPersistScope) => {
    if (onUpdateDevSettings) {
      onUpdateDevSettings(next, nextScope);
    } else {
      setFallbackDevSettings(next);
      if (nextScope) setFallbackDevScope(nextScope);
    }
  };
  const handleResetAllDevSettings = () => {
    if (onResetAllDevSettings) {
      onResetAllDevSettings();
    } else {
      setFallbackDevSettings(DEFAULT_DEV_SETTINGS);
      setFallbackDevScope("global");
    }
  };

  const configRef = useRef(config);
  configRef.current = config;
  const onDetectedModelsRef = useRef(onDetectedModels);
  onDetectedModelsRef.current = onDetectedModels;
  const detectRunIdRef = useRef(0);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const keyInputRefs = useRef<Partial<Record<ProviderId, HTMLInputElement | null>>>({});

  const keychainName = osKeychainLabel();
  const storageShort = isTauriRuntime() ? "Keychain" : "Session";
  const storageLong = isTauriRuntime() ? keychainName : "browser session memory";

  useEffect(() => {
    void getAppVersion().then(setAppVersion);
  }, []);

  const runDetectAll = useCallback(async (overrideConfig?: AIConfig) => {
    const runId = ++detectRunIdRef.current;
    const cfg = overrideConfig ?? configRef.current;
    if (cfg.noAiMode) {
      setDetecting(false);
      return [] as Array<readonly [ProviderId, ProviderStatus]>;
    }
    setDetecting(true);
    try {
      const entries = await Promise.all(
        PROVIDER_CATALOG.map(async (p) => {
          try {
            const adapter = buildProvider(p.id, cfg);
            const status = await adapter.detect();
            return [p.id, status] as const;
          } catch (err) {
            return [
              p.id,
              {
                available: false,
                detail: err instanceof Error ? err.message : "Could not inspect provider.",
              } satisfies ProviderStatus,
            ] as const;
          }
        }),
      );
      if (runId === detectRunIdRef.current) {
        setStatuses(Object.fromEntries(entries));
        const detectedUpdates: Partial<Record<ProviderId, DetectedModelEntry[]>> = {};
        for (const [id, st] of entries) {
          if (st.detectedModels && st.detectedModels.length > 0) {
            detectedUpdates[id] = st.detectedModels;
          }
        }
        if (Object.keys(detectedUpdates).length > 0) {
          setCachedDetected((prev) => ({ ...prev, ...detectedUpdates }));
          if (typeof saveDetectedModelsCache === "function") {
            saveDetectedModelsCache(detectedUpdates);
          }
          onDetectedModelsRef.current?.(detectedUpdates);
        }
      }
      return entries;
    } finally {
      if (runId === detectRunIdRef.current) {
        setDetecting(false);
      }
    }
  }, []);

  const checkNow = async () => {
    if (config.noAiMode) {
      setMessage("No-AI mode is active. Turn it off to check providers.");
      return;
    }
    const entries = await runDetectAll();
    const found = entries
      .filter(([, st]) => st.available)
      .map(([id]) => PROVIDER_CATALOG.find((p) => p.id === id)!.shortName);
    setMessage(
      found.length > 0 ? `Detected ${found.join(", ")}.` : "Checked all providers. None are running or configured yet.",
    );
  };

  const endpointSignature = `${config.noAiMode ? "off" : "on"}|${config.baseUrls.ollama ?? ""}|${config.baseUrls.lmstudio ?? ""}|${config.acpCommand ?? ""}`;
  const didMountRef = useRef(false);
  useEffect(() => {
    if (config.noAiMode) {
      didMountRef.current = true;
      return;
    }
    if (!didMountRef.current) {
      didMountRef.current = true;
      void runDetectAll();
      return;
    }
    const timer = window.setTimeout(() => {
      void runDetectAll();
    }, 600);
    return () => window.clearTimeout(timer);
  }, [endpointSignature, config.noAiMode, runDetectAll]);

  const isConfigured = useCallback(
    (entry: ProviderCatalogEntry): boolean => {
      if (entry.kind === "api_key") {
        return Boolean(statuses[entry.id]?.available || config.configuredProviders?.[entry.id]);
      }
      if (entry.kind === "local") {
        return Boolean(config.configuredProviders?.[entry.id] || config.activeProviderId === entry.id);
      }
      if (isBridgeId(entry.id)) {
        return Boolean(
          config.configuredProviders?.[entry.id] ||
            config.activeProviderId === entry.id ||
            config.bridgeOptIn[entry.id],
        );
      }
      return false;
    },
    [statuses, config.configuredProviders, config.activeProviderId, config.bridgeOptIn],
  );

  const configuredProviders = useMemo(
    () => PROVIDER_CATALOG.filter((p) => isConfigured(p)),
    [isConfigured],
  );

  const unconfiguredProviders = useMemo(
    () => PROVIDER_CATALOG.filter((p) => !isConfigured(p)),
    [isConfigured],
  );

  const enabledConfiguredProviders = useMemo(
    () => configuredProviders.filter((p) => !config.disabledProviders?.[p.id]),
    [configuredProviders, config.disabledProviders],
  );

  const activeEntry = useMemo(() => {
    if (config.noAiMode || !config.activeProviderId) return null;
    if (config.disabledProviders?.[config.activeProviderId]) return null;
    return PROVIDER_CATALOG.find((p) => p.id === config.activeProviderId) ?? null;
  }, [config.noAiMode, config.activeProviderId, config.disabledProviders]);

  const filteredCatalog = useMemo(() => {
    const q = catalogSearch.trim().toLowerCase();
    return unconfiguredProviders.filter((p) => {
      if (catalogFilter !== "all" && p.kind !== catalogFilter) return false;
      if (!q) return true;
      const detected = getEffectiveDetectedModels(statuses[p.id], cachedDetected[p.id]) ?? [];
      return (
        p.shortName.toLowerCase().includes(q) ||
        p.name.toLowerCase().includes(q) ||
        p.vendor.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        p.presetModels.some((m) => m.label.toLowerCase().includes(q) || m.id.toLowerCase().includes(q)) ||
        detected.some((m) => (m.label ?? "").toLowerCase().includes(q) || m.id.toLowerCase().includes(q))
      );
    });
  }, [unconfiguredProviders, catalogFilter, catalogSearch, statuses, cachedDetected]);

  const effectiveCatalogOpen = configuredProviders.length === 0 || catalogOpen;

  // Non-destructive No-AI master lock: preserves activeProviderId and all switches.
  const toggleNoAi = (next: boolean) => {
    const nextActive =
      !next && !config.activeProviderId && enabledConfiguredProviders.length > 0
        ? enabledConfiguredProviders[0]!.id
        : config.activeProviderId;
    onChange({
      ...config,
      noAiMode: next,
      activeProviderId: nextActive,
    });
    setMessage(next ? "No-AI mode enabled. Saved keys and switches are preserved." : "No-AI mode turned off.");
  };

  const activateProvider = (entry: ProviderCatalogEntry) => {
    const nextDisabled = { ...(config.disabledProviders ?? {}) };
    delete nextDisabled[entry.id];
    const nextConfigured = { ...(config.configuredProviders ?? {}), [entry.id]: true };
    const nextModels = { ...config.models };
    if (!nextModels[entry.id]) {
      const models = getProviderModels(entry, config, statuses[entry.id], cachedDetected[entry.id]);
      nextModels[entry.id] = getSelectedModelId(entry, config, models, statuses[entry.id], cachedDetected[entry.id]);
    }
    onChange({
      ...config,
      noAiMode: false,
      activeProviderId: entry.id,
      disabledProviders: nextDisabled,
      configuredProviders: nextConfigured,
      models: nextModels,
    });
    setMessage(`Now routing AI requests through ${entry.shortName}.`);
  };

  const toggleProviderEnabled = (entry: ProviderCatalogEntry, enabled: boolean) => {
    const nextDisabled = { ...(config.disabledProviders ?? {}) };
    if (enabled) {
      delete nextDisabled[entry.id];
      const nextActive = config.activeProviderId ?? entry.id;
      onChange({
        ...config,
        disabledProviders: nextDisabled,
        activeProviderId: nextActive,
      });
      setMessage(`Enabled ${entry.shortName}.`);
    } else {
      nextDisabled[entry.id] = true;
      let nextActive = config.activeProviderId;
      if (nextActive === entry.id) {
        const fallback = configuredProviders.find((p) => p.id !== entry.id && !nextDisabled[p.id]);
        nextActive = fallback?.id ?? null;
      }
      onChange({
        ...config,
        disabledProviders: nextDisabled,
        activeProviderId: nextActive,
      });
      setMessage(`Disabled ${entry.shortName}. Key stays saved.`);
    }
  };

  const handleHeroSwitch = (composite: string) => {
    const idx = composite.indexOf("::");
    if (idx === -1) return;
    const providerId = composite.slice(0, idx) as ProviderId;
    const modelId = composite.slice(idx + 2);
    const entry = PROVIDER_CATALOG.find((p) => p.id === providerId);
    if (!entry) return;
    const nextDisabled = { ...(config.disabledProviders ?? {}) };
    delete nextDisabled[providerId];
    onChange({
      ...config,
      noAiMode: false,
      activeProviderId: providerId,
      disabledProviders: nextDisabled,
      models: { ...config.models, [providerId]: modelId },
    });
    const modelLabel =
      getProviderModels(entry, config, statuses[entry.id], cachedDetected[entry.id]).find((m) => m.id === modelId)
        ?.label ?? formatModelLabel(modelId, entry, getEffectiveDetectedModels(statuses[entry.id], cachedDetected[entry.id]));
    setMessage(`Switched active model to ${modelLabel} on ${entry.shortName}.`);
  };

  const handleSaveApiKey = async (entry: ProviderCatalogEntry) => {
    const raw = (draftKeys[entry.id] ?? "").trim();
    if (!raw) return;
    setTestingId(entry.id);
    setFeedbackByProvider((prev) => ({
      ...prev,
      [entry.id]: {
        tone: "muted",
        text: config.noAiMode ? `Saving key in ${storageLong}…` : `Verifying key with ${entry.shortName}…`,
      },
    }));
    try {
      const check = config.noAiMode
        ? { ok: false, status: "unavailable" as const, latencyMs: 0, detail: "No-AI mode is active" }
        : await verifyProviderConnection(entry.id, config, raw);
      if (check.status === "auth_error") {
        // Keep the typed draft intact so the user can fix it without re-pasting.
        setFeedbackByProvider((prev) => ({
          ...prev,
          [entry.id]: { tone: "error", text: check.detail },
        }));
        return;
      }

      await storeApiKey(entry.id, raw);
      setDraftKeys((prev) => ({ ...prev, [entry.id]: "" }));
      setShowKey((prev) => ({ ...prev, [entry.id]: false }));
      setConfirmRemoveId(null);

      const nextDisabled = { ...(config.disabledProviders ?? {}) };
      delete nextDisabled[entry.id];
      const nextConfigured = { ...(config.configuredProviders ?? {}), [entry.id]: true };
      const nextModels = { ...config.models };
      if (!nextModels[entry.id]) {
        nextModels[entry.id] = entry.defaultModel;
      }
      const nextConfig: AIConfig = {
        ...config,
        configuredProviders: nextConfigured,
        disabledProviders: nextDisabled,
        models: nextModels,
        activeProviderId: config.noAiMode ? config.activeProviderId ?? entry.id : entry.id,
      };
      onChange(nextConfig);

      if (check.status === "ok") {
        setFeedbackByProvider((prev) => ({
          ...prev,
          [entry.id]: {
            tone: "ok",
            text: `Verified in ${check.latencyMs}ms. Key saved in ${storageLong}.`,
          },
        }));
        setMessage(`Connected ${entry.shortName} and saved key in ${storageLong}.`);
      } else {
        setFeedbackByProvider((prev) => ({
          ...prev,
          [entry.id]: {
            tone: "muted",
            text: `Saved in ${storageLong}. Live check skipped (${check.detail}).`,
          },
        }));
        setMessage(`Saved ${entry.shortName} key in ${storageLong}.`);
      }
      await runDetectAll(nextConfig);
    } catch (err) {
      setFeedbackByProvider((prev) => ({
        ...prev,
        [entry.id]: {
          tone: "error",
          text: err instanceof Error ? err.message : `Could not save key in ${storageLong}.`,
        },
      }));
    } finally {
      setTestingId(null);
    }
  };

  const handleTestExisting = async (entry: ProviderCatalogEntry) => {
    if (config.noAiMode) {
      setFeedbackByProvider((prev) => ({
        ...prev,
        [entry.id]: { tone: "warn", text: "No-AI mode is active. Turn it off to test connections." },
      }));
      return;
    }
    setTestingId(entry.id);
    setFeedbackByProvider((prev) => ({
      ...prev,
      [entry.id]: { tone: "muted", text: `Testing connection to ${entry.shortName}…` },
    }));
    try {
      const check = await verifyProviderConnection(entry.id, config);
      if (check.status === "ok") {
        setFeedbackByProvider((prev) => ({
          ...prev,
          [entry.id]: {
            tone: "ok",
            text: /\(\d+\s*ms\)/.test(check.detail)
              ? check.detail
              : `${check.detail} (${check.latencyMs} ms)`,
          },
        }));
      } else if (check.status === "auth_error") {
        setFeedbackByProvider((prev) => ({
          ...prev,
          [entry.id]: { tone: "error", text: check.detail },
        }));
      } else {
        setFeedbackByProvider((prev) => ({
          ...prev,
          [entry.id]: { tone: "warn", text: check.detail },
        }));
      }
      await runDetectAll();
    } catch (err) {
      setFeedbackByProvider((prev) => ({
        ...prev,
        [entry.id]: {
          tone: "error",
          text: err instanceof Error ? err.message : `Could not test ${entry.shortName}.`,
        },
      }));
    } finally {
      setTestingId(null);
    }
  };

  const handleSwitchMismatchedKey = (fromId: ProviderId, toId: ProviderId) => {
    const val = (draftKeys[fromId] ?? "").trim();
    const target = PROVIDER_CATALOG.find((p) => p.id === toId);
    if (!target) return;
    setDraftKeys((prev) => ({ ...prev, [fromId]: "", [toId]: val }));
    setFeedbackByProvider((prev) => ({ ...prev, [fromId]: undefined }));
    if (!isConfigured(target)) {
      setCatalogOpen(true);
      setCatalogFilter("all");
      setCatalogSearch("");
    }
    setOpenDrawerId(toId);
    setMessage(`Moved key draft to ${target.shortName}. Click Save & connect to finish.`);
    window.setTimeout(() => {
      keyInputRefs.current[toId]?.focus();
    }, 30);
  };

  const handleRemoveProvider = async (entry: ProviderCatalogEntry) => {
    if (removingId) return;
    setRemovingId(entry.id);
    try {
      try {
        if (entry.kind === "api_key") {
          await deleteApiKey(entry.id);
        }
      } catch (err) {
        setFeedbackByProvider((prev) => ({
          ...prev,
          [entry.id]: {
            tone: "error",
            text: err instanceof Error ? err.message : `Could not remove key from ${storageLong}.`,
          },
        }));
        return;
      }
      const nextConfigured = { ...(config.configuredProviders ?? {}) };
      delete nextConfigured[entry.id];
      const nextDisabled = { ...(config.disabledProviders ?? {}) };
      delete nextDisabled[entry.id];
      const nextBridge = { ...config.bridgeOptIn };
      if (isBridgeId(entry.id)) {
        nextBridge[entry.id] = false;
      }

      let nextActive = config.activeProviderId;
      if (nextActive === entry.id) {
        const fallback = configuredProviders.find(
          (p) => p.id !== entry.id && !nextDisabled[p.id] && (p.kind !== "api_key" || statuses[p.id]?.available),
        );
        nextActive = fallback?.id ?? null;
      }

      const nextConfig: AIConfig = {
        ...config,
        configuredProviders: nextConfigured,
        disabledProviders: nextDisabled,
        bridgeOptIn: nextBridge,
        activeProviderId: nextActive,
      };
      onChange(nextConfig);
      setConfirmRemoveId(null);
      setFeedbackByProvider((prev) => ({ ...prev, [entry.id]: undefined }));
      if (openDrawerId === entry.id) {
        setOpenDrawerId(null);
      }
      setMessage(
        entry.kind === "api_key"
          ? `Removed ${entry.shortName} key from ${storageLong}.`
          : `Disconnected ${entry.shortName}.`,
      );
      await runDetectAll(nextConfig);
    } finally {
      setRemovingId(null);
    }
  };

  const selectModel = (entry: ProviderCatalogEntry, modelId: string) => {
    const currentDisabled = config.disabledModels?.[entry.id] ?? [];
    const nextDisabledForProvider = currentDisabled.filter((id) => id !== modelId);
    onChange({
      ...config,
      models: { ...config.models, [entry.id]: modelId },
      disabledModels: {
        ...(config.disabledModels ?? {}),
        [entry.id]: nextDisabledForProvider,
      },
    });
  };

  const toggleModelEnabled = (
    entry: ProviderCatalogEntry,
    modelId: string,
    enabled: boolean,
    allModels: ProviderModelItem[],
  ) => {
    const currentDisabled = new Set(config.disabledModels?.[entry.id] ?? []);
    if (enabled) {
      currentDisabled.delete(modelId);
    } else {
      const enabledCount = allModels.filter((m) => !currentDisabled.has(m.id)).length;
      if (enabledCount <= 1) return; // Always keep at least one model enabled.
      currentDisabled.add(modelId);
    }
    const nextDisabledList = Array.from(currentDisabled);
    const nextModels = { ...config.models };
    if (!enabled && getSelectedModelId(entry, config, allModels, statuses[entry.id], cachedDetected[entry.id]) === modelId) {
      const fallback = allModels.find((m) => !currentDisabled.has(m.id));
      if (fallback) {
        nextModels[entry.id] = fallback.id;
      }
    }
    onChange({
      ...config,
      models: nextModels,
      disabledModels: {
        ...(config.disabledModels ?? {}),
        [entry.id]: nextDisabledList,
      },
    });
  };

  const handleAddCustomModel = (entry: ProviderCatalogEntry) => {
    const slug = (customModelDraft[entry.id] ?? "").trim();
    if (!slug) return;
    const existing = config.customModels?.[entry.id] ?? [];
    const nextList = existing.includes(slug) ? existing : [...existing, slug];
    const nextDisabled = (config.disabledModels?.[entry.id] ?? []).filter((id) => id !== slug);
    onChange({
      ...config,
      customModels: { ...(config.customModels ?? {}), [entry.id]: nextList },
      disabledModels: { ...(config.disabledModels ?? {}), [entry.id]: nextDisabled },
      models: { ...config.models, [entry.id]: slug },
    });
    setCustomModelDraft((prev) => ({ ...prev, [entry.id]: "" }));
    setCustomModelOpen((prev) => ({ ...prev, [entry.id]: false }));
    setMessage(`Added custom model ${slug} to ${entry.shortName}.`);
  };

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true);
    setInstalledVersion(null);
    try {
      if (devMode && effectiveDevSettings.simulatedUpdate !== "off") {
        const simulated = buildSimulatedUpdateResult(effectiveDevSettings.simulatedUpdate, appVersion);
        if (simulated) {
          setUpdateState(simulated);
          return;
        }
      }
      const res = await checkForAppUpdate();
      setUpdateState(res);
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleInstallUpdate = async () => {
    if (!updateState || updateState.status !== "available") return;
    setInstallingUpdate(true);
    setInstallProgress(0);
    try {
      await updateState.downloadAndInstall((pct) => setInstallProgress(pct));
      setInstalledVersion(updateState.version);
    } catch (err) {
      setUpdateState({
        status: "error",
        currentVersion: updateState.currentVersion,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setInstallingUpdate(false);
    }
  };

  const handleExportBackup = async () => {
    if (!repo?.exportSnapshot) return;
    setDataBusy(true);
    setDataFeedback(null);
    try {
      const snapshot = await repo.exportSnapshot();
      const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const stamp = new Date().toISOString().slice(0, 10);
      a.download = `kenning-backup-${stamp}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 5_000);
      setDataFeedback({ tone: "ok", text: `Exported study backup (kenning-backup-${stamp}.json).` });
    } catch (err) {
      setDataFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : "Could not export study backup.",
      });
    } finally {
      setDataBusy(false);
    }
  };

  const handleRestoreBackup = async (file: File) => {
    if (!repo?.importSnapshot) return;
    setDataBusy(true);
    setDataFeedback(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Record<string, unknown>;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("Backup file is not a valid Kenning JSON snapshot.");
      }
      if (parsed.format && parsed.format !== "kenning.backup.v1") {
        throw new Error(`Unsupported backup format: ${String(parsed.format)}`);
      }
      const counts = await repo.importSnapshot(parsed);
      await onStudyDataChanged?.();
      setDataFeedback({
        tone: "ok",
        text: `Restored ${counts.responses} answers, ${counts.mastery} objective scores, ${counts.reviews} review cards, and ${counts.examSessions} exam sessions.`,
      });
    } catch (err) {
      setDataFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : "Could not restore backup file.",
      });
    } finally {
      setDataBusy(false);
      if (backupInputRef.current) backupInputRef.current.value = "";
    }
  };

  const handleResetProgress = async () => {
    if (!repo?.resetStudyProgress) return;
    setDataBusy(true);
    setDataFeedback(null);
    try {
      await repo.resetStudyProgress();
      setConfirmResetProgress(false);
      await onStudyDataChanged?.();
      setDataFeedback({
        tone: "ok",
        text: "Cleared all study history, mastery scores, review schedules, and exam simulations. Installed packs were kept.",
      });
    } catch (err) {
      setDataFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : "Could not reset study progress.",
      });
    } finally {
      setDataBusy(false);
    }
  };

  const activeLocalHostScope = (() => {
    if (!activeEntry || activeEntry.kind !== "local") return null;
    const raw = (config.baseUrls[activeEntry.id] || activeEntry.defaultBaseUrl || "").trim();
    try {
      const host = new URL(raw).hostname.toLowerCase();
      if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]" || host.endsWith(".localhost")) {
        return "localhost" as const;
      }
      if (host.endsWith(".ts.net") || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host) || host.startsWith("fd7a:115c:a1e0:") || host.startsWith("[fd7a:115c:a1e0:")) {
        return "tailscale" as const;
      }
      return "lan" as const;
    } catch {
      return "localhost" as const;
    }
  })();

  // Hero state derived values
  const heroTitle = config.noAiMode
    ? "No-AI mode is active"
    : activeEntry
      ? `Routing through ${activeEntry.shortName}`
      : "No AI data leaves this computer";

  const heroSub = config.noAiMode
    ? "All AI network and CLI calls are blocked. Saved keys and switches stay intact."
    : !activeEntry
      ? "No AI provider connected. Pick one below when you want the tutor or AI grading."
      : activeEntry.kind === "local"
        ? activeLocalHostScope === "tailscale"
          ? "Runs on your Tailscale host. Prompts stay inside your tailnet and never go to a cloud AI vendor."
          : activeLocalHostScope === "lan"
            ? "Runs on your local network host. Prompts stay off third-party cloud APIs."
            : "Runs locally on this computer. Prompts and answers stay on your machine."
        : activeEntry.kind === "api_key"
          ? `Tutor questions and explanations go to ${activeEntry.vendor} via your own key.`
          : "Tutor questions run via your signed-in tool in an empty folder under your own plan.";

  const routeMode: "offline" | "local" | "cloud" =
    config.noAiMode || !activeEntry ? "offline" : activeEntry.kind === "local" ? "local" : "cloud";
  const routeMid =
    config.noAiMode
      ? "Blocked"
      : !activeEntry
        ? "Offline"
        : activeEntry.kind === "local"
          ? activeLocalHostScope === "tailscale"
            ? "Tailscale"
            : activeLocalHostScope === "lan"
              ? "Local network"
              : "localhost"
          : activeEntry.kind === "api_key"
            ? storageShort
            : "Sandboxed";
  const routeTarget = config.noAiMode || !activeEntry ? "Offline only" : activeEntry.shortName;

  // Cross-provider grouped switcher options (Group 3)
  const heroSwitcherGroups = useMemo(() => {
    if (config.noAiMode) return [];
    return enabledConfiguredProviders
      .map((entry) => {
        const models = getProviderModels(entry, config, statuses[entry.id], cachedDetected[entry.id]);
        const disabledSet = new Set(config.disabledModels?.[entry.id] ?? []);
        const enabledModels = models.filter((m) => !disabledSet.has(m.id));
        return { entry, models: enabledModels.length > 0 ? enabledModels : models };
      })
      .filter((g) => g.models.length > 0);
  }, [config, enabledConfiguredProviders, statuses, cachedDetected]);

  const heroSelectValue = activeEntry
    ? `${activeEntry.id}::${getSelectedModelId(
        activeEntry,
        config,
        getProviderModels(activeEntry, config, statuses[activeEntry.id], cachedDetected[activeEntry.id]),
        statuses[activeEntry.id],
        cachedDetected[activeEntry.id],
      )}`
    : "";

  const heroSelectOptions = useMemo<Array<SelectGroup<string>>>(() => {
    return heroSwitcherGroups.map(({ entry, models }) => ({
      label: entry.shortName,
      leading: <BrandGlyph brand={PROVIDER_TO_BRAND[entry.id]} size={13} />,
      options: models.map((m) => ({
        value: `${entry.id}::${m.id}`,
        label: m.label,
        textValue: `${entry.shortName} ${m.label} ${m.id}`,
        leading: <BrandGlyph brand={m.brand} size={14} />,
        meta: m.meta.includes(",") ? m.meta.split(",").slice(1).join(",").trim() : m.meta,
      })),
    }));
  }, [heroSwitcherGroups]);

  const heroModelCount = useMemo(
    () => heroSwitcherGroups.reduce((sum, g) => sum + g.models.length, 0),
    [heroSwitcherGroups],
  );

  const heroSelectedBrand = useMemo(() => {
    if (!activeEntry) return null;
    const models = getProviderModels(activeEntry, config, statuses[activeEntry.id], cachedDetected[activeEntry.id]);
    const selectedId = getSelectedModelId(activeEntry, config, models, statuses[activeEntry.id], cachedDetected[activeEntry.id]);
    return models.find((m) => m.id === selectedId)?.brand ?? inferModelBrand(selectedId, activeEntry.id);
  }, [activeEntry, config, statuses, cachedDetected]);

  const tabs: Array<{ id: SettingsTabId; label: string; count?: number }> = [
    { id: "ai", label: "AI & providers", count: enabledConfiguredProviders.length },
    { id: "privacy", label: "Privacy & data" },
    { id: "study", label: "Study & keyboard" },
    { id: "updates", label: "App & updates" },
    ...(devMode ? [{ id: "dev" as const, label: "Developer" }] : []),
  ];

  const handleTabKeyDown = (e: React.KeyboardEvent, idx: number) => {
    let nextIdx = idx;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % tabs.length;
    else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = tabs.length - 1;
    else return;
    e.preventDefault();
    const nextTab = tabs[nextIdx]!;
    setActiveTab(nextTab.id);
    tabRefs.current[nextIdx]?.focus();
  };

  const renderProviderRow = (entry: ProviderCatalogEntry, configuredSection: boolean) => {
    const st = statuses[entry.id];
    const cached = cachedDetected[entry.id];
    const isOpen = openDrawerId === entry.id;
    const isDisabled = Boolean(config.disabledProviders?.[entry.id]);
    const isActive = !config.noAiMode && !isDisabled && config.activeProviderId === entry.id;
    const isPaused = configuredSection && config.noAiMode;
    const hasSavedKey = entry.kind === "api_key" && Boolean(st?.available || config.configuredProviders?.[entry.id]);
    const bridgeId = isBridgeId(entry.id) ? entry.id : null;
    const optedIn = bridgeId ? Boolean(config.bridgeOptIn[bridgeId]) : true;
    const isBusy = testingId === entry.id;

    const models = getProviderModels(entry, config, st, cached);
    const selectedModelId = getSelectedModelId(entry, config, models, st, cached);
    const selectedModel = models.find((m) => m.id === selectedModelId);
    const disabledModelsSet = new Set(config.disabledModels?.[entry.id] ?? []);
    const enabledModelCount = models.filter((m) => !disabledModelsSet.has(m.id)).length;

    const draftVal = draftKeys[entry.id] ?? "";
    const mismatchId = entry.kind === "api_key" ? detectApiKeyProvider(draftVal) : null;
    const mismatchEntry =
      mismatchId && mismatchId !== entry.id
        ? PROVIDER_CATALOG.find((p) => p.id === mismatchId) ?? null
        : null;
    const inlineFeedback = feedbackByProvider[entry.id];

    const modelFilter = (modelFilterByProvider[entry.id] ?? "").trim().toLowerCase();
    const visibleModels = modelFilter
      ? models.filter(
          (m) => m.label.toLowerCase().includes(modelFilter) || m.id.toLowerCase().includes(modelFilter),
        )
      : models;

    let statusTag: { label: string; tone: "active" | "ready" | "muted" } | null = null;
    if (isPaused) {
      statusTag = { label: "Paused", tone: "muted" };
    } else if (isActive) {
      statusTag = { label: "In use", tone: "active" };
    } else if (configuredSection && isDisabled) {
      statusTag = { label: "Disabled", tone: "muted" };
    } else if (configuredSection && st?.available) {
      statusTag = { label: "Ready", tone: "ready" };
    } else if (!configuredSection && st?.available) {
      statusTag = { label: entry.kind === "local" ? "Detected locally" : "Detected", tone: "ready" };
    } else if (configuredSection) {
      statusTag = {
        label: entry.kind === "local" ? "Not running" : "Configured",
        tone: "muted",
      };
    }

    const subtitleText = configuredSection
      ? `${selectedModel?.label ?? selectedModelId}, ${entry.kindLabel}`
      : `${entry.vendor}, ${entry.kindLabel}`;

    const drawerId = `provider-drawer-${entry.id}`;

    return (
      <article
        key={entry.id}
        className={`st-p-row ${isOpen ? "is-open" : ""} ${configuredSection && isDisabled ? "is-disabled" : ""}`}
      >
        <div className="st-p-summary">
          <button
            type="button"
            className="st-p-trigger"
            aria-expanded={isOpen}
            aria-controls={drawerId}
            onClick={() => {
              setConfirmRemoveId(null);
              setOpenDrawerId(isOpen ? null : entry.id);
            }}
          >
            <ProviderLogoTile providerId={entry.id} />
            <span className="st-p-meta">
              <span className="st-p-name-line">
                <span className="st-p-name">{entry.shortName}</span>
                {statusTag && (
                  <span
                    className={`st-p-tag ${
                      statusTag.tone === "active" ? "is-active" : statusTag.tone === "ready" ? "is-ready" : ""
                    }`}
                  >
                    {statusTag.label}
                  </span>
                )}
              </span>
              <span className="st-p-sub">{subtitleText}</span>
            </span>
          </button>

          <div className="st-p-actions">
            {configuredSection ? (
              <>
                {!isActive && !isDisabled && !config.noAiMode && (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={Boolean(bridgeId) && !optedIn}
                    onClick={() => activateProvider(entry)}
                  >
                    Use
                  </Button>
                )}
                <Switch
                  checked={!isDisabled}
                  disabled={config.noAiMode}
                  label={`Enable ${entry.shortName}`}
                  onChange={(enabled) => toggleProviderEnabled(entry, enabled)}
                />
              </>
            ) : entry.kind === "local" && st?.available && !config.noAiMode ? (
              <Button variant="secondary" size="sm" onClick={() => activateProvider(entry)}>
                Connect
              </Button>
            ) : (
              <Button
                variant="quiet"
                size="sm"
                onClick={() => {
                  setConfirmRemoveId(null);
                  setOpenDrawerId(isOpen ? null : entry.id);
                }}
              >
                {isOpen ? "Close" : "Set up"}
              </Button>
            )}
            <button
              type="button"
              className="st-p-chevron"
              aria-label={`${isOpen ? "Collapse" : "Expand"} ${entry.shortName}`}
              aria-expanded={isOpen}
              aria-controls={drawerId}
              onClick={() => {
                setConfirmRemoveId(null);
                setOpenDrawerId(isOpen ? null : entry.id);
              }}
            >
              <ChevronDownIcon size={15} />
            </button>
          </div>
        </div>

        {isOpen && (
          <div id={drawerId} className="st-p-drawer">
            <div className="st-drawer-brand-bar">
              <span className="st-drawer-brand-owner">
                <span>{entry.vendor}</span>
                <span className="st-drawer-brand-sep" aria-hidden="true">
                  /
                </span>
                <span>{entry.kindLabel}</span>
              </span>
              <a
                className="st-drawer-portal-link"
                href={entry.portalUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                <span>{entry.portalLabel}</span>
                <ExternalLinkIcon />
              </a>
            </div>

            {entry.kind === "api_key" && (
              <div className="st-field-group">
                <label className="st-field-label" htmlFor={`key-input-${entry.id}`}>
                  <span>API key</span>
                  <span className="st-field-hint">
                    {hasSavedKey ? `Saved in ${storageLong}` : `Stored in ${storageLong}`}
                  </span>
                </label>
                <div className="st-key-row">
                  <div className="st-key-input-wrap">
                    <input
                      ref={(el) => {
                        keyInputRefs.current[entry.id] = el;
                      }}
                      id={`key-input-${entry.id}`}
                      type={showKey[entry.id] ? "text" : "password"}
                      className="st-field-input mono"
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={
                        hasSavedKey
                          ? `Saved in ${storageShort} (paste a new key to replace)`
                          : entry.keyPlaceholder ?? "Paste API key…"
                      }
                      value={draftVal}
                      onChange={(e) => {
                        setDraftKeys((prev) => ({ ...prev, [entry.id]: e.target.value }));
                        if (feedbackByProvider[entry.id]?.tone === "error") {
                          setFeedbackByProvider((prev) => ({ ...prev, [entry.id]: undefined }));
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && draftVal.trim() && !isBusy) {
                          e.preventDefault();
                          void handleSaveApiKey(entry);
                        }
                      }}
                    />
                    {draftVal.length > 0 && (
                      <button
                        type="button"
                        className="st-key-eye-btn"
                        aria-label={showKey[entry.id] ? "Hide API key draft" : "Show API key draft"}
                        aria-pressed={Boolean(showKey[entry.id])}
                        onClick={() =>
                          setShowKey((prev) => ({ ...prev, [entry.id]: !prev[entry.id] }))
                        }
                      >
                        <EyeIcon open={Boolean(showKey[entry.id])} />
                      </button>
                    )}
                  </div>
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={!draftVal.trim() || isBusy}
                    onClick={() => void handleSaveApiKey(entry)}
                  >
                    {isBusy ? "Testing…" : hasSavedKey ? "Update key" : "Save & connect"}
                  </Button>
                  {hasSavedKey && !draftVal.trim() && (
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={isBusy}
                      onClick={() => void handleTestExisting(entry)}
                    >
                      {isBusy ? "Testing…" : "Test"}
                    </Button>
                  )}
                </div>

                {mismatchEntry && (
                  <div className="st-status-strip is-warn" role="alert">
                    <span className="st-status-strip-left">
                      <AlertCircleIcon size={15} />
                      <span>That key prefix belongs to {mismatchEntry.shortName}.</span>
                    </span>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => handleSwitchMismatchedKey(entry.id, mismatchEntry.id)}
                    >
                      Switch to {mismatchEntry.shortName}
                    </Button>
                  </div>
                )}

                {inlineFeedback && (
                  <div
                    className={`st-status-strip is-${inlineFeedback.tone}`}
                    role={inlineFeedback.tone === "error" ? "alert" : "status"}
                  >
                    <span className="st-status-strip-left">
                      {inlineFeedback.tone === "ok" ? (
                        <CheckCircleIcon size={15} />
                      ) : (
                        <AlertCircleIcon size={15} />
                      )}
                      <span>{inlineFeedback.text}</span>
                    </span>
                  </div>
                )}
              </div>
            )}

            {entry.kind === "local" && (
              <div className="st-field-group">
                <label className="st-field-label" htmlFor={`url-input-${entry.id}`}>
                  <span>Server URL</span>
                  <span className="st-field-hint">
                    {st?.available
                      ? `Running (${st.models?.length ?? 0} models detected)`
                      : st?.detail ?? "Localhost, LAN, or Tailscale (100.x.y.z / *.ts.net)"}
                  </span>
                </label>
                <div className="st-key-row">
                  <input
                    id={`url-input-${entry.id}`}
                    className="st-field-input mono"
                    placeholder={entry.defaultBaseUrl}
                    value={config.baseUrls[entry.id] ?? ""}
                    onChange={(e) =>
                      onChange({
                        ...config,
                        baseUrls: { ...config.baseUrls, [entry.id]: e.target.value },
                      })
                    }
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={isBusy}
                    onClick={() => void handleTestExisting(entry)}
                  >
                    {isBusy ? "Checking…" : "Test server"}
                  </Button>
                </div>
                {inlineFeedback && (
                  <div
                    className={`st-status-strip is-${inlineFeedback.tone}`}
                    role={inlineFeedback.tone === "error" ? "alert" : "status"}
                  >
                    <span className="st-status-strip-left">
                      {inlineFeedback.tone === "ok" ? (
                        <CheckCircleIcon size={15} />
                      ) : (
                        <AlertCircleIcon size={15} />
                      )}
                      <span>{inlineFeedback.text}</span>
                    </span>
                  </div>
                )}
              </div>
            )}

            {entry.kind === "acp" && (
              <div className="st-field-group">
                <label className="st-field-label" htmlFor="acp-command-input">
                  <span>ACP agent command</span>
                  <span className="st-field-hint">Launched in an empty temp folder</span>
                </label>
                <div className="st-key-row">
                  <input
                    id="acp-command-input"
                    className="st-field-input mono"
                    placeholder="opencode acp (or goose acp)"
                    value={config.acpCommand ?? ""}
                    onChange={(e) => onChange({ ...config, acpCommand: e.target.value })}
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={isBusy}
                    onClick={() => void handleTestExisting(entry)}
                  >
                    {isBusy ? "Checking…" : "Test command"}
                  </Button>
                </div>
                {inlineFeedback && (
                  <div
                    className={`st-status-strip is-${inlineFeedback.tone}`}
                    role={inlineFeedback.tone === "error" ? "alert" : "status"}
                  >
                    <span className="st-status-strip-left">
                      {inlineFeedback.tone === "ok" ? (
                        <CheckCircleIcon size={15} />
                      ) : (
                        <AlertCircleIcon size={15} />
                      )}
                      <span>{inlineFeedback.text}</span>
                    </span>
                  </div>
                )}
              </div>
            )}

            {bridgeId && (
              <label className="st-check-row">
                <input
                  type="checkbox"
                  checked={optedIn}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    const nextConfigured = { ...(config.configuredProviders ?? {}) };
                    if (checked) nextConfigured[bridgeId] = true;
                    onChange({
                      ...config,
                      bridgeOptIn: { ...config.bridgeOptIn, [bridgeId]: checked },
                      configuredProviders: nextConfigured,
                      activeProviderId:
                        !checked && config.activeProviderId === bridgeId ? null : config.activeProviderId,
                    });
                  }}
                />
                <span>I acknowledge this uses my own plan limits under the provider&apos;s terms.</span>
              </label>
            )}

            {/* Group 3: Per-model cards with authentic model logos, Default pill, per-model switches, and + Custom model ID */}
            {(entry.kind === "api_key" || entry.kind === "local" || entry.kind === "cli_bridge") && (
              <div className="st-field-group">
                <div className="st-field-label">
                  <span>Models</span>
                  <span className="st-field-hint">
                    {enabledModelCount} of {models.length} enabled
                  </span>
                </div>

                {models.length > 12 && (
                  <div className="st-search-inline st-model-filter">
                    <SearchIcon size={14} />
                    <input
                      className="st-field-input"
                      aria-label={`Filter ${entry.shortName} models`}
                      placeholder={`Filter ${models.length} models…`}
                      value={modelFilterByProvider[entry.id] ?? ""}
                      onChange={(e) =>
                        setModelFilterByProvider((prev) => ({ ...prev, [entry.id]: e.target.value }))
                      }
                    />
                  </div>
                )}

                {visibleModels.length > 0 ? (
                <div className="st-model-grid">
                  {visibleModels.map((m) => {
                    const modelEnabled = !disabledModelsSet.has(m.id);
                    const isSelected = m.id === selectedModelId;
                    const isLastEnabled = modelEnabled && enabledModelCount <= 1;
                    return (
                      <div
                        key={m.id}
                        className={`st-model-option ${isSelected ? "is-selected" : ""} ${
                          !modelEnabled ? "is-model-off" : ""
                        }`}
                      >
                        <button
                          type="button"
                          className="st-model-opt-main"
                          onClick={() => selectModel(entry, m.id)}
                        >
                          <ModelBrandChip brand={m.brand} />
                          <span className="st-model-opt-text">
                            <span className="st-model-opt-name-row">
                              <span className="st-model-opt-name">{m.label}</span>
                              {isSelected && <span className="st-model-default-pill">Default</span>}
                            </span>
                            <span className="st-model-opt-meta">{m.meta}</span>
                          </span>
                        </button>
                        <span className="st-model-switch">
                          <Switch
                            checked={modelEnabled}
                            disabled={isLastEnabled}
                            label={`Enable ${m.label}`}
                            onChange={(next) => toggleModelEnabled(entry, m.id, next, models)}
                          />
                        </span>
                      </div>
                    );
                  })}
                </div>
                ) : (
                  <p className="k-muted-text st-empty-filter">
                    No models match &ldquo;{(modelFilterByProvider[entry.id] ?? "").trim()}&rdquo;.
                  </p>
                )}

                {customModelOpen[entry.id] ? (
                  <div className="st-custom-model-bar">
                    <input
                      className="st-field-input mono"
                      aria-label={`Custom model ID for ${entry.shortName}`}
                      placeholder="Enter exact model slug (e.g. claude-sonnet-5-5)"
                      value={customModelDraft[entry.id] ?? ""}
                      onChange={(e) =>
                        setCustomModelDraft((prev) => ({ ...prev, [entry.id]: e.target.value }))
                      }
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && (customModelDraft[entry.id] ?? "").trim()) {
                          e.preventDefault();
                          handleAddCustomModel(entry);
                        }
                      }}
                    />
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={!(customModelDraft[entry.id] ?? "").trim()}
                      onClick={() => handleAddCustomModel(entry)}
                    >
                      Add
                    </Button>
                    <Button
                      variant="quiet"
                      size="sm"
                      onClick={() =>
                        setCustomModelOpen((prev) => ({ ...prev, [entry.id]: false }))
                      }
                    >
                      Cancel
                    </Button>
                  </div>
                ) : (
                  <div>
                    <button
                      type="button"
                      className="st-custom-model-toggle"
                      onClick={() =>
                        setCustomModelOpen((prev) => ({ ...prev, [entry.id]: true }))
                      }
                    >
                      <PlusIcon size={13} />
                      <span>Custom model ID</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            {entry.kind === "local" ? (
              <div className="st-drawer-toggle-row">
                <div className="st-drawer-toggle-copy">
                  <div className="st-drawer-toggle-title">Allow PBQ generation</div>
                  <p className="st-drawer-toggle-desc">
                    Let local models generate and rephrase matching, ordering, and PBQ items (off by default for smaller models).
                  </p>
                </div>
                <Switch
                  checked={config.allowLocalPbq}
                  label={`Allow PBQ generation for ${entry.shortName}`}
                  onChange={(v) => onChange({ ...config, allowLocalPbq: v })}
                />
              </div>
            ) : (
              entry.notice && (
                <div className="st-notice-strip">
                  <AlertCircleIcon size={15} />
                  <span>{entry.notice}</span>
                </div>
              )
            )}

            <div className="st-drawer-foot">
              <span className="st-drawer-foot-left">{entry.description}</span>
              <div className="st-drawer-foot-actions">
                {configuredSection && entry.kind === "api_key" && hasSavedKey && (
                  confirmRemoveId === entry.id ? (
                    <span className="st-confirm-inline">
                      <span className="st-confirm-inline-label">Delete from {storageShort}?</span>
                      <Button
                        variant="danger"
                        size="sm"
                        disabled={removingId === entry.id}
                        onClick={() => void handleRemoveProvider(entry)}
                      >
                        {removingId === entry.id ? "Removing…" : "Confirm remove"}
                      </Button>
                      <Button variant="quiet" size="sm" onClick={() => setConfirmRemoveId(null)}>
                        Cancel
                      </Button>
                    </span>
                  ) : (
                    <Button
                      variant="danger"
                      size="sm"
                      onClick={() => setConfirmRemoveId(entry.id)}
                    >
                      Remove key
                    </Button>
                  )
                )}

                {configuredSection && entry.kind !== "api_key" && (
                  <Button
                    variant="quiet"
                    size="sm"
                    disabled={removingId === entry.id}
                    onClick={() => void handleRemoveProvider(entry)}
                  >
                    {removingId === entry.id ? "Disconnecting…" : "Disconnect"}
                  </Button>
                )}

                {!configuredSection && entry.kind !== "api_key" && (
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={config.noAiMode || (Boolean(bridgeId) && !optedIn)}
                    onClick={() => activateProvider(entry)}
                  >
                    Connect &amp; use
                  </Button>
                )}

                {configuredSection && !isActive && !isDisabled && !config.noAiMode && (
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={Boolean(bridgeId) && !optedIn}
                    onClick={() => activateProvider(entry)}
                  >
                    Use {entry.shortName}
                  </Button>
                )}
              </div>
            </div>
          </div>
        )}
      </article>
    );
  };

  return (
    <div className="stack-page st-settings">
      <header className="screen-head">
        <div>
          <h1 className="screen-title">Settings</h1>
          <p className="screen-sub">
            The tutor and AI grading are optional. Practice, exams, review, and notes packs all run offline.
          </p>
        </div>
        {activeTab === "ai" && (
          <Button
            variant="secondary"
            size="sm"
            icon={<RefreshIcon size={14} />}
            disabled={detecting}
            onClick={() => void checkNow()}
          >
            {detecting ? "Checking…" : "Refresh providers"}
          </Button>
        )}
      </header>

      <nav className="st-tabs" role="tablist" aria-label="Settings sections">
        {tabs.map((t, idx) => {
          const selected = activeTab === t.id;
          return (
            <button
              key={t.id}
              ref={(el) => {
                tabRefs.current[idx] = el;
              }}
              id={`${tabBaseId}-tab-${t.id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={`${tabBaseId}-panel-${t.id}`}
              tabIndex={selected ? 0 : -1}
              className={`st-tab-btn ${selected ? "is-active" : ""}`}
              onClick={() => setActiveTab(t.id)}
              onKeyDown={(e) => handleTabKeyDown(e, idx)}
            >
              <span>{t.label}</span>
              {typeof t.count === "number" && t.count > 0 && (
                <span className="st-tab-count tabular">{t.count}</span>
              )}
            </button>
          );
        })}
      </nav>

      {message && (
        <div className="st-toast" role="status">
          <span className="st-toast-left">
            <CheckCircleIcon size={15} />
            <span>{message}</span>
          </span>
          <button type="button" className="st-toast-dismiss" onClick={() => setMessage(null)}>
            Dismiss
          </button>
        </div>
      )}

      {/* ===== Tab 1: AI & Providers ===== */}
      {activeTab === "ai" && (
        <div
          id={`${tabBaseId}-panel-ai`}
          role="tabpanel"
          aria-labelledby={`${tabBaseId}-tab-ai`}
          className="st-panel"
        >
          <section className="st-dark-hero" aria-label="Active AI routing">
            <div className="st-hero-top">
              <div className="st-hero-identity">
                <span
                  className={`st-hero-logo-wrap ${routeMode === "offline" ? "is-private" : ""}`}
                  aria-hidden="true"
                >
                  {activeEntry ? (
                    <ProviderLogoTile providerId={activeEntry.id} dark />
                  ) : config.noAiMode ? (
                    <ShieldCheckIcon size={20} />
                  ) : (
                    <WifiOffIcon size={20} />
                  )}
                </span>
                <div className="st-hero-copy">
                  <h2 className="st-hero-title">{heroTitle}</h2>
                  <p className="st-hero-sub">{heroSub}</p>
                </div>
              </div>

              <label className="st-hero-noai" htmlFor={noAiId}>
                <Switch
                  id={noAiId}
                  checked={config.noAiMode}
                  onChange={toggleNoAi}
                  aria-labelledby={noAiLabelId}
                />
                <span id={noAiLabelId}>No-AI mode</span>
              </label>
            </div>

            <div className="st-route-strip">
              <RouteFlowDiagram mode={routeMode} midLabel={routeMid} targetLabel={routeTarget} />
              {heroSelectOptions.length > 0 && (
                <Select
                  aria-label="Quick switch active provider and model"
                  size="sm"
                  searchable={heroModelCount > 8}
                  className="st-hero-model-select"
                  value={heroSelectValue}
                  placeholder="Choose active model…"
                  options={heroSelectOptions}
                  onChange={handleHeroSwitch}
                  renderTrigger={(selected) => (
                    <>
                      <span className="k-select-value">
                        {heroSelectedBrand && (
                          <span className="k-select-lead">
                            <BrandGlyph brand={heroSelectedBrand} size={14} dark />
                          </span>
                        )}
                        <span className="k-select-text">
                          {selected ? selected.label : "Choose active model…"}
                        </span>
                      </span>
                      <ChevronUpDownIcon size={12} className="k-select-chevron" />
                    </>
                  )}
                />
              )}
            </div>
          </section>

          {configuredProviders.length > 0 && (
            <section className="sheet">
              <div className="st-sheet-head">
                <div>
                  <h2 className="sheet-title">Your providers</h2>
                  <p className="st-sheet-sub">
                    Expand a row to manage keys and models, or toggle a switch to pause it without deleting keys.
                  </p>
                </div>
              </div>

              {config.noAiMode && (
                <div className="st-paused-banner" role="status">
                  <span className="st-status-strip-left">
                    <ShieldCheckIcon size={15} />
                    <span>Paused while No-AI mode is on. Saved keys and switches are preserved.</span>
                  </span>
                  <Button variant="quiet" size="sm" onClick={() => toggleNoAi(false)}>
                    Turn off No-AI
                  </Button>
                </div>
              )}

              <div className={`st-provider-rows ${config.noAiMode ? "is-paused" : ""}`}>
                {configuredProviders.map((p) => renderProviderRow(p, true))}
              </div>
            </section>
          )}

          {unconfiguredProviders.length > 0 && (
            <section className="sheet">
              <button
                type="button"
                className="st-collapse-head-btn"
                aria-expanded={effectiveCatalogOpen}
                onClick={() => {
                  if (configuredProviders.length === 0) return;
                  setCatalogOpen((v) => !v);
                }}
              >
                <div>
                  <h2 className="sheet-title">
                    {configuredProviders.length === 0
                      ? `Connect an AI provider (${unconfiguredProviders.length})`
                      : `Add another provider (${unconfiguredProviders.length})`}
                  </h2>
                  <p className="st-sheet-sub">
                    {configuredProviders.length === 0
                      ? "Pick a cloud API key, a local server on this machine, or a signed-in CLI."
                      : "Cloud APIs, local Ollama or LM Studio servers, and signed-in CLIs."}
                  </p>
                </div>

                {configuredProviders.length > 0 && (
                  <span className="st-catalog-head-right">
                    {!effectiveCatalogOpen && (
                      <span className="st-mini-brand-strip" aria-hidden="true">
                        {unconfiguredProviders.slice(0, 5).map((p) => (
                          <MiniBrandChip key={p.id} providerId={p.id} title={p.shortName} />
                        ))}
                        {unconfiguredProviders.length > 5 && (
                          <span className="st-mini-brand-more tabular">
                            +{unconfiguredProviders.length - 5}
                          </span>
                        )}
                      </span>
                    )}
                    <span className={`st-p-chevron ${effectiveCatalogOpen ? "is-open" : ""}`}>
                      <ChevronDownIcon size={16} />
                    </span>
                  </span>
                )}
              </button>

              {effectiveCatalogOpen && (
                <div className="st-catalog-body">
                  <div className="st-filter-bar">
                    <div className="st-filter-links" role="group" aria-label="Filter providers by category">
                      {(
                        [
                          { id: "all", label: "All" },
                          { id: "api_key", label: "Cloud API" },
                          { id: "local", label: "Local" },
                          { id: "cli_bridge", label: "Signed-in CLI" },
                          { id: "acp", label: "ACP" },
                        ] as Array<{ id: CatalogFilter; label: string }>
                      ).map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          className={`st-filter-link ${catalogFilter === f.id ? "is-active" : ""}`}
                          aria-pressed={catalogFilter === f.id}
                          onClick={() => setCatalogFilter(f.id)}
                        >
                          {f.label}
                        </button>
                      ))}
                    </div>

                    <div className="st-search-inline">
                      <SearchIcon size={14} />
                      <input
                        className="st-field-input"
                        aria-label="Search providers and models"
                        placeholder="Search providers…"
                        value={catalogSearch}
                        onChange={(e) => setCatalogSearch(e.target.value)}
                      />
                    </div>
                  </div>

                  {filteredCatalog.length > 0 ? (
                    <div className="st-provider-rows">
                      {filteredCatalog.map((p) => renderProviderRow(p, false))}
                    </div>
                  ) : (
                    <p className="k-muted-text st-empty-filter">
                      {catalogSearch.trim()
                        ? `No providers match "${catalogSearch.trim()}".`
                        : "All providers in this category are already configured."}
                    </p>
                  )}
                </div>
              )}
            </section>
          )}
        </div>
      )}

      {/* ===== Tab 2: Privacy & Data ===== */}
      {activeTab === "privacy" && (
        <div
          id={`${tabBaseId}-panel-privacy`}
          role="tabpanel"
          aria-labelledby={`${tabBaseId}-tab-privacy`}
          className="st-panel"
        >
          <section className="sheet">
            <div className="st-sheet-head">
              <div>
                <h2 className="sheet-title">Privacy &amp; data boundaries</h2>
                <p className="st-sheet-sub">
                  Kenning stores study packs and progress locally. AI calls happen only when you enable a provider.
                </p>
              </div>
            </div>

            <div className="st-kv-list">
              <VideoSettings repo={repo} />
              <div className="st-kv-row">
                <div className="st-kv-left">
                  <span className="st-kv-icon is-emerald" aria-hidden="true">
                    <ShieldCheckIcon size={16} />
                  </span>
                  <div>
                    <div id={privacyNoAiLabelId} className="st-kv-title">
                      Global No-AI lock
                    </div>
                    <p className="st-kv-desc">
                      Blocks every AI network request and CLI bridge across the app without deleting saved keys or settings.
                    </p>
                  </div>
                </div>
                <Switch
                  id={privacyNoAiId}
                  checked={config.noAiMode}
                  onChange={toggleNoAi}
                  aria-labelledby={privacyNoAiLabelId}
                />
              </div>

              <div className="st-kv-row">
                <div className="st-kv-left">
                  <span className="st-kv-icon" aria-hidden="true">
                    <KeyIcon />
                  </span>
                  <div>
                    <div className="st-kv-title">API key storage</div>
                    <p className="st-kv-desc">
                      {isTauriRuntime()
                        ? `Keys are written directly to ${keychainName} and never stored in plain-text app config.`
                        : `Browser preview keeps keys in session memory only. The desktop app writes them to ${keychainName}.`}
                    </p>
                  </div>
                </div>
                <StatusBadge
                  status={isTauriRuntime() ? "correct" : "info"}
                  label={isTauriRuntime() ? keychainName : "Session only"}
                />
              </div>

              <div className="st-kv-row">
                <div className="st-kv-left">
                  <span className="st-kv-icon" aria-hidden="true">
                    <TerminalIcon size={16} />
                  </span>
                  <div>
                    <div className="st-kv-title">Sandboxed CLI &amp; ACP bridges</div>
                    <p className="st-kv-desc">
                      Optional Claude Code, Codex, and ACP bridges run inside an empty temp folder with file and shell tools turned off. Kenning never reads your login tokens.
                    </p>
                  </div>
                </div>
                <StatusBadge status="correct" label="Isolated" />
              </div>

              <div className="st-kv-row">
                <div className="st-kv-left">
                  <span className="st-kv-icon" aria-hidden="true">
                    <AlertCircleIcon size={16} />
                  </span>
                  <div>
                    <div id={localPbqLabelId} className="st-kv-title">
                      Let local models write PBQs
                    </div>
                    <p id={localPbqDescId} className="st-kv-desc">
                      Off by default because small local models often struggle with structured firewall and topology simulations.
                    </p>
                  </div>
                </div>
                <Switch
                  id={localPbqId}
                  checked={config.allowLocalPbq}
                  onChange={(v) => onChange({ ...config, allowLocalPbq: v })}
                  aria-labelledby={localPbqLabelId}
                  aria-describedby={localPbqDescId}
                />
              </div>
            </div>
          </section>
        </div>
      )}

      {/* ===== Tab 3: Study & Keyboard ===== */}
      {activeTab === "study" && (
        <div
          id={`${tabBaseId}-panel-study`}
          role="tabpanel"
          aria-labelledby={`${tabBaseId}-tab-study`}
          className="st-panel"
        >
          <section className="sheet">
            <div className="st-sheet-head">
              <div>
                <h2 className="sheet-title">Keyboard &amp; accessibility</h2>
                <p className="st-sheet-sub">
                  Control single-key study shortcuts across Practice, Learn, Drill, Review, and Exam modes.
                </p>
              </div>
            </div>

            <div className="st-kv-list">
              <div className="st-kv-row">
                <div className="st-kv-left">
                  <div>
                    <div id={shortcutsLabelId} className="st-kv-title">
                      Single-key study shortcuts
                    </div>
                    <p id={shortcutsDescId} className="st-kv-desc">
                      Allow A through H, 1 through 9, T/F, and N/P/M to pick answers and move between questions. Turn off for speech input or assistive-technology compatibility.
                    </p>
                  </div>
                </div>
                <Switch
                  id={shortcutsId}
                  checked={singleKeyShortcuts}
                  onChange={(v) => onSingleKeyShortcutsChange?.(v)}
                  aria-labelledby={shortcutsLabelId}
                  aria-describedby={shortcutsDescId}
                />
              </div>

              <div className="st-kv-row">
                <div>
                  <div className="st-kv-title">Answer choices</div>
                  <p className="st-kv-desc">Select multiple-choice options or True / False answers.</p>
                </div>
                <span className="st-kbd-group">
                  <Kbd>A</Kbd>
                  <span className="k-muted-text">to</span>
                  <Kbd>H</Kbd>
                  <Kbd>1</Kbd>
                  <span className="k-muted-text">to</span>
                  <Kbd>9</Kbd>
                </span>
              </div>

              <div className="st-kv-row">
                <div>
                  <div className="st-kv-title">Navigate &amp; flag</div>
                  <p className="st-kv-desc">Move to the next or previous question, or mark the current one for review.</p>
                </div>
                <span className="st-kbd-group">
                  <Kbd>N</Kbd>
                  <Kbd>P</Kbd>
                  <Kbd>M</Kbd>
                </span>
              </div>

              <div className="st-kv-row">
                <div>
                  <div className="st-kv-title">Command palette</div>
                  <p className="st-kv-desc">Jump to any pack, objective, screen, or toggle No-AI mode.</p>
                </div>
                <span className="st-kbd-group">
                  <Kbd>{`${MOD_GLYPH}K`}</Kbd>
                </span>
              </div>

              <div className="st-kv-row">
                <div>
                  <div className="st-kv-title">Interface zoom</div>
                  <p className="st-kv-desc">Scale interface text and layout up, down, or back to 100%.</p>
                </div>
                <span className="st-kbd-group">
                  <Kbd>{`${MOD_GLYPH}+`}</Kbd>
                  <Kbd>{`${MOD_GLYPH}-`}</Kbd>
                  <Kbd>{`${MOD_GLYPH}0`}</Kbd>
                </span>
              </div>

              <div className="st-kv-row">
                <div>
                  <div className="st-kv-title">AI Tutor &amp; sidebar</div>
                  <p className="st-kv-desc">Toggle the AI Tutor panel or collapse the navigation rail.</p>
                </div>
                <span className="st-kbd-group">
                  <Kbd>{`${MOD_GLYPH}J`}</Kbd>
                  <Kbd>{`${MOD_GLYPH}\\`}</Kbd>
                </span>
              </div>
            </div>
          </section>
        </div>
      )}

      {/* ===== Tab 4: App & Updates ===== */}
      {activeTab === "updates" && (
        <div
          id={`${tabBaseId}-panel-updates`}
          role="tabpanel"
          aria-labelledby={`${tabBaseId}-tab-updates`}
          className="st-panel"
        >
          <section className="sheet">
            <div className="st-sheet-head">
              <div>
                <h2 className="sheet-title">Appearance</h2>
                <p className="st-sheet-sub">
                  Choose how Kenning looks. System follows your macOS or Windows appearance automatically.
                </p>
              </div>
            </div>

            <div className="st-kv-list">
              <div className="st-kv-row st-theme-row">
                <div>
                  <div className="st-kv-title">Theme</div>
                  <p className="st-kv-desc">
                    {theme === "system"
                      ? `Following system appearance (${resolvedTheme === "dark" ? "Dark" : "Light"}).`
                      : theme === "dark"
                        ? "Always use the warm dark studio palette."
                        : "Always use the daylight archival paper palette."}
                  </p>
                </div>
                <div className="st-theme-control">
                  <Segmented<ThemePreference>
                    label="Theme"
                    size="sm"
                    value={theme}
                    onChange={(next) => onThemeChange?.(next)}
                    options={[
                      { value: "system", label: "System", icon: <MonitorIcon size={14} /> },
                      { value: "light", label: "Light", icon: <SunIcon size={14} /> },
                      { value: "dark", label: "Dark", icon: <MoonIcon size={14} /> },
                    ]}
                  />
                </div>
              </div>

              <div className="st-kv-row st-theme-row">
                <div>
                  <div className="st-kv-title">Interface size</div>
                  <p className="st-kv-desc">
                    Adjust text and layout size across all screens. Use {`${MOD_GLYPH}+`}, {`${MOD_GLYPH}-`}, or {`${MOD_GLYPH}0`} anytime.
                  </p>
                </div>
                <div className="st-theme-control">
                  <Segmented<string>
                    label="Interface size"
                    size="sm"
                    value={String(uiScale)}
                    onChange={(next) => onUiScaleChange?.(Number(next) as UiScale)}
                    options={UI_SCALES.map((s) => ({ value: String(s), label: formatUiScale(s) }))}
                  />
                </div>
              </div>
            </div>
          </section>

          <section className="sheet">
            <div className="st-sheet-head">
              <div>
                <h2 className="sheet-title">App &amp; updates</h2>
                <p className="st-sheet-sub">
                  Kenning v{appVersion}. Update checks are manual only, nothing phones home in the background.
                </p>
              </div>
              <Button
                variant="secondary"
                size="sm"
                icon={<RefreshIcon size={14} />}
                disabled={checkingUpdate || installingUpdate}
                onClick={() => void handleCheckUpdate()}
              >
                {checkingUpdate ? "Checking…" : "Check for updates"}
              </Button>
            </div>

            {installedVersion ? (
              <div className="st-update-bar">
                <StatusBadge status="correct" label={`v${installedVersion} installed`} />
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    void relaunchApp().catch((err) => {
                      pushError(err, { id: "updater-relaunch-error", action: "Restarting Kenning" });
                    });
                  }}
                >
                  Restart Kenning to finish update
                </Button>
              </div>
            ) : updateState ? (
              <div className="st-update-body">
                {updateState.status === "up_to_date" && (
                  <p className="k-muted-text">
                    You are on the latest release (v{updateState.currentVersion}).
                  </p>
                )}
                {updateState.status === "unavailable" && (
                  <p className="k-muted-text">{updateState.reason}</p>
                )}
                {updateState.status === "error" && (
                  <div className="st-status-strip is-error" role="alert">
                    <span className="st-status-strip-left">
                      <AlertCircleIcon size={15} />
                      <span>Could not check for updates: {updateState.message}</span>
                    </span>
                  </div>
                )}
                {updateState.status === "available" && (
                  <div className="st-update-available">
                    <div className="st-sheet-head">
                      <div className="st-p-name-line">
                        <strong>Kenning v{updateState.version} available</strong>
                        <StatusBadge status="correct" label="Signed update" />
                      </div>
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={installingUpdate}
                        onClick={() => void handleInstallUpdate()}
                      >
                        {installingUpdate
                          ? installProgress !== null
                            ? `Downloading (${installProgress}%)…`
                            : "Installing…"
                          : "Download & install"}
                      </Button>
                    </div>
                    {updateState.body && (
                      <Markdown content={updateState.body} baseHeadingLevel={3} className="release-notes" />
                    )}
                  </div>
                )}
              </div>
            ) : null}
          </section>

          {repo && (
            <section className="sheet">
              <div className="st-sheet-head">
                <div>
                  <h2 className="sheet-title">Study data</h2>
                  <p className="st-sheet-sub">
                    Back up or restore your local study history, mastery, FSRS reviews, and exam simulations, or reset progress cleanly.
                  </p>
                </div>
              </div>

              <div className="st-kv-list">
                <div className="st-kv-row">
                  <div>
                    <div className="st-kv-title">Backup &amp; restore</div>
                    <p className="st-kv-desc">
                      Export everything as a local JSON snapshot or merge a previous backup into this database.
                    </p>
                  </div>
                  <div className="form-actions">
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={<DownloadIcon size={14} />}
                      disabled={dataBusy || !repo.exportSnapshot}
                      onClick={() => void handleExportBackup()}
                    >
                      Export backup
                    </Button>
                    <input
                      ref={backupInputRef}
                      type="file"
                      accept=".json,application/json"
                      style={{ display: "none" }}
                      aria-label="Restore backup file"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void handleRestoreBackup(f);
                      }}
                    />
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={<UploadIcon size={14} />}
                      disabled={dataBusy || !repo.importSnapshot}
                      onClick={() => backupInputRef.current?.click()}
                    >
                      Restore backup
                    </Button>
                  </div>
                </div>

                <div className="st-kv-row">
                  <div>
                    <div className="st-kv-title">Reset study progress</div>
                    <p className="st-kv-desc">
                      Clears mastery, review schedules, answers, and exam history while keeping all installed packs intact.
                    </p>
                  </div>
                  <div className="form-actions">
                    {confirmResetProgress ? (
                      <>
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={dataBusy}
                          onClick={() => setConfirmResetProgress(false)}
                        >
                          Cancel
                        </Button>
                        <Button
                          variant="danger"
                          size="sm"
                          disabled={dataBusy}
                          onClick={() => void handleResetProgress()}
                        >
                          Confirm reset
                        </Button>
                      </>
                    ) : (
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={dataBusy || !repo.resetStudyProgress}
                        onClick={() => setConfirmResetProgress(true)}
                      >
                        Reset progress
                      </Button>
                    )}
                  </div>
                </div>
              </div>

              {dataFeedback && (
                <div
                  className={`st-status-strip is-${dataFeedback.tone}`}
                  role={dataFeedback.tone === "error" ? "alert" : "status"}
                  style={{ marginTop: 12 }}
                >
                  <span className="st-status-strip-left">
                    {dataFeedback.tone === "ok" ? (
                      <CheckCircleIcon size={15} />
                    ) : (
                      <AlertCircleIcon size={15} />
                    )}
                    <span>{dataFeedback.text}</span>
                  </span>
                </div>
              )}
            </section>
          )}
        </div>
      )}

      {/* ===== Tab 5 (Dev Only): Developer ===== */}
      {devMode && activeTab === "dev" && (
        <DevSettingsPanel
          panelId={`${tabBaseId}-panel-dev`}
          labelledBy={`${tabBaseId}-tab-dev`}
          devSettings={effectiveDevSettings}
          persistScope={effectiveDevScope}
          onUpdateDevSettings={handleUpdateDevSettings}
          onResetAllDevSettings={handleResetAllDevSettings}
          iconSyncStatus={devIconSyncStatus}
          config={config}
          onConfigChange={onChange}
          theme={theme}
          resolvedTheme={resolvedTheme}
          onThemeChange={onThemeChange}
          uiScale={uiScale}
          onUiScaleChange={onUiScaleChange}
          repo={repo}
          activePack={activePack}
          onStudyDataChanged={onStudyDataChanged}
          onClearDetectedModelsCache={() => setCachedDetected({})}
          diagnostics={devDiagnostics}
        />
      )}
    </div>
  );
}
