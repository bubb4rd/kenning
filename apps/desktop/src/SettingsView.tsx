import { useCallback, useEffect, useState } from "react";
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
  RefreshIcon,
  StatusBadge,
  Switch,
} from "@kenning/ui";
import {
  buildProvider,
  deleteApiKey,
  isTauriRuntime,
  storeApiKey,
} from "./aiRuntime.ts";

export function SettingsView({
  config,
  onChange,
}: {
  config: AIConfig;
  onChange: (next: AIConfig) => void;
}) {
  const [statuses, setStatuses] = useState<Partial<Record<ProviderId, ProviderStatus>>>({});
  const [draftKeys, setDraftKeys] = useState<Partial<Record<ProviderId, string>>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [detecting, setDetecting] = useState(false);

  const runDetectAll = useCallback(async () => {
    setDetecting(true);
    try {
      const entries = await Promise.all(
        PROVIDER_CATALOG.map(async (p) => {
          const adapter = buildProvider(p.id, config);
          const status = await adapter.detect();
          return [p.id, status] as const;
        }),
      );
      setStatuses(Object.fromEntries(entries));
    } finally {
      setDetecting(false);
    }
  }, [config]);

  useEffect(() => {
    void runDetectAll();
  }, [runDetectAll]);

  const handleSaveKey = async (id: ProviderId) => {
    const val = (draftKeys[id] ?? "").trim();
    if (!val) return;
    await storeApiKey(id, val);
    setDraftKeys((d) => ({ ...d, [id]: "" }));
    setMessage(
      isTauriRuntime()
        ? `Saved API key for ${id} in OS Keychain.`
        : `Saved API key for ${id} in browser session memory only (not persisted to disk).`,
    );
    await runDetectAll();
  };

  const handleClearKey = async (id: ProviderId) => {
    await deleteApiKey(id);
    setMessage(`Removed API key for ${id}.`);
    await runDetectAll();
  };

  const groups: Array<{ title: string; subtitle: string; items: ProviderCatalogEntry[] }> = [
    {
      title: "Local models",
      subtitle: "Auto-detected on default localhost ports. Runs completely on your machine.",
      items: PROVIDER_CATALOG.filter((p) => p.kind === "local"),
    },
    {
      title: "API key providers",
      subtitle: isTauriRuntime()
        ? "Keys are stored securely in your OS Keychain."
        : "In browser dev mode, keys stay in session memory only. In the Tauri desktop app, they use your OS Keychain.",
      items: PROVIDER_CATALOG.filter((p) => p.kind === "api_key"),
    },
    {
      title: "Subscription CLI bridges (opt-in)",
      subtitle:
        "Launches your own installed, signed-in CLI in an empty temp dir with tools disabled. Kenning never sees or stores tokens.",
      items: PROVIDER_CATALOG.filter((p) => p.kind === "cli_bridge"),
    },
    {
      title: "Locked-down ACP agent client (opt-in)",
      subtitle:
        "Spawns your own ACP-compatible agent binary over stdio in an empty temp dir with zero filesystem or terminal capabilities advertised.",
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

  return (
    <div className="stack-page">
      <header className="screen-head">
        <div>
          <h1 className="screen-title">AI & privacy</h1>
          <p className="screen-sub">
            Curated packs, Exam Simulation, FSRS Review, Mastery, and Rule-Based Notes work offline without AI. Connect a provider only when needed.
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          icon={<RefreshIcon size={14} />}
          disabled={detecting}
          onClick={() => void runDetectAll()}
        >
          {detecting ? "Detecting…" : "Re-detect providers"}
        </Button>
      </header>

      {message && (
        <div className="library-status" role="status">
          <CheckCircleIcon size={15} />
          <span>{message}</span>
        </div>
      )}

      <section className={`sheet ${config.noAiMode ? "noai-banner-active" : ""}`}>
        <div className="k-section-head" style={{ marginBottom: 0 }}>
          <div>
            <h2 className="sheet-title" style={{ margin: 0 }}>
              No-AI mode
            </h2>
            <p className="k-muted-text">
              When enabled, Kenning guarantees zero AI network or CLI calls anywhere in the app.
            </p>
          </div>
          <div className="switch-row" onClick={() => toggleNoAi(!config.noAiMode)}>
            <Switch checked={config.noAiMode} onChange={toggleNoAi} label="Toggle No-AI mode" />
            <strong>{config.noAiMode ? "No-AI mode on" : "Allow AI providers"}</strong>
          </div>
        </div>
      </section>

      {groups.map((group) => (
        <section key={group.title} className="sheet">
          <h2 className="sheet-title" style={{ marginBottom: 4 }}>
            {group.title}
          </h2>
          <p className="k-muted-text">{group.subtitle}</p>
          <div className="provider-list">
            {group.items.map((p) => {
              const st = statuses[p.id];
              const active = !config.noAiMode && config.activeProviderId === p.id;
              const bridgeKey =
                p.id === "claude-cli" || p.id === "codex-cli" || p.id === "acp-agent" ? p.id : null;
              const optedIn = bridgeKey ? Boolean(config.bridgeOptIn[bridgeKey]) : true;

              return (
                <article key={p.id} className={`provider-card ${active ? "is-active" : ""}`}>
                  <div className="provider-head">
                    <div className="provider-title-row">
                      <strong>{p.name}</strong>
                      <StatusBadge
                        status={st?.available ? "correct" : "unanswered"}
                        label={st ? st.detail : "Checking…"}
                      />
                    </div>
                    <Button
                      variant={active ? "secondary" : "primary"}
                      size="sm"
                      disabled={config.noAiMode || active || (Boolean(bridgeKey) && !optedIn)}
                      onClick={() => onChange({ ...config, activeProviderId: p.id })}
                    >
                      {active ? "Active" : "Use provider"}
                    </Button>
                  </div>

                  <p className="k-muted-text">{p.description}</p>
                  {p.notice && <p className="provider-notice">{p.notice}</p>}

                  {p.kind === "api_key" && (
                    <div className="provider-controls">
                      <input
                        type="password"
                        aria-label={`${p.name} API key`}
                        placeholder="Paste API key…"
                        value={draftKeys[p.id] ?? ""}
                        onChange={(e) => setDraftKeys((d) => ({ ...d, [p.id]: e.target.value }))}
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
                        <select
                          aria-label={`${p.name} model`}
                          value={config.models[p.id] ?? st.models[0]}
                          onChange={(e) =>
                            onChange({ ...config, models: { ...config.models, [p.id]: e.target.value } })
                          }
                        >
                          {st.models.map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))}
                        </select>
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
              <div className="switch-row" onClick={() => onChange({ ...config, allowLocalPbq: !config.allowLocalPbq })}>
                <Switch
                  checked={config.allowLocalPbq}
                  onChange={(v) => onChange({ ...config, allowLocalPbq: v })}
                  label="Allow local models to generate PBQs"
                />
                <span>Allow local models to generate PBQs (off by default for smaller models)</span>
              </div>
            </div>
          )}
        </section>
      ))}
    </div>
  );
}
