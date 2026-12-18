import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Pack, type ObjectiveMastery } from "@kenning/core";
import { MasteryView } from "../src/MasteryView.tsx";
import rawAPlus from "../../../packs/aplus/pack.json";

beforeAll(() => {
  if (typeof window.matchMedia !== "function") {
    window.matchMedia = ((query: string) => ({
      matches: true,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
  }
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

afterEach(() => {
  cleanup();
});

function makeMastery(
  packId: string,
  examCode: string,
  objectiveId: string,
  score: number,
  attempts: number,
): ObjectiveMastery {
  return {
    packId,
    examCode,
    objectiveId,
    score,
    attempts,
    correctCount: Math.round(score * attempts),
    updatedAt: "2026-12-08T12:00:00.000Z",
  };
}

describe("MasteryView", () => {
  const pack = Pack.parse(rawAPlus);
  const exam = pack.exams[0]!;

  it("renders the bar score distribution and red/amber/emerald domain tiers when calibrated", async () => {
    const user = userEvent.setup();
    const onSelectExam = vi.fn();
    const onPracticeObjective = vi.fn();

    // Domain 1: strong (>=75%, emerald), Domain 2: building (55-74%, amber), Domain 3: low (<55%, rose)
    const d1Objs = exam.objectives.filter((o) => o.domainId === exam.blueprint.domains[0]!.id);
    const d2Objs = exam.objectives.filter((o) => o.domainId === exam.blueprint.domains[1]!.id);
    const d3Objs = exam.objectives.filter((o) => o.domainId === exam.blueprint.domains[2]!.id);

    const masteries: ObjectiveMastery[] = [
      ...d1Objs.map((o) => makeMastery(pack.id, exam.code, o.id, 0.88, 6)),
      ...d2Objs.map((o) => makeMastery(pack.id, exam.code, o.id, 0.66, 6)),
      ...d3Objs.map((o) => makeMastery(pack.id, exam.code, o.id, 0.44, 6)),
    ];

    const { container } = render(
      <MasteryView
        pack={pack}
        examCode={exam.code}
        masteriesByExam={{ [exam.code]: masteries }}
        sessions={[]}
        onSelectExam={onSelectExam}
        onPracticeObjective={onPracticeObjective}
      />,
    );

    // Distribution chart exists with accessible description, 44 bars, range bounds, and pass line
    const distImg = screen.getByRole("img", { name: /Estimated score \d+ out of 900, likely range \d+ to \d+/ });
    expect(distImg).toBeTruthy();
    expect(container.querySelectorAll(".mx-hist-bar").length).toBe(44);
    expect(container.querySelectorAll(".mx-hist-bar.is-in-range").length).toBeGreaterThan(0);
    expect(container.querySelectorAll(".mx-hist-bound").length).toBe(2);
    expect(container.querySelector(".mx-hist-peak-tag")).toBeTruthy();

    // Compact 18-segment objectives strip reflects pass, mid, and low tiers
    expect(container.querySelectorAll(".mx-mini-seg").length).toBe(18);
    expect(container.querySelectorAll(".mx-mini-seg.is-pass").length).toBeGreaterThan(0);
    expect(container.querySelectorAll(".mx-mini-seg.is-mid").length).toBeGreaterThan(0);
    expect(container.querySelectorAll(".mx-mini-seg.is-low").length).toBeGreaterThan(0);

    // Domain columns carry matching 3-tier red/amber/emerald classes
    const cols = Array.from(container.querySelectorAll(".mx-col"));
    expect(cols[0]!.classList.contains("is-weak")).toBe(false);
    expect(cols[0]!.classList.contains("is-low")).toBe(false);
    expect(cols[1]!.classList.contains("is-weak")).toBe(true);
    expect(cols[2]!.classList.contains("is-low")).toBe(true);

    // Clicking a domain column still filters the objective tables below
    await user.click(cols[1]!);
    expect(screen.getByText(/Show all domains/)).toBeTruthy();
  });

  it("renders uncalibrated guidance cleanly inside the bar stage when answers are sparse", () => {
    const firstObj = exam.objectives[0]!;
    const masteries = [makeMastery(pack.id, exam.code, firstObj.id, 0.5, 2)];

    const { container } = render(
      <MasteryView
        pack={pack}
        examCode={exam.code}
        masteriesByExam={{ [exam.code]: masteries }}
        sessions={[]}
        onSelectExam={vi.fn()}
        onPracticeObjective={vi.fn()}
      />,
    );

    expect(screen.getByText("Not enough answers yet")).toBeTruthy();
    expect(container.querySelector(".mx-hist-uncal")?.textContent).toMatch(/unlock your readiness band/i);
    expect(container.querySelector(".mx-hist-peak-tag")).toBeNull();
    expect(container.querySelectorAll(".mx-hist-bound").length).toBe(0);
  });

  it("aligns the multi-exam Ready badge with computeReadiness rather than a loose threshold", () => {
    // Only 2 objectives answered at 95% — average looks high, but exam is NOT calibrated/ready yet.
    const sparseHigh = exam.objectives
      .slice(0, 2)
      .map((o) => makeMastery(pack.id, exam.code, o.id, 0.95, 5));

    const { rerender } = render(
      <MasteryView
        pack={pack}
        examCode={exam.code}
        masteriesByExam={{ [exam.code]: sparseHigh }}
        sessions={[]}
        onSelectExam={vi.fn()}
        onPracticeObjective={vi.fn()}
      />,
    );
    expect(screen.getByText(/0 of 2 ready\./)).toBeTruthy();

    // Every objective in Core 1 answered strongly -> computeReadiness is ready -> Ready count increments to 1 of 2.
    const fullyReady = exam.objectives.map((o) => makeMastery(pack.id, exam.code, o.id, 0.92, 6));
    rerender(
      <MasteryView
        pack={pack}
        examCode={exam.code}
        masteriesByExam={{ [exam.code]: fullyReady }}
        sessions={[]}
        onSelectExam={vi.fn()}
        onPracticeObjective={vi.fn()}
      />,
    );
    expect(screen.getByText(/1 of 2 ready\./)).toBeTruthy();
  });
});
