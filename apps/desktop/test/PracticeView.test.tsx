import React from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AIConfig } from "@kenning/ai";
import { Pack, type Grade, type ObjectiveMastery } from "@kenning/core";
import { MemoryRepository } from "@kenning/storage";
import { PracticeView, type PracticeActiveSession } from "../src/PracticeView.tsx";
import { TEST_AI_CONFIG } from "./fixtures.ts";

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

function createPracticePack(): Pack {
  return Pack.parse({
    id: "practice-test-pack",
    version: "1.0.0",
    title: "Practice Test Pack",
    license: "CC-BY-SA-4.0",
    certification: { name: "Test Cert", vendor: "Independent" },
    exams: [
      {
        code: "PRC-101",
        title: "Test Exam PRC-101",
        blueprint: {
          maxQuestions: 10,
          minutes: 30,
          scale: { min: 100, max: 900 },
          passingScore: 700,
          pbqFirst: false,
          domains: [
            { id: "1", title: "Networking Fundamentals", weight: 0.6 },
            { id: "2", title: "Security Operations", weight: 0.4 },
          ],
        },
        objectives: [
          { id: "1.1", domainId: "1", title: "IP Addressing", summary: "IPv4 and subnetting." },
          { id: "1.2", domainId: "1", title: "Routing Basics", summary: "Static and dynamic routing." },
          { id: "2.1", domainId: "2", title: "Incident Response", summary: "Contain and recover." },
        ],
      },
    ],
    items: [
      {
        id: "n-1",
        type: "mcq.single",
        objectives: ["1.1"],
        concepts: ["dhcp"],
        difficulty: 0.2,
        provenance: { origin: "kenning_curated", method: "human" },
        stem: "Q1.1a: Which protocol assigns IPv4 addresses dynamically?",
        choices: [
          { id: "a", text: "DHCP", why: "DHCP leases IPv4 addresses." },
          { id: "b", text: "DNS", why: "DNS resolves hostnames." },
        ],
        answer: "a",
        explanation: "DHCP assigns IP configuration dynamically.",
      },
      {
        id: "n-2",
        type: "mcq.single",
        objectives: ["1.1"],
        concepts: ["arp"],
        difficulty: 0.5,
        provenance: { origin: "kenning_curated", method: "human" },
        stem: "Q1.1b: Which protocol resolves IPv4 to MAC addresses?",
        choices: [
          { id: "a", text: "ARP", why: "ARP maps IPv4 to Layer 2 MAC." },
          { id: "b", text: "NTP", why: "NTP synchronizes time." },
        ],
        answer: "a",
        explanation: "ARP resolves IPv4 addresses to MAC addresses.",
      },
      {
        id: "n-3",
        type: "mcq.single",
        objectives: ["1.2"],
        concepts: ["ospf"],
        difficulty: 0.4,
        provenance: { origin: "kenning_curated", method: "human" },
        stem: "Q1.2a: Which protocol is a link-state interior routing protocol?",
        choices: [
          { id: "a", text: "OSPF", why: "OSPF is a link-state IGP." },
          { id: "b", text: "RIP", why: "RIP is distance-vector." },
        ],
        answer: "a",
        explanation: "OSPF uses Dijkstra SPF on link-state advertisements.",
      },
      {
        id: "n-4",
        type: "mcq.single",
        objectives: ["1.2"],
        concepts: ["bgp"],
        difficulty: 0.7,
        provenance: { origin: "kenning_curated", method: "human" },
        stem: "Q1.2b: Which protocol routes between autonomous systems?",
        choices: [
          { id: "a", text: "BGP", why: "BGP is the exterior gateway protocol of the Internet." },
          { id: "b", text: "STP", why: "STP prevents Layer 2 switching loops." },
        ],
        answer: "a",
        explanation: "BGP exchanges reachability between autonomous systems.",
      },
      {
        id: "s-1",
        type: "mcq.single",
        objectives: ["2.1"],
        concepts: ["containment"],
        difficulty: 0.3,
        provenance: { origin: "kenning_curated", method: "human" },
        stem: "Q2.1a: What stops lateral movement from an infected host first?",
        choices: [
          { id: "a", text: "Isolate the host from the network", why: "Network isolation halts spread." },
          { id: "b", text: "Format the disk immediately", why: "Formatting destroys forensic evidence." },
        ],
        answer: "a",
        explanation: "Isolate the endpoint while preserving volatile evidence.",
      },
      {
        id: "s-2",
        type: "mcq.single",
        objectives: ["2.1"],
        concepts: ["evidence"],
        difficulty: 0.6,
        provenance: { origin: "kenning_curated", method: "human" },
        stem: "Q2.1b: Which evidence is most volatile during triage?",
        choices: [
          { id: "a", text: "RAM contents", why: "Memory disappears on power loss." },
          { id: "b", text: "Archived backup tapes", why: "Offline tapes are non-volatile." },
        ],
        answer: "a",
        explanation: "Collect CPU cache and RAM before disk images.",
      },
    ],
  });
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("PracticeView", () => {
  it("opens on the Setup screen with topics, expandable subtopics, presets, and memory boosters", async () => {
    const user = userEvent.setup();
    const pack = createPracticePack();
    const repo = new MemoryRepository();
    await repo.upsertPack(pack);

    render(
      <PracticeView
        pack={pack}
        examCode="PRC-101"
        masteries={[]}
        latestGrades={{}}
        reviewSchedule={[]}
        aiConfig={TEST_AI_CONFIG}
        repo={repo}
        onGraded={vi.fn(async () => {})}
        onOpenSettings={vi.fn()}
      />,
    );

    expect(screen.getByText("Topics & subtopics")).toBeTruthy();
    expect(screen.getByText("3 of 3 subtopics selected across 2 topics")).toBeTruthy();
    expect(screen.getByText("Networking Fundamentals")).toBeTruthy();
    expect(screen.getByText("Security Operations")).toBeTruthy();
    expect(screen.getByText("IP Addressing")).toBeTruthy();
    expect(screen.getByText("Incident Response")).toBeTruthy();

    // All three memory boosters start ON by default.
    expect(screen.getByRole("switch", { name: /Memory curveballs/i }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("switch", { name: /Auto-retest misses/i }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("switch", { name: /Shuffle choices & variants/i }).getAttribute("aria-checked")).toBe("true");

    // Clear disables Start practice, All re-enables it.
    await user.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.getByText("Select at least one topic or subtopic to start.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Start practice" }) as HTMLButtonElement).disabled).toBe(true);

    await user.click(screen.getByRole("button", { name: "All" }));
    expect((screen.getByRole("button", { name: "Start practice" }) as HTMLButtonElement).disabled).toBe(false);

    // Search filters visible topics/subtopics and Clear filter restores all.
    const filterInput = screen.getByLabelText("Filter topics or subtopics");
    await user.type(filterInput, "Routing");
    expect(screen.getByText("Routing Basics")).toBeTruthy();
    expect(screen.queryByText("Incident Response")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Clear filter" }));
    expect(screen.getByText("Incident Response")).toBeTruthy();
  });

  it("filters started session to selected subtopics and respects In order sequencing", async () => {
    const user = userEvent.setup();
    const pack = createPracticePack();
    const repo = new MemoryRepository();
    await repo.upsertPack(pack);

    const { container } = render(
      <PracticeView
        pack={pack}
        examCode="PRC-101"
        masteries={[]}
        latestGrades={{}}
        reviewSchedule={[]}
        aiConfig={TEST_AI_CONFIG}
        repo={repo}
        onGraded={vi.fn(async () => {})}
        onOpenSettings={vi.fn()}
      />,
    );

    // Uncheck domain 2 (Security Operations) and uncheck subtopic 1.2 (Routing Basics), leaving only 1.1.
    await user.click(screen.getByLabelText(/Select all subtopics in 2\.0 Security Operations/i));
    await user.click(screen.getByLabelText(/1\.2\s*Routing Basics/i));

    expect(screen.getByText("1 of 3 subtopics selected across 1 topic")).toBeTruthy();

    // Choose In order and turn off variant shuffling so stems and sequence are exact.
    await user.click(screen.getByRole("radio", { name: "In order" }));
    await user.click(screen.getByRole("switch", { name: /Shuffle choices & variants/i }));
    await user.click(screen.getByRole("button", { name: "Start practice" }));

    // Queue should contain only the 2 questions from objective 1.1 in ascending difficulty order.
    const queue = screen.getByRole("complementary", { name: "Session queue" });
    const rows = within(queue).getAllByRole("button", { name: /Q1\.1/i });
    expect(rows).toHaveLength(2);
    expect(within(queue).queryByText(/Q1\.2|Q2\.1/)).toBeNull();
    expect(container.querySelector(".k-stem")?.textContent).toContain("Q1.1a:");
    expect(within(queue).getByText("In order")).toBeTruthy();
  });

  it("weaves a Memory curveball from prior missed history outside the chosen focus", async () => {
    const user = userEvent.setup();
    const pack = createPracticePack();
    const repo = new MemoryRepository();
    await repo.upsertPack(pack);

    const latestGrades: Record<string, Grade> = {
      "s-1": { type: "mcq.single", correct: false, score: 0 },
    };

    render(
      <PracticeView
        pack={pack}
        examCode="PRC-101"
        masteries={[]}
        latestGrades={latestGrades}
        reviewSchedule={[]}
        aiConfig={TEST_AI_CONFIG}
        repo={repo}
        onGraded={vi.fn(async () => {})}
        onOpenSettings={vi.fn()}
      />,
    );

    // Focus exclusively on domain 1 (4 items); s-1 from domain 2 was missed earlier and should enter as a curveball.
    await user.click(screen.getByLabelText(/Select all subtopics in 2\.0 Security Operations/i));
    expect(screen.getByText(/~1 curveball/i)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Start practice" }));

    const queue = screen.getByRole("complementary", { name: "Session queue" });
    const curveballTag = within(queue).getByText("Curveball");
    expect(curveballTag).toBeTruthy();

    // Clicking the curveball row in the queue displays the Memory curveball badge.
    await user.click(curveballTag.closest("button")!);
    expect(screen.getByText("Memory curveball")).toBeTruthy();
  });

  it("auto-queues missed questions for a shuffled re-test and supports Setup/Resume + Session complete", async () => {
    const user = userEvent.setup();
    const pack = createPracticePack();
    const repo = new MemoryRepository();
    await repo.upsertPack(pack);
    const onGraded = vi.fn(async () => {});

    render(
      <PracticeView
        pack={pack}
        examCode="PRC-101"
        masteries={[]}
        latestGrades={{}}
        reviewSchedule={[]}
        aiConfig={TEST_AI_CONFIG}
        repo={repo}
        onGraded={onGraded}
        onOpenSettings={vi.fn()}
      />,
    );

    // Focus only on objective 1.1 (2 items), In order, no variant shuffle, Auto-retest ON.
    await user.click(screen.getByLabelText(/Select all subtopics in 2\.0 Security Operations/i));
    await user.click(screen.getByLabelText(/1\.2\s*Routing Basics/i));
    await user.click(screen.getByRole("radio", { name: "In order" }));
    await user.click(screen.getByRole("switch", { name: /Shuffle choices & variants/i }));
    await user.click(screen.getByRole("button", { name: "Start practice" }));

    // Answer Q1.1a incorrectly (DNS instead of DHCP).
    await user.click(screen.getByRole("radio", { name: /DNS/i }));
    await user.click(screen.getByRole("button", { name: /Check/i }));

    expect(onGraded).toHaveBeenCalledTimes(1);
    // Auto-retest misses queued 1 item.
    expect(screen.getByText("1 queued")).toBeTruthy();

    // Return to Setup mid-session and resume — lands directly on the next unanswered question (Q1.1b).
    await user.click(screen.getByRole("button", { name: "Setup" }));
    const resumeBtn = screen.getByRole("button", { name: /Resume session \(1\/2\)/i });
    expect(resumeBtn).toBeTruthy();
    await user.click(resumeBtn);

    // Answer Q1.1b correctly (ARP).
    await user.click(screen.getByRole("radio", { name: /ARP/i }));
    await user.click(screen.getByRole("button", { name: /Check/i }));

    // Next advances into the queued shuffled re-test of Q1.1a.
    await user.click(screen.getByRole("button", { name: /Next question/i }));
    expect(screen.getByText("Re-test, shuffled")).toBeTruthy();

    // Answer the re-test correctly (DHCP).
    await user.click(screen.getByRole("radio", { name: /DHCP/i }));
    await user.click(screen.getByRole("button", { name: /Check/i }));

    // The retry is acknowledged without rewriting the first-attempt score.
    expect(screen.queryByText("1 queued")).toBeNull();
    expect(screen.getByText("Correct on retry")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /See recap/i }));
    expect(screen.getByText("1 of 2")).toBeTruthy();
    expect(screen.getByText("50%")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Practice 1 miss" }));
    expect(screen.getByText("Re-test, shuffled")).toBeTruthy();
    expect(screen.getByRole("radio", { name: /DHCP/i })).toBeTruthy();
  });

  it("shows the Session complete summary card after answering all questions cleanly", async () => {
    const user = userEvent.setup();
    const pack = createPracticePack();
    const repo = new MemoryRepository();
    await repo.upsertPack(pack);

    render(
      <PracticeView
        pack={pack}
        examCode="PRC-101"
        masteries={[]}
        latestGrades={{}}
        reviewSchedule={[]}
        aiConfig={TEST_AI_CONFIG}
        repo={repo}
        onGraded={vi.fn(async () => {})}
        onOpenSettings={vi.fn()}
      />,
    );

    // Pick only 2.1 (2 items), In order, no variant shuffle.
    await user.click(screen.getByLabelText(/Select all subtopics in 1\.0 Networking Fundamentals/i));
    await user.click(screen.getByRole("radio", { name: "In order" }));
    await user.click(screen.getByRole("switch", { name: /Shuffle choices & variants/i }));
    await user.click(screen.getByRole("button", { name: "Start practice" }));

    // Answer both correctly.
    await user.click(screen.getByRole("radio", { name: /Isolate the host from the network/i }));
    await user.click(screen.getByRole("button", { name: /Check/i }));
    await user.click(screen.getByRole("button", { name: /Next question/i }));

    await user.click(screen.getByRole("radio", { name: /RAM contents/i }));
    await user.click(screen.getByRole("button", { name: /Check/i }));

    await user.click(screen.getByRole("button", { name: /See recap/i }));
    expect(screen.getByText("Session recap")).toBeTruthy();
    expect(screen.getByText("2 of 2")).toBeTruthy();
    expect(screen.getByText("100%")).toBeTruthy();
    expect(screen.getByRole("button", { name: "New shuffled round" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Change topics" })).toBeTruthy();
  });

  it("launches directly into an active session when given an objective launchIntent and Weakest preset targets low-mastery subtopics", async () => {
    const user = userEvent.setup();
    const pack = createPracticePack();
    const repo = new MemoryRepository();
    await repo.upsertPack(pack);
    const onConsume = vi.fn();

    const masteries: ObjectiveMastery[] = [
      {
        packId: pack.id,
        examCode: "PRC-101",
        objectiveId: "1.1",
        score: 0.92,
        attempts: 5,
        correctCount: 5,
        updatedAt: "2026-11-20T00:00:00Z",
      },
      {
        packId: pack.id,
        examCode: "PRC-101",
        objectiveId: "2.1",
        score: 0.35,
        attempts: 4,
        correctCount: 1,
        updatedAt: "2026-11-20T00:00:00Z",
      },
    ];

    render(
      <PracticeView
        pack={pack}
        examCode="PRC-101"
        masteries={masteries}
        latestGrades={{}}
        reviewSchedule={[]}
        aiConfig={TEST_AI_CONFIG}
        repo={repo}
        onGraded={vi.fn(async () => {})}
        onOpenSettings={vi.fn()}
        launchIntent={{ token: 1, kind: "objective", objectiveId: "2.1" }}
        onConsumeLaunchIntent={onConsume}
      />,
    );

    expect(onConsume).toHaveBeenCalledTimes(1);
    const queue = screen.getByRole("complementary", { name: "Session queue" });
    expect(queue.querySelector(".practice-rail-scope")?.textContent).toBe("2.1");

    // Open Setup and click Weakest — should select objective 2.1 (35% mastery).
    await user.click(screen.getByRole("button", { name: "Setup" }));
    await user.click(screen.getByRole("button", { name: "Weakest" }));
    expect(screen.getByText("1 of 3 subtopics selected across 1 topic")).toBeTruthy();
  });

  async function reachAiRetest(generate: (req: { schema: { parse: (v: unknown) => unknown } }) => unknown) {
    const user = userEvent.setup();
    const pack = createPracticePack();
    const repo = new MemoryRepository();
    await repo.upsertPack(pack);
    generateMock.mockReset();
    generateMock.mockImplementation(generate);

    render(
      <PracticeView
        pack={pack}
        examCode="PRC-101"
        masteries={[]}
        latestGrades={{}}
        reviewSchedule={[]}
        aiConfig={{
          ...TEST_AI_CONFIG,
          noAiMode: false,
          activeProviderId: "antigravity-cli",
          models: { ...TEST_AI_CONFIG.models, "antigravity-cli": "gemini-4-neon-high" },
        }}
        detectedModelsByProvider={{
          "antigravity-cli": [{ id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" }],
        }}
        repo={repo}
        onGraded={vi.fn(async () => {})}
        onOpenSettings={vi.fn()}
      />,
    );

    await user.click(screen.getByLabelText(/Select all subtopics in 2\.0 Security Operations/i));
    await user.click(screen.getByLabelText(/1\.2\s*Routing Basics/i));
    await user.click(screen.getByRole("radio", { name: "In order" }));
    await user.click(screen.getByRole("switch", { name: /Shuffle choices & variants/i }));
    await user.click(screen.getByRole("button", { name: "Start practice" }));

    // Miss Q1.1a, answer Q1.1b, then advance into the queued re-test of Q1.1a.
    await user.click(screen.getByRole("radio", { name: /DNS/i }));
    await user.click(screen.getByRole("button", { name: /Check/i }));
    await user.click(screen.getByRole("button", { name: /Next question/i }));
    await user.click(screen.getByRole("radio", { name: /ARP/i }));
    await user.click(screen.getByRole("button", { name: /Check/i }));
    await user.click(screen.getByRole("button", { name: /Next question/i }));
    return user;
  }

  it("shows the RephraseStage while a missed-question re-test is AI-rewritten and falls back to the shuffled variant on cancel", async () => {
    const user = await reachAiRetest(() => new Promise(() => {}));

    // The re-test rewrite uses the shared loading stage, not a separate placeholder, and hides footer actions.
    expect(generateMock).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Re-test, shuffled")).toBeTruthy();
    expect(screen.getByText("Reading the core concept…")).toBeTruthy();
    expect(screen.getByText(/Writing a fresh version of this question with Gemini 4 Neon \(High\)/)).toBeTruthy();
    expect(screen.queryByRole("radio", { name: /DHCP/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /Report an issue with this item/i })).toBeNull();
    expect(document.querySelector("article.k-item")?.getAttribute("aria-busy")).toBe("true");

    // Cancel keeps the shuffled re-test and does not fire another request.
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText("Reading the core concept…")).toBeNull();
    expect(screen.getByRole("radio", { name: /DHCP/i })).toBeTruthy();
    expect(screen.getByText("Re-test, shuffled")).toBeTruthy();
    expect(screen.queryByText("AI Rephrased")).toBeNull();
    expect(screen.getByRole("button", { name: /Report an issue with this item/i })).toBeTruthy();
    expect(generateMock).toHaveBeenCalledTimes(1);
  });

  it("swaps a missed-question re-test for the AI rewrite and relabels the re-test badge", async () => {
    await reachAiRetest(async ({ schema }: { schema: { parse: (v: unknown) => unknown } }) =>
      schema.parse({
        id: "n-1-draft",
        type: "mcq.single",
        objectives: ["1.1"],
        concepts: ["dhcp"],
        difficulty: 0.3,
        provenance: { origin: "kenning_curated", method: "human" },
        stem: "A visiting contractor plugs a laptop into a conference-room jack and it immediately receives a usable address, gateway, and resolver list without any manual setup. Which service supplied that configuration?",
        choices: [
          { id: "a", text: "Hostname lookup service answering name queries", why: "Name lookups do not lease addresses." },
          { id: "b", text: "Automatic address-leasing service on the network", why: "Leases addressing parameters to new clients." },
        ],
        answer: "b",
        explanation: "An address-leasing service hands new clients their IP settings automatically.",
      }),
    );

    expect(await screen.findByText(/visiting contractor plugs a laptop/i)).toBeTruthy();
    expect(screen.getByRole("radio", { name: /Automatic address-leasing service/i })).toBeTruthy();
    expect(screen.queryByText("Reading the core concept…")).toBeNull();
    // No longer a shuffled copy, so the header badge drops "shuffled"; provenance carries the AI label.
    expect(screen.queryByText("Re-test, shuffled")).toBeNull();
    expect(screen.getByText("Re-test")).toBeTruthy();
    expect(screen.getByText("AI Rephrased")).toBeTruthy();
    expect(screen.getAllByText("Re-test of a missed question (AI rewrite)").length).toBeGreaterThan(0);
    expect(screen.queryByText(/shuffled variant/)).toBeNull();
    expect(generateMock).toHaveBeenCalledTimes(1);
  });

  it("shows the animated RephraseStage with the active model title when Rephrase (AI) is clicked and cancels cleanly", async () => {
    const user = userEvent.setup();
    const pack = createPracticePack();
    const repo = new MemoryRepository();
    await repo.upsertPack(pack);

    let resolveRewrite!: (val: unknown) => void;
    generateMock.mockReset();
    generateMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRewrite = resolve;
        }),
    );

    const activeAiConfig: AIConfig = {
      ...TEST_AI_CONFIG,
      noAiMode: false,
      activeProviderId: "antigravity-cli",
      models: { ...TEST_AI_CONFIG.models, "antigravity-cli": "gemini-4-neon-high" },
    };

    render(
      <PracticeView
        pack={pack}
        examCode="PRC-101"
        masteries={[]}
        latestGrades={{}}
        reviewSchedule={[]}
        aiConfig={activeAiConfig}
        detectedModelsByProvider={{
          "antigravity-cli": [{ id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" }],
        }}
        repo={repo}
        onGraded={vi.fn(async () => {})}
        onOpenSettings={vi.fn()}
        launchIntent={{ token: 2, kind: "item", itemId: "s-1" }}
      />,
    );

    // Pick a wrong answer and check to reveal Rephrase (AI).
    await user.click(screen.getByRole("radio", { name: /Format the disk immediately/i }));
    await user.click(screen.getByRole("button", { name: /Check/i }));

    await user.click(screen.getByRole("button", { name: /Rephrase \(AI\)/i }));

    // The question area now displays the cardless fluid stage with live model title,
    // and hides secondary item actions (AI tutor & report issue) underneath.
    expect(screen.getByText("Gemini 4 Neon (High)")).toBeTruthy();
    expect(screen.queryByText("Antigravity CLI")).toBeNull();
    expect(screen.getByText("Reading the core concept…")).toBeTruthy();
    expect(screen.queryByRole("radio", { name: /Format the disk immediately/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /Ask AI tutor about this question/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /Report an issue with this item/i })).toBeNull();

    // Canceling returns to the graded question, restores footer actions, and ignores any late resolution.
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText("Reading the core concept…")).toBeNull();
    expect(screen.getByText("Not quite")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Report an issue with this item/i })).toBeTruthy();
    resolveRewrite({});
  });

  it("replaces both question and answers on AI rephrase completion and labels the item with brand and model/version", async () => {
    const user = userEvent.setup();
    const pack = createPracticePack();
    const repo = new MemoryRepository();
    await repo.upsertPack(pack);

    generateMock.mockReset();
    generateMock.mockImplementation(async ({ schema }: { schema: { parse: (v: unknown) => unknown } }) =>
      schema.parse({
        id: "s-1-draft",
        type: "mcq.single",
        objectives: ["1.1"],
        concepts: ["evidence-preservation"],
        difficulty: 0.4,
        provenance: pack.items[0]!.provenance,
        stem: "An analyst responds to an active intrusion on a finance server and must keep volatile memory intact for court review. Which action preserves evidentiary integrity?",
        choices: [
          {
            id: "a",
            text: "Reimage the boot volume immediately to eradicate malware",
            why: "Destroys volatile and disk-based forensic artifacts.",
          },
          {
            id: "b",
            text: "Capture RAM and disk images while recording custody handoffs",
            why: "Preserves volatile evidence with a verifiable custody log.",
          },
        ],
        answer: "b",
        explanation: "Forensic capture plus custody tracking preserves admissible evidence.",
      }),
    );

    const activeAiConfig: AIConfig = {
      ...TEST_AI_CONFIG,
      noAiMode: false,
      activeProviderId: "antigravity-cli",
      models: { ...TEST_AI_CONFIG.models, "antigravity-cli": "gemini-4-neon-high" },
    };

    render(
      <PracticeView
        pack={pack}
        examCode="PRC-101"
        masteries={[]}
        latestGrades={{}}
        reviewSchedule={[]}
        aiConfig={activeAiConfig}
        detectedModelsByProvider={{
          "antigravity-cli": [{ id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" }],
        }}
        repo={repo}
        onGraded={vi.fn(async () => {})}
        onOpenSettings={vi.fn()}
        launchIntent={{ token: 3, kind: "item", itemId: "s-1" }}
      />,
    );

    // Answer wrong on the original item, then click Rephrase (AI).
    await user.click(screen.getByRole("radio", { name: /Format the disk immediately/i }));
    await user.click(screen.getByRole("button", { name: /Check/i }));
    await user.click(screen.getByRole("button", { name: /Rephrase \(AI\)/i }));

    // New rewritten question & choices replace the original, and the item is ungraded.
    expect(await screen.findByText(/active intrusion on a finance server/i)).toBeTruthy();
    expect(screen.queryByRole("radio", { name: /Format the disk immediately/i })).toBeNull();
    expect(screen.getByRole("radio", { name: /Capture RAM and disk images/i })).toBeTruthy();
    expect(screen.queryByText("Not quite")).toBeNull();

    // Relabeled inside the question card header (no duplicate top-bar pill).
    expect(screen.getAllByText(/AI Rephrased/i)).toHaveLength(1);
    expect(screen.getByText("AI Rephrased")).toBeTruthy();
    expect(screen.getByText("Gemini 4 Neon (High)")).toBeTruthy();
    expect(screen.queryByText(/Google ·/)).toBeNull();
  });

  it("surfaces plain string rejections from Tauri/CLI bridges instead of masking them behind a generic rephrase error", async () => {
    const user = userEvent.setup();
    const pack = createPracticePack();
    const repo = new MemoryRepository();
    await repo.upsertPack(pack);

    generateMock.mockReset();
    generateMock.mockRejectedValueOnce("Codex CLI error: model unavailable");

    const activeAiConfig: AIConfig = {
      ...TEST_AI_CONFIG,
      noAiMode: false,
      activeProviderId: "codex-cli",
      models: { ...TEST_AI_CONFIG.models, "codex-cli": "gpt-6-luna" },
    };

    render(
      <PracticeView
        pack={pack}
        examCode="PRC-101"
        masteries={[]}
        latestGrades={{}}
        reviewSchedule={[]}
        aiConfig={activeAiConfig}
        repo={repo}
        onGraded={vi.fn(async () => {})}
        onOpenSettings={vi.fn()}
        launchIntent={{ token: 4, kind: "item", itemId: "s-1" }}
      />,
    );

    await user.click(screen.getByRole("radio", { name: /Format the disk immediately/i }));
    await user.click(screen.getByRole("button", { name: /Check/i }));
    await user.click(screen.getByRole("button", { name: /Rephrase \(AI\)/i }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Codex CLI error: model unavailable");
  });

  it("forwards hintOpened telemetry to storage and renders a Smart Mix adaptive track badge", async () => {
    const user = userEvent.setup();
    const pack = createPracticePack();
    const repo = new MemoryRepository();
    await repo.upsertPack(pack);

    render(
      <PracticeView
        pack={pack}
        examCode="PRC-101"
        masteries={[]}
        latestGrades={{}}
        reviewSchedule={[]}
        aiConfig={TEST_AI_CONFIG}
        repo={repo}
        onGraded={vi.fn(async () => {})}
        onOpenSettings={vi.fn()}
      />,
    );

    // Default order is Smart mix (interleaved); disable variant shuffle so labels stay predictable.
    await user.click(screen.getByRole("switch", { name: /Shuffle choices & variants/i }));
    await user.click(screen.getByRole("button", { name: "Start practice" }));

    // Smart mix attaches an adaptive track badge (e.g. ZPD focus / Concept focus / Strength boost).
    expect(screen.getAllByText(/ZPD focus|Concept focus|Strength boost|Fluency check/i).length).toBeGreaterThan(0);

    // Open Hint before answering and submit first radio option.
    await user.click(screen.getByRole("button", { name: /^Hint$/i }));
    const radios = screen.getAllByRole("radio");
    await user.click(radios[0]!);
    await user.click(screen.getByRole("button", { name: /Check/i }));

    const stored = await repo.listResponses(pack.id);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.hintUsed).toBe(true);
  });

  it("shows the wheel-spinning pivot banner after 3 consecutive misses and wires walkthrough, explain, and dismiss actions", async () => {
    const user = userEvent.setup();
    const basePack = createPracticePack();
    // Add a 3rd item to objective 1.1 so 3 consecutive misses can occur in Smart Mix.
    const pack = Pack.parse({
      ...basePack,
      items: [
        ...basePack.items,
        {
          id: "n-1c",
          type: "mcq.single",
          objectives: ["1.1"],
          concepts: ["subnet"],
          difficulty: 0.15,
          provenance: { origin: "kenning_curated", method: "human" },
          stem: "Q1.1c: Which address identifies the broadcast of 192.168.1.0/24?",
          choices: [
            { id: "a", text: "192.168.1.255", why: "Highest host address is broadcast." },
            { id: "b", text: "192.168.1.0", why: "Lowest address is network ID." },
          ],
          answer: "a",
          explanation: "192.168.1.255 is the /24 broadcast address.",
        },
      ],
    });
    const repo = new MemoryRepository();
    await repo.upsertPack(pack);
    const onOpenLearnObjective = vi.fn();
    const onOpenExplainObjective = vi.fn();

    render(
      <PracticeView
        pack={pack}
        examCode="PRC-101"
        masteries={[]}
        latestGrades={{}}
        reviewSchedule={[]}
        aiConfig={TEST_AI_CONFIG}
        repo={repo}
        onGraded={vi.fn(async () => {})}
        onOpenSettings={vi.fn()}
        onOpenLearnObjective={onOpenLearnObjective}
        onOpenExplainObjective={onOpenExplainObjective}
      />,
    );

    // Focus exclusively on objective 1.1 (3 items), Smart mix ON, no variant shuffle, Auto-retest OFF.
    await user.click(screen.getByLabelText(/Select all subtopics in 2\.0 Security Operations/i));
    await user.click(screen.getByLabelText(/1\.2\s*Routing Basics/i));
    await user.click(screen.getByRole("switch", { name: /Auto-retest misses/i }));
    await user.click(screen.getByRole("switch", { name: /Shuffle choices & variants/i }));
    await user.click(screen.getByRole("button", { name: "Start practice" }));

    // The status live region must already be mounted (empty) before a pivot banner appears so screen readers announce it.
    const liveRegion = document.querySelector('[role="status"][aria-live="polite"][aria-atomic="true"]');
    expect(liveRegion).toBeTruthy();
    expect(liveRegion?.textContent).toBe("");

    // Miss all 3 items on objective 1.1 (the second radio choice is always the wrong option when unshuffled).
    for (let i = 0; i < 3; i++) {
      const radios = screen.getAllByRole("radio");
      await user.click(radios[1]!);
      await user.click(screen.getByRole("button", { name: /Check/i }));
      if (i < 2) {
        await user.click(screen.getByRole("button", { name: /Next question/i }));
      }
    }

    // Pivot banner should now populate the same live region with 3 misses in a row on 1.1.
    expect(screen.getByText(/Stuck on 1\.1/i)).toBeTruthy();
    expect(liveRegion?.textContent).toMatch(/Stuck on 1\.1/i);

    await user.click(screen.getByRole("button", { name: "Open walkthrough" }));
    expect(onOpenLearnObjective).toHaveBeenCalledWith("1.1");

    await user.click(screen.getByRole("button", { name: "Explain it back" }));
    expect(onOpenExplainObjective).toHaveBeenCalledWith("1.1");

    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(/Stuck on 1\.1/i)).toBeNull();
    expect(liveRegion?.textContent).toBe("");
  });

  it("restores selected choices, verdicts, and explanations when flipping back to answered questions in the Session queue", async () => {
    const user = userEvent.setup();
    const basePack = createPracticePack();
    const pack = Pack.parse({
      ...basePack,
      items: [
        ...basePack.items,
        {
          id: "n-multi",
          type: "mcq.multi",
          objectives: ["1.1"],
          concepts: ["power-resilience"],
          difficulty: 0.1,
          provenance: { origin: "kenning_curated", method: "human" },
          stem: "Q1.1m: Which TWO power-resilience components ride through a 3-day outage?",
          choices: [
            { id: "a", text: "Surge-only power strip", why: "No battery or fuel backup." },
            { id: "b", text: "Automatic-transfer backup generator", why: "Sustains multi-day power." },
            { id: "c", text: "UPS battery bank", why: "Bridges switchover with zero drop." },
          ],
          answers: ["b", "c"],
          explanation: "UPS bridges the switchover until the generator picks up load.",
        },
      ],
    });
    const repo = new MemoryRepository();
    await repo.upsertPack(pack);
    let latestSession: PracticeActiveSession | null = null;

    const { container, unmount } = render(
      <PracticeView
        pack={pack}
        examCode="PRC-101"
        masteries={[]}
        latestGrades={{}}
        reviewSchedule={[]}
        aiConfig={TEST_AI_CONFIG}
        repo={repo}
        onGraded={vi.fn(async () => {})}
        onOpenSettings={vi.fn()}
        onSessionChange={(s) => {
          latestSession = s;
        }}
      />,
    );

    // Focus objective 1.1 (n-multi, n-1, n-2), In order, Auto-retest OFF, Shuffle OFF.
    await user.click(screen.getByLabelText(/Select all subtopics in 2\.0 Security Operations/i));
    await user.click(screen.getByLabelText(/1\.2\s*Routing Basics/i));
    await user.click(screen.getByRole("radio", { name: "In order" }));
    await user.click(screen.getByRole("switch", { name: /Auto-retest misses/i }));
    await user.click(screen.getByRole("switch", { name: /Shuffle choices & variants/i }));
    await user.click(screen.getByRole("button", { name: "Start practice" }));

    // 1. Answer Q1.1m (multiple response) correctly.
    await user.click(screen.getByRole("checkbox", { name: /Automatic-transfer backup generator/i }));
    await user.click(screen.getByRole("checkbox", { name: /UPS battery bank/i }));
    await user.click(screen.getByRole("button", { name: /Check answer/i }));
    expect(container.querySelector(".k-feedback.k-correct")).toBeTruthy();

    // 2. Move to Q1.1a and answer it incorrectly (DNS instead of DHCP).
    await user.click(screen.getByRole("button", { name: /Next question/i }));
    await user.click(screen.getByRole("radio", { name: /DNS/i }));
    await user.click(screen.getByRole("button", { name: /Check answer/i }));
    expect(screen.getByText("Not quite")).toBeTruthy();

    // 3. Move to unanswered Q1.1b.
    await user.click(screen.getByRole("button", { name: /Next question/i }));
    expect(container.querySelector(".k-stem")?.textContent).toContain("Q1.1b:");
    expect(screen.getByRole("button", { name: /Check answer/i })).toBeTruthy();

    // 4. Flip back to Q1.1m via the Session queue — choices, verdicts, and explanation must be restored.
    const queue = screen.getByRole("complementary", { name: "Session queue" });
    await user.click(within(queue).getByRole("button", { name: /Q1\.1m/i }));
    expect(screen.getByText("Select all that apply.")).toBeTruthy();
    expect(screen.queryByText(/Select 2 answers/i)).toBeNull();
    expect((screen.getByRole("checkbox", { name: /Automatic-transfer backup generator/i }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole("checkbox", { name: /UPS battery bank/i }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole("checkbox", { name: /Surge-only power strip/i }) as HTMLInputElement).checked).toBe(false);
    expect(screen.queryByRole("button", { name: /Check answer/i })).toBeNull();
    expect(container.querySelector(".k-feedback.k-correct")).toBeTruthy();
    expect(screen.getByText("UPS bridges the switchover until the generator picks up load.")).toBeTruthy();

    // 5. Flip back to Q1.1a (missed) — wrong pick, "Your pick" badge, and "Not quite" are restored.
    await user.click(within(queue).getByRole("button", { name: /Q1\.1a/i }));
    expect((screen.getByRole("radio", { name: /DNS/i }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole("radio", { name: /DHCP/i }) as HTMLInputElement).checked).toBe(false);
    expect(screen.getByText("Your pick")).toBeTruthy();
    expect(screen.getByText("Not quite")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Check answer/i })).toBeNull();

    // 6. Clicking Retry on an answered question opens a fresh unanswered attempt, and submitting updates it.
    await user.click(screen.getByRole("button", { name: /Retry/i }));
    expect(screen.getByRole("button", { name: /Check answer/i })).toBeTruthy();
    expect(screen.queryByText("Not quite")).toBeNull();
    await user.click(screen.getByRole("radio", { name: /DHCP/i }));
    await user.click(screen.getByRole("button", { name: /Check answer/i }));
    expect(container.querySelector(".k-feedback.k-correct")).toBeTruthy();

    // Flip away and back to confirm the updated attempt is what gets restored.
    await user.click(within(queue).getByRole("button", { name: /Q1\.1b/i }));
    await user.click(within(queue).getByRole("button", { name: /Q1\.1a/i }));
    expect((screen.getByRole("radio", { name: /DHCP/i }) as HTMLInputElement).checked).toBe(true);
    expect(container.querySelector(".k-feedback.k-correct")).toBeTruthy();

    // 7. Switching tabs and returning with initialSession preserves the restored answered state.
    unmount();
    expect(latestSession).not.toBeNull();
    const remount = render(
      <PracticeView
        pack={pack}
        examCode="PRC-101"
        masteries={[]}
        latestGrades={{}}
        reviewSchedule={[]}
        aiConfig={TEST_AI_CONFIG}
        repo={repo}
        initialSession={latestSession}
        onGraded={vi.fn(async () => {})}
        onOpenSettings={vi.fn()}
      />,
    );
    expect((screen.getByRole("radio", { name: /DHCP/i }) as HTMLInputElement).checked).toBe(true);
    expect(remount.container.querySelector(".k-feedback.k-correct")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Check answer/i })).toBeNull();
  });

  it("keeps items answered only in a prior session unanswered in a new Practice session", async () => {
    const user = userEvent.setup();
    const pack = createPracticePack();
    const repo = new MemoryRepository();
    await repo.upsertPack(pack);

    render(
      <PracticeView
        pack={pack}
        examCode="PRC-101"
        masteries={[]}
        latestGrades={{ "n-1": { type: "mcq.single", correct: true, score: 1 } }}
        reviewSchedule={[]}
        aiConfig={TEST_AI_CONFIG}
        repo={repo}
        onGraded={vi.fn(async () => {})}
        onOpenSettings={vi.fn()}
      />,
    );

    await user.click(screen.getByLabelText(/Select all subtopics in 2\.0 Security Operations/i));
    await user.click(screen.getByLabelText(/1\.2\s*Routing Basics/i));
    await user.click(screen.getByRole("radio", { name: "In order" }));
    await user.click(screen.getByRole("switch", { name: /Shuffle choices & variants/i }));
    await user.click(screen.getByRole("button", { name: "Start practice" }));

    // Queue shows a prior-session checkmark, but Q1.1a itself starts fresh and unanswered for this session.
    const queue = screen.getByRole("complementary", { name: "Session queue" });
    expect(queue.querySelector(".queue-mark.is-prior")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Check answer/i })).toBeTruthy();
    expect((screen.getByRole("radio", { name: /DHCP/i }) as HTMLInputElement).checked).toBe(false);
  });

  it("lets learners skip forward, move backward without answering, track skipped items, and return to answer them", async () => {
    const user = userEvent.setup();
    const pack = createPracticePack();
    const repo = new MemoryRepository();
    await repo.upsertPack(pack);
    const onGraded = vi.fn(async () => {});

    const { container } = render(
      <PracticeView
        pack={pack}
        examCode="PRC-101"
        masteries={[]}
        latestGrades={{}}
        reviewSchedule={[]}
        aiConfig={TEST_AI_CONFIG}
        repo={repo}
        onGraded={onGraded}
        onOpenSettings={vi.fn()}
      />,
    );

    // Focus domain 1 (4 items: n-1, n-2, n-3, n-4), In order, curveballs/retest/shuffle OFF.
    await user.click(screen.getByLabelText(/Select all subtopics in 2\.0 Security Operations/i));
    await user.click(screen.getByRole("radio", { name: "In order" }));
    await user.click(screen.getByRole("switch", { name: /Memory curveballs/i }));
    await user.click(screen.getByRole("switch", { name: /Auto-retest misses/i }));
    await user.click(screen.getByRole("switch", { name: /Shuffle choices & variants/i }));
    await user.click(screen.getByRole("button", { name: "Start practice" }));

    const nav = screen.getByRole("navigation", { name: "Question navigation" });
    const queue = screen.getByRole("complementary", { name: "Session queue" });

    // On Q1: Previous is disabled, forward button says Skip.
    expect(container.querySelector(".k-stem")?.textContent).toContain("Q1.1a:");
    expect((within(nav).getByRole("button", { name: /^Previous$/i }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(nav).getByRole("button", { name: /^Skip$/i }) as HTMLButtonElement).disabled).toBe(false);

    // Skip Q1 without answering -> moves to Q2 and marks Q1 as Skipped in the Session queue.
    await user.click(within(nav).getByRole("button", { name: /^Skip$/i }));
    expect(onGraded).not.toHaveBeenCalled();
    expect(container.querySelector(".k-stem")?.textContent).toContain("Q1.1b:");
    expect((within(nav).getByRole("button", { name: /^Previous$/i }) as HTMLButtonElement).disabled).toBe(false);
    expect(within(queue).getByText("Skipped")).toBeTruthy();
    expect(within(queue).getByText(/1 skipped/i)).toBeTruthy();
    expect(within(nav).getByRole("button", { name: "1 skipped" })).toBeTruthy();

    // Skip Q2 as well -> moves to Q3 with 2 skipped.
    await user.click(within(nav).getByRole("button", { name: /^Skip$/i }));
    expect(container.querySelector(".k-stem")?.textContent).toContain("Q1.2a:");
    expect(within(nav).getByRole("button", { name: "2 skipped" })).toBeTruthy();

    // Move backward to Q2 using Previous without answering Q3.
    await user.click(within(nav).getByRole("button", { name: /^Previous$/i }));
    expect(container.querySelector(".k-stem")?.textContent).toContain("Q1.1b:");
    expect(screen.getByRole("button", { name: /Check answer/i })).toBeTruthy();

    // Jump to next skipped item via the nav jump button -> lands on Q1.
    await user.click(within(nav).getByRole("button", { name: "2 skipped" }));
    expect(container.querySelector(".k-stem")?.textContent).toContain("Q1.1a:");

    // Answer Q1 -> clears its skipped status and changes forward nav button from Skip to Next.
    await user.click(screen.getByRole("radio", { name: /DHCP/i }));
    await user.click(screen.getByRole("button", { name: /Check answer/i }));
    expect(onGraded).toHaveBeenCalledTimes(1);
    expect(within(nav).getByRole("button", { name: /^Next$/i })).toBeTruthy();
    expect(within(nav).getByRole("button", { name: "1 skipped" })).toBeTruthy();

    // Move forward to Q2 (the only remaining skipped question) -> shows "Skipped earlier" tag.
    await user.click(within(nav).getByRole("button", { name: /^Next$/i }));
    expect(container.querySelector(".k-stem")?.textContent).toContain("Q1.1b:");
    expect(within(nav).getByText("Skipped earlier")).toBeTruthy();

    // Skip to Q3 then Q4 (last) -> forward button becomes disabled Next on the last question.
    await user.click(within(nav).getByRole("button", { name: /^Skip$/i }));
    await user.click(within(nav).getByRole("button", { name: /^Skip$/i }));
    expect(container.querySelector(".k-stem")?.textContent).toContain("Q1.2b:");
    expect((within(nav).getByRole("button", { name: /^Next$/i }) as HTMLButtonElement).disabled).toBe(true);
    expect(onGraded).toHaveBeenCalledTimes(1);
  });

  it("preserves unsubmitted draft selections when skipping away and returning (including across remounts)", async () => {
    const user = userEvent.setup();
    const pack = createPracticePack();
    const repo = new MemoryRepository();
    await repo.upsertPack(pack);
    const onGraded = vi.fn(async () => {});
    let latestSession: PracticeActiveSession | null = null;

    const { container, unmount } = render(
      <PracticeView
        pack={pack}
        examCode="PRC-101"
        masteries={[]}
        latestGrades={{}}
        reviewSchedule={[]}
        aiConfig={TEST_AI_CONFIG}
        repo={repo}
        onGraded={onGraded}
        onOpenSettings={vi.fn()}
        onSessionChange={(s) => {
          latestSession = s;
        }}
      />,
    );

    await user.click(screen.getByLabelText(/Select all subtopics in 2\.0 Security Operations/i));
    await user.click(screen.getByLabelText(/1\.2\s*Routing Basics/i));
    await user.click(screen.getByRole("radio", { name: "In order" }));
    await user.click(screen.getByRole("switch", { name: /Shuffle choices & variants/i }));
    await user.click(screen.getByRole("button", { name: "Start practice" }));

    const nav = screen.getByRole("navigation", { name: "Question navigation" });

    // Select an option on Q1 without checking, skip to Q2, then go back to Q1.
    await user.click(screen.getByRole("radio", { name: /DHCP/i }));
    await user.click(within(nav).getByRole("button", { name: /Skip/i }));
    expect(container.querySelector(".k-stem")?.textContent).toContain("Q1.1b:");
    expect(onGraded).not.toHaveBeenCalled();

    await user.click(within(nav).getByRole("button", { name: /Previous/i }));
    expect(container.querySelector(".k-stem")?.textContent).toContain("Q1.1a:");
    expect((screen.getByRole("radio", { name: /DHCP/i }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole("button", { name: /Check answer/i })).toBeTruthy();

    // Unmount and remount with initialSession (e.g. after switching tabs) — draft stays intact.
    unmount();
    expect(latestSession).not.toBeNull();
    render(
      <PracticeView
        pack={pack}
        examCode="PRC-101"
        masteries={[]}
        latestGrades={{}}
        reviewSchedule={[]}
        aiConfig={TEST_AI_CONFIG}
        repo={repo}
        initialSession={latestSession}
        onGraded={onGraded}
        onOpenSettings={vi.fn()}
      />,
    );
    expect((screen.getByRole("radio", { name: /DHCP/i }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole("button", { name: /Check answer/i })).toBeTruthy();

    // Header no longer shows dead-end Adaptive next or New variant buttons.
    expect(screen.queryByRole("button", { name: /Adaptive next/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /New variant/i })).toBeNull();
  });

  it("places Question navigation above the question card and lets learners hide and restore the Session queue", async () => {
    const user = userEvent.setup();
    const pack = createPracticePack();
    const repo = new MemoryRepository();
    await repo.upsertPack(pack);

    const { container } = render(
      <PracticeView
        pack={pack}
        examCode="PRC-101"
        masteries={[]}
        latestGrades={{}}
        reviewSchedule={[]}
        aiConfig={TEST_AI_CONFIG}
        repo={repo}
        onGraded={vi.fn(async () => {})}
        onOpenSettings={vi.fn()}
      />,
    );

    await user.click(screen.getByLabelText(/Select all subtopics in 2\.0 Security Operations/i));
    await user.click(screen.getByRole("button", { name: "Start practice" }));

    const nav = screen.getByRole("navigation", { name: "Question navigation" });
    const card = container.querySelector("article.k-item");
    expect(card).toBeTruthy();
    // Nav precedes the question card in DOM order.
    expect(nav.compareDocumentPosition(card!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // Queue is visible by default, can be hidden, and can be restored.
    expect(screen.getByRole("complementary", { name: "Session queue" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Hide queue/i }));
    expect(screen.queryByRole("complementary", { name: "Session queue" })).toBeNull();
    expect(container.querySelector(".practice-layout.is-queue-hidden")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /Queue \(0\//i }));
    expect(screen.getByRole("complementary", { name: "Session queue" })).toBeTruthy();
  });

  it("supports N and P single-key shortcuts for forward/backward navigation and ignores them in text inputs or when disabled", async () => {
    const user = userEvent.setup();
    const pack = createPracticePack();
    const repo = new MemoryRepository();
    await repo.upsertPack(pack);

    const { container, rerender } = render(
      <PracticeView
        pack={pack}
        examCode="PRC-101"
        masteries={[]}
        latestGrades={{}}
        reviewSchedule={[]}
        aiConfig={TEST_AI_CONFIG}
        repo={repo}
        singleKeyShortcuts={true}
        onGraded={vi.fn(async () => {})}
        onOpenSettings={vi.fn()}
      />,
    );

    await user.click(screen.getByLabelText(/Select all subtopics in 2\.0 Security Operations/i));
    await user.click(screen.getByLabelText(/1\.2\s*Routing Basics/i));
    await user.click(screen.getByRole("radio", { name: "In order" }));
    await user.click(screen.getByRole("switch", { name: /Shuffle choices & variants/i }));
    await user.click(screen.getByRole("button", { name: "Start practice" }));

    expect(container.querySelector(".k-stem")?.textContent).toContain("Q1.1a:");

    // N skips forward to Q2, P moves back to Q1.
    await user.keyboard("n");
    expect(container.querySelector(".k-stem")?.textContent).toContain("Q1.1b:");
    await user.keyboard("p");
    expect(container.querySelector(".k-stem")?.textContent).toContain("Q1.1a:");

    // Opening the Report issue text input does not trigger navigation when typing 'n' or 'p'.
    await user.click(screen.getByRole("button", { name: /Report an issue with this item/i }));
    const detailsInput = screen.getByLabelText("Issue details");
    await user.type(detailsInput, "nope");
    expect((detailsInput as HTMLInputElement).value).toBe("nope");
    expect(container.querySelector(".k-stem")?.textContent).toContain("Q1.1a:");
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    // Disabling singleKeyShortcuts turns off N/P navigation.
    rerender(
      <PracticeView
        pack={pack}
        examCode="PRC-101"
        masteries={[]}
        latestGrades={{}}
        reviewSchedule={[]}
        aiConfig={TEST_AI_CONFIG}
        repo={repo}
        singleKeyShortcuts={false}
        onGraded={vi.fn(async () => {})}
        onOpenSettings={vi.fn()}
      />,
    );
    await user.keyboard("n");
    expect(container.querySelector(".k-stem")?.textContent).toContain("Q1.1a:");
  });

  it("re-queues an unanswered re-test card when moving back to the main queue via Previous", async () => {
    const user = userEvent.setup();
    const pack = createPracticePack();
    const repo = new MemoryRepository();
    await repo.upsertPack(pack);

    render(
      <PracticeView
        pack={pack}
        examCode="PRC-101"
        masteries={[]}
        latestGrades={{}}
        reviewSchedule={[]}
        aiConfig={TEST_AI_CONFIG}
        repo={repo}
        onGraded={vi.fn(async () => {})}
        onOpenSettings={vi.fn()}
      />,
    );

    await user.click(screen.getByLabelText(/Select all subtopics in 2\.0 Security Operations/i));
    await user.click(screen.getByLabelText(/1\.2\s*Routing Basics/i));
    await user.click(screen.getByRole("radio", { name: "In order" }));
    await user.click(screen.getByRole("switch", { name: /Shuffle choices & variants/i }));
    await user.click(screen.getByRole("button", { name: "Start practice" }));

    // Miss Q1, answer Q2, then enter the queued re-test override card for Q1.
    await user.click(screen.getByRole("radio", { name: /DNS/i }));
    await user.click(screen.getByRole("button", { name: /Check/i }));
    await user.click(screen.getByRole("button", { name: /Next question/i }));
    await user.click(screen.getByRole("radio", { name: /ARP/i }));
    await user.click(screen.getByRole("button", { name: /Check/i }));
    await user.click(screen.getByRole("button", { name: /Next question/i }));
    expect(screen.getByText("Re-test, shuffled")).toBeTruthy();

    // Moving back via Previous returns to Q2 in the main queue and keeps Q1 queued for re-test.
    const nav = screen.getByRole("navigation", { name: "Question navigation" });
    await user.click(within(nav).getByRole("button", { name: /Previous/i }));
    expect(screen.queryByText("Re-test, shuffled")).toBeNull();
    expect(screen.getByText("1 queued")).toBeTruthy();
  });
});
