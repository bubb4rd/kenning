import React from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRepository } from "@kenning/storage";
import { LibraryView } from "../src/LibraryView.tsx";
import { createTestPack, TEST_AI_CONFIG } from "./fixtures.ts";

afterEach(() => {
  cleanup();
});

describe("LibraryView", () => {
  it("allows deleting non-bundled packs with two-step confirmation while hiding Delete on bundled packs", async () => {
    const user = userEvent.setup();
    const bundled = createTestPack({ id: "secplus-sy0-701", title: "Bundled Pack" });
    const custom = createTestPack({ id: "user-custom-pack", title: "My Custom Pack" });
    const repo = new MemoryRepository();
    await repo.upsertPack(bundled);
    await repo.upsertPack(custom);

    const onPackDeleted = vi.fn(async () => {});

    render(
      <LibraryView
        packs={[bundled, custom]}
        activePackId={bundled.id}
        activeExamCode="TST-101"
        bundledPackIds={[bundled.id]}
        aiConfig={TEST_AI_CONFIG}
        repo={repo}
        onSelectPack={() => {}}
        onPackInstalled={async () => {}}
        onPackUpdated={() => {}}
        onPackDeleted={onPackDeleted}
        onOpenItem={() => {}}
        onOpenSettings={() => {}}
      />,
    );

    // Official bundled pack uses the Kenning emblem; personal/custom pack uses the file emblem.
    const emblems = Array.from(document.querySelectorAll("[data-emblem]")).map((el) => el.getAttribute("data-emblem"));
    expect(emblems).toEqual(["kenning", "file"]);

    // Only the non-bundled pack has a Delete button.
    const deleteButtons = screen.getAllByRole("button", { name: "Delete" });
    expect(deleteButtons).toHaveLength(1);

    await user.click(deleteButtons[0]!);
    await user.click(screen.getByRole("button", { name: "Confirm delete" }));

    await waitFor(() => {
      expect(onPackDeleted).toHaveBeenCalledWith(custom.id);
    });
    expect(await repo.getPack(custom.id)).toBeNull();
    expect(await repo.getPack(bundled.id)).not.toBeNull();
  });

  it("supports dismissing and retiring reported questions", async () => {
    const user = userEvent.setup();
    const pack = createTestPack();
    const repo = new MemoryRepository();
    await repo.upsertPack(pack);
    await repo.reportItem({ packId: pack.id, itemId: "q-1", reason: "typo", note: "Minor typo in stem" });
    await repo.reportItem({ packId: pack.id, itemId: "q-2", reason: "wrong_answer", note: "Key is wrong" });

    const onPackUpdated = vi.fn();

    render(
      <LibraryView
        packs={[pack]}
        activePackId={pack.id}
        activeExamCode="TST-101"
        bundledPackIds={[pack.id]}
        aiConfig={TEST_AI_CONFIG}
        repo={repo}
        onSelectPack={() => {}}
        onPackInstalled={async () => {}}
        onPackUpdated={onPackUpdated}
        onOpenItem={() => {}}
        onOpenSettings={() => {}}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("Reported questions (2)")).toBeTruthy();
    });

    // Dismiss the first report.
    const dismissButtons = screen.getAllByRole("button", { name: "Dismiss" });
    await user.click(dismissButtons[0]!);

    await waitFor(() => {
      expect(screen.getByText("Reported questions (1)")).toBeTruthy();
    });

    // Retire the remaining reported question via two-step confirm.
    await user.click(screen.getByRole("button", { name: "Retire" }));
    await user.click(screen.getByRole("button", { name: "Confirm retire" }));

    await waitFor(() => {
      expect(onPackUpdated).toHaveBeenCalledTimes(1);
    });
    const updatedPack = onPackUpdated.mock.calls[0]![0];
    expect(updatedPack.items.length).toBe(2);
    expect(await repo.listItemReports(pack.id)).toHaveLength(0);
  });

  it("creates a No-AI pack from notes and displays an inline Study now CTA without navigating away", async () => {
    const user = userEvent.setup();
    const pack = createTestPack();
    const repo = new MemoryRepository();
    await repo.upsertPack(pack);

    const onSelectPack = vi.fn();
    const onPackInstalled = vi.fn(async () => {});

    render(
      <LibraryView
        packs={[pack]}
        activePackId={pack.id}
        activeExamCode="TST-101"
        bundledPackIds={[pack.id]}
        aiConfig={TEST_AI_CONFIG}
        repo={repo}
        onSelectPack={onSelectPack}
        onPackInstalled={onPackInstalled}
        onPackUpdated={() => {}}
        onOpenItem={() => {}}
        onOpenSettings={() => {}}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Load example notes" }));
    await user.click(screen.getByRole("button", { name: "Generate No-AI pack" }));

    const studyBtn = await screen.findByRole("button", { name: "Study now" });
    expect(onPackInstalled).toHaveBeenCalledTimes(1);
    expect(onSelectPack).not.toHaveBeenCalled();

    await user.click(studyBtn);
    expect(onSelectPack).toHaveBeenCalledTimes(1);
  });
});
