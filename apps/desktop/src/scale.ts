import { isTauriRuntime } from "./aiRuntime.ts";

export const UI_SCALES = [0.9, 1, 1.1, 1.25, 1.4] as const;
export type UiScale = (typeof UI_SCALES)[number];
export const DEFAULT_UI_SCALE: UiScale = 1;

export function normalizeUiScale(value: unknown): UiScale {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return DEFAULT_UI_SCALE;
  }
  let closest: UiScale = DEFAULT_UI_SCALE;
  let bestDiff = Infinity;
  for (const candidate of UI_SCALES) {
    const diff = Math.abs(candidate - value);
    if (diff < bestDiff) {
      bestDiff = diff;
      closest = candidate;
    }
  }
  return closest;
}

export function stepUiScale(current: UiScale, direction: 1 | -1): UiScale {
  const idx = UI_SCALES.indexOf(normalizeUiScale(current));
  const nextIdx = Math.max(0, Math.min(UI_SCALES.length - 1, idx + direction));
  return UI_SCALES[nextIdx] ?? DEFAULT_UI_SCALE;
}

export function formatUiScale(scale: UiScale): string {
  return `${Math.round(scale * 100)}%`;
}

function applyBrowserRootScale(scale: UiScale): void {
  if (typeof document === "undefined") return;
  document.documentElement.style.fontSize = scale === 1 ? "" : `${Math.round(scale * 100)}%`;
}

export async function applyUiScale(scale: UiScale): Promise<void> {
  const normalized = normalizeUiScale(scale);
  if (typeof document !== "undefined") {
    document.documentElement.dataset.uiScale = String(Math.round(normalized * 100));
  }
  if (isTauriRuntime()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("set_window_zoom", { scale: normalized });
      if (typeof document !== "undefined") {
        document.documentElement.style.fontSize = "";
      }
      return;
    } catch {
      // Fallback to root font scaling if native webview zoom is unavailable.
    }
  }
  applyBrowserRootScale(normalized);
}
