import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Pack } from "@kenning/core";
import { MemoryRepository } from "@kenning/storage";
import { DrillView } from "../src/DrillView.tsx";
import { createTestPack, TEST_AI_CONFIG } from "./fixtures.ts";
import rawAPlus from "../../../packs/aplus/pack.json";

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

  it("opens A+ Core 1 (220-1201) and Core 2 (220-1202) in Objective mode on highest-weight domains with unique unseen reps", async () => {
    const user = userEvent.setup();
    const aplus = Pack.parse(rawAPlus);
    const repo = new MemoryRepository();
    await repo.upsertPack(aplus);
    const onGraded = vi.fn(async () => {});

    const cases: Array<{ examCode: string; expectedObjectivePrefix: RegExp }> = [
      // Core 1 Domain 5 (Hardware & Network Troubleshooting) has highest weight (28%).
      { examCode: "220-1201", expectedObjectivePrefix: /^5\.\d+\s/ },
      // Core 2 Domains 1 & 2 (OS / Security) tie for highest weight (28%), picking 1.1 first.
      { examCode: "220-1202", expectedObjectivePrefix: /^[12]\.\d+\s/ },
    ];

    for (const { examCode, expectedObjectivePrefix } of cases) {
      const view = render(
        <DrillView
          pack={aplus}
          examCode={examCode}
          masteries={[]}
          latestGrades={{}}
          historyReady={true}
          aiConfig={TEST_AI_CONFIG}
          repo={repo}
          onGraded={onGraded}
        />,
      );

      const objRadio = screen.getByRole("radio", { name: "Objective" });
      expect(objRadio.getAttribute("aria-checked")).toBe("true");
      const subText = view.container.querySelector(".screen-sub")?.textContent?.trim() ?? "";
      expect(subText).toMatch(expectedObjectivePrefix);

      // Step through up to 4 reps (capped at the objective's pool size) and confirm every question is unique and never prematurely badged Variant.
      const reps = Math.min(4, Number(/(\d+) questions? in rotation/.exec(subText)?.[1] ?? 0));
      expect(reps).toBeGreaterThan(1);
      const seenPrompts = new Set<string>();
      for (let i = 0; i < reps; i++) {
        expect(screen.queryByText("Variant")).toBeNull();
        const prompt =
          view.container.querySelector(".k-stem, .k-scenario, .k-item")?.textContent?.trim().slice(0, 160) ?? "";
        expect(prompt.length).toBeGreaterThan(0);
        expect(seenPrompts.has(prompt)).toBe(false);
        seenPrompts.add(prompt);
        if (i < reps - 1) {
          await user.click(screen.getByRole("button", { name: "Skip" }));
        }
      }
      expect(seenPrompts.size).toBe(reps);
      view.unmount();
    }
  });

  it("lets learners report a broken or ambiguous item directly from DrillView", async () => {
    const user = userEvent.setup();
    const pack = createTestPack();
    const repo = new MemoryRepository();
    await repo.upsertPack(pack);

    render(
      <DrillView
        pack={pack}
        examCode="TST-101"
        masteries={[]}
        latestGrades={{}}
        historyReady={true}
        aiConfig={TEST_AI_CONFIG}
        repo={repo}
        onGraded={vi.fn(async () => {})}
      />,
    );

    await user.click(screen.getByRole("button", { name: /Report an issue with this item/i }));
    await user.type(screen.getByLabelText("Issue details"), "Typo in choice B");
    await user.click(screen.getByRole("button", { name: "Save report" }));

    const reports = await repo.listItemReports(pack.id);
    expect(reports).toHaveLength(1);
    expect(reports[0]!.note).toBe("Typo in choice B");
  });
});


