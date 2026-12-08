import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LearnerProfile } from "@kenning/core";
import { LearningPatternsStrip } from "../src/LearningPatternsStrip.tsx";

afterEach(cleanup);

function makeProfile(overrides: Partial<LearnerProfile> = {}): LearnerProfile {
  return {
    generatedAt: "2026-11-20T12:00:00.000Z",
    totalResponses: 12,
    userTypeMediansMs: {},
    multiItemConcepts: new Set(["cidr"]),
    bottleneckConcepts: [],
    wheelSpinning: [],
    formatGaps: [],
    objectiveQuadrants: {},
    strongBoostTargets: [],
    ...overrides,
  };
}

describe("LearningPatternsStrip", () => {
  it("stays hidden when profile is missing, totalResponses < 8, or no patterns exist", () => {
    const onPracticeObjective = vi.fn();

    const { container, rerender } = render(
      <LearningPatternsStrip profile={null} onPracticeObjective={onPracticeObjective} />,
    );
    expect(container.firstChild).toBeNull();

    rerender(
      <LearningPatternsStrip
        profile={makeProfile({
          totalResponses: 7,
          strongBoostTargets: [
            {
              objectiveId: "1.2",
              domainId: "1",
              title: "Routing & DNS",
              score: 0.88,
              effectiveRd: 85,
              fluency: 0.78,
              action: "hard_unseen",
              detail: "1 harder unseen question ready",
            },
          ],
        })}
        onPracticeObjective={onPracticeObjective}
      />,
    );
    expect(container.firstChild).toBeNull();

    rerender(
      <LearningPatternsStrip profile={makeProfile({ totalResponses: 20 })} onPracticeObjective={onPracticeObjective} />,
    );
    expect(container.firstChild).toBeNull();
  });

  it("renders wheel-spinning (over bottleneck), format transfer gap, and strong-boost cards with wired CTAs", async () => {
    const user = userEvent.setup();
    const onPracticeObjective = vi.fn();
    const onOpenPractice = vi.fn();

    const profile = makeProfile({
      totalResponses: 18,
      wheelSpinning: [
        {
          targetKind: "objective",
          targetId: "1.1",
          objectiveId: "1.1",
          label: "1.1 Subnetting & CIDR",
          recentAttempts: 4,
          recentMisses: 3,
          assistedCount: 1,
          pivot: "step_down",
        },
      ],
      bottleneckConcepts: [
        {
          concept: "cidr",
          displayLabel: "CIDR",
          score: 0.32,
          attempts: 5,
          lapses: 3,
          itemCount: 4,
          objectiveIds: ["1.1", "1.2"],
          severity: 0.8,
        },
      ],
      formatGaps: [
        {
          scope: "exam",
          label: "All domains",
          strongerBucket: "recall",
          weakerBucket: "applied",
          strongerAccuracy: 0.86,
          weakerAccuracy: 0.42,
          strongerCount: 7,
          weakerCount: 5,
          gap: 0.44,
        },
      ],
      strongBoostTargets: [
        {
          objectiveId: "2.1",
          domainId: "2",
          title: "Firewall Policy",
          score: 0.9,
          effectiveRd: 80,
          fluency: 0.75,
          action: "pbq_transfer",
          detail: "Unseen hands-on PBQ ready",
        },
      ],
    });

    render(
      <LearningPatternsStrip
        profile={profile}
        onPracticeObjective={onPracticeObjective}
        onOpenPractice={onOpenPractice}
      />,
    );

    expect(screen.getByRole("region", { name: "Learning patterns" })).toBeTruthy();
    expect(screen.getByText("Based on your last 18 answers")).toBeTruthy();

    // Wheel-spinning takes priority over bottleneck concept in slot 1
    expect(screen.getByText("Needs reset")).toBeTruthy();
    expect(screen.getByText("1.1 Subnetting & CIDR")).toBeTruthy();
    expect(screen.queryByText("Concept bottleneck")).toBeNull();

    // Slot 2: Format transfer gap
    expect(screen.getByText("Format transfer gap")).toBeTruthy();
    expect(screen.getByText(/42% vs 86%/)).toBeTruthy();

    // Slot 3: Strong boost
    expect(screen.getByText("Ready to level up")).toBeTruthy();
    expect(screen.getByText("2.1 Firewall Policy")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Practice 1.1" }));
    expect(onPracticeObjective).toHaveBeenCalledWith("1.1");

    await user.click(screen.getByRole("button", { name: "Open smart mix" }));
    expect(onOpenPractice).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Boost 2.1" }));
    expect(onPracticeObjective).toHaveBeenCalledWith("2.1");
  });

  it("renders concept bottleneck card when no wheel-spinning alert is active", async () => {
    const user = userEvent.setup();
    const onPracticeObjective = vi.fn();

    render(
      <LearningPatternsStrip
        profile={makeProfile({
          totalResponses: 10,
          bottleneckConcepts: [
            {
              concept: "cidr",
              displayLabel: "CIDR",
              score: 0.35,
              attempts: 6,
              lapses: 3,
              itemCount: 4,
              objectiveIds: ["1.1", "1.2"],
              severity: 0.78,
            },
          ],
        })}
        onPracticeObjective={onPracticeObjective}
      />,
    );

    expect(screen.getByText("Concept bottleneck")).toBeTruthy();
    expect(screen.getByText("CIDR")).toBeTruthy();
    expect(screen.getByText("35% across 6 attempts spanning 2 objectives.")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Practice 1.1" }));
    expect(onPracticeObjective).toHaveBeenCalledWith("1.1");
  });
});
