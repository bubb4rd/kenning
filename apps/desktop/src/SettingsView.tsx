import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  PROVIDER_CATALOG,
  type AIConfig,
  type ProviderCatalogEntry,
  type ProviderId,
  type ProviderStatus,
} from "@kenning/ai";
import {
  Button,
  CheckCircleIcon,
  CpuIcon,
  Markdown,
  RefreshIcon,
  Select,
  StatusBadge,
  Switch,
  WifiOffIcon,
} from "@kenning/ui";
import {
  buildProvider,
  deleteApiKey,
  isTauriRuntime,
  storeApiKey,
} from "./aiRuntime.ts";
import {
  checkForAppUpdate,
  getAppVersion,
  relaunchApp,
  type UpdateCheckResult,
} from "./updater.ts";

function osKeychainLabel(): string {
  const nav = typeof navigator !== "undefined" ? `${navigator.platform} ${navigator.userAgent}` : "";
  if (/win/i.test(nav)) return "Windows Credential Manager";
  if (/mac/i.test(nav)) return "macOS Keychain";
  return "your OS keychain";
}

export function SettingsView({
  config,
  onChange,
  singleKeyShortcuts = true,
  onSingleKeyShortcutsChange,
}: {
  config: AIConfig;
  onChange: (next: AIConfig) => void;
  singleKeyShortcuts?: boolean;
  onSingleKeyShortcutsChange?: (v: boolean) => void;
}) {
  const noAiId = useId();
  const noAiLabelId = useId();
  const shortcutsId = useId();
  const shortcutsLabelId = useId();
  const shortcutsDescId = useId();
  const localPbqId = useId();
  const localPbqLabelId = useId();
  const localPbqDescId = useId();

  const [statuses, setStatuses] = useState<Partial<Record<ProviderId, ProviderStatus>>>({});
  const [draftKeys, setDraftKeys] = useState<Partial<Record<ProviderId, string>>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [detecting, setDetecting] = useState(false);
  const [appVersion, setAppVersion] = useState<string>("…");
  const [updateState, setUpdateState] = useState<UpdateCheckResult | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [installProgress, setInstallProgress] = useState<number | null>(null);
  const [installedVersion, setInstalledVersion] = useState<string | null>(null);

  const configRef = useRef(config);
  configRef.current = config;
  const detectRunIdRef = useRef(0);

  useEffect(() => {
    void getAppVersion().then(setAppVersion);
  }, []);

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true);
    setInstalledVersion(null);
    try {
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

  const runDetectAll = useCallback(async (overrideConfig?: AIConfig) => {
    const runId = ++detectRunIdRef.current;
    const cfg = overrideConfig ?? configRef.current;
    setDetecting(true);
    try {
      const entries = await Promise.all(
        PROVIDER_CATALOG.map(async (p) => {
          const adapter = buildProvider(p.id, cfg);
          const status = await adapter.detect();
          return [p.id, status] as const;
        }),
      );
      if (runId === detectRunIdRef.current) {
        setStatuses(Object.fromEntries(entries));
      }
      return entries;
    } finally {
      if (runId === detectRunIdRef.current) {
        setDetecting(false);
      }
    }
  }, []);

  const checkNow = async () => {
    const entries = await runDetectAll();
    const found = entries.filter(([, st]) => st.available).map(([id]) => PROVIDER_CATALOG.find((p) => p.id === id)!.name);
    setMessage(found.length > 0 ? `Found ${found.join(", ")}.` : "Checked. No providers are running or set up yet.");
  };

  // Run detection once on mount, and debounce re-checks only when endpoint/command settings change.
  const endpointSignature = `${config.baseUrls.ollama ?? ""}|${config.baseUrls.lmstudio ?? ""}|${config.acpCommand ?? ""}`;
  const didMountRef = useRef(false);
  useEffect(() => {
    if (!didMountRef.current) {
      didMountRef.current = true;
      void runDetectAll();
      return;
    }
    const timer = window.setTimeout(() => {
      void runDetectAll();
    }, 600);
    return () => window.clearTimeout(timer);
  }, [endpointSignature, runDetectAll]);

  const handleSaveKey = async (id: ProviderId) => {
    const val = (draftKeys[id] ?? "").trim();
    if (!val) return;
    await storeApiKey(id, val);
    setDraftKeys((d) => ({ ...d, [id]: "" }));
    setMessage(
      isTauriRuntime()
        ? `Saved API key for ${id} in ${osKeychainLabel()}.`
        : `Saved API key for ${id} in browser session memory only (not persisted to disk).`,
    );
    await runDetectAll();
  };

  const handleClearKey = async (id: ProviderId) => {
    await deleteApiKey(id);
    setMessage(`Removed API key for ${id}.`);
    await runDetectAll();
  };

  const keychainName = osKeychainLabel();
  const groups: Array<{ title: string; subtitle: string; items: ProviderCatalogEntry[] }> = [
    {
      title: "Local models",
      subtitle: "Run on this computer. Nothing leaves it.",
      items: PROVIDER_CATALOG.filter((p) => p.kind === "local"),
    },
    {
      title: "Cloud APIs",
      subtitle: isTauriRuntime()
        ? `Your key is kept in ${keychainName}. Tutor questions are sent to the provider.`
        : `In the browser, keys stay in memory for this session only. The desktop app keeps them in ${keychainName}.`,
      items: PROVIDER_CATALOG.filter((p) => p.kind === "api_key"),
    },
    {
      title: "Your signed-in CLI",
      subtitle:
        "Runs your own CLI in an empty folder with its tools turned off. Kenning never sees your login.",
      items: PROVIDER_CATALOG.filter((p) => p.kind === "cli_bridge"),
    },
    {
      title: "ACP agent",
      subtitle:
        "Starts your own ACP agent in an empty folder, with no file or terminal access offered to it.",
      items: PROVIDER_CATALOG.filter((p) => p.kind === "acp"),
    },
  ];

  const toggleNoAi = (next: boolean) => {
    onChange({
      ...config,
      noAiMode: next,
      activeProviderId: next ? null : config.activeProviderId,
    });
  };

  const activeEntry = config.noAiMode ? null : PROVIDER_CATALOG.find((p) => p.id === config.activeProviderId) ?? null;
  const stateTitle = activeEntry ? `AI requests go to ${activeEntry.name}` : "Nothing leaves this computer";
  const stateDetail = config.noAiMode
    ? "No-AI mode is on. Kenning makes no AI network or CLI calls. Practice, exams, review and notes packs all work without it."
    : !activeEntry
      ? "No AI provider is connected. Connect one below to use the tutor and AI grading."
      : activeEntry.kind === "local"
        ? "It runs on this computer, so your answers stay here."
        : activeEntry.kind === "api_key"
          ? "Tutor questions and your explanations are sent to the provider over the internet."
          : "Tutor questions go through your own signed-in tool, under your own plan.";

  return (
    <div className="stack-page">
      <header className="screen-head">
        <div>
          <h1 className="screen-title">AI &amp; privacy</h1>
          <p className="screen-sub">The tutor and AI grading are optional. Everything else runs offline.</p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          icon={<RefreshIcon size={14} />}
          disabled={detecting}
          onClick={() => void checkNow()}
        >
          {detecting ? "Checking…" : "Check for providers"}
        </Button>
      </header>

      {message && (
        <div className="library-status" role="status">
          <CheckCircleIcon size={15} />
          <span>{message}</span>
        </div>
      )}

      <section className={`sheet privacy-state ${activeEntry && activeEntry.kind !== "local" ? "is-sending" : ""}`}>
        <span className="privacy-state-icon" aria-hidden="true">
          {activeEntry ? <CpuIcon size={20} /> : <WifiOffIcon size={20} />}
        </span>
        <div>
          <h2 className="sheet-title">{stateTitle}</h2>
          <p className="k-muted-text">{stateDetail}</p>
        </div>
        <label className="switch-row" htmlFor={noAiId}>
          <Switch id={noAiId} checked={config.noAiMode} onChange={toggleNoAi} aria-labelledby={noAiLabelId} />
          <strong id={noAiLabelId}>No-AI mode</strong>
        </label>
      </section>

      <section className="sheet">
        <h2 className="sheet-title" style={{ marginBottom: 4 }}>
          Keyboard &amp; accessibility
        </h2>
        <p className="k-muted-text provider-group-sub">
          Control single-key study shortcuts across Practice, Learn, Drill, Review, and Exam modes.
        </p>
        <div style={{ marginTop: 12 }}>
          <label className="switch-row" htmlFor={shortcutsId}>
            <Switch
              id={shortcutsId}
              checked={singleKeyShortcuts}
              onChange={(v) => onSingleKeyShortcutsChange?.(v)}
              aria-labelledby={shortcutsLabelId}
              aria-describedby={shortcutsDescId}
            />
            <span>
              <strong id={shortcutsLabelId}>Single-key study shortcuts</strong>
              <span id={shortcutsDescId} className="k-muted-text">
                : allow A–H, 1–9, T/F, and N/P/M to select answers and navigate questions. Turn off for speech input or
                assistive-technology compatibility.
              </span>
            </span>
          </label>
        </div>
      </section>

      {groups.map((group) => (
        <section key={group.title} className="sheet">
          <h2 className="sheet-title" style={{ marginBottom: 4 }}>
            {group.title}
          </h2>
          <p className="k-muted-text provider-group-sub">{group.subtitle}</p>
          <div className="provider-list">
            {group.items.map((p) => {
              const st = statuses[p.id];
              const active = !config.noAiMode && config.activeProviderId === p.id;
              const bridgeKey =
                p.id === "claude-cli" || p.id === "codex-cli" || p.id === "acp-agent" ? p.id : null;
              const optedIn = bridgeKey ? Boolean(config.bridgeOptIn[bridgeKey]) : true;

              return (
                <article key={p.id} className={`provider-row ${active ? "is-active" : ""}`}>
                  <div className="provider-head">
                    <div className="provider-title-row">
                      <strong>{p.name}</strong>
                      <StatusBadge
                        status={st?.available ? "correct" : "unanswered"}
                        label={st ? st.detail : "Checking…"}
                      />
                    </div>
                    {active ? (
                      <span className="provider-in-use">
                        <CheckCircleIcon size={14} /> In use
                      </span>
                    ) : (
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={config.noAiMode || (Boolean(bridgeKey) && !optedIn)}
                        title={config.noAiMode ? "Turn off No-AI mode first" : undefined}
                        onClick={() => onChange({ ...config, activeProviderId: p.id })}
                      >
                        Use {p.name.replace(/\s*\(.*\)$/, "")}
                      </Button>
                    )}
                  </div>

                  <p className="k-muted-text provider-desc">{p.description}</p>
                  {p.notice && <p className="provider-notice">{p.notice}</p>}

                  {p.kind === "api_key" && (
                    <div className="provider-controls">
                      <input
                        type="password"
                        aria-label={`${p.name} API key`}
                        placeholder="Paste API key…"
                        value={draftKeys[p.id] ?? ""}
                        onChange={(e) => setDraftKeys((d) => ({ ...d, [p.id]: e.target.value }))}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && (draftKeys[p.id] ?? "").trim()) {
                            e.preventDefault();
                            void handleSaveKey(p.id);
                          }
                        }}
                      />
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={!(draftKeys[p.id] ?? "").trim()}
                        onClick={() => void handleSaveKey(p.id)}
                      >
                        Save key
                      </Button>
                      {st?.available && (
                        <Button variant="danger" size="sm" onClick={() => void handleClearKey(p.id)}>
                          Clear
                        </Button>
                      )}
                      <input
                        aria-label={`${p.name} model`}
                        placeholder={p.defaultModel}
                        value={config.models[p.id] ?? ""}
                        onChange={(e) =>
                          onChange({ ...config, models: { ...config.models, [p.id]: e.target.value } })
                        }
                      />
                    </div>
                  )}

                  {p.kind === "local" && (
                    <div className="provider-controls">
                      <input
                        aria-label={`${p.name} base URL`}
                        placeholder={p.defaultBaseUrl}
                        value={config.baseUrls[p.id] ?? ""}
                        onChange={(e) =>
                          onChange({ ...config, baseUrls: { ...config.baseUrls, [p.id]: e.target.value } })
                        }
                      />
                      {st?.models && st.models.length > 0 ? (
                        <ModelSelect
                          label={`${p.name} model`}
                          models={st.models}
                          value={config.models[p.id] ?? st.models[0]!}
                          onChange={(m) => onChange({ ...config, models: { ...config.models, [p.id]: m } })}
                        />
                      ) : (
                        <input
                          aria-label={`${p.name} model`}
                          placeholder={p.defaultModel}
                          value={config.models[p.id] ?? ""}
                          onChange={(e) =>
                            onChange({ ...config, models: { ...config.models, [p.id]: e.target.value } })
                          }
                        />
                      )}
                    </div>
                  )}

                  {p.kind === "acp" && (
                    <div className="provider-controls">
                      <input
                        aria-label="ACP agent command"
                        placeholder="opencode acp (or goose acp)"
                        value={config.acpCommand ?? ""}
                        onChange={(e) => onChange({ ...config, acpCommand: e.target.value })}
                      />
                    </div>
                  )}

                  {bridgeKey && (
                    <label className="check-row">
                      <input
                        type="checkbox"
                        checked={optedIn}
                        onChange={(e) =>
                          onChange({
                            ...config,
                            bridgeOptIn: { ...config.bridgeOptIn, [bridgeKey]: e.target.checked },
                            activeProviderId:
                              !e.target.checked && config.activeProviderId === bridgeKey
                                ? null
                                : config.activeProviderId,
                          })
                        }
                      />
                      <span>I acknowledge this uses my own plan limits under the provider&apos;s terms</span>
                    </label>
                  )}
                </article>
              );
            })}
          </div>
          {group.items.some((p) => p.kind === "local") && (
            <div style={{ marginTop: 12 }}>
              <label className="switch-row" htmlFor={localPbqId}>
                <Switch
                  id={localPbqId}
                  checked={config.allowLocalPbq}
                  onChange={(v) => onChange({ ...config, allowLocalPbq: v })}
                  aria-labelledby={localPbqLabelId}
                  aria-describedby={localPbqDescId}
                />
                <span>
                  <strong id={localPbqLabelId}>Let local models write PBQs</strong>{" "}
                  <span id={localPbqDescId} className="k-muted-text">
                    (off by default; small models get them wrong)
                  </span>
                </span>
              </label>
            </div>
          )}
        </section>
      ))}

      <section className="sheet">
        <div className="provider-head">
          <div>
            <h2 className="sheet-title" style={{ marginBottom: 4 }}>
              App &amp; updates
            </h2>
            <p className="k-muted-text provider-group-sub" style={{ marginBottom: 0 }}>
              Kenning v{appVersion}. Update checks are manual only — nothing phones home in the background.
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
          <div className="provider-controls" style={{ marginTop: 12 }}>
            <StatusBadge status="correct" label={`v${installedVersion} installed`} />
            <Button variant="primary" size="sm" onClick={() => void relaunchApp()}>
              Restart Kenning to finish update
            </Button>
          </div>
        ) : updateState ? (
          <div style={{ marginTop: 12 }}>
            {updateState.status === "up_to_date" && (
              <p className="k-muted-text">You are on the latest release (v{updateState.currentVersion}).</p>
            )}
            {updateState.status === "unavailable" && (
              <p className="k-muted-text">{updateState.reason}</p>
            )}
            {updateState.status === "error" && (
              <p className="provider-notice">Could not check for updates: {updateState.message}</p>
            )}
            {updateState.status === "available" && (
              <div className="provider-row is-active">
                <div className="provider-head">
                  <div className="provider-title-row">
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
    </div>
  );
}

/** Local model list; long lists from a busy Ollama install get a filter field. */
function ModelSelect({
  label,
  models,
  value,
  onChange,
}: {
  label: string;
  models: string[];
  value: string;
  onChange: (model: string) => void;
}) {
  // A saved model the server no longer reports stays visible instead of silently showing another.
  const all = models.includes(value) ? models : [value, ...models];
  return (
    <Select
      aria-label={label}
      value={value}
      onChange={onChange}
      searchable={all.length > 20}
      options={all.map((m) => ({ value: m, label: m }))}
    />
  );
}
