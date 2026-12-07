import React from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Pack } from "@kenning/core";
import { MemoryRepository } from "@kenning/storage";
import { ItemEditorView } from "../src/ItemEditorView.tsx";
import { createTestPack } from "./fixtures.ts";

afterEach(() => {
  cleanup();
});

describe("ItemEditorView", () => {
  it("creates flashcard and short_answer items and persists them to the repository", async () => {
    const user = userEvent.setup();
    const pack = createTestPack();
    const repo = new MemoryRepository();
    await repo.upsertPack(pack);
    const onPackUpdated = vi.fn<(updated: Pack, createdItemId: string) => Promise<void>>(async () => {});

    render(
      <ItemEditorView
        pack={pack}
        examCode="TST-101"
        repo={repo}
        onPackUpdated={onPackUpdated}
      />,
    );

    // Switch item type to Flashcard.
    await user.click(screen.getByRole("combobox", { name: /^Item type/ }));
    await user.click(screen.getByRole("option", { name: /Flashcard/ }));

    await user.type(screen.getByPlaceholderText("Write an original scenario or statement…"), "What does TLS stand for?");
    await user.type(screen.getByPlaceholderText("Write the concise answer shown when flipped…"), "Transport Layer Security");
    await user.type(
      screen.getByLabelText(/Overall explanation/i),
      "TLS encrypts network communications in transit.",
    );

    await user.click(screen.getByRole("button", { name: "Save question" }));

    await waitFor(() => {
      expect(onPackUpdated).toHaveBeenCalledTimes(1);
    });
    const [updatedPack, createdId] = onPackUpdated.mock.calls[0]!;
    const createdCard = updatedPack.items.find((i) => i.id === createdId);
    expect(createdCard?.type).toBe("flashcard");
    if (createdCard?.type === "flashcard") {
      expect(createdCard.front).toBe("What does TLS stand for?");
    }

    // Switch item type to Short answer and save another item.
    await user.click(screen.getByRole("combobox", { name: /^Item type/ }));
    await user.click(screen.getByRole("option", { name: /Short answer/ }));

    await user.type(screen.getByPlaceholderText("Write an original scenario or statement…"), "Which TCP port does HTTPS use?");
    await user.type(screen.getByPlaceholderText("e.g. 443, TCP 443, port 443"), "443, TCP 443");
    await user.type(
      screen.getByLabelText(/Overall explanation/i),
      "HTTPS listens on TCP port 443 by default.",
    );

    await user.click(screen.getByRole("button", { name: "Save question" }));

    await waitFor(() => {
      expect(onPackUpdated).toHaveBeenCalledTimes(2);
    });
    const [secondPack, secondId] = onPackUpdated.mock.calls[1]!;
    const createdShort = secondPack.items.find((i) => i.id === secondId);
    expect(createdShort?.type).toBe("short_answer");
    if (createdShort?.type === "short_answer") {
      expect(createdShort.accepted).toEqual(["443", "TCP 443"]);
    }
  });

  it("loads an existing item, edits it in place without duplicating, and updates choices cleanly", async () => {
    const user = userEvent.setup();
    const pack = createTestPack();
    const repo = new MemoryRepository();
    await repo.upsertPack(pack);
    const onPackUpdated = vi.fn<(updated: Pack, createdItemId: string) => Promise<void>>(async () => {});

    render(
      <ItemEditorView
        pack={pack}
        examCode="TST-101"
        repo={repo}
        onPackUpdated={onPackUpdated}
      />,
    );

    // Select existing item q-1 from "Edit existing or create new".
    await user.click(screen.getByRole("combobox", { name: /^Edit existing or create new/ }));
    await user.click(screen.getByRole("option", { name: /Which protocol assigns IPv4 addresses/ }));

    const stemBox = screen.getByPlaceholderText("Write an original scenario or statement…") as HTMLTextAreaElement;
    expect(stemBox.value).toContain("assigns IPv4 addresses");

    // Add a 3rd choice, remove choice A (which was marked correct), verify B becomes selected, then edit stem and save.
    await user.click(screen.getByRole("button", { name: "Add choice" }));
    const choiceC = screen.getByPlaceholderText("Choice C text");
    await user.type(choiceC, "ICMP");
    const whyInputs = screen.getAllByPlaceholderText("Why right or wrong…");
    await user.type(whyInputs[whyInputs.length - 1]!, "ICMP handles diagnostics, not leasing.");

    await user.click(screen.getByRole("button", { name: "Remove choice A" }));
    expect((screen.getByLabelText("Mark b correct") as HTMLInputElement).checked).toBe(true);

    await user.clear(stemBox);
    await user.type(stemBox, "Which protocol resolves hostnames to IPv4 addresses?");

    await user.click(screen.getByRole("button", { name: "Update question" }));

    await waitFor(() => {
      expect(onPackUpdated).toHaveBeenCalledTimes(1);
    });
    const [updatedPack, savedId] = onPackUpdated.mock.calls[0]!;
    expect(savedId).toBe("q-1");
    expect(updatedPack.items.length).toBe(pack.items.length);
    const edited = updatedPack.items.find((i) => i.id === "q-1");
    expect(edited?.type).toBe("mcq.single");
    if (edited?.type === "mcq.single") {
      expect(edited.stem).toBe("Which protocol resolves hostnames to IPv4 addresses?");
      expect(edited.answer).toBe("b");
    }
  });
});
