import { useState } from "react";
import { askTutor, type AIConfig } from "@kenning/ai";
import { TYPE_LABEL, type AnyResponse, type Grade, type Item } from "@kenning/core";
import { Button, ChevronDownIcon, ChevronRightIcon, GearIcon, MessageIcon } from "@kenning/ui";
import { buildProvider } from "./aiRuntime.ts";

interface ChatMsg {
  role: "user" | "tutor";
  text: string;
  takeaway?: string;
}

const LETTERS = ["A", "B", "C", "D", "E", "F", "G", "H"];

function summarizeItemForTutor(item: Item, lastGrade?: Grade | null, lastResponse?: AnyResponse | null): string {
  const lines: string[] = [
    `Type: ${TYPE_LABEL[item.type]} | Objectives: ${item.objectives.join(", ")} | Concepts: ${item.concepts.join(", ")}`,
  ];

  switch (item.type) {
    case "mcq.single":
    case "mcq.multi": {
      lines.push(`Question: ${item.stem}`);
      lines.push(
        "Choices:\n" +
          item.choices
            .map((c, idx) => `${LETTERS[idx] ?? c.id}: ${c.text}${c.why ? ` [Note: ${c.why}]` : ""}`)
            .join("\n"),
      );
      if (item.type === "mcq.single") {
        const idx = item.choices.findIndex((c) => c.id === item.answer);
        lines.push(`Correct answer: ${LETTERS[idx] ?? item.answer}`);
      } else {
        const labels = item.answers.map((id) => {
          const idx = item.choices.findIndex((c) => c.id === id);
          return LETTERS[idx] ?? id;
        });
        lines.push(`Correct answers: ${labels.join(", ")}`);
      }
      lines.push(`Explanation: ${item.explanation}`);
      break;
    }
    case "tf":
      lines.push(`Statement: ${item.statement}`);
      lines.push(`Correct answer: ${item.answer ? "True" : "False"}`);
      lines.push(`Explanation: ${item.explanation}`);
      break;
    case "flashcard":
      lines.push(`Front: ${item.front}`);
      lines.push(`Back: ${item.back}`);
      break;
    case "short_answer":
      lines.push(`Prompt: ${item.prompt}`);
      lines.push(`Accepted answers: ${item.accepted.join(" | ")}`);
      lines.push(`Explanation: ${item.explanation}`);
      break;
    case "matching":
      lines.push(`Prompt: ${item.prompt}`);
      lines.push(
        "Pairs:\n" +
          item.left
            .map((l) => {
              const r = item.right.find((x) => x.id === item.pairs[l.id]);
              return `- ${l.text} -> ${r?.text ?? item.pairs[l.id]}`;
            })
            .join("\n"),
      );
      lines.push(`Explanation: ${item.explanation}`);
      break;
    case "ordering":
      lines.push(`Prompt: ${item.prompt}`);
      lines.push(
        "Correct order:\n" +
          item.correctOrder
            .map((id, i) => `${i + 1}. ${item.steps.find((s) => s.id === id)?.text ?? id}`)
            .join("\n"),
      );
      lines.push(`Explanation: ${item.explanation}`);
      break;
    case "pbq.firewall":
      lines.push(`Scenario: ${item.scenario}`);
      lines.push(
        `Zones: ${item.topology.zones.map((z) => `${z.name}${z.cidr ? ` (${z.cidr})` : ""}`).join(", ")} | Default policy: ${item.editor.defaultPolicy}`,
      );
      lines.push(`Explanation: ${item.explanation}`);
      break;
    case "pbq.config":
      lines.push(`Scenario: ${item.scenario}`);
      lines.push(
        `Panel "${item.panelTitle}" fields:\n` +
          item.fields.map((f) => `- ${f.label}: accepted=${f.accepted.join("/")} (${f.why})`).join("\n"),
      );
      lines.push(`Explanation: ${item.explanation}`);
      break;
    case "pbq.log":
      lines.push(`Scenario: ${item.scenario}`);
      lines.push(`Artifact (${item.artifactTitle}):\n${item.artifact.slice(0, 1200)}`);
      lines.push(`Explanation: ${item.explanation}`);
      break;
    case "pbq.topology":
      lines.push(`Scenario: ${item.scenario}`);
      lines.push(
        "Zones & slots:\n" +
          item.zones
            .flatMap((z) =>
              z.slots.map((s) => `- ${z.name} / ${s.label}: accepted=${s.accepted.join("/")} (${s.why})`),
            )
            .join("\n"),
      );
      lines.push(`Explanation: ${item.explanation}`);
      break;
    case "pbq.terminal":
      lines.push(`Scenario: ${item.scenario}`);
      lines.push(`Required commands: ${item.requiredCommands.join(", ") || "(none)"}`);
      lines.push(`Explanation: ${item.explanation}`);
      break;
    case "pbq.hotspot":
      lines.push(`Scenario: ${item.scenario}`);
      lines.push(
        "Hotspots:\n" +
          item.hotspots.map((h) => `- Pin ${h.marker}: accepted=${h.accepted.join("/")} (${h.why})`).join("\n"),
      );
      lines.push(`Explanation: ${item.explanation}`);
      break;
  }

  if (lastGrade) {
    lines.push(
      `Learner's latest attempt: ${lastGrade.correct ? "Correct" : "Incorrect"} (${Math.round(lastGrade.score * 100)}%)`,
    );
  }
  if (lastResponse) {
    lines.push(`Learner's submitted response: ${JSON.stringify(lastResponse)}`);
  }

  return lines.join("\n");
}

export function TutorDrawer({
  item,
  aiConfig,
  lastGrade,
  lastResponse,
  onOpenSettings,
}: {
  item: Item;
  aiConfig: AIConfig;
  lastGrade?: Grade | null;
  lastResponse?: AnyResponse | null;
  onOpenSettings: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState("");
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (aiConfig.noAiMode) {
    return null;
  }

  const providerId = aiConfig.activeProviderId;

  const send = async () => {
    if (!providerId || !question.trim()) return;
    const q = question.trim();
    const priorMessages = messages;
    setQuestion("");
    setError(null);
    const nextHistory: ChatMsg[] = [...priorMessages, { role: "user", text: q }];
    setMessages(nextHistory);
    setBusy(true);
    try {
      const provider = buildProvider(providerId, aiConfig);
      const reply = await askTutor(provider, {
        contextTitle: `${TYPE_LABEL[item.type]} · Objective ${item.objectives.join(", ")}`,
        contextSummary: summarizeItemForTutor(item, lastGrade, lastResponse),
        question: q,
        history: priorMessages.map((m) => ({ role: m.role, text: m.text })),
      });
      setMessages([...nextHistory, { role: "tutor", text: reply.reply, takeaway: reply.keyTakeaway }]);
    } catch (err) {
      setMessages(priorMessages);
      setQuestion(q);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="tutor-drawer">
      <div>
        <Button
          variant="quiet"
          size="sm"
          aria-expanded={open}
          icon={open ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />}
          onClick={() => setOpen((o) => !o)}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <MessageIcon size={14} />
            <span>{open ? "Hide AI tutor" : "Ask AI tutor about this question"}</span>
          </span>
        </Button>
      </div>

      {open && (
        <div className="tutor-body">
          {!providerId ? (
            <div className="tutor-connect-cta">
              <span className="k-muted-text">Connect an AI provider to ask follow-up questions about this item.</span>
              <Button variant="secondary" size="sm" icon={<GearIcon size={13} />} onClick={onOpenSettings}>
                Connect AI
              </Button>
            </div>
          ) : (
            <>
              {messages.length > 0 && (
                <div className="tutor-messages">
                  {messages.map((m, i) => (
                    <div key={i} className={`tutor-msg tutor-msg-${m.role}`}>
                      <strong>{m.role === "user" ? "You" : `Tutor (${providerId})`}</strong>
                      <p>{m.text}</p>
                      {m.takeaway && <small className="k-muted-text">Takeaway: {m.takeaway}</small>}
                    </div>
                  ))}
                </div>
              )}
              {error && (
                <p className="k-errors" role="alert">
                  {error}
                </p>
              )}
              <form
                className="report-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void send();
                }}
              >
                <input
                  aria-label="Ask AI Tutor"
                  placeholder="Ask why a distractor is wrong, or ask for another example…"
                  value={question}
                  disabled={busy}
                  onChange={(e) => setQuestion(e.target.value)}
                />
                <Button type="submit" variant="primary" size="sm" disabled={busy || !question.trim()}>
                  {busy ? "Thinking…" : "Ask"}
                </Button>
              </form>
            </>
          )}
        </div>
      )}
    </section>
  );
}
