import { clearMilestones } from "./milestones.ts";
import { useId, useState } from "react";
import type { AIConfig } from "@kenning/ai";
import type { Pack } from "@kenning/core";
import type { Repository } from "@kenning/storage";
import {
  AlertCircleIcon,
  Button,
  CheckCircleIcon,
  MonitorIcon,
  MoonIcon,
  RefreshIcon,
  Segmented,
  StatusBadge,
  SunIcon,
  Switch,
  TerminalIcon,
  useToast,
} from "@kenning/ui";
import { isTauriRuntime } from "./aiRuntime.ts";
import {
  DEFAULT_DEV_SETTINGS,
  DEV_ICON_PRESETS,
  getDevIconPreset,
  sanitizeWindowTitleTag,
  type DevIconPresetId,
  type DevPersistScope,
  type DevPlatformOverride,
  type DevSettingsState,
  type DevSimulatedUpdate,
} from "./devSettings.ts";
import { formatUiScale, UI_SCALES, type UiScale } from "./scale.ts";
import type { ResolvedTheme, ThemePreference } from "./theme.ts";

export interface DevDiagnosticsInfo {
  storageBackend: "sqlite" | "localStorage" | "uninitialized";
  activePackTitle: string;
  activeExamCode: string;
  solvedCount: number;
  questionCount: number;
  dueCount: number;
  detectedPlatform: "mac" | "windows" | undefined;
  effectivePlatform: "mac" | "windows" | undefined;
}

interface DevSettingsPanelProps {
  panelId: string;
  labelledBy: string;
  devSettings: DevSettingsState;
  persistScope: DevPersistScope;
  onUpdateDevSettings: (next: DevSettingsState, nextScope?: DevPersistScope) => void;
  onResetAllDevSettings: () => void;
  iconSyncStatus: { tone: "ok" | "warn" | "muted"; text: string } | null;
  config: AIConfig;
  onConfigChange: (next: AIConfig) => void;
  theme: ThemePreference;
  resolvedTheme: ResolvedTheme;
  onThemeChange?: (next: ThemePreference) => void;
  uiScale: UiScale;
  onUiScaleChange?: (next: UiScale) => void;
  repo: Repository | null;
  activePack?: Pack | null;
  onStudyDataChanged?: () => Promise<void>;
  onClearDetectedModelsCache?: () => void;
  diagnostics?: DevDiagnosticsInfo;
}

const DETECTED_MODELS_STORAGE_KEY = "kenning.detectedModels.v1";
const UI_PREF_KEYS = [
  "kenning.ui.v1",
  "kenning.singleKeyShortcuts",
  "kenning.practice.queueVisible.v1",
  "kenning.practice.prefs.v1",
  "kenning.acronyms.roleCheck.v1",
  "kenning.tutor.width.v1",
];

export function DevSettingsPanel({
  panelId,
  labelledBy,
  devSettings,
  persistScope,
  onUpdateDevSettings,
  onResetAllDevSettings,
  iconSyncStatus,
  config,
  onConfigChange,
  theme,
  resolvedTheme,
  onThemeChange,
  uiScale,
  onUiScaleChange,
  repo,
  activePack = null,
  onStudyDataChanged,
  onClearDetectedModelsCache,
  diagnostics,
}: DevSettingsPanelProps) {
  const titleInputId = useId();
  const bannerSwitchId = useId();
  const bannerLabelId = useId();
  const noAiSwitchId = useId();
  const noAiLabelId = useId();
  const motionSwitchId = useId();
  const motionLabelId = useId();
  const outlinesSwitchId = useId();
  const outlinesLabelId = useId();
  const fallbackSwitchId = useId();
  const fallbackLabelId = useId();

  const { pushToast } = useToast();
  const [seedBusy, setSeedBusy] = useState(false);
  const [actionFeedback, setActionFeedback] = useState<{ tone: "ok" | "error" | "warn"; text: string } | null>(null);
  const [confirmResetData, setConfirmResetData] = useState(false);

  const selectedPreset = getDevIconPreset(devSettings.iconPreset);
  const runtimeLabel = isTauriRuntime() ? "Tauri debug" : "Browser (Vite dev)";

  const patch = (partial: Partial<DevSettingsState>, nextScope?: DevPersistScope) => {
    onUpdateDevSettings({ ...devSettings, ...partial }, nextScope);
  };

  const handleSelectIcon = (presetId: DevIconPresetId) => {
    patch({ iconPreset: presetId });
  };

  const handleResetIcon = () => {
    patch({
      iconPreset: DEFAULT_DEV_SETTINGS.iconPreset,
      windowTitleTag: DEFAULT_DEV_SETTINGS.windowTitleTag,
      showDevBanner: DEFAULT_DEV_SETTINGS.showDevBanner,
    });
  };

  const handleSeedDemo = async () => {
    if (!repo || !activePack) {
      setActionFeedback({ tone: "warn", text: "Open a pack with storage ready before seeding demo history." });
      return;
    }
    setSeedBusy(true);
    setActionFeedback(null);
    try {
      const { seedDemoHistory } = await import("./devSeed.ts");
      await seedDemoHistory(repo, activePack);
      await onStudyDataChanged?.();
      setActionFeedback({
        tone: "ok",
        text: `Seeded 3 weeks of demo practice and a completed exam for ${activePack.title}.`,
      });
    } catch (err) {
      setActionFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : "Could not seed demo history.",
      });
    } finally {
      setSeedBusy(false);
    }
  };

  const handleResetProgress = async () => {
    if (!repo?.resetStudyProgress) return;
    setSeedBusy(true);
    setActionFeedback(null);
    try {
      await repo.resetStudyProgress();
      clearMilestones();
      await onStudyDataChanged?.();
      setConfirmResetData(false);
      setActionFeedback({ tone: "ok", text: "Cleared local study progress and review schedules." });
    } catch (err) {
      setActionFeedback({
        tone: "error",
        text: err instanceof Error ? err.message : "Could not reset study progress.",
      });
    } finally {
      setSeedBusy(false);
    }
  };

  const handleClearModelsCache = () => {
    try {
      window.localStorage.removeItem(DETECTED_MODELS_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
    onClearDetectedModelsCache?.();
    setActionFeedback({ tone: "ok", text: "Cleared cached detected AI models." });
  };

  const handleResetUiPrefs = () => {
    try {
      for (const key of UI_PREF_KEYS) {
        window.localStorage.removeItem(key);
      }
    } catch {
      // Ignore storage errors
    }
    setActionFeedback({ tone: "ok", text: "Cleared saved UI layout & screen preference keys. Reload to verify defaults." });
  };

  const fireSampleToast = (tone: "info" | "success" | "warning" | "error") => {
    const samples = {
      info: {
        title: "Developer info toast",
        hint: "Previewing standard informational toast styling and motion.",
      },
      success: {
        title: "Developer success toast",
        hint: "Previewing confirmation toast feedback.",
      },
      warning: {
        title: "Developer warning toast",
        hint: "Previewing non-blocking warning styling.",
      },
      error: {
        title: "Developer error toast",
        hint: "Previewing error alert contrast and dismissal.",
      },
    };
    const sample = samples[tone];
    pushToast({
      id: `dev-sample-${tone}-${Date.now()}`,
      tone,
      title: sample.title,
      hint: sample.hint,
    });
  };

  const hasCustomOverrides =
    devSettings.platformOverride !== "auto" ||
    devSettings.reducedMotion ||
    devSettings.layoutOutlines ||
    devSettings.simulateStorageFallback ||
    devSettings.simulatedUpdate !== "off";

  return (
    <div id={panelId} role="tabpanel" aria-labelledby={labelledBy} className="st-panel">
      {/* 1. App Icon & Window Identity */}
      <section className="sheet">
        <div className="st-sheet-head">
          <div className="st-p-name-line">
            <h2 className="sheet-title">App icon &amp; window identity</h2>
            <StatusBadge status="info" label="Dev build only" />
          </div>
          <Button variant="secondary" size="sm" onClick={handleResetIcon}>
            Reset icon
          </Button>
        </div>

        <div className="st-dev-icon-grid" role="group" aria-label="Kenning brand app icons">
          {DEV_ICON_PRESETS.map((preset) => {
            const selected = devSettings.iconPreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                className={`st-dev-icon-tile ${selected ? "is-selected" : ""}`}
                aria-pressed={selected}
                onClick={() => handleSelectIcon(preset.id)}
              >
                <img
                  src={preset.src}
                  alt=""
                  width={52}
                  height={52}
                  className="st-dev-icon-img"
                />
                <span className="st-dev-icon-label">{preset.label}</span>
              </button>
            );
          })}
        </div>

        <div className="st-kv-list" style={{ marginTop: 14 }}>
          <div className="st-kv-row st-theme-row">
            <div>
              <div className="st-kv-title">Save scope</div>
              <p className="st-kv-desc">
                {persistScope === "session"
                  ? "Stored in sessionStorage — only this window uses these dev settings."
                  : "Stored in localStorage — automatically re-applied on every dev launch."}
              </p>
            </div>
            <div className="st-theme-control">
              <Segmented<DevPersistScope>
                label="Dev settings save scope"
                size="sm"
                value={persistScope}
                onChange={(nextScope) => onUpdateDevSettings(devSettings, nextScope)}
                options={[
                  { value: "global", label: "All dev launches" },
                  { value: "session", label: "This session" },
                ]}
              />
            </div>
          </div>

          <div className="st-kv-row">
            <div>
              <label htmlFor={titleInputId} className="st-kv-title">
                Window title tag
              </label>
              <p className="st-kv-desc">
                Appends a bracketed label (for example, <code>Kenning [worktree]</code>) to the OS window title and browser tab.
              </p>
            </div>
            <input
              id={titleInputId}
              type="text"
              className="st-input st-dev-title-input"
              maxLength={32}
              value={devSettings.windowTitleTag}
              placeholder="e.g. dev-settings"
              onChange={(e) => patch({ windowTitleTag: sanitizeWindowTitleTag(e.target.value) })}
            />
          </div>

          <div className="st-kv-row">
            <div>
              <label id={bannerLabelId} htmlFor={bannerSwitchId} className="st-kv-title">
                Show dev indicator in toolbar
              </label>
              <p className="st-kv-desc">
                Displays a compact badge with the active brand mark ({selectedPreset.label}) next to the breadcrumb.
              </p>
            </div>
            <Switch
              id={bannerSwitchId}
              checked={devSettings.showDevBanner}
              onChange={(checked) => patch({ showDevBanner: checked })}
              aria-labelledby={bannerLabelId}
            />
          </div>
        </div>

        {iconSyncStatus && (
          <div
            className={`st-status-strip is-${iconSyncStatus.tone}`}
            role="status"
            style={{ marginTop: 10 }}
          >
            <span className="st-status-strip-left">
              {iconSyncStatus.tone === "ok" ? (
                <CheckCircleIcon size={15} />
              ) : iconSyncStatus.tone === "warn" ? (
                <AlertCircleIcon size={15} />
              ) : (
                <TerminalIcon size={15} />
              )}
              <span>{iconSyncStatus.text}</span>
            </span>
          </div>
        )}
      </section>

      {/* 2. UI & Platform Overrides */}
      <section className="sheet">
        <div className="st-sheet-head">
          <div>
            <h2 className="sheet-title">UI &amp; platform overrides</h2>
            <p className="st-sheet-sub">
              Flip window chrome, accessibility, and updater simulation flags to test edge cases across the app.
            </p>
          </div>
          {hasCustomOverrides && (
            <Button variant="secondary" size="sm" onClick={onResetAllDevSettings}>
              Reset all dev overrides
            </Button>
          )}
        </div>

        <div className="st-kv-list">
          <div className="st-kv-row st-theme-row">
            <div>
              <div className="st-kv-title">Window chrome platform</div>
              <p className="st-kv-desc">
                Preview macOS traffic-light padding, Windows caption controls, or web toolbar layout on any OS.
              </p>
            </div>
            <div className="st-theme-control">
              <Segmented<DevPlatformOverride>
                label="Window chrome platform override"
                size="sm"
                value={devSettings.platformOverride}
                onChange={(next) => patch({ platformOverride: next })}
                options={[
                  { value: "auto", label: "Auto" },
                  { value: "mac", label: "macOS" },
                  { value: "windows", label: "Windows" },
                  { value: "web", label: "Web" },
                ]}
              />
            </div>
          </div>

          <div className="st-kv-row st-theme-row">
            <div>
              <div className="st-kv-title">Quick theme &amp; zoom</div>
              <p className="st-kv-desc">
                Active: {resolvedTheme === "dark" ? "Dark" : "Light"} at {formatUiScale(uiScale)}.
              </p>
            </div>
            <div className="st-dev-inline-controls">
              <Segmented<ThemePreference>
                label="Quick theme override"
                size="sm"
                value={theme}
                onChange={(next) => onThemeChange?.(next)}
                options={[
                  { value: "system", label: "System", icon: <MonitorIcon size={14} /> },
                  { value: "light", label: "Light", icon: <SunIcon size={14} /> },
                  { value: "dark", label: "Dark", icon: <MoonIcon size={14} /> },
                ]}
              />
              <Segmented<string>
                label="Quick interface zoom"
                size="sm"
                value={String(uiScale)}
                onChange={(next) => onUiScaleChange?.(Number(next) as UiScale)}
                options={UI_SCALES.map((s) => ({ value: String(s), label: formatUiScale(s) }))}
              />
            </div>
          </div>

          <div className="st-kv-row">
            <div>
              <label id={noAiLabelId} htmlFor={noAiSwitchId} className="st-kv-title">
                Global No-AI mode
              </label>
              <p className="st-kv-desc">
                Quickly toggle offline / No-AI badges and verify AI-disabled flows without switching tabs.
              </p>
            </div>
            <Switch
              id={noAiSwitchId}
              checked={config.noAiMode}
              onChange={(checked) => onConfigChange({ ...config, noAiMode: checked })}
              aria-labelledby={noAiLabelId}
            />
          </div>

          <div className="st-kv-row">
            <div>
              <label id={motionLabelId} htmlFor={motionSwitchId} className="st-kv-title">
                Simulate reduced motion
              </label>
              <p className="st-kv-desc">
                Disables CSS transitions and animations globally to inspect reduced-motion behavior.
              </p>
            </div>
            <Switch
              id={motionSwitchId}
              checked={devSettings.reducedMotion}
              onChange={(checked) => patch({ reducedMotion: checked })}
              aria-labelledby={motionLabelId}
            />
          </div>

          <div className="st-kv-row">
            <div>
              <label id={outlinesLabelId} htmlFor={outlinesSwitchId} className="st-kv-title">
                Layout outlines
              </label>
              <p className="st-kv-desc">
                Draws subtle dashed outlines around the sidebar, toolbar, sheets, and rows to inspect alignment.
              </p>
            </div>
            <Switch
              id={outlinesSwitchId}
              checked={devSettings.layoutOutlines}
              onChange={(checked) => patch({ layoutOutlines: checked })}
              aria-labelledby={outlinesLabelId}
            />
          </div>

          <div className="st-kv-row">
            <div>
              <label id={fallbackLabelId} htmlFor={fallbackSwitchId} className="st-kv-title">
                Simulate SQLite fallback alert
              </label>
              <p className="st-kv-desc">
                Shows the database-unavailable warning banner at the top of the screen without touching SQLite.
              </p>
            </div>
            <Switch
              id={fallbackSwitchId}
              checked={devSettings.simulateStorageFallback}
              onChange={(checked) => patch({ simulateStorageFallback: checked })}
              aria-labelledby={fallbackLabelId}
            />
          </div>

          <div className="st-kv-row st-theme-row">
            <div>
              <div className="st-kv-title">Simulate updater check result</div>
              <p className="st-kv-desc">
                Overrides “Check for updates” in the App &amp; updates tab so you can test release notes and progress UI.
              </p>
            </div>
            <div className="st-theme-control">
              <Segmented<DevSimulatedUpdate>
                label="Simulated updater result"
                size="sm"
                value={devSettings.simulatedUpdate}
                onChange={(next) => patch({ simulatedUpdate: next })}
                options={[
                  { value: "off", label: "Off" },
                  { value: "up_to_date", label: "Up to date" },
                  { value: "available", label: "Available" },
                  { value: "error", label: "Error" },
                ]}
              />
            </div>
          </div>
        </div>
      </section>

      {/* 3. Study Data & UI Triggers */}
      <section className="sheet">
        <div className="st-sheet-head">
          <div>
            <h2 className="sheet-title">Study data &amp; UI triggers</h2>
            <p className="st-sheet-sub">
              Seed realistic study history, verify empty states, fire sample toasts, or clear cached state.
            </p>
          </div>
        </div>

        <div className="st-kv-list">
          <div className="st-kv-row">
            <div>
              <div className="st-kv-title">Demo study history</div>
              <p className="st-kv-desc">
                Records 3 weeks of mixed practice and one completed exam through the real repository for the active pack.
              </p>
            </div>
            <div className="form-actions">
              <Button
                variant="secondary"
                size="sm"
                icon={<RefreshIcon size={14} />}
                disabled={seedBusy || !repo || !activePack}
                onClick={() => void handleSeedDemo()}
              >
                {seedBusy ? "Working…" : "Seed demo data"}
              </Button>
              {confirmResetData ? (
                <>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={seedBusy}
                    onClick={() => setConfirmResetData(false)}
                  >
                    Cancel
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    disabled={seedBusy}
                    onClick={() => void handleResetProgress()}
                  >
                    Confirm reset
                  </Button>
                </>
              ) : (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={seedBusy || !repo?.resetStudyProgress}
                  onClick={() => setConfirmResetData(true)}
                >
                  Reset progress
                </Button>
              )}
            </div>
          </div>

          <div className="st-kv-row">
            <div>
              <div className="st-kv-title">Test toast notifications</div>
              <p className="st-kv-desc">
                Trigger each toast severity to check contrast, wrapping, and stacking behavior.
              </p>
            </div>
            <div className="form-actions">
              <Button variant="secondary" size="sm" onClick={() => fireSampleToast("info")}>
                Info
              </Button>
              <Button variant="secondary" size="sm" onClick={() => fireSampleToast("success")}>
                Success
              </Button>
              <Button variant="secondary" size="sm" onClick={() => fireSampleToast("warning")}>
                Warning
              </Button>
              <Button variant="secondary" size="sm" onClick={() => fireSampleToast("error")}>
                Error
              </Button>
            </div>
          </div>

          <div className="st-kv-row">
            <div>
              <div className="st-kv-title">Local caches &amp; preferences</div>
              <p className="st-kv-desc">
                Clear cached CLI/local model detection or wipe UI preference keys to test first-run layout.
              </p>
            </div>
            <div className="form-actions">
              <Button variant="secondary" size="sm" onClick={handleClearModelsCache}>
                Clear models cache
              </Button>
              <Button variant="secondary" size="sm" onClick={handleResetUiPrefs}>
                Reset UI prefs
              </Button>
            </div>
          </div>
        </div>

        {actionFeedback && (
          <div
            className={`st-status-strip is-${actionFeedback.tone}`}
            role={actionFeedback.tone === "error" ? "alert" : "status"}
            style={{ marginTop: 10 }}
          >
            <span className="st-status-strip-left">
              {actionFeedback.tone === "ok" ? (
                <CheckCircleIcon size={15} />
              ) : (
                <AlertCircleIcon size={15} />
              )}
              <span>{actionFeedback.text}</span>
            </span>
          </div>
        )}
      </section>

      {/* 4. Runtime Diagnostics */}
      <section className="sheet">
        <div className="st-sheet-head">
          <div>
            <h2 className="sheet-title">Runtime diagnostics</h2>
            <p className="st-sheet-sub">Live snapshot of the active environment and study scope.</p>
          </div>
        </div>

        <dl className="st-dev-diag-grid">
          <div className="st-dev-diag-item">
            <dt>Runtime</dt>
            <dd>{runtimeLabel}</dd>
          </div>
          <div className="st-dev-diag-item">
            <dt>Storage</dt>
            <dd>{diagnostics?.storageBackend ?? (repo ? "ready" : "uninitialized")}</dd>
          </div>
          <div className="st-dev-diag-item">
            <dt>Active pack</dt>
            <dd>
              {diagnostics
                ? `${diagnostics.activePackTitle} (${diagnostics.activeExamCode})`
                : activePack
                  ? activePack.title
                  : "—"}
            </dd>
          </div>
          <div className="st-dev-diag-item">
            <dt>Progress</dt>
            <dd className="tabular">
              {diagnostics
                ? `${diagnostics.solvedCount}/${diagnostics.questionCount} solved · ${diagnostics.dueCount} due`
                : "—"}
            </dd>
          </div>
          <div className="st-dev-diag-item">
            <dt>Window chrome</dt>
            <dd>
              {diagnostics
                ? `${diagnostics.detectedPlatform ?? "web"} → ${diagnostics.effectivePlatform ?? "web"}`
                : devSettings.platformOverride}
            </dd>
          </div>
          <div className="st-dev-diag-item">
            <dt>Active icon</dt>
            <dd>{selectedPreset.label}</dd>
          </div>
        </dl>
      </section>
    </div>
  );
}
