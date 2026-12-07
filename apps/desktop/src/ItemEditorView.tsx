import { useMemo, useState } from "react";
import { checkItem, Item, type Pack } from "@kenning/core";
import type { Repository } from "@kenning/storage";
import { AlertCircleIcon, Button, CheckCircleIcon, ItemView, PlusIcon, Select } from "@kenning/ui";
import { objectiveGroups } from "./pickerOptions.tsx";

const FIELD_NAMES: Record<string, string> = {
  stem: "Question",
  statement: "Statement",
  prompt: "Prompt",
  scenario: "Scenario",
  choices: "Choices",
  answer: "Correct answer",
  answers: "Correct answers",
  left: "Matching pairs",
  right: "Matching pairs",
  pairs: "Matching pairs",
  steps: "Steps",
  correctOrder: "Steps",
  fields: "Setting fields",
  panelTitle: "Panel title",
  explanation: "Explanation",
};

const FIELD_ORDER = Object.keys(FIELD_NAMES);

function describeIssue(path: PropertyKey[], message: string): string {
  const field = FIELD_NAMES[String(path[0] ?? "")] ?? "This question";
  if (/is not a choice id/i.test(message)) return "Mark a filled-in choice as correct";
  // Nested parts name the row: choices[1].why becomes "Choice B: say why it's right or wrong".
  if (path[0] === "choices" && typeof path[1] === "number" && path[2] === "why") {
    return `Choice ${String.fromCharCode(65 + path[1])}: say why it's right or wrong`;
  }
  if (path[0] === "fields" && typeof path[1] === "number" && path.length > 2) {
    return `Setting field ${path[1] + 1}: ${String(path[2])} is missing`;
  }
  if (/at least 1 character|too_small.*string|>=1 characters/i.test(message) || /Too small: expected string/i.test(message)) {
    return `${field} is empty`;
  }
  const min = message.match(/(?:at least|>=)\s*(\d+)/);
  if (min && /array|element|item/i.test(message)) return `${field}: add at least ${min[1]}`;
  return `${field}: ${message.charAt(0).toLowerCase()}${message.slice(1)}`;
}

type EditableType = "mcq.single" | "mcq.multi" | "tf" | "matching" | "ordering" | "pbq.config";

const TYPE_OPTIONS: Array<{ label: string; options: Array<{ value: EditableType; label: string }> }> = [
  {
    label: "Questions",
    options: [
      { value: "mcq.single", label: "Multiple choice (single answer)" },
      { value: "mcq.multi", label: "Multiple response (Choose 2+)" },
      { value: "tf", label: "True / False (practice only)" },
    ],
  },
  {
    label: "Performance-based",
    options: [
      { value: "matching", label: "Matching" },
      { value: "ordering", label: "Ordering" },
      { value: "pbq.config", label: "Configuration panel" },
    ],
  },
];

function slugify(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "custom"
  );
}

export function ItemEditorView({
  pack,
  examCode,
  repo,
  onPackUpdated,
}: {
  pack: Pack;
  examCode: string;
  repo: Repository;
  onPackUpdated: (pack: Pack, createdItemId: string) => Promise<void>;
}) {
  const exam = pack.exams.find((e) => e.code === examCode) ?? pack.exams[0]!;
  const qualifyObj = (objId: string) => (pack.exams.length > 1 ? `${exam.code}:${objId}` : objId);

  const [type, setType] = useState<EditableType>("mcq.single");
  const [objectiveId, setObjectiveId] = useState(exam.objectives[0]!.id);
  const [difficulty, setDifficulty] = useState(0.45);
  const [stem, setStem] = useState("");
  const [explanation, setExplanation] = useState("");

  const [choices, setChoices] = useState([
    { id: "a", text: "", why: "" },
    { id: "b", text: "", why: "" },
    { id: "c", text: "", why: "" },
    { id: "d", text: "", why: "" },
  ]);
  const [singleAnswer, setSingleAnswer] = useState("a");
  const [multiAnswers, setMultiAnswers] = useState<string[]>(["a", "b"]);

  const [tfAnswer, setTfAnswer] = useState(true);

  const [pairs, setPairs] = useState([
    { left: "", right: "" },
    { left: "", right: "" },
    { left: "", right: "" },
  ]);

  const [stepsText, setStepsText] = useState("");

  const [panelTitle, setPanelTitle] = useState("Configuration Settings");
  const [configFields, setConfigFields] = useState([
    { label: "", optionsCsv: "", accepted: "", why: "" },
    { label: "", optionsCsv: "", accepted: "", why: "" },
  ]);

  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const buildCandidate = (idOverride?: string): unknown => {
    const now = new Date().toISOString();
    const id = idOverride ?? `manual-${type.replace(".", "-")}-${slugify(stem)}-${Date.now().toString(36).slice(-4)}`;
    const base = {
      id,
      objectives: [qualifyObj(objectiveId)],
      concepts: ["manual"],
      difficulty,
      provenance: {
        origin: "personal_upload" as const,
        method: "human" as const,
        sourceRef: { title: "Manual editor" },
        provider: null,
        packVersion: `${pack.id}@${pack.version}`,
        createdAt: now,
      },
      explanation: explanation.trim(),
    };

    switch (type) {
      case "mcq.single":
        return {
          ...base,
          type: "mcq.single",
          stem: stem.trim(),
          choices: choices.filter((c) => c.text.trim()).map((c) => ({
            id: c.id,
            text: c.text.trim(),
            why: c.why.trim(),
          })),
          answer: singleAnswer,
        };
      case "mcq.multi":
        return {
          ...base,
          type: "mcq.multi",
          stem: stem.trim(),
          choices: choices.filter((c) => c.text.trim()).map((c) => ({
            id: c.id,
            text: c.text.trim(),
            why: c.why.trim(),
          })),
          answers: multiAnswers,
        };
      case "tf":
        return {
          ...base,
          type: "tf",
          statement: stem.trim(),
          answer: tfAnswer,
        };
      case "matching": {
        const clean = pairs.filter((p) => p.left.trim() && p.right.trim());
        const left = clean.map((p, i) => ({ id: `l${i + 1}`, text: p.left.trim() }));
        const rightOrdered = clean.map((p, i) => ({ id: `r${i + 1}`, text: p.right.trim() }));
        const right = rightOrdered.length > 1 ? [...rightOrdered.slice(1), rightOrdered[0]!] : rightOrdered;
        const pairMap: Record<string, string> = {};
        clean.forEach((_, i) => {
          pairMap[`l${i + 1}`] = `r${i + 1}`;
        });
        return { ...base, type: "matching", prompt: stem.trim(), left, right, pairs: pairMap };
      }
      case "ordering": {
        const lines = stepsText
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        const ordered = lines.map((text, i) => ({ id: `s${i + 1}`, text }));
        const correctOrder = ordered.map((s) => s.id);
        const steps = ordered.length > 1 ? [...ordered.slice(1), ordered[0]!] : ordered;
        return { ...base, type: "ordering", prompt: stem.trim(), steps, correctOrder };
      }
      case "pbq.config": {
        const fields = configFields
          .filter((f) => f.label.trim())
          .map((f, i) => ({
            id: `f${i + 1}`,
            label: f.label.trim(),
            options: f.optionsCsv
              .split(",")
              .map((o) => o.trim())
              .filter(Boolean),
            accepted: f.accepted
              .split(",")
              .map((a) => a.trim())
              .filter(Boolean),
            why: f.why.trim(),
          }));
        return { ...base, type: "pbq.config", scenario: stem.trim(), panelTitle: panelTitle.trim(), fields };
      }
    }
  };

  const handleSave = async () => {
    setError(null);
    setStatus(null);
    const candidate = buildCandidate();
    const parsed = Item.safeParse(candidate);
    if (!parsed.success) {
      setError(parsed.error.issues.map((i) => `${i.path.join(".") || "(item)"}: ${i.message}`).join(" · "));
      return;
    }
    const issues = checkItem(parsed.data);
    if (issues.length > 0) {
      setError(issues.map((i) => i.message).join(" · "));
      return;
    }
    const updated: Pack = { ...pack, items: [...pack.items, parsed.data] };
    await repo.upsertPack(updated);
    await onPackUpdated(updated, parsed.data.id);
    setStatus(`Saved "${parsed.data.id}" to ${pack.title} (Personal Upload · Human-authored).`);
    setStem("");
    setExplanation("");
  };

  // Validate as the author types, so the save button is never a surprise.
  const preview = useMemo(() => {
    const candidate = buildCandidate("preview");
    const parsed = Item.safeParse(candidate);
    if (!parsed.success) {
      // Follow the form's order, top to bottom.
      const rank = (p: PropertyKey[]) => {
        const i = FIELD_ORDER.indexOf(String(p[0] ?? ""));
        return i === -1 ? FIELD_ORDER.length : i;
      };
      const issues = [...parsed.error.issues].sort((a, b) => rank(a.path) - rank(b.path));
      const problems = [...new Set(issues.map((i) => describeIssue(i.path, i.message)))];
      return { item: null, problems };
    }
    return { item: parsed.data, problems: checkItem(parsed.data).map((i) => i.message) };
    // buildCandidate reads every field below; listing them keeps the preview in step.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type, objectiveId, difficulty, stem, explanation, choices, singleAnswer, multiAnswers, tfAnswer, pairs, stepsText, panelTitle, configFields]);

  return (
    <div className="stack-page">
      <header className="screen-head">
        <div>
          <h1 className="screen-title">Write a question</h1>
          <p className="screen-sub">
            Adds to {pack.title}, marked as written by you. The preview shows it the way a learner will.
          </p>
        </div>
      </header>

      {error && (
        <div className="pack-issues" role="alert">
          {error}
        </div>
      )}
      {status && (
        <div className="library-status" role="status">
          <CheckCircleIcon size={15} />
          <span>{status}</span>
        </div>
      )}

      <div className="author-layout">
      <section className="sheet form-stack">
        <div className="form-grid-2">
          <label className="field-label">
            <span>Item type</span>
            <Select aria-label="Item type" value={type} onChange={setType} options={TYPE_OPTIONS} />
          </label>

          <label className="field-label">
            <span>Objective ({exam.code})</span>
            <Select
              aria-label={`Objective (${exam.code})`}
              value={objectiveId}
              onChange={setObjectiveId}
              options={objectiveGroups(exam)}
            />
          </label>

          <label className="field-label">
            <span className="tabular">Difficulty ({Math.round(difficulty * 100)}%)</span>
            <input
              type="range"
              min={0.1}
              max={0.95}
              step={0.05}
              value={difficulty}
              onChange={(e) => setDifficulty(Number(e.target.value))}
            />
          </label>
        </div>

        <label className="field-label">
          <span>{type === "tf" ? "Statement" : type.startsWith("pbq") ? "Scenario" : "Question"}</span>
          <textarea
            rows={3}
            value={stem}
            onChange={(e) => setStem(e.target.value)}
            placeholder="Write an original scenario or statement…"
          />
        </label>

        {(type === "mcq.single" || type === "mcq.multi") && (
          <div className="editor-choices">
            <strong>Choices, with why each is right or wrong</strong>
            {choices.map((c, idx) => (
              <div key={c.id} className="editor-choice-row">
                {type === "mcq.single" ? (
                  <input
                    type="radio"
                    name="correctChoice"
                    aria-label={`Mark ${c.id} correct`}
                    checked={singleAnswer === c.id}
                    onChange={() => setSingleAnswer(c.id)}
                  />
                ) : (
                  <input
                    type="checkbox"
                    aria-label={`Mark ${c.id} correct`}
                    checked={multiAnswers.includes(c.id)}
                    onChange={() =>
                      setMultiAnswers((prev) =>
                        prev.includes(c.id) ? prev.filter((x) => x !== c.id) : [...prev, c.id],
                      )
                    }
                  />
                )}
                <input
                  placeholder={`Choice ${c.id.toUpperCase()} text`}
                  value={c.text}
                  onChange={(e) =>
                    setChoices((prev) => prev.map((x, j) => (j === idx ? { ...x, text: e.target.value } : x)))
                  }
                />
                <input
                  placeholder="Why right or wrong…"
                  value={c.why}
                  onChange={(e) =>
                    setChoices((prev) => prev.map((x, j) => (j === idx ? { ...x, why: e.target.value } : x)))
                  }
                />
              </div>
            ))}
          </div>
        )}

        {type === "tf" && (
          <fieldset className="radio-field">
            <legend>Correct answer</legend>
            <div className="radio-rows">
              {[true, false].map((answer) => (
                <label key={String(answer)} className={`check-row ${tfAnswer === answer ? "is-on" : ""}`}>
                  <input
                    type="radio"
                    name="tfCorrect"
                    checked={tfAnswer === answer}
                    onChange={() => setTfAnswer(answer)}
                  />
                  <span>{answer ? "True" : "False"}</span>
                </label>
              ))}
            </div>
          </fieldset>
        )}

        {type === "matching" && (
          <div className="editor-choices">
            <strong>Matching pairs (Term to match)</strong>
            {pairs.map((p, idx) => (
              <div key={idx} className="form-grid-2">
                <input
                  placeholder={`Left item ${idx + 1}`}
                  value={p.left}
                  onChange={(e) =>
                    setPairs((prev) => prev.map((x, j) => (j === idx ? { ...x, left: e.target.value } : x)))
                  }
                />
                <input
                  placeholder={`Matching right item ${idx + 1}`}
                  value={p.right}
                  onChange={(e) =>
                    setPairs((prev) => prev.map((x, j) => (j === idx ? { ...x, right: e.target.value } : x)))
                  }
                />
              </div>
            ))}
            <div>
              <Button
                variant="secondary"
                size="sm"
                icon={<PlusIcon size={13} />}
                onClick={() => setPairs((p) => [...p, { left: "", right: "" }])}
              >
                Add pair
              </Button>
            </div>
          </div>
        )}

        {type === "ordering" && (
          <label className="field-label">
            <span>Steps in correct order (one per line, at least 3; Kenning shuffles them automatically)</span>
            <textarea
              rows={5}
              value={stepsText}
              onChange={(e) => setStepsText(e.target.value)}
              placeholder={"Step 1\nStep 2\nStep 3\nStep 4"}
            />
          </label>
        )}

        {type === "pbq.config" && (
          <div className="editor-choices">
            <label className="field-label">
              <span>Panel title</span>
              <input value={panelTitle} onChange={(e) => setPanelTitle(e.target.value)} />
            </label>
            {configFields.map((f, idx) => (
              <div key={idx} className="editor-cfg-block">
                <div className="form-grid-2">
                  <input
                    placeholder={`Field ${idx + 1} label (e.g. Encryption)`}
                    value={f.label}
                    onChange={(e) =>
                      setConfigFields((prev) => prev.map((x, j) => (j === idx ? { ...x, label: e.target.value } : x)))
                    }
                  />
                  <input
                    placeholder="Options (comma-separated)"
                    value={f.optionsCsv}
                    onChange={(e) =>
                      setConfigFields((prev) =>
                        prev.map((x, j) => (j === idx ? { ...x, optionsCsv: e.target.value } : x)),
                      )
                    }
                  />
                </div>
                <div className="form-grid-2">
                  <input
                    placeholder="Accepted option(s) (comma-separated)"
                    value={f.accepted}
                    onChange={(e) =>
                      setConfigFields((prev) =>
                        prev.map((x, j) => (j === idx ? { ...x, accepted: e.target.value } : x)),
                      )
                    }
                  />
                  <input
                    placeholder="Why this setting is required…"
                    value={f.why}
                    onChange={(e) =>
                      setConfigFields((prev) => prev.map((x, j) => (j === idx ? { ...x, why: e.target.value } : x)))
                    }
                  />
                </div>
              </div>
            ))}
            <div>
              <Button
                variant="secondary"
                size="sm"
                icon={<PlusIcon size={13} />}
                onClick={() => setConfigFields((prev) => [...prev, { label: "", optionsCsv: "", accepted: "", why: "" }])}
              >
                Add setting field
              </Button>
            </div>
          </div>
        )}

        <label className="field-label">
          <span>Overall explanation (shown after answering)</span>
          <textarea
            rows={2}
            value={explanation}
            onChange={(e) => setExplanation(e.target.value)}
            placeholder="Explain why the answer works and what misconception to avoid…"
          />
        </label>

        <div className="form-actions">
          <Button
            variant="primary"
            icon={<CheckCircleIcon size={14} />}
            disabled={preview.problems.length > 0}
            onClick={() => void handleSave()}
          >
            Save question
          </Button>
        </div>
      </section>

      <aside className="author-preview" aria-label="Learner preview">
        <div className={`author-check ${preview.problems.length === 0 ? "is-ready" : ""}`} role="status">
          {preview.problems.length === 0 ? (
            <p>
              <CheckCircleIcon size={14} /> Ready to save
            </p>
          ) : (
            <>
              <p>
                <AlertCircleIcon size={14} /> Still needed
              </p>
              <ul>
                {preview.problems.slice(0, 6).map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
            </>
          )}
        </div>
        {preview.item ? (
          <ItemView key={JSON.stringify(preview.item)} item={preview.item} onGraded={() => undefined} />
        ) : (
          <p className="author-preview-empty">The preview appears once the question has the parts above.</p>
        )}
      </aside>
      </div>
    </div>
  );
}
