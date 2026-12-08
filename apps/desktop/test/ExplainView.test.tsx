import React from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRepository } from "@kenning/storage";
import { ExplainView } from "../src/ExplainView.tsx";
import { createTestPack, TEST_AI_CONFIG } from "./fixtures.ts";

afterEach(() => {
  cleanup();
});

describe("ExplainView", () => {
  it("matches key terms on word boundaries rather than substrings", async () => {
    const user = userEvent.setup();
    const pack = createTestPack();

    const { container } = render(
      <ExplainView
        pack={pack}
        examCode="TST-101"
        aiConfig={TEST_AI_CONFIG}
        onOpenSettings={() => {}}
      />,
    );

    const textarea = screen.getByRole("textbox");

    // "equipment" contains the substring "ip" but must NOT match key term "ip".
    await user.type(textarea, "Network equipment requires careful setup.");
    const findTermItem = (label: string) =>
      Array.from(container.querySelectorAll(".explain-terms li")).find(
        (el) => el.querySelectorAll("span")[el.querySelectorAll("span").length - 2]?.textContent === label ||
          Array.from(el.querySelectorAll("span")).some((s) => !s.classList.contains("sr-only") && s.textContent === label),
      );

    const ipItemBefore = findTermItem("ip");
    expect(ipItemBefore).toBeTruthy();
    expect(ipItemBefore!.className).not.toContain("is-used");

    // Adding the standalone word "IP" MUST match key term "ip".
    await user.type(textarea, " Each host gets an IP address.");
    const ipItemAfter = findTermItem("ip");
    expect(ipItemAfter!.className).toContain("is-used");
  });

  it("persists self-check mastery to the repository and notifies parent", async () => {
    const user = userEvent.setup();
    const pack = createTestPack();
    const repo = new MemoryRepository();
    await repo.upsertPack(pack);
    const onMasteryChanged = vi.fn(async () => {});

    render(
      <ExplainView
        pack={pack}
        examCode="TST-101"
        aiConfig={TEST_AI_CONFIG}
        repo={repo}
        masteries={[]}
        onMasteryChanged={onMasteryChanged}
        onOpenSettings={() => {}}
      />,
    );

    const textarea = screen.getByRole("textbox");
    await user.type(textarea, "DHCP dynamically assigns IP addresses and ARP maps IP to MAC.");

    await user.click(screen.getByRole("button", { name: /Check against facts/i }));

    const checkboxes = screen.getAllByRole("checkbox");
    expect(checkboxes.length).toBeGreaterThan(0);
    await user.click(checkboxes[0]!);

    await user.click(screen.getByRole("button", { name: /Save self-check to mastery/i }));

    await waitFor(() => {
      expect(onMasteryChanged).toHaveBeenCalledTimes(1);
    });

    const saved = await repo.getMastery(pack.id, "TST-101");
    expect(saved.some((m) => m.objectiveId === "1.1" && m.attempts === 1)).toBe(true);
  });

  it("opens on initialObjectiveId, invokes onConsumeInitialObjective once, and preserves typed drafts across re-renders", async () => {
    const user = userEvent.setup();
    const pack = createTestPack();
    const onConsume = vi.fn();

    render(
      <ExplainView
        pack={pack}
        examCode="TST-101"
        aiConfig={TEST_AI_CONFIG}
        initialObjectiveId="2.1"
        onConsumeInitialObjective={onConsume}
        onOpenSettings={() => {}}
      />,
    );

    expect(onConsume).toHaveBeenCalledTimes(1);
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    await user.type(textarea, "Isolate compromised hosts first.");
    expect(textarea.value).toBe("Isolate compromised hosts first.");
    expect(onConsume).toHaveBeenCalledTimes(1);
  });
});
