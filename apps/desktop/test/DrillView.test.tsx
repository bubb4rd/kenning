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
});
