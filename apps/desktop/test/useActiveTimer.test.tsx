import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useActiveTimer, type ActiveTimer } from "../src/useActiveTimer.ts";

let hiddenValue = false;
let focusedValue = true;

function setDocumentHidden(next: boolean) {
  hiddenValue = next;
  Object.defineProperty(document, "hidden", {
    configurable: true,
    get: () => hiddenValue,
  });
}

function Harness({ resetKey, onTimer }: { resetKey?: string | number | null; onTimer: (t: ActiveTimer) => void }) {
  const timer = useActiveTimer(resetKey);
  onTimer(timer);
  return null;
}

describe("useActiveTimer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-20T12:00:00.000Z"));
    setDocumentHidden(false);
    focusedValue = true;
    vi.spyOn(document, "hasFocus").mockImplementation(() => focusedValue);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
    setDocumentHidden(false);
  });

  it("accumulates active time, pauses on blur/hidden, and only resumes on visibilitychange when focused", () => {
    let timer!: ActiveTimer;
    render(<Harness resetKey="q1" onTimer={(t) => (timer = t)} />);

    vi.advanceTimersByTime(3_000);
    expect(timer.getElapsedMs()).toBe(3_000);

    // Window blur pauses the timer
    act(() => {
      focusedValue = false;
      window.dispatchEvent(new Event("blur"));
    });
    vi.advanceTimersByTime(10_000);
    expect(timer.getElapsedMs()).toBe(3_000);

    // Becoming hidden then visible while still unfocused must NOT resume the timer
    act(() => {
      setDocumentHidden(true);
      document.dispatchEvent(new Event("visibilitychange"));
    });
    vi.advanceTimersByTime(5_000);
    act(() => {
      setDocumentHidden(false);
      document.dispatchEvent(new Event("visibilitychange"));
    });
    vi.advanceTimersByTime(5_000);
    expect(timer.getElapsedMs()).toBe(3_000);

    // Regaining focus resumes counting
    act(() => {
      focusedValue = true;
      window.dispatchEvent(new Event("focus"));
    });
    vi.advanceTimersByTime(2_500);
    expect(timer.getElapsedMs()).toBe(5_500);

    // Hiding while focused pauses, then returning visible while focused resumes
    act(() => {
      setDocumentHidden(true);
      document.dispatchEvent(new Event("visibilitychange"));
    });
    vi.advanceTimersByTime(4_000);
    expect(timer.getElapsedMs()).toBe(5_500);

    act(() => {
      setDocumentHidden(false);
      document.dispatchEvent(new Event("visibilitychange"));
    });
    vi.advanceTimersByTime(1_500);
    expect(timer.getElapsedMs()).toBe(7_000);
  });

  it("does not start counting while unfocused on mount or reset, resets on resetKey change, and cleans up listeners", () => {
    focusedValue = false;
    let timer!: ActiveTimer;
    const addDocSpy = vi.spyOn(document, "addEventListener");
    const removeDocSpy = vi.spyOn(document, "removeEventListener");
    const addWinSpy = vi.spyOn(window, "addEventListener");
    const removeWinSpy = vi.spyOn(window, "removeEventListener");

    const { rerender, unmount } = render(<Harness resetKey="q1" onTimer={(t) => (timer = t)} />);

    // Unfocused on mount -> stays at 0
    vi.advanceTimersByTime(4_000);
    expect(timer.getElapsedMs()).toBe(0);

    // Focus starts timer
    act(() => {
      focusedValue = true;
      window.dispatchEvent(new Event("focus"));
    });
    vi.advanceTimersByTime(2_000);
    expect(timer.getElapsedMs()).toBe(2_000);

    // Changing resetKey resets elapsed time to 0 and keeps running while active
    rerender(<Harness resetKey="q2" onTimer={(t) => (timer = t)} />);
    expect(timer.getElapsedMs()).toBe(0);
    vi.advanceTimersByTime(1_200);
    expect(timer.getElapsedMs()).toBe(1_200);

    // Explicit reset() while unfocused zeroes and stays paused
    focusedValue = false;
    act(() => {
      timer.reset();
    });
    vi.advanceTimersByTime(3_000);
    expect(timer.getElapsedMs()).toBe(0);

    unmount();
    expect(addDocSpy).toHaveBeenCalledWith("visibilitychange", expect.any(Function));
    expect(removeDocSpy).toHaveBeenCalledWith("visibilitychange", expect.any(Function));
    expect(addWinSpy).toHaveBeenCalledWith("blur", expect.any(Function));
    expect(removeWinSpy).toHaveBeenCalledWith("blur", expect.any(Function));
    expect(addWinSpy).toHaveBeenCalledWith("focus", expect.any(Function));
    expect(removeWinSpy).toHaveBeenCalledWith("focus", expect.any(Function));
  });
});
