import React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRepository } from "@kenning/storage";
import { formatConceptLabel, LearnView } from "../src/LearnView.tsx";
import { createTestPack, TEST_AI_CONFIG } from "./fixtures.ts";

const generateMock = vi.fn();
vi.mock("../src/aiRuntime.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/aiRuntime.ts")>();
  return {
    ...actual,
    buildProvider: (id: string) => ({
      id,
      name: id,
      capabilities: { allowPbq: true },
      generate: (...args: unknown[]) => generateMock(...args),
    }),
  };
});

const REWRITE = {
  id: "draft",
  type: "mcq.single",
  objectives: ["1.1"],
  concepts: ["ip"],
  difficulty: 0.4,
  provenance: { origin: "kenning_curated", method: "human" },
  stem: "A branch office printer suddenly cannot reach anything beyond its own switch after a technician hard-codes its settings. Which misconfiguration best explains the outage?",
  choices: [
    { id: "a", text: "Its default gateway points at an unused host address", why: "Off-subnet traffic has nowhere to go." },
    { id: "b", text: "Its hostname contains an uppercase character", why: "Hostnames are case-insensitive." },
  ],
  answer: "a",
  explanation: "Without a valid gateway, the printer can only talk to its local segment.",
};

const REWRITE_2 = {
  ...REWRITE,
  stem: "After a lab rebuild, a kiosk resolves internal names yet every request to a public website times out. What should the technician verify first?",
  choices: [
    { id: "a", text: "That the kiosk's next-hop router address is reachable", why: "Remote traffic leaves via the next hop." },
    { id: "b", text: "That the kiosk's screen resolution matches the display", why: "Display settings don't affect routing." },
  ],
};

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

  it("drops a pending AI rephrase when the learner leaves the step and keeps it through the syllabus drawer", async () => {
    const pack = createTestPack();
    const exam = pack.exams[0]!;
    const pending: Array<(v: unknown) => void> = [];
    generateMock.mockReset();
    generateMock.mockImplementation(
      ({ schema }: { schema: { parse: (v: unknown) => unknown } }) =>
        new Promise((resolve) => {
          // The second request rewrites the first rewrite, so it needs different content to pass originality.
          const payload = generateMock.mock.calls.length === 1 ? REWRITE : REWRITE_2;
          pending.push(() => resolve(schema.parse(payload)));
        }),
    );
    render(
      <LearnView
        pack={pack}
        examCode={exam.code}
        masteries={[]}
        aiConfig={{ ...TEST_AI_CONFIG, noAiMode: false, activeProviderId: "antigravity-cli" }}
        repo={new MemoryRepository()}
        onGraded={vi.fn(async () => {})}
        onOpenSettings={vi.fn()}
      />,
    );

    const missRecall = async (wrong: RegExp) => {
      fireEvent.click(screen.getByRole("radio", { name: wrong }));
      fireEvent.click(screen.getByRole("button", { name: /Check/ }));
      fireEvent.click(await screen.findByRole("button", { name: /Rephrase \(AI\)/ }));
    };

    fireEvent.click(screen.getByRole("button", { name: /Check what you recall/i }));
    const originalStem = screen.getByText(/^Which protocol/).textContent!;

    // Applied rewrite replaces the recall question and carries the provenance badge.
    await missRecall(/^(DNS|NTP)$/);
    expect(screen.getByText("Reading the core concept…")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Ask AI tutor/i })).toBeNull();
    await act(async () => pending.shift()!(undefined));
    expect(await screen.findByText(/branch office printer/)).toBeTruthy();
    expect(screen.getByText("AI Rephrased")).toBeTruthy();

    // A second rephrase survives opening/closing the modal syllabus (Escape belongs to the drawer)…
    await missRecall(/uppercase character/);
    fireEvent.click(screen.getByRole("button", { name: /Syllabus/i }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Course syllabus" })).toBeNull();
    expect(screen.getByText("Reading the core concept…")).toBeTruthy();

    // …but leaving the step drops it, and a late response never lands on the re-entered step.
    fireEvent.click(screen.getByRole("button", { name: "Back to notes" }));
    await act(async () => pending.shift()!(undefined));
    fireEvent.click(screen.getByRole("button", { name: /Check what you recall/i }));
    expect(screen.getByText(originalStem)).toBeTruthy();
    expect(screen.queryByText("AI Rephrased")).toBeNull();
    expect(screen.queryByText("Reading the core concept…")).toBeNull();
    expect(generateMock).toHaveBeenCalledTimes(2);
    const secondPrompt = String((generateMock.mock.calls[1]?.[0] as { prompt?: string } | undefined)?.prompt ?? "");
    expect(secondPrompt).toContain(originalStem);
    expect(secondPrompt).toContain("Earlier rewrites already shown");
    expect(secondPrompt).toContain("branch office printer");
  });

  it("opens on initialObjectiveId and invokes onConsumeInitialObjective once", () => {
    const pack = createTestPack();
    const exam = pack.exams[0]!;
    const onConsume = vi.fn();

    render(
      <LearnView
        pack={pack}
        examCode={exam.code}
        masteries={[]}
        initialObjectiveId="2.1"
        onConsumeInitialObjective={onConsume}
        aiConfig={TEST_AI_CONFIG}
        repo={new MemoryRepository()}
        onGraded={vi.fn(async () => {})}
      />,
    );

    expect(screen.getByRole("heading", { level: 1, name: /2\.1.*Incident Containment/ })).toBeTruthy();
    expect(onConsume).toHaveBeenCalledTimes(1);
  });
});
