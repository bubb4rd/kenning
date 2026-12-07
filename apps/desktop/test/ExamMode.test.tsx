import React from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildExamSimulation } from "@kenning/core";
import { MemoryRepository } from "@kenning/storage";
import { ExamMode } from "../src/ExamMode.tsx";
import { createTestPack } from "./fixtures.ts";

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
});
