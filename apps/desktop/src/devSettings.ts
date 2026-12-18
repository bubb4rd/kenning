import { isTauriRuntime } from "./aiRuntime.ts";
import type { UpdateCheckResult } from "./updater.ts";
import gradientOnDarkIcon from "./assets/brand-icons/kenning-gradient-on-dark.png";
import whiteOnDarkIcon from "./assets/brand-icons/kenning-white-on-dark.png";
import gradientOnLightIcon from "./assets/brand-icons/kenning-gradient-on-light.png";
import blackOnLightIcon from "./assets/brand-icons/kenning-black-on-light.png";
import whiteOnGradientIcon from "./assets/brand-icons/kenning-white-on-gradient.png";
import blackOnGradientIcon from "./assets/brand-icons/kenning-black-on-gradient.png";
import macGradientOnDarkIcon from "./assets/brand-icons/macos/kenning-gradient-on-dark.png";
import macWhiteOnDarkIcon from "./assets/brand-icons/macos/kenning-white-on-dark.png";
import macGradientOnLightIcon from "./assets/brand-icons/macos/kenning-gradient-on-light.png";
import macBlackOnLightIcon from "./assets/brand-icons/macos/kenning-black-on-light.png";
import macWhiteOnGradientIcon from "./assets/brand-icons/macos/kenning-white-on-gradient.png";
import macBlackOnGradientIcon from "./assets/brand-icons/macos/kenning-black-on-gradient.png";

export type DevIconPresetId =
  | "gradient-on-dark"
  | "white-on-dark"
  | "gradient-on-light"
  | "black-on-light"
  | "white-on-gradient"
  | "black-on-gradient";

export type DevPersistScope = "global" | "session";
export type DevPlatformOverride = "auto" | "mac" | "windows" | "web";
export type DevSimulatedUpdate = "off" | "up_to_date" | "available" | "error";

export interface DevIconPreset {
  id: DevIconPresetId;
  label: string;
  /** Full-bleed continuous squircle + Liquid Glass rim (UI previews, favicon, Windows/Linux). */
  src: string;
  /** macOS HIG-padded (824/1024 inset + Dock shadow + Liquid Glass rim) for runtime Dock icon. */
  macosSrc: string;
  accentColor: string;
}

export interface DevSettingsState {
  iconPreset: DevIconPresetId;
  windowTitleTag: string;
  platformOverride: DevPlatformOverride;
  reducedMotion: boolean;
  layoutOutlines: boolean;
  simulateStorageFallback: boolean;
  simulatedUpdate: DevSimulatedUpdate;
  showDevBanner: boolean;
}

export interface LoadedDevSettings {
  state: DevSettingsState;
  scope: DevPersistScope;
}

export const DEV_SETTINGS_STORAGE_KEY = "kenning.devSettings.v1";
export const DEV_SETTINGS_SESSION_KEY = "kenning.devSettings.session.v1";

/**
 * Official Kenning brand icon variants sourced directly from `docs/brand/`.
 */
export const DEV_ICON_PRESETS: readonly DevIconPreset[] = [
  {
    id: "gradient-on-dark",
    label: "Purple K on Dark",
    src: gradientOnDarkIcon,
    macosSrc: macGradientOnDarkIcon,
    accentColor: "#9D2FFA",
  },
  {
    id: "white-on-dark",
    label: "White K on Dark",
    src: whiteOnDarkIcon,
    macosSrc: macWhiteOnDarkIcon,
    accentColor: "#E4E4E7",
  },
  {
    id: "gradient-on-light",
    label: "Purple K on Light",
    src: gradientOnLightIcon,
    macosSrc: macGradientOnLightIcon,
    accentColor: "#9D2FFA",
  },
  {
    id: "black-on-light",
    label: "Black K on Light",
    src: blackOnLightIcon,
    macosSrc: macBlackOnLightIcon,
    accentColor: "#18181B",
  },
  {
    id: "white-on-gradient",
    label: "White K on Purple",
    src: whiteOnGradientIcon,
    macosSrc: macWhiteOnGradientIcon,
    accentColor: "#B06EF6",
  },
  {
    id: "black-on-gradient",
    label: "Black K on Purple",
    src: blackOnGradientIcon,
    macosSrc: macBlackOnGradientIcon,
    accentColor: "#9000FF",
  },
] as const;

export const DEFAULT_DEV_SETTINGS: DevSettingsState = {
  iconPreset: "gradient-on-dark",
  windowTitleTag: "",
  platformOverride: "auto",
  reducedMotion: false,
  layoutOutlines: false,
  simulateStorageFallback: false,
  simulatedUpdate: "off",
  showDevBanner: false,
};

const VALID_PRESETS = new Set<string>(DEV_ICON_PRESETS.map((p) => p.id));
const VALID_PLATFORMS = new Set<DevPlatformOverride>(["auto", "mac", "windows", "web"]);
const VALID_UPDATES = new Set<DevSimulatedUpdate>(["off", "up_to_date", "available", "error"]);

export function sanitizeWindowTitleTag(raw: string): string {
  return raw.replace(/[\r\n\t]/g, " ").trim().slice(0, 32);
}

export function normalizeDevSettings(raw: unknown): DevSettingsState {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_DEV_SETTINGS };
  const obj = raw as Record<string, unknown>;
  const iconPreset: DevIconPresetId =
    typeof obj.iconPreset === "string" && VALID_PRESETS.has(obj.iconPreset)
      ? (obj.iconPreset as DevIconPresetId)
      : DEFAULT_DEV_SETTINGS.iconPreset;
  const platformOverride: DevPlatformOverride =
    typeof obj.platformOverride === "string" && VALID_PLATFORMS.has(obj.platformOverride as DevPlatformOverride)
      ? (obj.platformOverride as DevPlatformOverride)
      : DEFAULT_DEV_SETTINGS.platformOverride;
  const simulatedUpdate: DevSimulatedUpdate =
    typeof obj.simulatedUpdate === "string" && VALID_UPDATES.has(obj.simulatedUpdate as DevSimulatedUpdate)
      ? (obj.simulatedUpdate as DevSimulatedUpdate)
      : DEFAULT_DEV_SETTINGS.simulatedUpdate;

  return {
    iconPreset,
    windowTitleTag:
      typeof obj.windowTitleTag === "string"
        ? sanitizeWindowTitleTag(obj.windowTitleTag)
        : DEFAULT_DEV_SETTINGS.windowTitleTag,
    platformOverride,
    reducedMotion: typeof obj.reducedMotion === "boolean" ? obj.reducedMotion : DEFAULT_DEV_SETTINGS.reducedMotion,
    layoutOutlines: typeof obj.layoutOutlines === "boolean" ? obj.layoutOutlines : DEFAULT_DEV_SETTINGS.layoutOutlines,
    simulateStorageFallback:
      typeof obj.simulateStorageFallback === "boolean"
        ? obj.simulateStorageFallback
        : DEFAULT_DEV_SETTINGS.simulateStorageFallback,
    simulatedUpdate,
    showDevBanner: typeof obj.showDevBanner === "boolean" ? obj.showDevBanner : DEFAULT_DEV_SETTINGS.showDevBanner,
  };
}

export function loadDevSettings(): LoadedDevSettings {
  if (typeof window === "undefined") {
    return { state: { ...DEFAULT_DEV_SETTINGS }, scope: "global" };
  }
  try {
    const sessionRaw = window.sessionStorage.getItem(DEV_SETTINGS_SESSION_KEY);
    if (sessionRaw) {
      return { state: normalizeDevSettings(JSON.parse(sessionRaw)), scope: "session" };
    }
  } catch {
    // Ignore storage read errors
  }
  try {
    const localRaw = window.localStorage.getItem(DEV_SETTINGS_STORAGE_KEY);
    if (localRaw) {
      return { state: normalizeDevSettings(JSON.parse(localRaw)), scope: "global" };
    }
  } catch {
    // Ignore storage read errors
  }
  return { state: { ...DEFAULT_DEV_SETTINGS }, scope: "global" };
}

export function saveDevSettings(state: DevSettingsState, scope: DevPersistScope): void {
  if (typeof window === "undefined") return;
  const serialized = JSON.stringify(normalizeDevSettings(state));
  try {
    if (scope === "session") {
      window.sessionStorage.setItem(DEV_SETTINGS_SESSION_KEY, serialized);
    } else {
      window.sessionStorage.removeItem(DEV_SETTINGS_SESSION_KEY);
      window.localStorage.setItem(DEV_SETTINGS_STORAGE_KEY, serialized);
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function clearDevSettings(): LoadedDevSettings {
  if (typeof window !== "undefined") {
    try {
      window.sessionStorage.removeItem(DEV_SETTINGS_SESSION_KEY);
      window.localStorage.removeItem(DEV_SETTINGS_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
  }
  return { state: { ...DEFAULT_DEV_SETTINGS }, scope: "global" };
}

export function getDevIconPreset(id: DevIconPresetId): DevIconPreset {
  return DEV_ICON_PRESETS.find((p) => p.id === id) ?? DEV_ICON_PRESETS[0]!;
}

function updateBrowserFavicon(iconUrl: string): void {
  if (typeof document === "undefined") return;
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) {
    link = document.createElement("link");
    link.rel = "icon";
    document.head.appendChild(link);
  }
  link.type = "image/png";
  link.href = iconUrl;
}

async function fetchPngBytes(src: string): Promise<number[]> {
  const res = await fetch(src);
  if (!res.ok) {
    throw new Error(`Could not load brand icon asset (${res.status}).`);
  }
  const buf = await res.arrayBuffer();
  return Array.from(new Uint8Array(buf));
}

async function rasterizeImageToRgba(
  src: string,
  size: number,
): Promise<{ rgba: number[]; width: number; height: number }> {
  if (typeof document === "undefined" || typeof Image === "undefined") {
    throw new Error("Canvas rasterization requires a browser document.");
  }
  const img = new Image();
  img.decoding = "async";
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("Could not load brand icon image."));
    img.src = src;
  });

  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not acquire 2D canvas context for icon rendering.");
  ctx.clearRect(0, 0, size, size);
  ctx.drawImage(img, 0, 0, size, size);
  const imageData = ctx.getImageData(0, 0, size, size);
  return {
    rgba: Array.from(imageData.data),
    width: size,
    height: size,
  };
}

function isMacNavigator(): boolean {
  return (
    typeof navigator !== "undefined" &&
    /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent)
  );
}

/**
 * Applies the selected official Kenning brand icon to the browser favicon and,
 * when running inside a debug Tauri build, to the native OS Dock (macOS) or
 * Window/Taskbar (Windows/Linux).
 */
export async function applyDevAppIcon(
  iconPreset: DevIconPresetId,
): Promise<{ nativeApplied: boolean; error?: string }> {
  const preset = getDevIconPreset(iconPreset);
  updateBrowserFavicon(preset.src);

  if (!isTauriRuntime()) {
    return { nativeApplied: false };
  }

  try {
    const { invoke } = await import("@tauri-apps/api/core");
    const mac = isMacNavigator();
    if (mac) {
      const pngBytes = await fetchPngBytes(preset.macosSrc);
      await invoke("set_dev_app_icon", {
        pngBytes,
        reset: iconPreset === "gradient-on-dark",
      });
    } else {
      const rendered = await rasterizeImageToRgba(preset.src, 128);
      await invoke("set_dev_app_icon", {
        rgba: rendered.rgba,
        width: rendered.width,
        height: rendered.height,
        reset: iconPreset === "gradient-on-dark",
      });
    }
    return { nativeApplied: true };
  } catch (err) {
    return {
      nativeApplied: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function applyDevWindowTitle(tag: string): Promise<void> {
  const cleanTag = sanitizeWindowTitleTag(tag);
  const title = cleanTag ? `Kenning [${cleanTag}]` : "Kenning";
  if (typeof document !== "undefined") {
    document.title = title;
  }
  if (!isTauriRuntime()) return;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("set_dev_window_title", { title });
  } catch {
    // Ignore outside debug Tauri builds
  }
}

export function applyDevDomFlags(state: Pick<DevSettingsState, "reducedMotion" | "layoutOutlines">): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (state.reducedMotion) root.dataset.devReducedMotion = "true";
  else delete root.dataset.devReducedMotion;

  if (state.layoutOutlines) root.dataset.devOutlines = "true";
  else delete root.dataset.devOutlines;
}

export function resolveEffectiveWindowPlatform(
  detected: "mac" | "windows" | undefined,
  override: DevPlatformOverride,
): "mac" | "windows" | undefined {
  if (override === "auto") return detected;
  if (override === "web") return undefined;
  return override;
}

export function buildSimulatedUpdateResult(
  mode: DevSimulatedUpdate,
  currentVersion: string,
): UpdateCheckResult | null {
  if (mode === "off") return null;
  if (mode === "up_to_date") {
    return { status: "up_to_date", currentVersion };
  }
  if (mode === "error") {
    return {
      status: "error",
      currentVersion,
      message: "Simulated network failure reaching release manifest (dev override).",
    };
  }
  return {
    status: "available",
    currentVersion,
    version: "99.0.0-dev",
    date: new Date().toISOString(),
    body: [
      "### Simulated Developer Update",
      "- Exercises the signed-update banner, Markdown release notes, and progress bar.",
      "- Clicking **Download & install** simulates progress without modifying binaries.",
    ].join("\n"),
    async downloadAndInstall(onProgress) {
      for (const pct of [15, 42, 74, 100]) {
        onProgress?.(pct);
        await new Promise((r) => setTimeout(r, 120));
      }
    },
  };
}
