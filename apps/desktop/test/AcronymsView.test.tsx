import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { acronymReviewItemId, Pack } from "@kenning/core";
import { MemoryRepository } from "@kenning/storage";
import { AcronymsView } from "../src/AcronymsView.tsx";
import rawSecPlus from "../../../packs/secplus-701/pack.json";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("AcronymsView", () => {
  const secPack = Pack.parse(rawSecPlus);

  it("grades write-in expansions tolerantly, persists an FSRS card, and shows confusable comparison chips", async () => {
    const user = userEvent.setup();
    const repo = new MemoryRepository();
    await repo.upsertPack(secPack);
    const onCardsChanged = vi.fn(async () => {});

    render(
      <AcronymsView
        pack={secPack}
        examCode="SY0-701"
        reviewCards={[]}
        repo={repo}
        initialTerm="SIEM"
        onCardsChanged={onCardsChanged}
      />,
    );

    expect(screen.getByText("SIEM")).toBeTruthy();
    const input = screen.getByLabelText("Acronym expansion");
    await user.type(input, "Security Information and Event Management");
    await user.click(screen.getByRole("button", { name: "Check answer" }));

    expect(screen.getByText("Nailed it")).toBeTruthy();
    const feedback = screen.getByText("Nailed it").closest(".k-art-panel[data-live]");
    expect(feedback?.getAttribute("data-moment")).toBe("correct");
    expect(feedback?.querySelector(".k-answer-stars")).toBeTruthy();
    expect(onCardsChanged).toHaveBeenCalledTimes(1);

    // Persisted card uses the namespaced acr: prefix
    const cards = await repo.listReviewSchedule(secPack.id);
    expect(cards.some((c) => c.itemId === acronymReviewItemId("SY0-701", "SIEM"))).toBe(true);

    // Clicking a confusable chip expands its contrast summary
    await user.click(screen.getByRole("button", { name: "SOAR" }));
    expect(screen.getByText(/Security Orchestration, Automation, and Response/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Hard" }));
    expect(screen.getByText("Nailed it").closest(".k-art-panel")).toBe(feedback);
  });

  it("distinguishes a partial expansion from an incorrect reverse answer without celebrating either", async () => {
    const user = userEvent.setup();
    const repo = new MemoryRepository();
    await repo.upsertPack(secPack);
    render(
      <AcronymsView
        pack={secPack}
        examCode="SY0-701"
        reviewCards={[]}
        repo={repo}
        initialTerm="SIEM"
        onCardsChanged={vi.fn(async () => {})}
      />,
    );

    await user.type(screen.getByLabelText("Acronym expansion"), "Security Information{Enter}");
    const partial = screen.getByText("Close (50%)").closest(".k-art-panel[data-live]");
    expect(partial?.getAttribute("data-moment")).toBe("partial");
    expect(partial?.querySelector(".k-answer-symbol")).toBeTruthy();
    expect(partial?.querySelector(".k-answer-stars")).toBeNull();

    await user.click(screen.getByRole("radio", { name: "Reverse" }));
    await user.type(screen.getByLabelText("Bare acronym"), "SOAR{Enter}");
    const miss = screen.getByText("Not quite").closest(".k-art-panel[data-live]");
    expect(miss?.getAttribute("data-moment")).toBe("miss");
    expect(miss?.querySelector(".k-answer-symbol")).toBeTruthy();
    expect(miss?.querySelector(".k-answer-stars")).toBeNull();
  });

  it("supports Confusables mode with 4 bare acronyms and Bank self-test masking + search", async () => {
    const user = userEvent.setup();
    const repo = new MemoryRepository();
    await repo.upsertPack(secPack);

    render(
      <AcronymsView
        pack={secPack}
        examCode="SY0-701"
        reviewCards={[]}
        repo={repo}
        initialTerm="SIEM"
        onCardsChanged={vi.fn(async () => {})}
      />,
    );

    await user.click(screen.getByRole("radio", { name: "Confusables" }));
    // Bare acronym buttons only (no expansion text leaked in buttons)
    const choiceGroup = screen.getByRole("group", { name: "Bare acronym choices" });
    expect(choiceGroup.querySelectorAll(".acr-choice-btn").length).toBe(4);
    expect(choiceGroup.textContent).not.toContain("Security Information");

    // Switch to Bank tab, search for SAML, and toggle Hide expansions
    await user.click(screen.getByRole("radio", { name: /^Bank \(/ }));
    await user.type(screen.getByLabelText("Search acronyms"), "SAML");
    expect(screen.getByText("Security Assertion Markup Language")).toBeTruthy();

    await user.click(screen.getByRole("switch", { name: /Hide expansions/i }));
    expect(screen.queryByText("Security Assertion Markup Language")).toBeNull();
    await user.click(screen.getByRole("button", { name: /Click to reveal/i }));
    expect(screen.getByText("Security Assertion Markup Language")).toBeTruthy();
  });

  it("ignores Cmd/Ctrl+1..4 in Confusables mode and does not hijack Enter on focused buttons", async () => {
    const user = userEvent.setup();
    const repo = new MemoryRepository();
    await repo.upsertPack(secPack);
    const onCardsChanged = vi.fn(async () => {});

    render(
      <AcronymsView
        pack={secPack}
        examCode="SY0-701"
        reviewCards={[]}
        repo={repo}
        initialTerm="SIEM"
        onCardsChanged={onCardsChanged}
      />,
    );

    await user.click(screen.getByRole("radio", { name: "Confusables" }));
    // Cmd+1 must NOT submit choice 1
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "1", metaKey: true, bubbles: true }));
    expect(onCardsChanged).not.toHaveBeenCalled();

    // Reveal the answer, then focus the Pin button and press Enter — it must not advance away
    await user.click(screen.getByRole("button", { name: /Reveal answer/i }));
    const reveal = screen.getByText(/Revealed\. Scheduled for quick review\./).closest(".k-art-panel[data-live]");
    expect(reveal?.getAttribute("data-moment")).toBe("reveal");
    expect(reveal?.querySelector(".k-answer-symbol")).toBeTruthy();
    expect(reveal?.querySelector(".k-answer-stars")).toBeNull();
    const pinBtn = screen.getByRole("button", { name: "Pin" });
    pinBtn.focus();
    pinBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(screen.getByText(/Revealed\. Scheduled for quick review\./)).toBeTruthy();
  });

  it("keeps the answered card visible while reviewing outcome and advances through distinct acronyms without ping-ponging", async () => {
    const user = userEvent.setup();
    const repo = new MemoryRepository();
    await repo.upsertPack(secPack);

    function Harness() {
      const [cards, setCards] = React.useState<Awaited<ReturnType<typeof repo.listReviewSchedule>>>([]);
      return (
        <AcronymsView
          pack={secPack}
          examCode="SY0-701"
          reviewCards={cards}
          repo={repo}
          onCardsChanged={async () => {
            setCards(await repo.listReviewSchedule(secPack.id));
          }}
        />
      );
    }

    render(<Harness />);

    const seenTerms: string[] = [];
    for (let i = 0; i < 5; i++) {
      const termEl = document.querySelector(".acr-hero-term");
      const term = termEl?.textContent?.trim() ?? "";
      expect(term.length).toBeGreaterThan(0);
      seenTerms.push(term);

      const entry = secPack.exams[0]!.acronyms!.find((a) => a.term === term)!;
      const input = screen.getByLabelText("Acronym expansion");
      await user.type(input, entry.expansion);
      await user.click(screen.getByRole("button", { name: "Check answer" }));

      // The outcome panel must still belong to the same term that was just answered
      expect(document.querySelector(".acr-answer-term")?.textContent?.trim()).toBe(term);
      if (i === 4) {
        expect(screen.getByText("5 correct in a row")).toBeTruthy();
        expect(document.querySelectorAll(".k-art-panel[data-live] .k-burst")).toHaveLength(1);
        await user.click(screen.getByRole("radio", { name: /^Bank \(/ }));
        await user.click(screen.getByRole("radio", { name: "Trainer" }));
        expect(screen.getByText("5 correct in a row").closest(".k-art-panel")?.hasAttribute("data-live")).toBe(false);
      }
      expect(document.querySelector(".k-burst")).toBeNull();

      await user.click(screen.getByRole("button", { name: /Next acronym/i }));
    }

    expect(new Set(seenTerms).size).toBe(5);
  });
});
