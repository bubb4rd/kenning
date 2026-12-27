import React, { useState } from "react";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_AI_CONFIG, type AIConfig, type ProviderId, type ProviderStatus } from "@kenning/ai";
import { MemoryRepository, type Repository } from "@kenning/storage";
import { SettingsView } from "../src/SettingsView.tsx";
import { getVideoMode } from "../src/LessonVideos.tsx";
import { readBest, rememberTarget, reviewTarget, saveBest } from "../src/milestones.ts";
import type { DevPersistScope, DevSettingsState } from "../src/devSettings.ts";
import type { ResolvedTheme, ThemePreference } from "../src/theme.ts";

const mocks = vi.hoisted(() => {
  const keys = new Map<ProviderId, string>();
  const detectOverrides = new Map<ProviderId, ProviderStatus>();
  return {
    keys,
    detectOverrides,
    saveDetectedModelsCache: vi.fn(),
    verifyProviderConnection: vi.fn(),
    checkForAppUpdate: vi.fn(),
    getAppVersion: vi.fn(async () => "0.3.2"),
    relaunchApp: vi.fn(async () => {}),
  };
});

vi.mock("../src/aiRuntime.ts", () => ({
  isTauriRuntime: () => false,
  loadDetectedModelsCache: () => ({}),
  saveDetectedModelsCache: (...args: unknown[]) => mocks.saveDetectedModelsCache(...args),
  storeApiKey: vi.fn(async (id: ProviderId, val: string) => {
    mocks.keys.set(id, val);
  }),
  deleteApiKey: vi.fn(async (id: ProviderId) => {
    mocks.keys.delete(id);
  }),
  getApiKey: vi.fn(async (id: ProviderId) => mocks.keys.get(id) ?? null),
  buildProvider: (id: ProviderId) => ({
    id,
    name: id,
    kind:
      id === "ollama" || id === "lmstudio"
        ? "local"
        : id === "claude-cli" || id === "codex-cli" || id === "antigravity-cli"
          ? "cli_bridge"
          : id === "acp-agent"
            ? "acp"
            : "api_key",
    capabilities: { structuredOutput: true, vision: false, maxContext: 64000, allowPbq: false },
    detect: async () => {
      const override = mocks.detectOverrides.get(id);
      if (override) return override;
      if (id === "ollama") {
        return { available: true, detail: "2 models", models: ["llama3.2", "gemma3:4b"] };
      }
      const has = mocks.keys.has(id);
      return { available: has, detail: has ? "API key set" : "No API key" };
    },
    generate: async () => {
      throw new Error("not used in settings tests");
    },
  }),
  verifyProviderConnection: (...args: unknown[]) => mocks.verifyProviderConnection(...args),
}));

vi.mock("../src/updater.ts", () => ({
  checkForAppUpdate: (...args: unknown[]) => mocks.checkForAppUpdate(...args),
  getAppVersion: () => mocks.getAppVersion(),
  relaunchApp: () => mocks.relaunchApp(),
}));

function Harness({
  initialConfig,
  onLatestConfig,
  initialTheme = "system",
  systemTheme = "light",
  onLatestTheme,
  devMode,
  onLatestDev,
  repo,
}: {
  initialConfig: AIConfig;
  onLatestConfig?: (cfg: AIConfig) => void;
  initialTheme?: ThemePreference;
  systemTheme?: ResolvedTheme;
  onLatestTheme?: (next: ThemePreference) => void;
  devMode?: boolean;
  onLatestDev?: (next: DevSettingsState, scope?: DevPersistScope) => void;
  repo?: Repository;
}) {
  const [cfg, setCfg] = useState<AIConfig>(initialConfig);
  const [shortcuts, setShortcuts] = useState(true);
  const [theme, setTheme] = useState<ThemePreference>(initialTheme);
  const resolvedTheme: ResolvedTheme = theme === "system" ? systemTheme : theme;
  return (
    <SettingsView
      config={cfg}
      onChange={(next) => {
        setCfg(next);
        onLatestConfig?.(next);
      }}
      singleKeyShortcuts={shortcuts}
      onSingleKeyShortcutsChange={setShortcuts}
      theme={theme}
      resolvedTheme={resolvedTheme}
      onThemeChange={(next) => {
        setTheme(next);
        onLatestTheme?.(next);
      }}
      repo={repo}
      devMode={devMode}
      onUpdateDevSettings={onLatestDev}
    />
  );
}

beforeEach(() => {
  localStorage.clear();
  mocks.keys.clear();
  mocks.detectOverrides.clear();
  mocks.saveDetectedModelsCache.mockReset();
  mocks.verifyProviderConnection.mockReset();
  mocks.checkForAppUpdate.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("SettingsView", () => {
  it("hides Your providers and auto-opens Connect an AI provider when empty", async () => {
    render(<Harness initialConfig={{ ...DEFAULT_AI_CONFIG }} />);

    expect(screen.queryByRole("heading", { name: "Your providers" })).toBeNull();
    expect(screen.getByRole("heading", { name: /Connect an AI provider/i })).toBeTruthy();
    expect(screen.getByText(/No AI data leaves this computer/i)).toBeTruthy();
  });

  it("detects mismatched API key prefix, switches to the matched vendor in 1 click, toggles eye visibility, handles 401 and 200, and requires 2-click delete confirmation", async () => {
    const user = userEvent.setup();
    let latest: AIConfig = { ...DEFAULT_AI_CONFIG };
    render(<Harness initialConfig={latest} onLatestConfig={(c) => (latest = c)} />);

    // Open OpenAI drawer from catalog
    await user.click(screen.getByRole("button", { name: "Expand OpenAI" }));
    const openaiInput = screen.getByLabelText(/API key/i) as HTMLInputElement;
    expect(openaiInput.type).toBe("password");

    // Paste an Anthropic key into OpenAI -> instant mismatch warning + 1-click switch
    await user.type(openaiInput, "sk-ant-api03-testkey1234567890");
    expect(screen.getByText(/belongs to Anthropic/i)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /Switch to Anthropic/i }));

    // Anthropic drawer opens with draft moved over
    const anthropicInput = screen.getByLabelText(/API key/i, { selector: "input" }) as HTMLInputElement;
    expect(anthropicInput.value).toBe("sk-ant-api03-testkey1234567890");

    // Eye button reveals & hides unsaved draft key
    const eyeBtn = screen.getByRole("button", { name: /Show API key draft/i });
    await user.click(eyeBtn);
    expect(anthropicInput.type).toBe("text");
    await user.click(screen.getByRole("button", { name: /Hide API key draft/i }));
    expect(anthropicInput.type).toBe("password");

    // 401 auth failure keeps draft intact and shows inline error without saving
    mocks.verifyProviderConnection.mockResolvedValueOnce({
      ok: false,
      status: "auth_error",
      latencyMs: 90,
      detail: "Invalid API key (HTTP 401).",
    });
    await user.click(screen.getByRole("button", { name: /Save & connect/i }));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("Invalid API key");
    });
    expect(anthropicInput.value).toBe("sk-ant-api03-testkey1234567890");
    expect(mocks.keys.has("anthropic-api")).toBe(false);

    // 200 verification saves key, clears draft, activates Anthropic, and shows Your providers
    mocks.verifyProviderConnection.mockResolvedValueOnce({
      ok: true,
      status: "ok",
      latencyMs: 142,
      detail: "Connected.",
    });
    await user.click(screen.getByRole("button", { name: /Save & connect/i }));
    await waitFor(() => {
      expect(mocks.keys.get("anthropic-api")).toBe("sk-ant-api03-testkey1234567890");
    });
    expect(latest.activeProviderId).toBe("anthropic-api");
    expect(screen.getByRole("heading", { name: "Your providers" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: /Add another provider/i })).toBeTruthy();

    // 2-click inline delete confirmation
    const removeBtn = screen.getByRole("button", { name: "Remove key" });
    await user.click(removeBtn);
    expect(screen.getByText(/Delete from Session\?/i)).toBeTruthy();
    expect(mocks.keys.has("anthropic-api")).toBe(true);

    await user.click(screen.getByRole("button", { name: "Confirm remove" }));
    await waitFor(() => {
      expect(mocks.keys.has("anthropic-api")).toBe(false);
    });
  });

  it("preserves activeProviderId and saved switches in No-AI mode and restores cleanly", async () => {
    const user = userEvent.setup();
    mocks.keys.set("anthropic-api", "sk-ant-saved");
    let latest: AIConfig = {
      ...DEFAULT_AI_CONFIG,
      activeProviderId: "anthropic-api",
      configuredProviders: { "anthropic-api": true },
    };

    render(<Harness initialConfig={latest} onLatestConfig={(c) => (latest = c)} />);
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Your providers" })).toBeTruthy();
    });

    const noAiSwitch = screen.getByRole("switch", { name: /No-AI mode/i });
    await user.click(noAiSwitch);

    expect(latest.noAiMode).toBe(true);
    expect(latest.activeProviderId).toBe("anthropic-api");
    expect(screen.getByText(/Paused while No-AI mode is on/i)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Turn off No-AI" }));
    expect(latest.noAiMode).toBe(false);
    expect(latest.activeProviderId).toBe("anthropic-api");
    const header = within(screen.getByRole("region", { name: "Active AI routing" }));
    expect(header.getByRole("heading", { name: "Anthropic" })).toBeTruthy();
    expect(header.getByText("Session")).toBeTruthy();
  });

  it("shows the Codex sandbox status and keeps the model visible but disabled while paused", async () => {
    const user = userEvent.setup();
    render(
      <Harness
        initialConfig={{
          ...DEFAULT_AI_CONFIG,
          activeProviderId: "codex-cli",
          bridgeOptIn: { "codex-cli": true },
          models: { "codex-cli": "gpt-5.2-codex" },
        }}
      />,
    );

    const header = within(screen.getByRole("region", { name: "Active AI routing" }));
    expect(header.getByRole("heading", { name: "OpenAI Codex CLI" })).toBeTruthy();
    expect(header.getByText("Sandboxed")).toBeTruthy();
    expect(header.queryByRole("img", { name: /Data flow/ })).toBeNull();
    const toggle = header.getByRole("switch", { name: "No-AI mode" });
    const picker = header.getByRole("combobox") as HTMLButtonElement;
    expect(picker.textContent).toContain("GPT-5.2 Codex");
    toggle.focus();
    await user.tab();
    expect(document.activeElement).toBe(picker);

    await user.click(toggle);
    expect(header.queryByText("Sandboxed")).toBeNull();
    expect(picker.disabled).toBe(true);
    expect(picker.textContent).toContain("GPT-5.2 Codex");

    await user.click(toggle);
    expect(header.getByText("Sandboxed")).toBeTruthy();
    expect(picker.disabled).toBe(false);
    expect(picker.textContent).toContain("GPT-5.2 Codex");
  });

  it("switches across providers via the hero grouped custom Select and supports custom model IDs", async () => {
    const user = userEvent.setup();
    mocks.keys.set("anthropic-api", "sk-ant-saved");
    let latest: AIConfig = {
      ...DEFAULT_AI_CONFIG,
      activeProviderId: "anthropic-api",
      configuredProviders: { "anthropic-api": true, ollama: true },
      models: { "anthropic-api": "claude-sonnet-4-5", ollama: "llama3.2" },
    };

    render(<Harness initialConfig={latest} onLatestConfig={(c) => (latest = c)} />);
    const heroTrigger = await screen.findByRole("combobox", {
      name: /Quick switch active provider and model/i,
    });
    await user.click(heroTrigger);
    await user.click(await screen.findByRole("option", { name: /gemma3:4b/i }));
    expect(latest.activeProviderId).toBe("ollama");
    expect(latest.models.ollama).toBe("gemma3:4b");

    // Expand Anthropic and add a custom model ID
    const yourProviders = screen.getByRole("heading", { name: "Your providers" }).closest("section")!;
    await user.click(within(yourProviders).getByRole("button", { name: "Expand Anthropic" }));
    await user.click(screen.getByRole("button", { name: /Custom model ID/i }));
    const customInput = screen.getByLabelText(/Custom model ID for Anthropic/i);
    await user.type(customInput, "claude-custom-preview");
    await user.click(screen.getByRole("button", { name: "Add" }));

    expect(latest.customModels?.["anthropic-api"]).toContain("claude-custom-preview");
    expect(latest.models["anthropic-api"]).toBe("claude-custom-preview");
  });

  it("exposes selectable versioned Claude models in both the hero Select and the Claude Code CLI drawer", async () => {
    const user = userEvent.setup();
    let latest: AIConfig = {
      ...DEFAULT_AI_CONFIG,
      activeProviderId: "claude-cli",
      configuredProviders: { "claude-cli": true },
      bridgeOptIn: { "claude-cli": true },
    };

    render(<Harness initialConfig={latest} onLatestConfig={(c) => (latest = c)} />);
    const heroTrigger = await screen.findByRole("combobox", {
      name: /Quick switch active provider and model/i,
    });
    expect(heroTrigger.textContent).toContain("Claude Sonnet 5.5");

    await user.click(heroTrigger);
    await user.click(await screen.findByRole("option", { name: /Claude Opus 5\.5/i }));
    expect(latest.models["claude-cli"]).toBe("claude-opus-5-5");

    // Expand Claude Code CLI drawer and verify versioned per-model cards and custom model ID exist
    const yourProviders = screen.getByRole("heading", { name: "Your providers" }).closest("section")!;
    await user.click(within(yourProviders).getByRole("button", { name: "Expand Claude Code CLI" }));
    expect(within(yourProviders).getByRole("button", { name: /Claude Haiku 5\.5/i })).toBeTruthy();
    expect(within(yourProviders).getByRole("button", { name: /Custom model ID/i })).toBeTruthy();
  });

  it("displays live detected CLI model versions, resolves legacy aliases, and formats custom versioned slugs", async () => {
    const user = userEvent.setup();
    mocks.detectOverrides.set("claude-cli", {
      available: true,
      detail: "claude 2.1.337",
      models: ["claude-opus-5-5", "claude-sonnet-5-5"],
      detectedModels: [
        { id: "claude-opus-5-5", label: "Claude Opus 5.5", meta: "claude-opus-5-5", aliases: ["opus", "default"] },
        { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", meta: "claude-sonnet-5-5", aliases: ["sonnet"] },
      ],
    });
    let latest: AIConfig = {
      ...DEFAULT_AI_CONFIG,
      activeProviderId: "claude-cli",
      configuredProviders: { "claude-cli": true },
      bridgeOptIn: { "claude-cli": true },
      models: { "claude-cli": "sonnet" },
    };

    render(<Harness initialConfig={latest} onLatestConfig={(c) => (latest = c)} />);
    const heroTrigger = await screen.findByRole("combobox", {
      name: /Quick switch active provider and model/i,
    });
    await waitFor(() => {
      expect(heroTrigger.textContent).toContain("Claude Sonnet 5.5");
    });

    // Add a custom versioned model slug like astra-6.2 and confirm it renders as "Astra 6.2"
    const yourProviders = screen.getByRole("heading", { name: "Your providers" }).closest("section")!;
    await user.click(within(yourProviders).getByRole("button", { name: "Expand Claude Code CLI" }));
    await user.click(within(yourProviders).getByRole("button", { name: /Custom model ID/i }));
    const customInput = within(yourProviders).getByLabelText(/Custom model ID for Claude Code CLI/i);
    await user.type(customInput, "astra-6.2");
    await user.click(within(yourProviders).getByRole("button", { name: "Add" }));

    expect(latest.models["claude-cli"]).toBe("astra-6.2");
    await waitFor(() => {
      expect(heroTrigger.textContent).toContain("Astra 6.2");
    });
  });

  it("includes Antigravity CLI (Google / Gemini) under Signed-in CLI with opt-in and versioned Gemini models", async () => {
    const user = userEvent.setup();
    mocks.detectOverrides.set("antigravity-cli", {
      available: true,
      detail: "agy 1.5.25",
      models: ["gemini-4-neon-high", "gemini-4-carbon-medium"],
      detectedModels: [
        { id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)", meta: "gemini-4-neon-high" },
        { id: "gemini-4-carbon-medium", label: "Gemini 4 Carbon (Medium)", meta: "gemini-4-carbon-medium" },
      ],
    });
    let latest: AIConfig = { ...DEFAULT_AI_CONFIG };

    render(<Harness initialConfig={latest} onLatestConfig={(c) => (latest = c)} />);

    // Filter to Signed-in CLI and search for gemini
    await user.click(screen.getByRole("button", { name: /^Signed-in CLI$/ }));
    const searchInput = screen.getByLabelText(/Search providers/i);
    await user.type(searchInput, "gemini");

    const expandBtn = await screen.findByRole("button", { name: "Expand Antigravity CLI" });
    await user.click(expandBtn);

    // Requires explicit opt-in checkbox
    const optInCheckbox = screen.getByRole("checkbox", {
      name: /I acknowledge this uses my own plan limits/i,
    });
    await user.click(optInCheckbox);
    expect(latest.bridgeOptIn["antigravity-cli"]).toBe(true);

    // Detected versioned Gemini models appear and can be selected
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Gemini 4 Carbon \(Medium\)/i })).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: /Gemini 4 Carbon \(Medium\)/i }));
    expect(latest.models["antigravity-cli"]).toBe("gemini-4-carbon-medium");
  });

  it("switches cleanly between Privacy, Study, and App & updates tabs", async () => {
    const user = userEvent.setup();
    mocks.checkForAppUpdate.mockResolvedValue({ status: "up_to_date", currentVersion: "0.3.2" });

    render(<Harness initialConfig={{ ...DEFAULT_AI_CONFIG }} />);

    await user.click(screen.getByRole("tab", { name: "Privacy & data" }));
    expect(screen.getByRole("heading", { name: /Privacy & data boundaries/i })).toBeTruthy();

    await user.click(screen.getByRole("tab", { name: "Study & keyboard" }));
    expect(screen.getByRole("heading", { name: /Keyboard & accessibility/i })).toBeTruthy();

    await user.click(screen.getByRole("tab", { name: "App & updates" }));
    expect(screen.getByRole("heading", { name: /App & updates/i })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /Check for updates/i }));
    await waitFor(() => {
      expect(screen.getByText(/latest release/i)).toBeTruthy();
    });
  });

  it("lets the user switch between System, Light, and Dark appearance in App & updates", async () => {
    const user = userEvent.setup();
    let latestTheme: ThemePreference = "system";

    render(
      <Harness
        initialConfig={{ ...DEFAULT_AI_CONFIG }}
        initialTheme="system"
        systemTheme="dark"
        onLatestTheme={(next) => {
          latestTheme = next;
        }}
      />,
    );

    await user.click(screen.getByRole("tab", { name: "App & updates" }));
    expect(screen.getByRole("heading", { name: "Appearance" })).toBeTruthy();
    expect(screen.getByText("Theme (Dark)")).toBeTruthy();

    const group = screen.getByRole("radiogroup", { name: "Theme" });
    expect(within(group).getByRole("radio", { name: "System" }).getAttribute("aria-checked")).toBe("true");

    await user.click(within(group).getByRole("radio", { name: "Dark" }));
    expect(latestTheme).toBe("dark");
    expect(within(group).getByRole("radio", { name: "Dark" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("Theme")).toBeTruthy();

    await user.click(within(group).getByRole("radio", { name: "Light" }));
    expect(latestTheme).toBe("light");
    expect(within(group).getByRole("radio", { name: "Light" }).getAttribute("aria-checked")).toBe("true");
  });

  it("shows a Tailscale status when Ollama uses a Tailscale host and skips detection in No-AI mode", async () => {
    const user = userEvent.setup();
    render(
      <Harness
        initialConfig={{
          ...DEFAULT_AI_CONFIG,
          activeProviderId: "ollama",
          configuredProviders: { ollama: true },
          baseUrls: { ollama: "http://100.88.42.7:11434" },
          models: { ollama: "llama3.2" },
        }}
      />,
    );

    const header = within(screen.getByRole("region", { name: "Active AI routing" }));
    expect(header.getByRole("heading", { name: "Ollama" })).toBeTruthy();
    expect(header.getByText("Tailscale")).toBeTruthy();
    expect(header.queryByText("Sandboxed")).toBeNull();

    // Turning on No-AI mode blocks live testing and shows the No-AI notice.
    await user.click(screen.getByRole("switch", { name: /No-AI mode/i }));
    expect(screen.getByText(/No-AI mode is active/i)).toBeTruthy();
    mocks.verifyProviderConnection.mockClear();
    await user.click(screen.getByRole("button", { name: /Refresh providers/i }));
    expect(screen.getByText(/Turn it off to check providers/i)).toBeTruthy();
    expect(mocks.verifyProviderConnection).not.toHaveBeenCalled();
  });

  it("exposes the Allow PBQ generation toggle directly inside the Ollama drawer in AI & providers", async () => {
    const user = userEvent.setup();
    let latest: AIConfig = {
      ...DEFAULT_AI_CONFIG,
      activeProviderId: "ollama",
      configuredProviders: { ollama: true },
      baseUrls: { ollama: "http://100.88.42.7:11434" },
      models: { ollama: "qwen3:14b" },
      allowLocalPbq: false,
    };

    render(<Harness initialConfig={latest} onLatestConfig={(c) => (latest = c)} />);

    await user.click(screen.getByRole("button", { name: "Expand Ollama" }));
    const pbqSwitch = screen.getByRole("switch", { name: /Allow PBQ generation for Ollama/i });
    expect(pbqSwitch.getAttribute("aria-checked")).toBe("false");

    await user.click(pbqSwitch);
    expect(latest.allowLocalPbq).toBe(true);
    expect(pbqSwitch.getAttribute("aria-checked")).toBe("true");
  });

  it("hides the Developer tab when devMode is false and exposes icon and override controls when devMode is true", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<Harness initialConfig={{ ...DEFAULT_AI_CONFIG }} devMode={false} />);
    expect(screen.queryByRole("tab", { name: "Developer" })).toBeNull();
    unmount();

    render(<Harness initialConfig={{ ...DEFAULT_AI_CONFIG }} devMode={true} />);
    const devTab = screen.getByRole("tab", { name: "Developer" });
    await user.click(devTab);

    expect(screen.getByRole("heading", { name: /App icon & window identity/i })).toBeTruthy();

    const iconGroup = screen.getByRole("group", { name: "Kenning brand app icons" });
    expect(within(iconGroup).getAllByRole("button")).toHaveLength(6);

    const whiteOnGradientBtn = screen.getByRole("button", { name: /White K on Purple/i });
    expect(whiteOnGradientBtn.getAttribute("aria-pressed")).toBe("false");
    await user.click(whiteOnGradientBtn);
    expect(whiteOnGradientBtn.getAttribute("aria-pressed")).toBe("true");

    // Flip simulated updater override to "Available" and verify App & updates tab uses it.
    const simGroup = screen.getByRole("radiogroup", { name: "Simulated updater result" });
    await user.click(within(simGroup).getByRole("radio", { name: "Available" }));

    await user.click(screen.getByRole("tab", { name: "App & updates" }));
    await user.click(screen.getByRole("button", { name: "Check for updates" }));
    expect(await screen.findByText(/Kenning v99\.0\.0-dev available/i)).toBeTruthy();
    expect(mocks.checkForAppUpdate).not.toHaveBeenCalled();
  });

  it("exposes 3-way online video controls in Privacy & data and clears milestones on study progress reset", async () => {
    const user = userEvent.setup();
    const repo = new MemoryRepository();
    const resetSpy = vi.spyOn(repo, "resetStudyProgress");
    saveBest("secplus:SY0-701", 8);
    rememberTarget("secplus:SY0-701", "2026-12-26", 3);

    render(<Harness initialConfig={{ ...DEFAULT_AI_CONFIG }} repo={repo} />);

    // Privacy & data hosts the 3-way Online lesson videos control alongside trimmed privacy rows.
    await user.click(screen.getByRole("tab", { name: "Privacy & data" }));
    const videoGroup = screen.getByRole("radiogroup", { name: "Online lesson videos" });
    expect(within(videoGroup).getByRole("radio", { name: "Ask first" }).getAttribute("aria-checked")).toBe("true");
    await user.click(within(videoGroup).getByRole("radio", { name: "Load on click" }));
    expect(getVideoMode()).toBe("click");

    // Resetting study progress in App & updates resets both repo state and local milestone storage.
    await user.click(screen.getByRole("tab", { name: "App & updates" }));
    await user.click(screen.getByRole("button", { name: "Reset progress" }));
    await user.click(screen.getByRole("button", { name: "Confirm reset" }));
    await waitFor(() => {
      expect(resetSpy).toHaveBeenCalledTimes(1);
    });
    expect(readBest("secplus:SY0-701")).toBe(0);
    expect(reviewTarget("secplus:SY0-701", "2026-12-26")).toBe(5);
  });
});
