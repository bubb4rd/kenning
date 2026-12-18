import { useMemo, useState } from "react";
import { checkItem, Item, itemPrompt, normalizeObjectiveId, type Pack } from "@kenning/core";
import type { Repository } from "@kenning/storage";
import { AlertCircleIcon, Button, CheckCircleIcon, ItemView, PlusIcon, Select, useToast } from "@kenning/ui";
import { objectiveGroups } from "./pickerOptions.tsx";

const FIELD_NAMES: Record<string, string> = {
  stem: "Question",
  statement: "Statement",
  prompt: "Prompt",
  front: "Card front",
  back: "Card back",
  accepted: "Accepted answers",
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

type EditableType =
  | "mcq.single"
  | "mcq.multi"
  | "tf"
  | "flashcard"
  | "short_answer"
  | "matching"
  | "ordering"
  | "pbq.config";

const EDITABLE_SET = new Set<string>([
  "mcq.single",
  "mcq.multi",
  "tf",
  "flashcard",
  "short_answer",
  "matching",
  "ordering",
  "pbq.config",
]);

const TYPE_OPTIONS: Array<{ label: string; options: Array<{ value: EditableType; label: string }> }> = [
  {
    label: "Questions",
    options: [
      { value: "mcq.single", label: "Multiple choice (single answer)" },
      { value: "mcq.multi", label: "Multiple response (Choose 2+)" },
      { value: "tf", label: "True / False (practice only)" },
      { value: "flashcard", label: "Flashcard (front / back)" },
      { value: "short_answer", label: "Short answer" },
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

const CHOICE_IDS = ["a", "b", "c", "d", "e", "f"];

const DEFAULT_CHOICES = () => [
  { id: "a", text: "", why: "" },
  { id: "b", text: "", why: "" },
  { id: "c", text: "", why: "" },
  { id: "d", text: "", why: "" },
];

const DEFAULT_PAIRS = () => [
  { left: "", right: "" },
  { left: "", right: "" },
  { left: "", right: "" },
];

const DEFAULT_CONFIG_FIELDS = () => [
  { label: "", optionsCsv: "", accepted: "", why: "" },
  { label: "", optionsCsv: "", accepted: "", why: "" },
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
  const { pushError } = useToast();

  const [editingItemId, setEditingItemId] = useState<string>("__new__");
  const [type, setType] = useState<EditableType>("mcq.single");
  const [objectiveId, setObjectiveId] = useState(exam.objectives[0]?.id ?? "");
  const [saving, setSaving] = useState(false);
  const [difficulty, setDifficulty] = useState(0.45);
  const [stem, setStem] = useState("");
  const [explanation, setExplanation] = useState("");

  const [choices, setChoices] = useState(DEFAULT_CHOICES);
  const [singleAnswer, setSingleAnswer] = useState("a");
  const [multiAnswers, setMultiAnswers] = useState<string[]>(["a", "b"]);

  const [tfAnswer, setTfAnswer] = useState(true);

  const [flashcardBack, setFlashcardBack] = useState("");
  const [shortAcceptedCsv, setShortAcceptedCsv] = useState("");
  const [shortPlaceholder, setShortPlaceholder] = useState("");

  const [pairs, setPairs] = useState(DEFAULT_PAIRS);

  const [stepsText, setStepsText] = useState("");

  const [panelTitle, setPanelTitle] = useState("Configuration Settings");
  const [configFields, setConfigFields] = useState(DEFAULT_CONFIG_FIELDS);

  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const editableItems = useMemo(
    () =>
      pack.items.filter(
        (it) =>
          EDITABLE_SET.has(it.type) &&
          it.objectives.some((ref) => normalizeObjectiveId(exam, ref) !== null),
      ),
    [pack.items, exam],
  );

  const resetFormFields = () => {
    setStem("");
    setExplanation("");
    setChoices(DEFAULT_CHOICES());
    setSingleAnswer("a");
    setMultiAnswers(["a", "b"]);
    setTfAnswer(true);
    setFlashcardBack("");
    setShortAcceptedCsv("");
    setShortPlaceholder("");
    setPairs(DEFAULT_PAIRS());
    setStepsText("");
    setPanelTitle("Configuration Settings");
    setConfigFields(DEFAULT_CONFIG_FIELDS());
  };

  const loadItemIntoEditor = (selectedId: string) => {
    setEditingItemId(selectedId);
    setError(null);
    setStatus(null);
    if (selectedId === "__new__") {
      resetFormFields();
      return;
    }
    const existing = pack.items.find((i) => i.id === selectedId);
    if (!existing || !EDITABLE_SET.has(existing.type)) return;
    resetFormFields();
    setType(existing.type as EditableType);
    const matchedObj = existing.objectives.map((r) => normalizeObjectiveId(exam, r)).find(Boolean);
    if (matchedObj) setObjectiveId(matchedObj);
    setDifficulty(existing.difficulty);
    setExplanation(existing.explanation);

    switch (existing.type) {
      case "mcq.single":
        setStem(existing.stem);
        setChoices(existing.choices.map((c) => ({ id: c.id, text: c.text, why: c.why })));
        setSingleAnswer(existing.answer);
        break;
      case "mcq.multi":
        setStem(existing.stem);
        setChoices(existing.choices.map((c) => ({ id: c.id, text: c.text, why: c.why })));
        setMultiAnswers(existing.answers);
        break;
      case "tf":
        setStem(existing.statement);
        setTfAnswer(existing.answer);
        break;
      case "flashcard":
        setStem(existing.front);
        setFlashcardBack(existing.back);
        break;
      case "short_answer":
        setStem(existing.prompt);
        setShortAcceptedCsv(existing.accepted.join(", "));
        setShortPlaceholder(existing.placeholder ?? "");
        break;
      case "matching": {
        setStem(existing.prompt);
        const rightById = new Map(existing.right.map((r) => [r.id, r.text]));
        setPairs(
          existing.left.map((l) => ({
            left: l.text,
            right: rightById.get(existing.pairs[l.id] ?? "") ?? "",
          })),
        );
        break;
      }
      case "ordering": {
        setStem(existing.prompt);
        const stepById = new Map(existing.steps.map((s) => [s.id, s.text]));
        setStepsText(existing.correctOrder.map((id) => stepById.get(id) ?? "").filter(Boolean).join("\n"));
        break;
      }
      case "pbq.config":
        setStem(existing.scenario);
        setPanelTitle(existing.panelTitle);
        setConfigFields(
          existing.fields.map((f) => ({
            label: f.label,
            optionsCsv: f.options.join(", "),
            accepted: f.accepted.join(", "),
            why: f.why,
          })),
        );
        break;
    }
  };

  const buildCandidate = (idOverride?: string): unknown => {
    const now = new Date().toISOString();
    const editingExisting = editingItemId !== "__new__" ? pack.items.find((i) => i.id === editingItemId) : undefined;
    const id =
      idOverride ??
      editingExisting?.id ??
      `manual-${type.replace(".", "-")}-${slugify(stem)}-${Date.now().toString(36).slice(-4)}`;
    const base = {
      id,
      objectives: [qualifyObj(objectiveId)],
      concepts: editingExisting?.concepts.length ? editingExisting.concepts : ["manual"],
      difficulty,
      provenance: {
        origin: "personal_upload" as const,
        method: "human" as const,
        sourceRef: { title: "Manual editor" },
        provider: null,
        packVersion: `${pack.id}@${pack.version}`,
        createdAt: editingExisting?.provenance.createdAt ?? now,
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
      case "flashcard":
        return {
          ...base,
          type: "flashcard",
          front: stem.trim(),
          back: flashcardBack.trim(),
        };
      case "short_answer":
        return {
          ...base,
          type: "short_answer",
          prompt: stem.trim(),
          accepted: shortAcceptedCsv
            .split(",")
            .map((a) => a.trim())
            .filter(Boolean),
          ...(shortPlaceholder.trim() ? { placeholder: shortPlaceholder.trim() } : {}),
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
    if (saving) return;
    setError(null);
    setStatus(null);
    const candidate = buildCandidate();
    const parsed = Item.safeParse(candidate);
    if (!parsed.success) {
      const friendly = [...new Set(parsed.error.issues.map((i) => describeIssue(i.path, i.message)))];
      setError(friendly.join(" · "));
      return;
    }
    const issues = checkItem(parsed.data);
    if (issues.length > 0) {
      setError(issues.map((i) => i.message).join(" · "));
      return;
    }
    setSaving(true);
    try {
      const isEdit = editingItemId !== "__new__" && pack.items.some((i) => i.id === parsed.data.id);
      const nextItems = isEdit
        ? pack.items.map((i) => (i.id === parsed.data.id ? parsed.data : i))
        : [...pack.items, parsed.data];
      const updated: Pack = { ...pack, items: nextItems };
      await repo.upsertPack(updated);
      await onPackUpdated(updated, parsed.data.id);
      setStatus(
        isEdit
          ? `Updated "${parsed.data.id}" in ${pack.title}.`
          : `Saved "${parsed.data.id}" to ${pack.title} (Personal Upload · Human-authored).`,
      );
      if (!isEdit) {
        resetFormFields();
      }
    } catch (err) {
      const toastId = pushError(err, { id: "author-save-error", action: "Saving question" });
      if (!toastId) {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setSaving(false);
    }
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
  }, [
    editingItemId,
    type,
    objectiveId,
    difficulty,
    stem,
    explanation,
    choices,
    singleAnswer,
    multiAnswers,
    tfAnswer,
    flashcardBack,
    shortAcceptedCsv,
    shortPlaceholder,
    pairs,
    stepsText,
    panelTitle,
    configFields,
  ]);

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
      <section className="sheet form-stack author-form">
        <label className="field-label">
          <span>Edit existing or create new</span>
          <Select
            aria-label="Edit existing or create new"
            value={editingItemId}
            onChange={loadItemIntoEditor}
            options={[
              { value: "__new__", label: "New question" },
              ...editableItems.map((it) => {
                const prompt = itemPrompt(it);
                const short = prompt.length > 72 ? `${prompt.slice(0, 72)}…` : prompt;
                return { value: it.id, label: `${it.id} — ${short}` };
              }),
            ]}
          />
        </label>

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
        </div>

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

        <label className="field-label">
          <span>
            {type === "tf"
              ? "Statement"
              : type === "flashcard"
                ? "Card front"
                : type === "short_answer" || type === "matching" || type === "ordering"
                  ? "Prompt"
                  : type.startsWith("pbq")
                    ? "Scenario"
                    : "Question"}
          </span>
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
                {choices.length > 2 && (
                  <Button
                    variant="quiet"
                    size="sm"
                    aria-label={`Remove choice ${c.id.toUpperCase()}`}
                    onClick={() => {
                      const removedId = c.id;
                      setChoices((prev) => {
                        const next = prev.filter((_, j) => j !== idx);
                        if (singleAnswer === removedId && next[0]) setSingleAnswer(next[0].id);
                        return next;
                      });
                      setMultiAnswers((prev) => prev.filter((x) => x !== removedId));
                    }}
                  >
                    Remove
                  </Button>
                )}
              </div>
            ))}
            {choices.length < CHOICE_IDS.length && (
              <div>
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<PlusIcon size={13} />}
                  onClick={() => {
                    const nextId = CHOICE_IDS.find((id) => !choices.some((c) => c.id === id));
                    if (nextId) setChoices((prev) => [...prev, { id: nextId, text: "", why: "" }]);
                  }}
                >
                  Add choice
                </Button>
              </div>
            )}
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

        {type === "flashcard" && (
          <label className="field-label">
            <span>Card back</span>
            <textarea
              rows={3}
              value={flashcardBack}
              onChange={(e) => setFlashcardBack(e.target.value)}
              placeholder="Write the concise answer shown when flipped…"
            />
          </label>
        )}

        {type === "short_answer" && (
          <div className="form-grid-2">
            <label className="field-label">
              <span>Accepted answers (comma-separated)</span>
              <input
                value={shortAcceptedCsv}
                onChange={(e) => setShortAcceptedCsv(e.target.value)}
                placeholder="e.g. 443, TCP 443, port 443"
              />
            </label>
            <label className="field-label">
              <span>Placeholder (optional)</span>
              <input
                value={shortPlaceholder}
                onChange={(e) => setShortPlaceholder(e.target.value)}
                placeholder="e.g. Enter port number"
              />
            </label>
          </div>
        )}

        {type === "matching" && (
          <div className="editor-choices">
            <strong>Matching pairs (Term to match)</strong>
            {pairs.map((p, idx) => (
              <div key={idx} className="form-grid-2" style={{ alignItems: "center" }}>
                <input
                  placeholder={`Left item ${idx + 1}`}
                  value={p.left}
                  onChange={(e) =>
                    setPairs((prev) => prev.map((x, j) => (j === idx ? { ...x, left: e.target.value } : x)))
                  }
                />
                <div style={{ display: "flex", gap: 6, minWidth: 0 }}>
                  <input
                    style={{ flex: 1, minWidth: 0 }}
                    placeholder={`Matching right item ${idx + 1}`}
                    value={p.right}
                    onChange={(e) =>
                      setPairs((prev) => prev.map((x, j) => (j === idx ? { ...x, right: e.target.value } : x)))
                    }
                  />
                  {pairs.length > 2 && (
                    <Button
                      variant="quiet"
                      size="sm"
                      aria-label={`Remove pair ${idx + 1}`}
                      onClick={() => setPairs((prev) => prev.filter((_, j) => j !== idx))}
                    >
                      Remove
                    </Button>
                  )}
                </div>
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
                  <div style={{ display: "flex", gap: 6, minWidth: 0 }}>
                    <input
                      style={{ flex: 1, minWidth: 0 }}
                      placeholder="Why this setting is required…"
                      value={f.why}
                      onChange={(e) =>
                        setConfigFields((prev) => prev.map((x, j) => (j === idx ? { ...x, why: e.target.value } : x)))
                      }
                    />
                    {configFields.length > 1 && (
                      <Button
                        variant="quiet"
                        size="sm"
                        aria-label={`Remove field ${idx + 1}`}
                        onClick={() => setConfigFields((prev) => prev.filter((_, j) => j !== idx))}
                      >
                        Remove
                      </Button>
                    )}
                  </div>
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
            disabled={preview.problems.length > 0 || saving}
            onClick={() => void handleSave()}
          >
            {saving ? "Saving…" : editingItemId !== "__new__" ? "Update question" : "Save question"}
          </Button>
          {editingItemId !== "__new__" && (
            <Button variant="secondary" onClick={() => loadItemIntoEditor("__new__")}>
              New question
            </Button>
          )}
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
