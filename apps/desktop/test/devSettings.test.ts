import { beforeEach, describe, expect, it } from "vitest";
import {
  applyDevAppIcon,
  applyDevDomFlags,
  applyDevWindowTitle,
  buildSimulatedUpdateResult,
  clearDevSettings,
  DEFAULT_DEV_SETTINGS,
  DEV_ICON_PRESETS,
  getDevIconPreset,
  loadDevSettings,
  normalizeDevSettings,
  resolveEffectiveWindowPlatform,
  saveDevSettings,
} from "../src/devSettings.ts";

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  document.documentElement.removeAttribute("data-dev-reduced-motion");
  document.documentElement.removeAttribute("data-dev-outlines");
  document.title = "Kenning";
  document.head.innerHTML = "";
});

describe("devSettings", () => {
  it("exposes strictly the 6 official Kenning brand icon variants", () => {
    expect(DEV_ICON_PRESETS.map((p) => p.id)).toEqual([
      "gradient-on-dark",
      "white-on-dark",
      "gradient-on-light",
      "black-on-light",
      "white-on-gradient",
      "black-on-gradient",
    ]);
    for (const preset of DEV_ICON_PRESETS) {
      expect(preset.src).toBeTruthy();
      expect(preset.macosSrc).toBeTruthy();
    }
    expect(getDevIconPreset("white-on-gradient").label).toBe("White K on Purple");
  });

  it("normalizes invalid stored icon presets back to the default brand icon", () => {
    const normalized = normalizeDevSettings({
      iconPreset: "emerald",
      platformOverride: "invalid",
      reducedMotion: true,
      windowTitleTag: "  pr-42\n",
    });
    expect(normalized.iconPreset).toBe("gradient-on-dark");
    expect(normalized.platformOverride).toBe("auto");
    expect(normalized.reducedMotion).toBe(true);
    expect(normalized.windowTitleTag).toBe("pr-42");
  });

  it("supports global (localStorage) and per-window (sessionStorage) persistence scopes", () => {
    saveDevSettings({ ...DEFAULT_DEV_SETTINGS, iconPreset: "white-on-gradient" }, "global");
    expect(loadDevSettings()).toEqual({
      state: { ...DEFAULT_DEV_SETTINGS, iconPreset: "white-on-gradient" },
      scope: "global",
    });

    // Session scope overrides global for the active window without clobbering localStorage.
    saveDevSettings({ ...DEFAULT_DEV_SETTINGS, iconPreset: "black-on-light" }, "session");
    expect(loadDevSettings()).toEqual({
      state: { ...DEFAULT_DEV_SETTINGS, iconPreset: "black-on-light" },
      scope: "session",
    });

    // Switching back to global clears the session override.
    saveDevSettings({ ...DEFAULT_DEV_SETTINGS, iconPreset: "gradient-on-light" }, "global");
    expect(loadDevSettings()).toEqual({
      state: { ...DEFAULT_DEV_SETTINGS, iconPreset: "gradient-on-light" },
      scope: "global",
    });

    expect(clearDevSettings()).toEqual({ state: DEFAULT_DEV_SETTINGS, scope: "global" });
    expect(loadDevSettings().state).toEqual(DEFAULT_DEV_SETTINGS);
  });

  it("updates browser favicon, window title, DOM debug flags, and platform overrides", async () => {
    const res = await applyDevAppIcon("black-on-gradient");
    expect(res.nativeApplied).toBe(false);
    const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    expect(link?.type).toBe("image/png");
    expect(link?.getAttribute("href")).toBe(getDevIconPreset("black-on-gradient").src);

    await applyDevWindowTitle("dev-settings");
    expect(document.title).toBe("Kenning [dev-settings]");
    await applyDevWindowTitle("");
    expect(document.title).toBe("Kenning");

    applyDevDomFlags({ reducedMotion: true, layoutOutlines: true });
    expect(document.documentElement.dataset.devReducedMotion).toBe("true");
    expect(document.documentElement.dataset.devOutlines).toBe("true");
    applyDevDomFlags({ reducedMotion: false, layoutOutlines: false });
    expect(document.documentElement.dataset.devReducedMotion).toBeUndefined();
    expect(document.documentElement.dataset.devOutlines).toBeUndefined();

    expect(resolveEffectiveWindowPlatform("mac", "auto")).toBe("mac");
    expect(resolveEffectiveWindowPlatform("mac", "windows")).toBe("windows");
    expect(resolveEffectiveWindowPlatform("mac", "web")).toBeUndefined();
  });

  it("builds simulated updater results for dev testing", async () => {
    expect(buildSimulatedUpdateResult("off", "0.7.0")).toBeNull();
    expect(buildSimulatedUpdateResult("up_to_date", "0.7.0")).toEqual({
      status: "up_to_date",
      currentVersion: "0.7.0",
    });
    const avail = buildSimulatedUpdateResult("available", "0.7.0");
    expect(avail?.status).toBe("available");
    if (avail?.status === "available") {
      const seen: Array<number | null> = [];
      await avail.downloadAndInstall((pct) => seen.push(pct));
      expect(seen.at(-1)).toBe(100);
    }
    const err = buildSimulatedUpdateResult("error", "0.7.0");
    expect(err?.status).toBe("error");
  });
});
