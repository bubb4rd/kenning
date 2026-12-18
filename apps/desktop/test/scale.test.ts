import { afterEach, describe, expect, it } from "vitest";
import {
  applyUiScale,
  DEFAULT_UI_SCALE,
  formatUiScale,
  normalizeUiScale,
  stepUiScale,
  UI_SCALES,
} from "../src/scale.ts";

afterEach(() => {
  document.documentElement.style.fontSize = "";
  delete document.documentElement.dataset.uiScale;
});

describe("interface scale helpers", () => {
  it("normalizes unknown values to 100% and snaps numeric values to nearest supported step", () => {
    expect(normalizeUiScale(undefined)).toBe(DEFAULT_UI_SCALE);
    expect(normalizeUiScale(null)).toBe(DEFAULT_UI_SCALE);
    expect(normalizeUiScale("125%")).toBe(DEFAULT_UI_SCALE);
    expect(normalizeUiScale(Number.NaN)).toBe(DEFAULT_UI_SCALE);
    expect(normalizeUiScale(0.5)).toBe(UI_SCALES[0]);
    expect(normalizeUiScale(1.12)).toBe(1.1);
    expect(normalizeUiScale(2.5)).toBe(UI_SCALES[UI_SCALES.length - 1]);
  });

  it("steps cleanly up and down within UI_SCALES bounds", () => {
    expect(stepUiScale(1, 1)).toBe(1.1);
    expect(stepUiScale(1.1, 1)).toBe(1.25);
    expect(stepUiScale(1.4, 1)).toBe(1.4);
    expect(stepUiScale(1, -1)).toBe(0.9);
    expect(stepUiScale(0.9, -1)).toBe(0.9);
  });

  it("formats percentage labels cleanly", () => {
    expect(formatUiScale(0.9)).toBe("90%");
    expect(formatUiScale(1)).toBe("100%");
    expect(formatUiScale(1.25)).toBe("125%");
    expect(formatUiScale(1.4)).toBe("140%");
  });

  it("applies root font size and data-ui-scale in browser runtime", async () => {
    await applyUiScale(1.25);
    expect(document.documentElement.dataset.uiScale).toBe("125");
    expect(document.documentElement.style.fontSize).toBe("125%");

    await applyUiScale(1);
    expect(document.documentElement.dataset.uiScale).toBe("100");
    expect(document.documentElement.style.fontSize).toBe("");
  });
});
