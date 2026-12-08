import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyDocumentTheme,
  applyThemePreference,
  getSystemTheme,
  normalizeThemePreference,
  resolveTheme,
  subscribeSystemTheme,
  syncNativeWindowTheme,
} from "../src/theme.ts";

function mockMatchMedia(initialDark: boolean) {
  let matches = initialDark;
  const listeners = new Set<(e: MediaQueryListEvent) => void>();

  const mql = {
    get matches() {
      return matches;
    },
    media: "(prefers-color-scheme: dark)",
    onchange: null,
    addEventListener: (_event: string, cb: (e: MediaQueryListEvent) => void) => {
      listeners.add(cb);
    },
    removeEventListener: (_event: string, cb: (e: MediaQueryListEvent) => void) => {
      listeners.delete(cb);
    },
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => true,
  } as unknown as MediaQueryList;

  const spy = vi.spyOn(window, "matchMedia").mockImplementation(() => mql);

  return {
    spy,
    setDark(next: boolean) {
      matches = next;
      const evt = { matches: next, media: mql.media } as MediaQueryListEvent;
      for (const cb of listeners) cb(evt);
    },
    listenerCount: () => listeners.size,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  delete document.documentElement.dataset.theme;
});

describe("theme helpers", () => {
  it("normalizes unknown or missing preferences to system", () => {
    expect(normalizeThemePreference(undefined)).toBe("system");
    expect(normalizeThemePreference(null)).toBe("system");
    expect(normalizeThemePreference("sepia")).toBe("system");
    expect(normalizeThemePreference("light")).toBe("light");
    expect(normalizeThemePreference("dark")).toBe("dark");
    expect(normalizeThemePreference("system")).toBe("system");
  });

  it("resolves theme preference against system theme", () => {
    expect(resolveTheme("system", "dark")).toBe("dark");
    expect(resolveTheme("system", "light")).toBe("light");
    expect(resolveTheme("light", "dark")).toBe("light");
    expect(resolveTheme("dark", "light")).toBe("dark");
  });

  it("reads system theme from prefers-color-scheme media query", () => {
    mockMatchMedia(true);
    expect(getSystemTheme()).toBe("dark");
    vi.restoreAllMocks();

    mockMatchMedia(false);
    expect(getSystemTheme()).toBe("light");
  });

  it("applies resolved theme to document.documentElement.dataset.theme", () => {
    applyDocumentTheme("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");

    applyDocumentTheme("light");
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("applyThemePreference resolves system and sets document dataset", () => {
    mockMatchMedia(true);
    expect(applyThemePreference("system")).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");

    expect(applyThemePreference("light")).toBe("light");
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("subscribes to live system theme changes and unsubscribes cleanly", () => {
    const media = mockMatchMedia(false);
    const seen: string[] = [];
    const unsubscribe = subscribeSystemTheme((next) => seen.push(next));

    expect(media.listenerCount()).toBe(1);
    media.setDark(true);
    media.setDark(false);
    expect(seen).toEqual(["dark", "light"]);

    unsubscribe();
    expect(media.listenerCount()).toBe(0);
    media.setDark(true);
    expect(seen).toEqual(["dark", "light"]);
  });

  it("syncNativeWindowTheme is a safe no-op outside Tauri", async () => {
    await expect(syncNativeWindowTheme("dark")).resolves.toBeUndefined();
    await expect(syncNativeWindowTheme("system")).resolves.toBeUndefined();
  });
});
