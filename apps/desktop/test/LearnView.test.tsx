import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRepository } from "@kenning/storage";
import { formatConceptLabel, LearnView } from "../src/LearnView.tsx";
import { createTestPack, TEST_AI_CONFIG } from "./fixtures.ts";

afterEach(cleanup);

describe("LearnView", () => {
  it("renders an objective's Markdown lesson in the walkthrough", () => {
    const pack = createTestPack();
    const exam = pack.exams[0]!;
    exam.objectives = exam.objectives.map((o) => ({ ...o, lesson: "Use **least privilege** first.\n\n- Audit admins" }));
    render(
      <LearnView
        pack={pack}
        examCode={exam.code}
        masteries={[]}
        aiConfig={TEST_AI_CONFIG}
        repo={new MemoryRepository()}
        onGraded={vi.fn(async () => {})}
      />,
    );
    expect(screen.getByRole("heading", { name: "Lesson" })).toBeTruthy();
    expect(screen.getByText("least privilege").tagName).toBe("STRONG");
    expect(screen.getByText("Audit admins")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Key takeaways" })).toBeTruthy();
  });

  it("opens the slide-over syllabus drawer, switches objectives, and closes on Escape", () => {
    const pack = createTestPack();
    const exam = pack.exams[0]!;
    render(
      <LearnView
        pack={pack}
        examCode={exam.code}
        masteries={[]}
        aiConfig={TEST_AI_CONFIG}
        repo={new MemoryRepository()}
        onGraded={vi.fn(async () => {})}
      />,
    );

    expect(screen.getByRole("heading", { level: 1, name: "1.1 IP Addressing & Routing" })).toBeTruthy();

    const trigger = screen.getByRole("button", { name: /Syllabus/i });
    fireEvent.click(trigger);

    const dialog = screen.getByRole("dialog", { name: "Course syllabus" });
    expect(dialog).toBeTruthy();

    // Tab and Shift+Tab wrap inside the modal drawer
    const closeBtn = within(dialog).getByRole("button", { name: "Close syllabus" });
    const drawerButtons = within(dialog).getAllByRole("button");
    const lastDrawerBtn = drawerButtons[drawerButtons.length - 1]!;
    expect(document.activeElement).toBe(closeBtn);
    fireEvent.keyDown(window, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(lastDrawerBtn);
    fireEvent.keyDown(window, { key: "Tab" });
    expect(document.activeElement).toBe(closeBtn);

    fireEvent.click(within(dialog).getByRole("button", { name: /2\.1.*Incident Containment/ }));
    expect(screen.queryByRole("dialog", { name: "Course syllabus" })).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "2.1 Incident Containment" })).toBeTruthy();

    // Reopen and close via Escape — focus returns to the Syllabus trigger
    fireEvent.click(trigger);
    expect(screen.getByRole("dialog", { name: "Course syllabus" })).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Course syllabus" })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("supports adjacent objective stepping and interactive takeaway check-off", () => {
    const pack = createTestPack();
    const exam = pack.exams[0]!;
    render(
      <LearnView
        pack={pack}
        examCode={exam.code}
        masteries={[]}
        aiConfig={TEST_AI_CONFIG}
        repo={new MemoryRepository()}
        onGraded={vi.fn(async () => {})}
      />,
    );

    expect(screen.getByText("0 of 2 reviewed")).toBeTruthy();
    const firstTakeaway = screen.getByRole("button", { name: /DHCP assigns IP addresses/ });
    expect(firstTakeaway.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(firstTakeaway);
    expect(firstTakeaway.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("1 of 2 reviewed")).toBeTruthy();

    // Step to next objective via compact stepper and ensure review check state resets
    const nextBtn = screen.getByRole("button", { name: /Next objective: 2\.1/ });
    fireEvent.click(nextBtn);
    expect(screen.getByRole("heading", { level: 1, name: /2\.1.*Incident Containment/ })).toBeTruthy();
    expect(screen.getByText("0 of 1 reviewed")).toBeTruthy();
  });

  it("formats raw concept slugs cleanly and expands folded key terms", () => {
    expect(formatConceptLabel("security-governance")).toBe("Security Governance");
    expect(formatConceptLabel("separation-of-duties")).toBe("Separation of Duties");
    expect(formatConceptLabel("pci-dss")).toBe("PCI DSS");
    expect(formatConceptLabel("mfa")).toBe("MFA");
    expect(formatConceptLabel("ddos")).toBe("DDoS");

    const pack = createTestPack();
    pack.items[0]!.concepts = [
      "security-governance",
      "data-owner",
      "data-custodian",
      "separation-of-duties",
      "acceptable-use-policy",
      "mfa",
      "pci-dss",
      "zero-trust",
    ];
    const exam = pack.exams[0]!;
    render(
      <LearnView
        pack={pack}
        examCode={exam.code}
        masteries={[]}
        aiConfig={TEST_AI_CONFIG}
        repo={new MemoryRepository()}
        onGraded={vi.fn(async () => {})}
      />,
    );

    expect(screen.getByText("Security Governance")).toBeTruthy();
    expect(screen.getByText("MFA")).toBeTruthy();
    expect(screen.queryByText("Zero Trust")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /more terms/i }));
    expect(screen.getByText("Zero Trust")).toBeTruthy();
  });

  it("advances from Read to Recall and lets the learner return to notes", () => {
    const pack = createTestPack();
    const exam = pack.exams[0]!;
    render(
      <LearnView
        pack={pack}
        examCode={exam.code}
        masteries={[]}
        aiConfig={TEST_AI_CONFIG}
        repo={new MemoryRepository()}
        onGraded={vi.fn(async () => {})}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Check what you recall/i }));
    expect(screen.getByText(/Recall 1 of 1/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Back to notes" }));
    expect(screen.getByRole("heading", { name: "Key takeaways" })).toBeTruthy();
  });
});
