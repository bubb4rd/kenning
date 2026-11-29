import { useState } from "react";
import { askTutor, type AIConfig } from "@kenning/ai";
import { TYPE_LABEL, type Item } from "@kenning/core";
import { buildProvider } from "./aiRuntime.ts";

interface ChatMsg {
  role: "user" | "tutor";
  text: string;
  takeaway?: string;
}

function summarizeItemForTutor(item: Item): string {
  const base = `Type: ${TYPE_LABEL[item.type]} | Objectives: ${item.objectives.join(", ")} | Concepts: ${item.concepts.join(", ")}`;
  switch (item.type) {
    case "mcq.single":
    case "mcq.multi":
      return `${base}\nQuestion: ${item.stem}\nExplanation: ${item.explanation}`;
    case "tf":
      return `${base}\nStatement: ${item.statement}\nExplanation: ${item.explanation}`;
    case "flashcard":
      return `${base}\nFront: ${item.front}\nBack: ${item.back}`;
    case "short_answer":
      return `${base}\nPrompt: ${item.prompt}\nExplanation: ${item.explanation}`;
    case "matching":
    case "ordering":
      return `${base}\nPrompt: ${item.prompt}\nExplanation: ${item.explanation}`;
    case "pbq.firewall":
    case "pbq.config":
    case "pbq.log":
    case "pbq.topology":
    case "pbq.terminal":
    case "pbq.hotspot":
      return `${base}\nScenario: ${item.scenario}\nExplanation: ${item.explanation}`;
  }
}

export function TutorDrawer({
  item,
  aiConfig,
  onOpenSettings,
}: {
  item: Item;
  aiConfig: AIConfig;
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
    setQuestion("");
    setError(null);
    const nextHistory: ChatMsg[] = [...messages, { role: "user", text: q }];
    setMessages(nextHistory);
    setBusy(true);
    try {
      const provider = buildProvider(providerId, aiConfig);
      const reply = await askTutor(provider, {
        contextTitle: `${TYPE_LABEL[item.type]} · Objective ${item.objectives.join(", ")}`,
        contextSummary: summarizeItemForTutor(item),
        question: q,
        history: messages.map((m) => ({ role: m.role, text: m.text })),
      });
      setMessages([...nextHistory, { role: "tutor", text: reply.reply, takeaway: reply.keyTakeaway }]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="tutor-drawer">
      <div className="tutor-head">
        <button type="button" className="report-trigger" onClick={() => setOpen((o) => !o)}>
          {open ? "▾ Hide AI Tutor" : "▸ Ask AI Tutor about this question"}
        </button>
      </div>

      {open && (
        <div className="tutor-body">
          {!providerId ? (
            <div className="tutor-connect-cta">
              <span className="k-muted-text">Connect an AI provider to ask follow-up questions about this item.</span>
              <button type="button" onClick={onOpenSettings}>
                Connect AI
              </button>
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
                <button type="submit" disabled={busy || !question.trim()}>
                  {busy ? "Thinking…" : "Ask"}
                </button>
              </form>
            </>
          )}
        </div>
      )}
    </section>
  );
}
