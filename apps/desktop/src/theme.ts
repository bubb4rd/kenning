import { isTauriRuntime } from "./aiRuntime.ts";

export type ThemePreference = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

const DARK_MEDIA_QUERY = "(prefers-color-scheme: dark)";

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === "system" || value === "light" || value === "dark";
}

export function normalizeThemePreference(value: unknown): ThemePreference {
  return isThemePreference(value) ? value : "system";
}

export function getSystemTheme(): ResolvedTheme {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return "light";
  }
  return window.matchMedia(DARK_MEDIA_QUERY).matches ? "dark" : "light";
}

export function resolveTheme(pref: ThemePreference, systemTheme: ResolvedTheme = getSystemTheme()): ResolvedTheme {
  return pref === "system" ? systemTheme : pref;
}

export function applyDocumentTheme(resolved: ResolvedTheme): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.theme = resolved;
}

export async function syncNativeWindowTheme(pref: ThemePreference): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().setTheme(pref === "system" ? null : pref);
  } catch {
    // Non-fatal: window chrome stays on OS default if unsupported.
  }
}

export function applyThemePreference(pref: ThemePreference, systemTheme: ResolvedTheme = getSystemTheme()): ResolvedTheme {
  const resolved = resolveTheme(pref, systemTheme);
  applyDocumentTheme(resolved);
  void syncNativeWindowTheme(pref);
  return resolved;
}

export function subscribeSystemTheme(onChange: (systemTheme: ResolvedTheme) => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  const mq = window.matchMedia(DARK_MEDIA_QUERY);
  const handler = (event: MediaQueryListEvent) => {
    onChange(event.matches ? "dark" : "light");
  };
  if (typeof mq.addEventListener === "function") {
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }
  if (typeof mq.addListener === "function") {
    mq.addListener(handler);
    return () => mq.removeListener(handler);
  }
  return () => {};
}
