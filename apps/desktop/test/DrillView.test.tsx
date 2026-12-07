import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRepository } from "@kenning/storage";
import { DrillView } from "../src/DrillView.tsx";
import { createTestPack, TEST_AI_CONFIG } from "./fixtures.ts";

afterEach(() => {
  cleanup();
});

describe("DrillView", () => {
  it("opens in objective mode on the highest-priority unmastered objective and avoids Variant badge on unseen items", async () => {
    const user = userEvent.setup();
    const pack = createTestPack();
    const repo = new MemoryRepository();
    await repo.upsertPack(pack);
    const onGraded = vi.fn(async () => {});

    // Objective 2.1 is mastered; objective 1.1 is unmastered (and has 2 questions: q-1 and q-2).
    const { container } = render(
      <DrillView
        pack={pack}
        examCode="TST-101"
        masteries={[
          {
            packId: pack.id,
            examCode: "TST-101",
            objectiveId: "2.1",
            score: 0.95,
            attempts: 5,
            correctCount: 5,
            updatedAt: "2026-11-20T00:00:00Z",
          },
        ]}
        latestGrades={{}}
        aiConfig={TEST_AI_CONFIG}
        repo={repo}
        onGraded={onGraded}
      />,
    );

    // Objective mode is selected by default and focused on unmastered objective 1.1.
    const objRadio = screen.getByRole("radio", { name: "Objective" });
    expect(objRadio.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText(/1\.1 IP Addressing & Routing/)).toBeTruthy();

    const getStem = () => container.querySelector(".k-stem")?.textContent?.trim() ?? "";

    // Rep 1 (unseen) must NOT show the Variant badge.
    expect(screen.queryByText("Variant")).toBeNull();
    const firstStem = getStem();
    expect(firstStem.length).toBeGreaterThan(0);

    // Skip to Rep 2 (second unseen item in objective 1.1): must be the other unique question and still NOT badged Variant.
    await user.click(screen.getByRole("button", { name: "Skip" }));
    const secondStem = getStem();
    expect(secondStem.length).toBeGreaterThan(0);
    expect(secondStem).not.toBe(firstStem);
    expect(screen.queryByText("Variant")).toBeNull();

    // Skip to Rep 3 (cycle 1 — revisiting the 2-item pool): now Variant badge appears, and boundary item doesn't repeat back-to-back.
    await user.click(screen.getByRole("button", { name: "Skip" }));
    const thirdStem = getStem();
    expect(thirdStem.length).toBeGreaterThan(0);
    expect(thirdStem).not.toBe(secondStem);
    expect(screen.getByText("Variant")).toBeTruthy();
  });

  it("resyncs unseen-first pool order and initial objective once async exam history becomes ready", async () => {
    const pack = createTestPack();
    const repo = new MemoryRepository();
    await repo.upsertPack(pack);
    const onGraded = vi.fn(async () => {});
    const q2 = pack.items.find((i) => i.id === "q-2");
    const q2Stem = q2 && "stem" in q2 ? q2.stem : "";

    // Case 1: Same objective stays selected (1.1), but latestGrades arrives asynchronously marking q-1 solved.
    const first = render(
      <DrillView
        pack={pack}
        examCode="TST-101"
        masteries={[]}
        latestGrades={{}}
        historyReady={false}
        aiConfig={TEST_AI_CONFIG}
        repo={repo}
        onGraded={onGraded}
      />,
    );

    first.rerender(
      <DrillView
        pack={pack}
        examCode="TST-101"
        masteries={[
          {
            packId: pack.id,
            examCode: "TST-101",
            objectiveId: "2.1",
            score: 0.95,
            attempts: 5,
            correctCount: 5,
            updatedAt: "2026-11-20T00:00:00Z",
          },
        ]}
        latestGrades={{
          "q-1": { type: "mcq.single", correct: true, score: 1 },
        }}
        historyReady={true}
        aiConfig={TEST_AI_CONFIG}
        repo={repo}
        onGraded={onGraded}
      />,
    );

    expect(screen.getByText(/1\.1 IP Addressing & Routing/)).toBeTruthy();
    expect(first.container.querySelector(".k-stem")?.textContent?.trim()).toBe(q2Stem);
    expect(screen.queryByText("Variant")).toBeNull();
    first.unmount();

    // Case 2: Loaded masteries show 1.1 is already mastered, so Drill switches to unmastered 2.1.
    const second = render(
      <DrillView
        pack={pack}
        examCode="TST-101"
        masteries={[]}
        latestGrades={{}}
        historyReady={false}
        aiConfig={TEST_AI_CONFIG}
        repo={repo}
        onGraded={onGraded}
      />,
    );

    second.rerender(
      <DrillView
        pack={pack}
        examCode="TST-101"
        masteries={[
          {
            packId: pack.id,
            examCode: "TST-101",
            objectiveId: "1.1",
            score: 0.95,
            attempts: 5,
            correctCount: 5,
            updatedAt: "2026-11-20T00:00:00Z",
          },
        ]}
        latestGrades={{}}
        historyReady={true}
        aiConfig={TEST_AI_CONFIG}
        repo={repo}
        onGraded={onGraded}
      />,
    );

    expect(screen.getByText(/2\.1 Incident Containment/)).toBeTruthy();
    expect(screen.queryByText("Variant")).toBeNull();
  });
});


