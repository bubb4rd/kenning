import React from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildExamSimulation, EXAM_ELIGIBLE, IS_PBQ, Pack } from "@kenning/core";
import { MemoryRepository } from "@kenning/storage";
import { ExamMode } from "../src/ExamMode.tsx";
import { createTestPack } from "./fixtures.ts";
import rawAPlus from "../../../packs/aplus/pack.json";

afterEach(() => {
  cleanup();
});

describe("ExamMode", () => {
  it("records only answered items in repository on early submit while scoring unanswered items as 0", async () => {
    const user = userEvent.setup();
    const pack = createTestPack();
    const repo = new MemoryRepository();
    await repo.upsertPack(pack);
    const onSessionsChanged = vi.fn(async () => {});

    render(
      <ExamMode
        pack={pack}
        examCode="TST-101"
        repo={repo}
        sessions={[]}
        onSessionsChanged={onSessionsChanged}
      />,
    );

    await user.click(screen.getByRole("button", { name: /Start exam simulation/i }));

    // Answer only the first question (pick its first radio option).
    const radios = await screen.findAllByRole("radio");
    await user.click(radios[0]!);

    // Go to Review screen and check Flagged empty state.
    await user.click(screen.getByRole("button", { name: "Review screen" }));
    expect(screen.getByText(/2 questions are unanswered/i)).toBeTruthy();

    await user.click(screen.getByRole("radio", { name: /Flagged \(0\)/ }));
    expect(screen.getByText("No flagged questions.")).toBeTruthy();

    // Submit early via two-step confirmation.
    await user.click(screen.getByRole("button", { name: "End exam & score" }));
    await user.click(screen.getByRole("button", { name: "Confirm submit" }));

    await waitFor(() => {
      expect(screen.getAllByText("1 / 3").length).toBeGreaterThanOrEqual(1);
    });

    const recorded = await repo.listResponses(pack.id);
    expect(recorded.length).toBe(1);
    const savedSessions = await repo.listExamSessions(pack.id, "TST-101");
    expect(savedSessions.length).toBe(1);
    expect(savedSessions[0]!.status).toBe("completed");
    expect(savedSessions[0]!.report?.answeredCount).toBe(1);
    expect(savedSessions[0]!.report?.totalItems).toBe(3);
  });

  it("disables Review screen while paused and allows discarding an in-progress session", async () => {
    const user = userEvent.setup();
    const pack = createTestPack();
    const repo = new MemoryRepository();
    await repo.upsertPack(pack);
    const onSessionsChanged = vi.fn(async () => {});

    render(
      <ExamMode
        pack={pack}
        examCode="TST-101"
        repo={repo}
        sessions={[]}
        onSessionsChanged={onSessionsChanged}
      />,
    );

    await user.click(screen.getByRole("button", { name: /Start exam simulation/i }));

    const reviewBtn = screen.getByRole("button", { name: "Review screen" }) as HTMLButtonElement;
    expect(reviewBtn.disabled).toBe(false);

    await user.click(screen.getByRole("button", { name: "Pause" }));
    expect((screen.getByRole("button", { name: "Review screen" }) as HTMLButtonElement).disabled).toBe(true);

    await user.click(screen.getByRole("button", { name: "Resume" }));
    expect((screen.getByRole("button", { name: "Review screen" }) as HTMLButtonElement).disabled).toBe(false);

    // Discard via Review screen two-step confirmation.
    await user.click(screen.getByRole("button", { name: "Review screen" }));
    await user.click(screen.getByRole("button", { name: "Discard exam" }));
    await user.click(screen.getByRole("button", { name: "Confirm discard" }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Start exam simulation/i })).toBeTruthy();
    });
    expect(await repo.listExamSessions(pack.id, "TST-101")).toHaveLength(0);
  });

  it("shows Abandon instead of Save & exit in strict mode and deletes session on confirm", async () => {
    const user = userEvent.setup();
    const pack = createTestPack();
    const repo = new MemoryRepository();
    await repo.upsertPack(pack);
    const onSessionsChanged = vi.fn(async () => {});

    render(
      <ExamMode
        pack={pack}
        examCode="TST-101"
        repo={repo}
        sessions={[]}
        onSessionsChanged={onSessionsChanged}
      />,
    );

    await user.click(screen.getByRole("switch", { name: /Strict mode/i }));
    await user.click(screen.getByRole("button", { name: /Start exam simulation/i }));

    expect(screen.queryByRole("button", { name: "Save & exit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Pause" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Abandon" }));
    await user.click(screen.getByRole("button", { name: "Abandon exam" }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Start exam simulation/i })).toBeTruthy();
    });
    expect(await repo.listExamSessions(pack.id, "TST-101")).toHaveLength(0);
  });

  it("shows unseen count in lobby when prior sessions exist and draws unseen items first", async () => {
    const user = userEvent.setup();
    const pack = createTestPack();
    const repo = new MemoryRepository();
    await repo.upsertPack(pack);
    const onSessionsChanged = vi.fn(async () => {});

    // Prior session already used q-1 and q-2, leaving q-3 unseen.
    const priorSession = {
      ...buildExamSimulation(pack, "TST-101", { maxQuestions: 2, seed: 1 }),
      id: "prior-exam-1",
      startedAt: "2026-11-01T10:00:00Z",
      completedAt: "2026-11-01T10:15:00Z",
      itemIds: ["q-1", "q-2"],
      status: "completed" as const,
    };

    render(
      <ExamMode
        pack={pack}
        examCode="TST-101"
        repo={repo}
        sessions={[priorSession]}
        onSessionsChanged={onSessionsChanged}
      />,
    );

    expect(screen.getByText(/3 eligible questions \(1 unseen in exams\)/i)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /Start exam simulation/i }));
    // The unseen item (q-3) must be drawn in the new simulation.
    const saved = await repo.listExamSessions(pack.id, "TST-101");
    expect(saved).toHaveLength(1);
    expect(saved[0]!.itemIds).toContain("q-3");
  });

  it("isolates A+ Core 1 (220-1201) and Core 2 (220-1202) sessions and draws unseen Core 1 items first on Exam 2", async () => {
    const user = userEvent.setup();
    const aplus = Pack.parse(rawAPlus);
    const repo = new MemoryRepository();
    await repo.upsertPack(aplus);
    const onSessionsChanged = vi.fn(async () => {});
    // Derive bank sizes from the pack so content updates don't break the copy assertions.
    const eligibleFor = (code: string) =>
      aplus.items.filter((i) => EXAM_ELIGIBLE[i.type] && i.objectives.some((r) => r.startsWith(`${code}:`)));
    const core1Eligible = eligibleFor("220-1201");
    const core2Eligible = eligibleFor("220-1202");

    const priorCore1 = {
      ...buildExamSimulation(aplus, "220-1201", { seed: 42, now: "2026-11-01T10:00:00Z" }),
      id: "aplus-core1-sim1",
      completedAt: "2026-11-01T11:00:00Z",
      status: "completed" as const,
    };

    // Viewing Core 2 while Core 1 has a past session must NOT leak Core 1 history or unseen badge into Core 2.
    const core2View = render(
      <ExamMode
        pack={aplus}
        examCode="220-1202"
        repo={repo}
        sessions={[priorCore1]}
        onSessionsChanged={onSessionsChanged}
      />,
    );
    const core2Pbqs = core2Eligible.filter((i) => IS_PBQ[i.type]).length;
    expect(
      screen.getByText(new RegExp(`Drawn from ${core2Eligible.length} eligible questions, ${core2Pbqs} of them PBQs`, "i")),
    ).toBeTruthy();
    expect(screen.queryByText(/unseen in exams/i)).toBeNull();
    expect(screen.getByText(/None yet\./i)).toBeTruthy();
    core2View.unmount();

    // Viewing Core 1 shows the unseen remainder and Exam 2 prefers those unseen items over repeats.
    render(
      <ExamMode
        pack={aplus}
        examCode="220-1201"
        repo={repo}
        sessions={[priorCore1]}
        onSessionsChanged={onSessionsChanged}
      />,
    );
    const core1Unseen = core1Eligible.length - priorCore1.itemIds.length;
    expect(
      screen.getByText(new RegExp(`${core1Eligible.length} eligible questions \\(${core1Unseen} unseen in exams\\)`, "i")),
    ).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /Start exam simulation/i }));
    const savedCore1 = await repo.listExamSessions(aplus.id, "220-1201");
    expect(savedCore1).toHaveLength(1);
    expect(savedCore1[0]!.itemIds).toHaveLength(90);

    const covered = new Set([...priorCore1.itemIds, ...savedCore1[0]!.itemIds]);
    // Exam 2 draws unseen items first; small repeats are allowed only to honor blueprint weights (exact rule in core exam tests).
    expect(covered.size).toBeGreaterThanOrEqual(Math.min(core1Eligible.length, 170));
  });
});
