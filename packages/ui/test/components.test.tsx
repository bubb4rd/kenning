import React, { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildExamSimulation,
  grade,
  Item,
  Pack,
  scoreExamSession,
  type ExamSession,
  type FirewallRule,
  type ItemOf,
} from "@kenning/core";
import {
  Emblem,
  emblemForPack,
  ExamReportView,
  FirewallEditor,
  InlineMarkdown,
  ItemView,
  Markdown,
  Select,
} from "../src/index.ts";

afterEach(() => {
  cleanup();
});

const PROVENANCE = { origin: "kenning_curated" as const, method: "human" as const };

describe("Select", () => {
  it("shows an explicit empty-state message when options are empty", async () => {
    const user = userEvent.setup();
    render(<Select aria-label="Empty picker" value="" options={[]} onChange={() => {}} />);

    await user.click(screen.getByRole("combobox", { name: /^Empty picker/ }));
    expect(screen.getByText("No options available.")).toBeTruthy();
  });

  it("filters searchable options and calls onChange when an option is selected", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <Select
        aria-label="Protocol"
        searchable
        value="tcp"
        options={[
          { value: "tcp", label: "TCP" },
          { value: "udp", label: "UDP" },
          { value: "icmp", label: "ICMP" },
        ]}
        onChange={onChange}
      />,
    );

    await user.click(screen.getByRole("combobox", { name: /^Protocol/ }));
    const search = screen.getByRole("combobox", { name: "Filter Protocol" });

    await user.type(search, "zzz");
    expect(screen.getByText("No matches for “zzz”.")).toBeTruthy();

    await user.clear(search);
    await user.type(search, "icm");
    const opt = screen.getByRole("option", { name: /ICMP/ });
    await user.click(opt);

    expect(onChange).toHaveBeenCalledWith("icmp");
  });
});

describe("ExamReportView", () => {
  it("uses report.scaleMin when rendering the ScoreRing pass marker and shows domain scores", () => {
    const pack = Pack.parse({
      id: "custom-pack",
      version: "1.0.0",
      title: "Custom Exam Pack",
      license: "CC-BY-SA-4.0",
      certification: { name: "Custom Cert", vendor: "Independent" },
      exams: [
        {
          code: "CUST-100",
          title: "Custom Exam",
          blueprint: {
            maxQuestions: 50,
            minutes: 60,
            scale: { min: 300, max: 1000 },
            passingScore: 650,
            pbqFirst: true,
            domains: [{ id: "1", title: "Core Security", weight: 1 }],
          },
          objectives: [{ id: "1.1", domainId: "1", title: "Secure protocols", summary: "Use encrypted admin channels." }],
        },
      ],
      items: [
        {
          id: "q-1",
          type: "mcq.single",
          objectives: ["1.1"],
          difficulty: 0.4,
          provenance: PROVENANCE,
          stem: "Which protocol provides encrypted shell access?",
          choices: [
            { id: "a", text: "SSH", why: "SSH encrypts remote terminal sessions." },
            { id: "b", text: "Telnet", why: "Telnet sends credentials in plaintext." },
          ],
          answer: "a",
          explanation: "SSH encrypts remote terminal sessions.",
        },
      ],
    });

    const started = buildExamSimulation(pack, "CUST-100", { maxQuestions: 1, strict: false });
    const baseSession: ExamSession = {
      ...started,
      status: "completed",
      completedAt: new Date().toISOString(),
      remainingSeconds: Math.max(0, started.durationSeconds - 100),
      answers: { "q-1": { choice: "a" } },
      timePerItemMs: { "q-1": 100_000 },
    };
    const report = scoreExamSession(pack, baseSession);
    const session: ExamSession = { ...baseSession, report };

    const { container } = render(<ExamReportView pack={pack} session={session} />);

    expect(screen.getByText("Estimated pass")).toBeTruthy();
    expect(screen.getByText("Passing threshold 650/1000")).toBeTruthy();
    expect(screen.getByText("Core Security")).toBeTruthy();

    // With scaleMin=300, scaleMax=1000, pass=650 => frac(pass)=0.5 => passAngle=270deg => x1 ≈ 120.
    // If scaleMin were wrongly defaulted to 100, frac(pass)=550/900 => x1 would be > 160.
    const passTick = container.querySelector(".k-score-ring line");
    expect(passTick).not.toBeNull();
    const x1 = Number(passTick!.getAttribute("x1"));
    expect(Math.abs(x1 - 120)).toBeLessThan(1);
  });
});

describe("FirewallEditor", () => {
  const fwItem = Item.parse({
    id: "fw-1",
    type: "pbq.firewall",
    objectives: ["2.1"],
    difficulty: 0.6,
    provenance: PROVENANCE,
    scenario: "Permit HTTPS from LAN to Web and deny everything else.",
    topology: {
      zones: [
        { name: "LAN", cidr: "10.0.1.0/24" },
        { name: "Web", cidr: "10.0.2.10/32" },
      ],
    },
    editor: { defaultPolicy: "deny", maxRules: 5 },
    tests: [
      { src: "10.0.1.5", dst: "10.0.2.10", port: 443, proto: "tcp", expect: "allow" },
      { src: "10.0.1.5", dst: "10.0.2.10", port: 22, proto: "tcp", expect: "deny" },
    ],
    referenceSolution: [{ action: "allow", src: "10.0.1.0/24", dst: "10.0.2.10/32", port: "443", proto: "tcp" }],
    scoring: "fraction_of_tests_passed",
    explanation: "Allow TCP/443 from LAN to Web.",
  }) as ItemOf<"pbq.firewall">;

  it("preserves rule values cleanly when reordering and deleting rows", async () => {
    const user = userEvent.setup();
    function Harness() {
      const [rules, setRules] = useState<FirewallRule[]>([
        { action: "allow", src: "10.0.1.0/24", dst: "10.0.2.10/32", port: "443", proto: "tcp" },
        { action: "deny", src: "any", dst: "any", port: "22", proto: "tcp" },
      ]);
      return <FirewallEditor item={fwItem} rules={rules} onChange={setRules} grade={null} locked={false} />;
    }

    render(<Harness />);

    await user.click(screen.getByRole("button", { name: "Move rule 2 up" }));
    expect((screen.getByLabelText("Rule 1 port") as HTMLInputElement).value).toBe("22");
    expect((screen.getByLabelText("Rule 2 port") as HTMLInputElement).value).toBe("443");

    await user.clear(screen.getByLabelText("Rule 1 port"));
    await user.type(screen.getByLabelText("Rule 1 port"), "23");
    expect((screen.getByLabelText("Rule 1 port") as HTMLInputElement).value).toBe("23");

    await user.click(screen.getByRole("button", { name: "Remove rule 1" }));
    expect((screen.getByLabelText("Rule 1 port") as HTMLInputElement).value).toBe("443");
    expect((screen.getByLabelText("Rule 1 source") as HTMLInputElement).value).toBe("10.0.1.0/24");
  });
});

describe("ItemView bodies", () => {
  it("hides flashcard kbd hints when hotkeys are off and submits confidence rating", async () => {
    const user = userEvent.setup();
    const onGraded = vi.fn();
    const card = Item.parse({
      id: "fc-1",
      type: "flashcard",
      objectives: ["1.1"],
      difficulty: 0.3,
      provenance: PROVENANCE,
      front: "What port does DNS use?",
      back: "UDP/TCP 53",
      explanation: "Standard DNS queries use UDP 53; zone transfers and large responses use TCP 53.",
    });

    const { container } = render(<ItemView item={card} hotkeys={false} onGraded={onGraded} />);
    await user.click(screen.getByRole("button", { name: "Reveal answer" }));

    expect(screen.getByText("UDP/TCP 53")).toBeTruthy();
    expect(container.querySelectorAll(".k-rating-row kbd").length).toBe(0);

    await user.click(screen.getByRole("button", { name: "Good" }));
    expect(onGraded).toHaveBeenCalledTimes(1);
    expect(onGraded.mock.calls[0]![0]).toMatchObject({ type: "flashcard", correct: true });
    expect(onGraded.mock.calls[0]![1]).toEqual({ confidence: "good" });
  });

  it("shows flashcard kbd hints when hotkeys are enabled", async () => {
    const user = userEvent.setup();
    const card = Item.parse({
      id: "fc-2",
      type: "flashcard",
      objectives: ["1.1"],
      difficulty: 0.3,
      provenance: PROVENANCE,
      front: "Define CIA triad",
      back: "Confidentiality, Integrity, Availability",
      explanation: "Core security properties.",
    });

    const { container } = render(<ItemView item={card} hotkeys onGraded={() => {}} />);
    await user.click(screen.getByRole("button", { name: "Reveal answer" }));
    expect(container.querySelectorAll(".k-rating-row kbd").length).toBe(4);
  });

  it("runs terminal commands and recalls command history with ArrowUp/ArrowDown", async () => {
    const user = userEvent.setup();
    const termItem = Item.parse({
      id: "term-1",
      type: "pbq.terminal",
      objectives: ["4.1"],
      difficulty: 0.6,
      provenance: PROVENANCE,
      scenario: "Inspect listening sockets and identify the rogue service port.",
      promptLabel: "analyst@host:~$",
      welcome: "Authorized access only.",
      commands: [
        { match: "ss -tulnp", output: "tcp LISTEN 0 128 0.0.0.0:4444" },
        { match: "whoami", output: "analyst" },
      ],
      requiredCommands: ["ss -tulnp"],
      questions: [
        {
          id: "port",
          prompt: "Suspicious port",
          accepted: ["4444"],
          why: "Port 4444 is listening on all interfaces.",
        },
      ],
      explanation: "Use ss -tulnp to list active listening TCP/UDP sockets.",
    });

    render(<ItemView item={termItem} />);
    const input = screen.getByLabelText("Terminal command") as HTMLInputElement;

    await user.type(input, "whoami{Enter}");
    expect(screen.getByText("analyst")).toBeTruthy();

    await user.type(input, "ss -tulnp{Enter}");
    expect(screen.getByText(/0\.0\.0\.0:4444/)).toBeTruthy();

    fireEvent.keyDown(input, { key: "ArrowUp" });
    await waitFor(() => expect(input.value).toBe("ss -tulnp"));

    fireEvent.keyDown(input, { key: "ArrowUp" });
    await waitFor(() => expect(input.value).toBe("whoami"));

    fireEvent.keyDown(input, { key: "ArrowDown" });
    await waitFor(() => expect(input.value).toBe("ss -tulnp"));

    fireEvent.keyDown(input, { key: "ArrowDown" });
    await waitFor(() => expect(input.value).toBe(""));
  });

  it("renders keyboard-focusable hotspot pins selectable via Enter and Space", () => {
    const hotspotItem = Item.parse({
      id: "hs-1",
      type: "pbq.hotspot",
      objectives: ["3.1"],
      difficulty: 0.4,
      provenance: PROVENANCE,
      scenario: "Identify the two motherboard components.",
      diagramTitle: "System Board",
      viewBox: { width: 400, height: 240 },
      shapes: [{ x: 10, y: 10, w: 380, h: 220, tone: "board", label: "ATX" }],
      labels: [
        { id: "cpu", text: "CPU Socket" },
        { id: "dimm", text: "DIMM Slots" },
      ],
      hotspots: [
        { id: "p1", marker: "A", x: 100, y: 100, accepted: ["cpu"], why: "Center socket holds the CPU." },
        { id: "p2", marker: "B", x: 240, y: 100, accepted: ["dimm"], why: "Memory slots sit beside the CPU." },
      ],
      explanation: "Match each board marker to its component.",
    });

    render(<ItemView item={hotspotItem} />);
    const pinA = screen.getByRole("button", { name: /^Pin A\b/ });
    const pinB = screen.getByRole("button", { name: /^Pin B\b/ });

    expect(pinA.getAttribute("tabindex")).toBe("0");
    expect(pinB.getAttribute("tabindex")).toBe("0");
    expect(pinA.getAttribute("class")).toContain("k-pin-active");

    fireEvent.keyDown(pinB, { key: "Enter" });
    expect(pinB.getAttribute("class")).toContain("k-pin-active");

    fireEvent.keyDown(pinA, { key: " " });
    expect(pinA.getAttribute("class")).toContain("k-pin-active");
  });

  it("redacts leaking placeholders at render time so free-text inputs never reveal the answer", () => {
    const termItem = Item.parse({
      id: "term-leak-guard",
      type: "pbq.terminal",
      objectives: ["4.8"],
      difficulty: 0.6,
      provenance: PROVENANCE,
      scenario: "Inspect the outbound socket to find the C2 endpoint.",
      promptLabel: "ir@host:~$",
      commands: [{ match: "ss -tunp", output: "tcp ESTAB 10.0.0.5:50000 203.0.113.89:8443" }],
      requiredCommands: ["ss -tunp"],
      questions: [
        {
          id: "c2",
          prompt: "Remote C2 IP address and port",
          accepted: ["203.0.113.89:8443"],
          placeholder: "e.g. 203.0.113.89:8443",
          why: "ss -tunp shows 203.0.113.89:8443.",
        },
      ],
      explanation: "Identify the outbound C2 endpoint.",
    });

    render(<ItemView item={termItem} />);
    const c2Input = screen.getByLabelText("Remote C2 IP address and port") as HTMLInputElement;
    expect(c2Input.placeholder).toBe("e.g. 127.0.0.1:8080");
    expect(c2Input.placeholder).not.toContain("203.0.113.89");
  });

  it("replaces the question area with the looped RephraseStage while AI rephrasing is active and restores grade on cancel", () => {
    vi.useFakeTimers();
    try {
      const mcqItem = Item.parse({
        id: "mcq-rephrase-1",
        type: "mcq.single",
        objectives: ["5.3"],
        concepts: ["third-party-agreements"],
        difficulty: 0.5,
        provenance: PROVENANCE,
        stem: "Which contractual document establishes measurable uptime targets?",
        choices: [
          { id: "a", text: "Memorandum of Understanding (MOU)", why: "Non-binding intent." },
          { id: "b", text: "Service Level Agreement (SLA)", why: "Defines uptime and remedies." },
        ],
        answer: "b",
        explanation: "SLAs define quantitative uptime targets and credits.",
      });

      function Harness() {
        const [rephrasing, setRephrasing] = useState(false);
        return (
          <ItemView
            item={mcqItem}
            retryActions={{
              onRephrase: () => setRephrasing(true),
              onCancelRephrase: () => setRephrasing(false),
              rephrasing,
              rephraseModelLabel: "Gemini 4 Neon (High)",
              rephraseModelId: "gemini-4-neon-high",
              rephraseProviderLabel: "Antigravity CLI",
              rephraseProviderKind: "Signed-in CLI",
              rephraseModelIcon: <span data-testid="brand-mark">G</span>,
            }}
          />
        );
      }

      const { container } = render(<Harness />);
      // Answer wrong to trigger the smart retry bar with Rephrase (AI).
      fireEvent.click(screen.getByLabelText(/Memorandum of Understanding/));
      fireEvent.click(screen.getByRole("button", { name: /Check answer/ }));
      expect(screen.getByText("Not quite · 0%")).toBeTruthy();

      // Click Rephrase (AI) -> question area swaps to cardless fluid RephraseStage.
      fireEvent.click(screen.getByRole("button", { name: /Rephrase \(AI\)/ }));
      const article = container.querySelector("article.k-item");
      expect(article?.classList.contains("is-rephrasing")).toBe(true);
      expect(article?.getAttribute("aria-busy")).toBe("true");
      // The clicked button unmounts; focus stays on the question instead of falling to <body>.
      expect(document.activeElement).toBe(article);
      // One stable announcement; the cycling copy is hidden from assistive tech.
      expect(container.querySelector('.k-rephrase-stage [role="status"]')?.textContent).toBe(
        "Writing a fresh version of this question with Gemini 4 Neon (High).",
      );
      expect(container.querySelector(".k-rephrase-status-wrap")?.getAttribute("aria-hidden")).toBe("true");
      expect(container.querySelector("svg.k-rephrase-wave")).toBeTruthy();
      expect(screen.getByText("Gemini 4 Neon (High)")).toBeTruthy();
      expect(screen.queryByText("Antigravity CLI")).toBeNull();
      expect(screen.queryByText("gemini-4-neon-high")).toBeNull();
      expect(screen.getByTestId("brand-mark")).toBeTruthy();
      expect(screen.getByText("Reading the core concept…")).toBeTruthy();
      expect(screen.queryByText(/Which contractual document/)).toBeNull();

      // Advances through states and shows elapsed time next to model name.
      act(() => {
        vi.advanceTimersByTime(2400);
      });
      expect(screen.getByText("Drafting a fresh scenario…")).toBeTruthy();
      const modelRow = container.querySelector(".k-rephrase-model-row");
      expect(modelRow?.textContent).toContain("Gemini 4 Neon (High)");
      expect(modelRow?.textContent).toContain("2s");

      act(() => {
        vi.advanceTimersByTime(2400 * 4);
      });
      expect(screen.getByText("Reading the core concept…")).toBeTruthy();

      // Pressing Escape cancels rephrasing and restores the graded question + feedback.
      fireEvent.click(screen.getByRole("button", { name: /Cancel/ }));
      expect(screen.queryByText("Reading the core concept…")).toBeNull();
      expect(document.activeElement).toBe(article);
      fireEvent.click(screen.getByRole("button", { name: /Rephrase \(AI\)/ }));
      fireEvent.keyDown(window, { key: "Escape" });
      expect(screen.queryByText("Reading the core concept…")).toBeNull();
      expect(screen.getByText("Not quite · 0%")).toBeTruthy();
      expect(screen.getByText(/Which contractual document/)).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("relabels an AI-rephrased item with the AI Rephrased badge, brand icon, and brand/model/version", () => {
    const rephrasedItem = Item.parse({
      id: "mcq-rephrase-1-rephrase-abc",
      type: "mcq.single",
      objectives: ["5.3"],
      concepts: ["third-party-agreements"],
      difficulty: 0.5,
      provenance: {
        ...PROVENANCE,
        method: "ai_generated",
        provider: "antigravity-cli",
        rephrased: true,
        brandLabel: "Google",
        modelLabel: "Gemini 4 Neon (High)",
        modelId: "gemini-4-neon-high",
        providerLabel: "Antigravity CLI",
      },
      stem: "A cloud vendor misses its monthly availability guarantee. Which contract clauses determine the customer credit?",
      choices: [
        { id: "a", text: "Non-binding partnership charter", why: "Does not specify financial remedies." },
        { id: "b", text: "Availability remedies defined in the service agreement", why: "Sets quantitative penalties and credits." },
      ],
      answer: "b",
      explanation: "Service level commitments define measurable availability targets and remedies.",
    });

    const { container } = render(
      <ItemView
        item={rephrasedItem}
        retryActions={{
          rephrasedModelIcon: <span data-testid="rephrased-brand-icon">G</span>,
        }}
      />,
    );

    const pill = container.querySelector(".k-prov-ai-rephrased");
    const modelMeta = container.querySelector(".k-prov-ai-model");
    expect(pill?.textContent).toBe("AI Rephrased");
    expect(pill?.querySelector('[data-testid="rephrased-brand-icon"]')).toBeNull();
    expect(modelMeta?.querySelector('[data-testid="rephrased-brand-icon"]')).toBeTruthy();
    expect(modelMeta?.textContent).toContain("Gemini 4 Neon (High)");
    expect(modelMeta?.textContent).not.toContain("Google ·");
    expect(screen.queryByText("Kenning Curated")).toBeNull();
  });

  it("reports hintOpened and eliminatedCount in onGraded assist telemetry even if the hint box is closed before submit", async () => {
    const user = userEvent.setup();
    const onGraded = vi.fn();
    const mcq = Item.parse({
      id: "mcq-assist-1",
      type: "mcq.single",
      objectives: ["1.1"],
      concepts: ["tls"],
      difficulty: 0.4,
      provenance: PROVENANCE,
      stem: "Which protocol secures HTTPS?",
      choices: [
        { id: "a", text: "TLS", why: "TLS encrypts HTTP traffic." },
        { id: "b", text: "Telnet", why: "Plaintext remote shell." },
        { id: "c", text: "SNMPv1", why: "Unencrypted management protocol." },
      ],
      answer: "a",
      explanation: "HTTPS wraps HTTP in TLS.",
    });

    render(<ItemView item={mcq} onGraded={onGraded} />);

    // Open hint, eliminate 1 distractor, then close the hint box before answering.
    await user.click(screen.getByRole("button", { name: /^Hint$/i }));
    await user.click(screen.getByRole("button", { name: /Eliminate 1 distractor/i }));
    await user.click(screen.getByRole("button", { name: /^Hide hint$/i }));

    await user.click(screen.getByRole("radio", { name: /TLS/i }));
    await user.click(screen.getByRole("button", { name: /Check/i }));

    expect(onGraded).toHaveBeenCalledTimes(1);
    expect(onGraded.mock.calls[0]?.[0]).toMatchObject({ correct: true, score: 1 });
    expect(onGraded.mock.calls[0]?.[2]).toEqual({ hintOpened: true, eliminatedCount: 1 });
    expect(onGraded.mock.calls[0]?.[3]).toBe(mcq);
  });

  it("restores a prior graded response in practice mode with choices, verdicts, and explanation, and still supports Retry", async () => {
    const user = userEvent.setup();
    const onGraded = vi.fn();
    const onRetry = vi.fn();
    const multi = Item.parse({
      id: "mcq-multi-restore",
      type: "mcq.multi",
      objectives: ["3.4"],
      concepts: ["power-resilience"],
      difficulty: 0.4,
      provenance: PROVENANCE,
      stem: "Which TWO power-resilience components work together during a 3-day outage?",
      choices: [
        { id: "a", text: "Surge-only power strip", why: "Provides no ride-through power." },
        { id: "b", text: "Automatic-transfer backup generator", why: "Sustains multi-day power." },
        { id: "c", text: "UPS battery bank", why: "Bridges switchover with zero drop." },
      ],
      answers: ["b", "c"],
      explanation: "A UPS bridges the switchover until the generator picks up the load.",
    });

    const { container } = render(
      <ItemView
        item={multi}
        response={{ choices: ["b", "c"] }}
        grade={grade(multi, { choices: ["b", "c"] })}
        streak={4}
        onGraded={onGraded}
        onRetry={onRetry}
      />,
    );

    // Choices are pre-checked, locked, and marked with verdicts and per-choice explanations.
    expect(screen.getByText("Select all that apply.")).toBeTruthy();
    expect(screen.queryByText(/Select 2 answers/i)).toBeNull();
    expect((screen.getByRole("checkbox", { name: /Automatic-transfer backup generator/i }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole("checkbox", { name: /UPS battery bank/i }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole("checkbox", { name: /Surge-only power strip/i }) as HTMLInputElement).checked).toBe(false);
    expect(screen.queryByRole("button", { name: /Check answer/i })).toBeNull();
    expect(screen.getByText("A UPS bridges the switchover until the generator picks up the load.")).toBeTruthy();
    expect(container.querySelector(".k-feedback.k-correct")).toBeTruthy();
    // Restored historical answer should not replay the ephemeral streak callout.
    expect(container.querySelector(".k-float-callout")).toBeNull();

    // Clicking Retry shuffled unlocks a fresh attempt and notifies onRetry.
    await user.click(screen.getByRole("button", { name: /Retry shuffled/i }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(container.querySelector(".k-feedback")).toBeNull();
    expect(screen.getByRole("button", { name: /Check answer/i })).toBeTruthy();
  });

  it("shows generic 'Select all that apply.' copy and does not leak answer count on mcq.multi", async () => {
    const user = userEvent.setup();
    const onGraded = vi.fn();
    const multi = Item.parse({
      id: "mcqm-no-count-leak",
      type: "mcq.multi",
      objectives: ["1.2"],
      concepts: ["zero-trust"],
      difficulty: 0.5,
      provenance: PROVENANCE,
      stem: "Which core principles align with NIST SP 800-207 Zero Trust Architecture?",
      choices: [
        { id: "a", text: "Continuously assess device posture and identity risk", why: "Core zero-trust tenet." },
        { id: "b", text: "Disable MFA over corporate VPN", why: "Weakens verification." },
        { id: "c", text: "Grant access per session using least-privilege policies", why: "Core zero-trust tenet." },
        { id: "d", text: "Trust all traffic from RFC 1918 subnets", why: "Implicit network trust." },
      ],
      answers: ["a", "c"],
      explanation: "Zero Trust requires continuous verification and per-session least-privilege access.",
    });

    render(<ItemView item={multi} onGraded={onGraded} />);

    expect(screen.getByText("Select all that apply.")).toBeTruthy();
    expect(screen.queryByText(/Select 2 answers/i)).toBeNull();
    expect(screen.queryByText(/chosen/i)).toBeNull();

    const checkBtn = screen.getByRole("button", { name: /Check answer/i }) as HTMLButtonElement;
    expect(checkBtn.disabled).toBe(true);

    // Selecting 1 choice (fewer than answers.length) should enable Check answer so button state doesn't leak the count.
    await user.click(screen.getByRole("checkbox", { name: /Continuously assess/i }));
    expect(checkBtn.disabled).toBe(false);

    // Selecting 3 choices (more than answers.length) should also keep Check answer enabled.
    await user.click(screen.getByRole("checkbox", { name: /Disable MFA/i }));
    await user.click(screen.getByRole("checkbox", { name: /Grant access per session/i }));
    expect(checkBtn.disabled).toBe(false);

    await user.click(checkBtn);
    expect(onGraded).toHaveBeenCalledTimes(1);
    expect(onGraded.mock.calls[0]?.[0]).toMatchObject({ correct: false, score: 0, wrong: ["b"], missed: [] });
  });

  it("does not show required-choice count warnings on mcq.multi in exam mode", () => {
    const multi = Item.parse({
      id: "mcqm-exam-no-count-leak",
      type: "mcq.multi",
      objectives: ["1.2"],
      concepts: ["zero-trust"],
      difficulty: 0.5,
      provenance: PROVENANCE,
      stem: "Which core principles align with Zero Trust Architecture?",
      choices: [
        { id: "a", text: "Continuous verification", why: "Core zero-trust tenet." },
        { id: "b", text: "Implicit LAN trust", why: "Zero Trust removes implicit network trust." },
        { id: "c", text: "Per-session least privilege", why: "Core zero-trust tenet." },
      ],
      answers: ["a", "c"],
      explanation: "Zero Trust removes implicit trust.",
    });

    render(<ItemView item={multi} mode="exam" response={{ choices: ["a"] }} onResponseChange={() => {}} />);

    expect(screen.getByText("Select all that apply.")).toBeTruthy();
    expect(screen.queryByText(/required choices/i)).toBeNull();
    expect(screen.queryByText(/of 2/i)).toBeNull();
  });
});

describe("Emblem & emblemForPack", () => {
  it("maps official Kenning packs to the kenning mark and personal uploads to the file icon", () => {
    expect(emblemForPack("secplus-sy0-701")).toBe("kenning");
    expect(emblemForPack("aplus-1201-1202")).toBe("kenning");
    expect(emblemForPack("netplus-n10-009")).toBe("kenning");
    expect(emblemForPack("custom-official", { vendor: "Kenning" })).toBe("kenning");
    expect(emblemForPack("notes-secplus-study", { officialPackIds: ["secplus-sy0-701"], vendor: "Personal Notes (No-AI)" })).toBe("file");
    expect(emblemForPack("anki-security-701", { officialPackIds: ["secplus-sy0-701"], vendor: "Anki Import" })).toBe("file");
  });

  it("renders KenningEmblem on a light tile for kenning emblems and FileEmblem for personal uploads", () => {
    const { container: official } = render(<Emblem kind="kenning" size="sm" />);
    const officialEl = official.querySelector(".k-emblem");
    expect(officialEl?.getAttribute("data-emblem")).toBe("kenning");
    expect(officialEl?.querySelector("svg")?.getAttribute("viewBox")).toBe("0 0 32 32");
    expect(officialEl?.querySelector("rect")).toBeNull();

    const { container: personal } = render(<Emblem kind="file" size="sm" />);
    const personalEl = personal.querySelector(".k-emblem");
    expect(personalEl?.getAttribute("data-emblem")).toBe("file");
    expect(personalEl?.querySelector("svg")?.getAttribute("viewBox")).toBe("0 0 24 24");
  });
});

describe("Markdown & InlineMarkdown", () => {
  it("renders GFM tables with alignments inside a scroll wrapper", () => {
    const content = [
      "| # | Action | Port |",
      "|---:|:---:|:---|",
      "| 1 | **DENY** | `any` |",
    ].join("\n");

    const { container } = render(<Markdown content={content} />);
    const table = container.querySelector(".k-md-table-wrap table.k-md-table");
    expect(table).not.toBeNull();
    const ths = Array.from(table!.querySelectorAll("thead th"));
    expect(ths.map((th) => th.textContent)).toEqual(["#", "Action", "Port"]);
    expect((ths[0] as HTMLElement).style.textAlign).toBe("right");
    expect((ths[1] as HTMLElement).style.textAlign).toBe("center");
    expect((ths[2] as HTMLElement).style.textAlign).toBe("left");

    const tds = Array.from(table!.querySelectorAll("tbody td"));
    expect(tds[1]?.querySelector("strong")?.textContent).toBe("DENY");
    expect(tds[2]?.querySelector("code.k-code")?.textContent).toBe("any");
  });

  it("renders InlineMarkdown without wrapping block elements", () => {
    const { container } = render(
      <small>
        Takeaway: <InlineMarkdown content="Use `0.0.0.0/0` **above** subnet rules." />
      </small>,
    );
    expect(container.querySelector("p")).toBeNull();
    expect(container.querySelector("div")).toBeNull();
    expect(container.querySelector("code.k-code")?.textContent).toBe("0.0.0.0/0");
    expect(container.querySelector("strong")?.textContent).toBe("above");
  });
});
