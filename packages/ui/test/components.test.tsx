import React, { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildExamSimulation,
  Item,
  Pack,
  scoreExamSession,
  type ExamSession,
  type FirewallRule,
  type ItemOf,
} from "@kenning/core";
import { Emblem, emblemForPack, ExamReportView, FirewallEditor, ItemView, Select } from "../src/index.ts";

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
