import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AnswerArt } from "../src/AnswerArt.tsx";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("answer celebrations", () => {
  it("keeps the artwork without particles for a saved attempt or reduced motion", () => {
    const props = { kind: "record", streak: 8, concepts: [] } as const;
    const { container, rerender } = render(<AnswerArt {...props} animate={false} />);
    expect(container.querySelector(".k-burst")).toBeNull();
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    vi.spyOn(media, "matches", "get").mockReturnValue(true);
    vi.spyOn(window, "matchMedia").mockReturnValue(media);
    rerender(<AnswerArt {...props} animate />);
    expect(container.querySelector(".k-answer-symbol")).toBeTruthy();
    expect(container.querySelector(".k-burst")).toBeNull();
  });

  it("cleans up a fresh burst on completion or when advancing early", () => {
    vi.useFakeTimers();
    const art = <AnswerArt kind="run" streak={5} concepts={[]} animate />;
    const { container, rerender, unmount } = render(art);
    expect(container.querySelectorAll(".k-burst")).toHaveLength(1);
    act(() => vi.advanceTimersByTime(1600));
    expect(container.querySelector(".k-burst")).toBeNull();
    rerender(<AnswerArt kind="correct" streak={6} concepts={[]} animate />);
    const idle = vi.getTimerCount();
    rerender(art);
    expect(container.querySelector(".k-burst")).toBeTruthy();
    unmount();
    expect(vi.getTimerCount()).toBeLessThanOrEqual(idle);
  });
});
