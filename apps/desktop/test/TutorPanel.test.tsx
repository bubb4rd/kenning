import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_AI_CONFIG } from "@kenning/ai";
import { buildExamSimulation, grade, scoreExamSession, type Item } from "@kenning/core";
import { createTestPack } from "./fixtures.ts";
import { TutorActionBar, TutorExamBar } from "../src/tutor/TutorActionBar.tsx";
import { TutorProvider } from "../src/tutor/TutorContext.tsx";
import { TutorMessageBody } from "../src/tutor/TutorMessageBody.tsx";
import { ToolbarTutorToggle, TutorPanel } from "../src/tutor/TutorPanel.tsx";
import { buildThinkingPlan, TutorThinkingStatus } from "../src/tutor/TutorThinkingStatus.tsx";
import { buildTutorContextSummary } from "../src/tutor/tutorPrompts.ts";

const pack = createTestPack();
const mcq = pack.items.find((i): i is Extract<Item, { type: "mcq.single" }> => i.type === "mcq.single")!;
const wrongChoice = mcq.choices.find((c) => c.id !== mcq.answer)!;

afterEach(() => {
  cleanup();
});

describe("AI Study Tutor (TutorActionBar + Docked TutorPanel)", () => {
  it("keeps pre-answer context strictly spoiler-safe and omits the answer key", () => {
    const { summary } = buildTutorContextSummary({
      kind: "item",
      contextKey: `item:${mcq.id}`,
      surfaceLabel: "Practice",
      item: mcq,
      lastGrade: null,
      lastResponse: null,
    });

    expect(summary).toContain("SPOILER-SAFE MODE");
    expect(summary).not.toContain("Correct answer:");
    expect(summary).not.toContain(`Explanation: ${mcq.explanation}`);
  });

  it("renders pick-specific miss chips and opens the docked panel with structured breakdown", async () => {
    const missGrade = grade(mcq, { choice: wrongChoice.id });
    const aiConfig = { ...DEFAULT_AI_CONFIG };

    render(
      <TutorProvider aiConfig={aiConfig} examActive={false} onOpenSettings={vi.fn()}>
        <ToolbarTutorToggle modGlyph="⌘" />
        <TutorActionBar
          item={mcq}
          aiConfig={aiConfig}
          lastGrade={missGrade}
          lastResponse={{ choice: wrongChoice.id }}
          surfaceLabel="Practice"
        />
        <TutorPanel />
      </TutorProvider>,
    );

    expect(screen.getByText("Unpack this miss")).toBeTruthy();

    // Open via the "Ask tutor" button, enable interactive preview, and click a miss starter card.
    fireEvent.click(screen.getByRole("button", { name: /Ask tutor/i }));
    expect(screen.getByRole("complementary", { name: "AI Study Tutor" })).toBeTruthy();
    expect(screen.getByText("AI Tutor is open beside this question")).toBeTruthy();
    expect(screen.getByText(/Missed · 0%/i)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Try interactive preview/i }));
    const whyWrongChip = screen.getAllByRole("button", { name: /Why isn't [A-H] right\?/i })[0]!;
    fireEvent.click(whyWrongChip);

    await waitFor(() => {
      expect(screen.getByText("Key takeaway")).toBeTruthy();
    });
    expect(screen.getByText("Your pick")).toBeTruthy();
    expect(screen.getByText("Exam trap")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Give me a memory hook" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy response" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Regenerate response" })).toBeTruthy();
  });

  it("surfaces in-panel miss actions when an item transitions from spoiler-safe to missed", async () => {
    const missGrade = grade(mcq, { choice: wrongChoice.id });
    const aiConfig = { ...DEFAULT_AI_CONFIG };

    const { rerender } = render(
      <TutorProvider aiConfig={aiConfig} examActive={false} onOpenSettings={vi.fn()}>
        <TutorActionBar
          item={mcq}
          aiConfig={aiConfig}
          lastGrade={null}
          lastResponse={null}
          surfaceLabel="Practice"
        />
        <TutorPanel />
      </TutorProvider>,
    );

    // Launch spoiler-safe chat from the 3-column card tile.
    fireEvent.click(screen.getByRole("button", { name: /Ask tutor/i }));
    fireEvent.click(screen.getByRole("button", { name: /Try interactive preview/i }));
    fireEvent.click(screen.getByRole("button", { name: /Clarify question/i }));

    await waitFor(() => {
      expect(screen.getByText("Key takeaway")).toBeTruthy();
    });

    // Now the learner submits a wrong answer while the docked panel stays open.
    rerender(
      <TutorProvider aiConfig={aiConfig} examActive={false} onOpenSettings={vi.fn()}>
        <TutorActionBar
          item={mcq}
          aiConfig={aiConfig}
          lastGrade={missGrade}
          lastResponse={{ choice: wrongChoice.id }}
          surfaceLabel="Practice"
        />
        <TutorPanel />
      </TutorProvider>,
    );

    expect(screen.getByText("Answer checked · Unpack this miss")).toBeTruthy();
    const transitionBtn = screen.getByRole("button", { name: /Why isn't [A-H] right\?/i });
    fireEvent.click(transitionBtn);

    await waitFor(() => {
      expect(screen.getByText("Your pick")).toBeTruthy();
    });

    // Verify slash quick-ask popover and @ mention popover open cleanly from composer tools.
    fireEvent.click(screen.getByRole("button", { name: "Quick ask commands" }));
    expect(screen.getByRole("listbox", { name: "Quick ask commands" })).toBeTruthy();
    expect(screen.getByText("/trap")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Mention context" }));
    expect(screen.getByRole("listbox", { name: "Mention question context" })).toBeTruthy();
    expect(screen.getByText("@Choice A")).toBeTruthy();
  });

  it("supports Exam Report debrief and switching between Whole exam and reviewed Q#", async () => {
    const examCode = pack.exams[0]!.code;
    const session = buildExamSimulation(pack, examCode, { maxQuestions: 6, seed: 3 });
    for (const id of session.itemIds) {
      const it = pack.items.find((x) => x.id === id)!;
      if (it.type === "mcq.single") {
        const bad = it.choices.find((c) => c.id !== it.answer)!;
        session.answers[id] = { choice: bad.id };
      }
    }
    session.status = "completed";
    session.report = scoreExamSession(pack, session);
    const firstResult = session.report.items[0]!;
    const firstItem = pack.items.find((x) => x.id === firstResult.itemId)!;

    render(
      <TutorProvider aiConfig={DEFAULT_AI_CONFIG} examActive={false} onOpenSettings={vi.fn()}>
        <TutorExamBar pack={pack} session={session} report={session.report} aiConfig={DEFAULT_AI_CONFIG} />
        <TutorActionBar
          item={firstItem}
          aiConfig={DEFAULT_AI_CONFIG}
          lastGrade={firstResult.grade}
          lastResponse={session.answers[firstItem.id] ?? null}
          surfaceLabel="Exam Report · Q1"
          contextKey={`exam:${session.id}:item:${firstItem.id}`}
        />
        <TutorPanel />
      </TutorProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /Open debrief/i }));
    expect(screen.getByRole("tab", { name: "Whole exam" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "Q1" })).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "Q1" }));
    expect(screen.getByRole("tab", { name: "Q1" }).getAttribute("aria-selected")).toBe("true");
  });

  it("hides triggers and stays closed in No-AI mode or during active timed exam", () => {
    const noAiConfig = { ...DEFAULT_AI_CONFIG, noAiMode: true };
    const { rerender } = render(
      <TutorProvider aiConfig={noAiConfig} examActive={false} onOpenSettings={vi.fn()}>
        <ToolbarTutorToggle modGlyph="⌘" />
        <TutorActionBar item={mcq} aiConfig={noAiConfig} />
        <TutorPanel />
      </TutorProvider>,
    );

    expect(screen.queryByRole("button", { name: /Tutor/i })).toBeNull();
    expect(screen.queryByLabelText("AI Tutor quick actions")).toBeNull();

    rerender(
      <TutorProvider aiConfig={DEFAULT_AI_CONFIG} examActive={true} onOpenSettings={vi.fn()}>
        <ToolbarTutorToggle modGlyph="⌘" hidden={true} />
        <TutorPanel />
      </TutorProvider>,
    );
    expect(screen.queryByRole("complementary", { name: "AI Study Tutor" })).toBeNull();
  });

  it("highlights the matching study card choice when hovering Pick-vs-Key rows or @Choice mentions", async () => {
    const missGrade = grade(mcq, { choice: wrongChoice.id });
    const wrongIdx = mcq.choices.findIndex((c) => c.id === wrongChoice.id);
    const aiConfig = { ...DEFAULT_AI_CONFIG };

    const { container } = render(
      <TutorProvider aiConfig={aiConfig} examActive={false} onOpenSettings={vi.fn()}>
        <div id="main">
          <div className="k-choice-list">
            {mcq.choices.map((c) => (
              <div key={c.id} className="k-choice">
                {c.text}
              </div>
            ))}
          </div>
        </div>
        <TutorActionBar
          item={mcq}
          aiConfig={aiConfig}
          lastGrade={missGrade}
          lastResponse={{ choice: wrongChoice.id }}
          surfaceLabel="Practice"
        />
        <TutorPanel />
      </TutorProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /Ask tutor/i }));
    fireEvent.click(screen.getByRole("button", { name: /Try interactive preview/i }));
    fireEvent.click(screen.getAllByRole("button", { name: /Why isn't [A-H] right\?/i })[0]!);

    await waitFor(() => {
      expect(screen.getByText("Your pick")).toBeTruthy();
    });

    const choiceEls = container.querySelectorAll(".k-choice-list > .k-choice");
    const yourPickRow = screen.getByText("Your pick").closest(".tp-compare-row")!;
    fireEvent.mouseEnter(yourPickRow);
    expect(choiceEls[wrongIdx]?.classList.contains("tutor-choice-highlight")).toBe(true);

    fireEvent.mouseLeave(yourPickRow);
    expect(choiceEls[wrongIdx]?.classList.contains("tutor-choice-highlight")).toBe(false);

    // Opening @ mention popover highlights Choice A (first entry) on the study card.
    fireEvent.click(screen.getByRole("button", { name: "Mention context" }));
    expect(choiceEls[0]?.classList.contains("tutor-choice-highlight")).toBe(true);

    // Closing popover clears the highlight.
    fireEvent.click(screen.getByRole("button", { name: "Mention context" }));
    expect(choiceEls[0]?.classList.contains("tutor-choice-highlight")).toBe(false);
  });

  it("renders clickable Q# jump chips in Exam debrief that jump left pane and switch scope", async () => {
    const examCode = pack.exams[0]!.code;
    const session = buildExamSimulation(pack, examCode, { maxQuestions: 6, seed: 3 });
    for (const id of session.itemIds) {
      const it = pack.items.find((x) => x.id === id)!;
      if (it.type === "mcq.single") {
        const bad = it.choices.find((c) => c.id !== it.answer)!;
        session.answers[id] = { choice: bad.id };
      }
    }
    session.status = "completed";
    session.report = scoreExamSession(pack, session);
    const firstResult = session.report.items[0]!;
    const firstItem = pack.items.find((x) => x.id === firstResult.itemId)!;
    const onJumpToItem = vi.fn();

    render(
      <TutorProvider aiConfig={DEFAULT_AI_CONFIG} examActive={false} onOpenSettings={vi.fn()}>
        <TutorExamBar
          pack={pack}
          session={session}
          report={session.report}
          aiConfig={DEFAULT_AI_CONFIG}
          onJumpToItem={onJumpToItem}
        />
        <TutorActionBar
          item={firstItem}
          aiConfig={DEFAULT_AI_CONFIG}
          lastGrade={firstResult.grade}
          lastResponse={session.answers[firstItem.id] ?? null}
          surfaceLabel="Exam Report · Q1"
          contextKey={`exam:${session.id}:item:${firstItem.id}`}
        />
        <TutorPanel />
      </TutorProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /Open debrief/i }));
    fireEvent.click(screen.getByRole("button", { name: /Try interactive preview/i }));
    fireEvent.click(screen.getByRole("button", { name: /Diagnose .* misses/i }));

    await waitFor(() => {
      expect(screen.getByRole("group", { name: "Jump to missed exam questions" })).toBeTruthy();
    });

    const jumpGroup = screen.getByRole("group", { name: "Jump to missed exam questions" });
    const firstJumpBtn = jumpGroup.querySelector("button")!;
    fireEvent.click(firstJumpBtn);

    expect(onJumpToItem).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("tab", { name: "Q1" }).getAttribute("aria-selected")).toBe("true");
  });

  it("switches models inline from the composer popover (preview + live) and opens Settings", async () => {
    const onOpenSettings = vi.fn();
    const onUpdateAiConfig = vi.fn();
    const aiConfig = { ...DEFAULT_AI_CONFIG };

    const { rerender } = render(
      <TutorProvider
        aiConfig={aiConfig}
        examActive={false}
        onOpenSettings={onOpenSettings}
        onUpdateAiConfig={onUpdateAiConfig}
      >
        <TutorActionBar item={mcq} aiConfig={aiConfig} surfaceLabel="Practice" />
        <TutorPanel />
      </TutorProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /Ask tutor/i }));
    fireEvent.click(screen.getByRole("button", { name: /Try interactive preview/i }));

    const modelBtn = screen.getByRole("button", { name: /Switch AI model \(Claude Sonnet 4\.5\)/i });
    fireEvent.click(modelBtn);

    const modelListbox = screen.getByRole("listbox", { name: "Switch AI model" });
    expect(modelListbox).toBeTruthy();

    fireEvent.click(screen.getByRole("option", { name: /GPT-4\.1/i }));
    expect(screen.getByRole("button", { name: /Switch AI model \(GPT-4\.1\)/i })).toBeTruthy();

    // Send a prompt and confirm the new assistant turn carries the switched model label.
    fireEvent.click(screen.getByRole("button", { name: /Clarify question/i }));
    await waitFor(() => {
      expect(screen.getByText("Key takeaway")).toBeTruthy();
    });
    expect(screen.getAllByText("GPT-4.1").length).toBeGreaterThanOrEqual(2);

    // Open switcher again and verify Settings link works.
    fireEvent.click(screen.getByRole("button", { name: /Switch AI model \(GPT-4\.1\)/i }));
    fireEvent.click(screen.getByRole("button", { name: /Connect live AI in Settings/i }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);

    // Live provider mode: selecting another configured model updates AIConfig directly.
    const liveConfig = {
      ...DEFAULT_AI_CONFIG,
      activeProviderId: "anthropic-api" as const,
      configuredProviders: { "anthropic-api": true, "openai-api": true },
      models: { "anthropic-api": "claude-sonnet-4-5", "openai-api": "gpt-4.1" },
    };
    rerender(
      <TutorProvider
        aiConfig={liveConfig}
        examActive={false}
        onOpenSettings={onOpenSettings}
        onUpdateAiConfig={onUpdateAiConfig}
      >
        <TutorActionBar item={mcq} aiConfig={liveConfig} surfaceLabel="Practice" />
        <TutorPanel />
      </TutorProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /Switch AI model \(Claude Sonnet 4\.5\)/i }));
    fireEvent.click(screen.getByRole("option", { name: /GPT-4\.1 OpenAI, Balanced/i }));
    expect(onUpdateAiConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        activeProviderId: "openai-api",
        models: expect.objectContaining({ "openai-api": "gpt-4.1" }),
      }),
    );
  });

  it("renders GFM Markdown tables and chat line breaks through TutorMessageBody", () => {
    const reply = [
      "Rule summary:",
      "Line 1\nLine 2",
      "",
      "| # | Action | Port |",
      "|---:|:---:|---:|",
      "| 1 | **DENY** | `22` |",
    ].join("\n");

    const { container } = render(<TutorMessageBody content={reply} />);
    const table = container.querySelector(".k-md-table-wrap > table.k-md-table");
    expect(table).toBeTruthy();
    expect(table?.querySelectorAll("thead th")).toHaveLength(3);
    expect(table?.querySelector("tbody td strong")?.textContent).toBe("DENY");
    expect(table?.querySelector("tbody td code.k-code")?.textContent).toBe("22");
    expect(container.querySelectorAll("p br").length).toBeGreaterThanOrEqual(1);
  });

  it("uses theme-aware data-brand attributes on Tutor brand tiles instead of hardcoded light inline styles", () => {
    const liveConfig = {
      ...DEFAULT_AI_CONFIG,
      activeProviderId: "openai-api" as const,
      configuredProviders: { "openai-api": true },
      models: { "openai-api": "gpt-4.1" },
    };

    const { container } = render(
      <TutorProvider aiConfig={liveConfig} examActive={false} onOpenSettings={vi.fn()}>
        <TutorActionBar item={mcq} aiConfig={liveConfig} surfaceLabel="Practice" />
        <TutorPanel />
      </TutorProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /Ask tutor/i }));
    const brandTile = container.querySelector(".tp-brand-tile") as HTMLElement | null;
    expect(brandTile).toBeTruthy();
    expect(brandTile?.getAttribute("data-brand")).toBe("openai");
    expect(brandTile?.style.background).toBe("");
  });

  it("treats a kill-switched active provider as inactive in TutorProvider", () => {
    const killedConfig = {
      ...DEFAULT_AI_CONFIG,
      activeProviderId: "openai-api" as const,
      configuredProviders: { "openai-api": true },
      killSwitches: { "openai-api": "Paused by operator" },
    };

    render(
      <TutorProvider aiConfig={killedConfig} examActive={false} onOpenSettings={vi.fn()}>
        <TutorActionBar item={mcq} aiConfig={killedConfig} surfaceLabel="Practice" />
        <TutorPanel />
      </TutorProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /Ask tutor/i }));
    expect(screen.getByRole("heading", { name: "Connect an AI provider" })).toBeTruthy();
  });

  it("does not steal focus away from the study card when switching items while TutorPanel is already open", async () => {
    const otherItem = pack.items.find((i) => i.id !== mcq.id)!;
    const liveConfig = {
      ...DEFAULT_AI_CONFIG,
      activeProviderId: "anthropic-api" as const,
      configuredProviders: { "anthropic-api": true },
      models: { "anthropic-api": "claude-sonnet-4-5" },
    };

    const { rerender } = render(
      <TutorProvider aiConfig={liveConfig} examActive={false} onOpenSettings={vi.fn()}>
        <button type="button" data-testid="study-card-control">
          Next question
        </button>
        <TutorActionBar item={mcq} aiConfig={liveConfig} surfaceLabel="Practice" />
        <TutorPanel />
      </TutorProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /Ask tutor/i }));
    const composer = screen.getByLabelText("Ask AI Tutor");
    await waitFor(() => {
      expect(document.activeElement).toBe(composer);
    });

    const studyBtn = screen.getByTestId("study-card-control");
    studyBtn.focus();
    expect(document.activeElement).toBe(studyBtn);

    rerender(
      <TutorProvider aiConfig={liveConfig} examActive={false} onOpenSettings={vi.fn()}>
        <button type="button" data-testid="study-card-control">
          Next question
        </button>
        <TutorActionBar item={otherItem} aiConfig={liveConfig} surfaceLabel="Practice" />
        <TutorPanel />
      </TutorProvider>,
    );

    await new Promise((r) => setTimeout(r, 30));
    expect(document.activeElement).toBe(studyBtn);
  });

  it("builds mode- and intent-aware thinking plans with grounding context chips", () => {
    const prePlan = buildThinkingPlan(
      "pre_answer",
      {
        kind: "item",
        contextKey: `item:${mcq.id}`,
        surfaceLabel: "Practice",
        item: mcq,
        lastGrade: null,
        lastResponse: null,
      },
      "Give me a Socratic hint without spoiling it",
    );
    expect(prePlan.stages.map((s) => s.verb)).toEqual([
      "Reading",
      "Filtering",
      "Reasoning",
      "Drafting",
      "Polishing",
    ]);
    expect(prePlan.stages[2]?.label).toContain("Socratic");
    expect(prePlan.contextChips.some((c) => c.label === "Spoiler-safe" && c.tone === "spoiler")).toBe(true);

    const correctGrade = grade(mcq, { choice: mcq.answer });
    const postCorrectPlan = buildThinkingPlan(
      "post_correct",
      {
        kind: "item",
        contextKey: `item:${mcq.id}`,
        surfaceLabel: "Review",
        item: mcq,
        lastGrade: correctGrade,
        lastResponse: { choice: mcq.answer },
      },
      "What are the most common mistakes learners make on this question?",
    );
    expect(postCorrectPlan.stages[1]?.label).toContain("common learner mistakes");
    expect(postCorrectPlan.contextChips.some((c) => c.label === "Correct" && c.tone === "correct")).toBe(true);
  });

  it("advances TutorThinkingStatus through stages, completed rail, elapsed timer, and deep-reasoning cycle", () => {
    vi.useFakeTimers();
    try {
      const correctGrade = grade(mcq, { choice: mcq.answer });
      const onHeightChange = vi.fn();
      const { container } = render(
        <TutorThinkingStatus
          brand="claude"
          modelLabel="Claude Opus 5.5 (Medium)"
          mode="post_correct"
          context={{
            kind: "item",
            contextKey: `item:${mcq.id}`,
            surfaceLabel: "Review",
            item: mcq,
            lastGrade: correctGrade,
            lastResponse: { choice: mcq.answer },
          }}
          latestQuestion="What are the most common mistakes learners make?"
          onHeightChange={onHeightChange}
        />,
      );

      const status = screen.getByRole("status");
      expect(status.getAttribute("data-brand")).toBe("claude");
      expect(status.getAttribute("data-stage")).toBe("read");
      expect(status.classList.contains("is-tone-emerald")).toBe(true);
      expect(screen.getByText("Claude Opus 5.5 (Medium)")).toBeTruthy();
      expect(screen.getByText("Reading")).toBeTruthy();
      expect(container.querySelectorAll(".tp-think-step.is-done")).toHaveLength(0);

      // Advance past stage 2 (1100ms) -> Reading completes on the rail, Analyzing becomes active
      act(() => {
        vi.advanceTimersByTime(1300);
      });
      expect(status.getAttribute("data-stage")).toBe("analyze");
      expect(status.classList.contains("is-tone-amber")).toBe(true);
      expect(screen.getByText("Analyzing")).toBeTruthy();
      expect(screen.getByText("Reviewing common learner mistakes")).toBeTruthy();
      expect(container.querySelectorAll(".tp-think-step.is-done")).toHaveLength(1);
      expect(screen.getByText("1.3s")).toBeTruthy();

      // Advance past stage 3 (2600ms) -> Brand tone activates
      act(() => {
        vi.advanceTimersByTime(1600);
      });
      expect(status.getAttribute("data-stage")).toBe("reason");
      expect(status.classList.contains("is-tone-brand")).toBe(true);
      expect(container.querySelectorAll(".tp-think-step.is-done")).toHaveLength(2);

      // Advance past deep-reasoning threshold (10.5s) -> cycles deep-reasoning headline
      act(() => {
        vi.advanceTimersByTime(8000);
      });
      expect(status.getAttribute("data-stage")).toBe("polish");
      expect(screen.getByText("Synthesizing a clear, grounded answer")).toBeTruthy();
      expect(onHeightChange).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("hides prior post-answer tutor messages when an item returns to an unanswered state and excludes un-opted-in bridges", async () => {
    const missGrade = grade(mcq, { choice: wrongChoice.id });
    const liveConfig = {
      ...DEFAULT_AI_CONFIG,
      activeProviderId: "anthropic-api" as const,
      configuredProviders: { "anthropic-api": true },
      models: { "anthropic-api": "claude-sonnet-4-5" },
    };

    const { rerender } = render(
      <TutorProvider
        aiConfig={DEFAULT_AI_CONFIG}
        examActive={false}
        onOpenSettings={vi.fn()}
      >
        <TutorActionBar
          item={mcq}
          aiConfig={DEFAULT_AI_CONFIG}
          lastGrade={missGrade}
          lastResponse={{ choice: wrongChoice.id }}
          surfaceLabel="Practice"
        />
        <TutorPanel />
      </TutorProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /Ask tutor/i }));
    fireEvent.click(screen.getByRole("button", { name: /Try interactive preview/i }));
    fireEvent.click(screen.getAllByRole("button", { name: /Why isn't [A-H] right\?/i })[0]!);
    await waitFor(() => {
      expect(screen.getByText("Your pick")).toBeTruthy();
    });

    // Return the same item to an unanswered state (e.g. Retry shuffled or Review): prior answer-leaking messages stay hidden.
    rerender(
      <TutorProvider
        aiConfig={DEFAULT_AI_CONFIG}
        examActive={false}
        onOpenSettings={vi.fn()}
      >
        <TutorActionBar
          item={mcq}
          aiConfig={DEFAULT_AI_CONFIG}
          lastGrade={null}
          lastResponse={null}
          surfaceLabel="Review"
        />
        <TutorPanel />
      </TutorProvider>,
    );

    expect(screen.queryByText("Your pick")).toBeNull();
    expect(screen.getByText(/Spoiler-safe · Unanswered/i)).toBeTruthy();

    // Un-opted-in CLI bridges with detected models must not appear in the Tutor model switcher.
    rerender(
      <TutorProvider
        aiConfig={liveConfig}
        detectedModelsByProvider={{
          "claude-cli": [{ id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" }],
        }}
        examActive={false}
        onOpenSettings={vi.fn()}
      >
        <TutorActionBar item={mcq} aiConfig={liveConfig} surfaceLabel="Practice" />
        <TutorPanel />
      </TutorProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /Switch AI model/i }));
    expect(screen.queryByRole("option", { name: /Claude Sonnet 4\.6/i })).toBeNull();
  });
});
