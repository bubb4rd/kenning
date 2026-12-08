import React, { useState } from "react";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_AI_CONFIG, type AIConfig, type ProviderId } from "@kenning/ai";
import { SettingsView } from "../src/SettingsView.tsx";

const mocks = vi.hoisted(() => {
  const keys = new Map<ProviderId, string>();
  return {
    keys,
    verifyProviderConnection: vi.fn(),
    checkForAppUpdate: vi.fn(),
    getAppVersion: vi.fn(async () => "0.3.2"),
    relaunchApp: vi.fn(async () => {}),
  };
});

vi.mock("../src/aiRuntime.ts", () => ({
  isTauriRuntime: () => false,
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
    kind: id === "ollama" || id === "lmstudio" ? "local" : "api_key",
    capabilities: { structuredOutput: true, vision: false, maxContext: 64000, allowPbq: false },
    detect: async () => {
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
}: {
  initialConfig: AIConfig;
  onLatestConfig?: (cfg: AIConfig) => void;
}) {
  const [cfg, setCfg] = useState<AIConfig>(initialConfig);
  const [shortcuts, setShortcuts] = useState(true);
  return (
    <SettingsView
      config={cfg}
      onChange={(next) => {
        setCfg(next);
        onLatestConfig?.(next);
      }}
      singleKeyShortcuts={shortcuts}
      onSingleKeyShortcutsChange={setShortcuts}
    />
  );
}

beforeEach(() => {
  mocks.keys.clear();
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
    expect(screen.getByText(/Nothing leaves this computer/i)).toBeTruthy();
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
    expect(screen.getByText(/Routing through Anthropic/i)).toBeTruthy();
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

  it("exposes selectable Claude models in both the hero Select and the Claude Code CLI drawer", async () => {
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
    expect(heroTrigger.textContent).toContain("Claude Sonnet");

    await user.click(heroTrigger);
    await user.click(await screen.findByRole("option", { name: /Claude Opus/i }));
    expect(latest.models["claude-cli"]).toBe("opus");

    // Expand Claude Code CLI drawer and verify per-model cards and custom model ID exist
    const yourProviders = screen.getByRole("heading", { name: "Your providers" }).closest("section")!;
    await user.click(within(yourProviders).getByRole("button", { name: "Expand Claude Code CLI" }));
    expect(within(yourProviders).getByRole("button", { name: /Claude Haiku/i })).toBeTruthy();
    expect(within(yourProviders).getByRole("button", { name: /Custom model ID/i })).toBeTruthy();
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
});
