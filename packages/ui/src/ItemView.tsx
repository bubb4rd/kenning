import { useState } from "react";
import {
  grade as gradeItem,
  isResponseAnswered,
  runTerminalCommand,
  TYPE_LABEL,
  type AnyResponse,
  type FirewallRule,
  type Grade,
  type Item,
  type ItemOf,
  type ResponseFor,
} from "@kenning/core";
import { EMPTY_RULE, FirewallEditor } from "./FirewallEditor.tsx";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckCircleIcon,
  CheckIcon,
  GripIcon,
  RefreshIcon,
  TerminalIcon,
  XCircleIcon,
} from "./Icons.tsx";
import { ProvenanceBadge } from "./ProvenanceBadge.tsx";

export type ItemViewMode = "practice" | "exam" | "review";

export interface ItemViewProps {
  item: Item;
  mode?: ItemViewMode;
  /** Controlled response for exam and review modes. */
  response?: AnyResponse;
  /** Called whenever the user changes their response in exam mode. */
  onResponseChange?: (response: AnyResponse) => void;
  /** External grade for review mode. */
  grade?: Grade | null;
  /** Called in practice mode when the user submits an answer. */
  onGraded?: (g: Grade, response: AnyResponse) => void;
}

type BodyProps<T extends Item["type"]> = {
  item: ItemOf<T>;
  mode: ItemViewMode;
  value: ResponseFor<T> | undefined;
  onChange: (r: ResponseFor<T>) => void;
  grade: Extract<Grade, { type: T }> | null;
  submit: (r: ResponseFor<T>) => void;
};

/**
 * Renders any item in practice (immediate feedback), exam (no feedback until submit),
 * or review (locked with grade + explanations) mode.
 */
export function ItemView({
  item,
  mode = "practice",
  response,
  onResponseChange,
  grade: externalGrade,
  onGraded,
}: ItemViewProps) {
  const [practiceGrade, setPracticeGrade] = useState<Grade | null>(null);
  const [practiceResponse, setPracticeResponse] = useState<AnyResponse | undefined>(undefined);
  const [attempt, setAttempt] = useState(0);

  const activeGrade = mode === "practice" ? practiceGrade : mode === "review" ? (externalGrade ?? null) : null;
  const activeResponse = mode === "practice" ? practiceResponse : response;

  const handleChange = (next: AnyResponse) => {
    if (mode === "practice") {
      setPracticeResponse(next);
    } else if (mode === "exam") {
      onResponseChange?.(next);
    }
  };

  const handleSubmit = (r: AnyResponse) => {
    const g = gradeItem(item as never, r as never);
    setPracticeResponse(r);
    setPracticeGrade(g);
    onGraded?.(g, r);
  };

  const retry = () => {
    setPracticeGrade(null);
    setPracticeResponse(undefined);
    setAttempt((a) => a + 1);
  };

  const unansweredInReview = mode === "review" && !isResponseAnswered(item, activeResponse);

  return (
    <article className="k-item" aria-labelledby={`item-${item.id}-type`}>
      <header className="k-item-head">
        <span id={`item-${item.id}-type`} className="k-type">
          {TYPE_LABEL[item.type]}
        </span>
        {mode !== "exam" && (
          <span className="k-objectives tabular">Objective {item.objectives.join(", ")}</span>
        )}
        <ProvenanceBadge provenance={item.provenance} />
      </header>

      <Body
        key={`${item.id}-${attempt}`}
        item={item}
        mode={mode}
        value={activeResponse}
        onChange={handleChange}
        grade={activeGrade}
        submit={handleSubmit}
      />

      {activeGrade && (
        <section className={`k-feedback ${activeGrade.correct ? "k-correct" : "k-incorrect"}`} aria-live="polite">
          <div className="k-feedback-head">
            <span className="k-feedback-title">
              {activeGrade.correct ? <CheckCircleIcon size={16} /> : <XCircleIcon size={16} />}
              <span>
                {activeGrade.correct
                  ? "Correct"
                  : unansweredInReview
                    ? "Unanswered · 0%"
                    : `Not quite · ${Math.round(activeGrade.score * 100)}%`}
              </span>
            </span>
            {mode === "practice" && (
              <button type="button" className="k-btn k-btn-secondary k-btn-sm" onClick={retry}>
                <RefreshIcon size={13} />
                <span>Try again</span>
              </button>
            )}
          </div>
          <p className="k-feedback-copy">{item.explanation}</p>
          {item.provenance.sourceRef && (
            <p className="k-feedback-source">
              <span className="k-feedback-source-label">Reference:</span>{" "}
              {item.provenance.sourceRef.url ? (
                <a href={item.provenance.sourceRef.url} target="_blank" rel="noreferrer">
                  {item.provenance.sourceRef.title}
                </a>
              ) : (
                <span>{item.provenance.sourceRef.title}</span>
              )}
              {item.provenance.sourceRef.publisher && (
                <span className="k-feedback-source-pub"> · {item.provenance.sourceRef.publisher}</span>
              )}
            </p>
          )}
        </section>
      )}
    </article>
  );
}

function Body({
  item,
  mode,
  value,
  onChange,
  grade,
  submit,
}: {
  item: Item;
  mode: ItemViewMode;
  value: AnyResponse | undefined;
  onChange: (r: AnyResponse) => void;
  grade: Grade | null;
  submit: (r: AnyResponse) => void;
}) {
  switch (item.type) {
    case "mcq.single":
      return (
        <McqSingleBody
          item={item}
          mode={mode}
          value={value as ResponseFor<"mcq.single"> | undefined}
          onChange={onChange}
          grade={grade as BodyProps<"mcq.single">["grade"]}
          submit={submit}
        />
      );
    case "mcq.multi":
      return (
        <McqMultiBody
          item={item}
          mode={mode}
          value={value as ResponseFor<"mcq.multi"> | undefined}
          onChange={onChange}
          grade={grade as BodyProps<"mcq.multi">["grade"]}
          submit={submit}
        />
      );
    case "tf":
      return (
        <TrueFalseBody
          item={item}
          mode={mode}
          value={value as ResponseFor<"tf"> | undefined}
          onChange={onChange}
          grade={grade as BodyProps<"tf">["grade"]}
          submit={submit}
        />
      );
    case "flashcard":
      return (
        <FlashcardBody
          item={item}
          mode={mode}
          value={value as ResponseFor<"flashcard"> | undefined}
          onChange={onChange}
          grade={grade as BodyProps<"flashcard">["grade"]}
          submit={submit}
        />
      );
    case "short_answer":
      return (
        <ShortAnswerBody
          item={item}
          mode={mode}
          value={value as ResponseFor<"short_answer"> | undefined}
          onChange={onChange}
          grade={grade as BodyProps<"short_answer">["grade"]}
          submit={submit}
        />
      );
    case "matching":
      return (
        <MatchingBody
          item={item}
          mode={mode}
          value={value as ResponseFor<"matching"> | undefined}
          onChange={onChange}
          grade={grade as BodyProps<"matching">["grade"]}
          submit={submit}
        />
      );
    case "ordering":
      return (
        <OrderingBody
          item={item}
          mode={mode}
          value={value as ResponseFor<"ordering"> | undefined}
          onChange={onChange}
          grade={grade as BodyProps<"ordering">["grade"]}
          submit={submit}
        />
      );
    case "pbq.firewall":
      return (
        <FirewallBody
          item={item}
          mode={mode}
          value={value as ResponseFor<"pbq.firewall"> | undefined}
          onChange={onChange}
          grade={grade as BodyProps<"pbq.firewall">["grade"]}
          submit={submit}
        />
      );
    case "pbq.config":
      return (
        <ConfigBody
          item={item}
          mode={mode}
          value={value as ResponseFor<"pbq.config"> | undefined}
          onChange={onChange}
          grade={grade as BodyProps<"pbq.config">["grade"]}
          submit={submit}
        />
      );
    case "pbq.log":
      return (
        <LogBody
          item={item}
          mode={mode}
          value={value as ResponseFor<"pbq.log"> | undefined}
          onChange={onChange}
          grade={grade as BodyProps<"pbq.log">["grade"]}
          submit={submit}
        />
      );
    case "pbq.topology":
      return (
        <TopologyBody
          item={item}
          mode={mode}
          value={value as ResponseFor<"pbq.topology"> | undefined}
          onChange={onChange}
          grade={grade as BodyProps<"pbq.topology">["grade"]}
          submit={submit}
        />
      );
    case "pbq.terminal":
      return (
        <TerminalBody
          item={item}
          mode={mode}
          value={value as ResponseFor<"pbq.terminal"> | undefined}
          onChange={onChange}
          grade={grade as BodyProps<"pbq.terminal">["grade"]}
          submit={submit}
        />
      );
    case "pbq.hotspot":
      return (
        <HotspotBody
          item={item}
          mode={mode}
          value={value as ResponseFor<"pbq.hotspot"> | undefined}
          onChange={onChange}
          grade={grade as BodyProps<"pbq.hotspot">["grade"]}
          submit={submit}
        />
      );
  }
}

function CheckFooter({ disabled, onClick, hint }: { disabled: boolean; onClick: () => void; hint?: string }) {
  return (
    <div className="k-item-foot">
      {hint ? <span className="k-muted-text">{hint}</span> : <span />}
      <button type="button" className="k-btn k-btn-primary" disabled={disabled} onClick={onClick}>
        <span>Check answer</span>
      </button>
    </div>
  );
}

const LETTERS = ["A", "B", "C", "D", "E", "F", "G", "H"];

function McqSingleBody({ item, mode, value, onChange, grade, submit }: BodyProps<"mcq.single">) {
  const choice = value?.choice ?? null;
  const locked = mode === "review" || !!grade;
  return (
    <fieldset className="k-choices" disabled={locked}>
      <legend className="k-stem">{item.stem}</legend>
      <div className="k-choice-list">
        {item.choices.map((c, idx) => {
          const isAnswer = c.id === item.answer;
          const isPicked = c.id === choice;
          const cls = choiceClass(grade, isAnswer, isPicked);
          const keyLabel = LETTERS[idx] ?? String(idx + 1);
          return (
            <label key={c.id} className={cls} style={{ ["--i" as string]: idx }}>
              <input
                type="radio"
                className="k-sr"
                name={`${mode}-${item.id}`}
                checked={isPicked}
                onChange={() => onChange({ choice: c.id })}
              />
              <span className="k-choice-key tabular" aria-hidden="true">
                {keyLabel}
              </span>
              <span className="k-choice-body">
                <span className="k-choice-text">{c.text}</span>
                {grade && c.why && <small className="k-why">{c.why}</small>}
              </span>
              {grade && isAnswer && <span className="k-choice-verdict is-right">Correct</span>}
              {grade && isPicked && !isAnswer && <span className="k-choice-verdict is-wrong">Your pick</span>}
            </label>
          );
        })}
      </div>
      {mode === "practice" && !grade && (
        <CheckFooter disabled={!choice} onClick={() => submit({ choice: choice! })} />
      )}
    </fieldset>
  );
}

function McqMultiBody({ item, mode, value, onChange, grade, submit }: BodyProps<"mcq.multi">) {
  const picked = value?.choices ?? [];
  const n = item.answers.length;
  const locked = mode === "review" || !!grade;
  const toggle = (id: string) => {
    const next = picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id];
    onChange({ choices: next });
  };
  return (
    <fieldset className="k-choices" disabled={locked}>
      <legend className="k-stem">{item.stem}</legend>
      <p className="k-stem-hint tabular">
        Select {n} answers ({picked.length}/{n} chosen)
      </p>
      <div className="k-choice-list">
        {item.choices.map((c, idx) => {
          const isAnswer = item.answers.includes(c.id);
          const isPicked = picked.includes(c.id);
          const cls = `${choiceClass(grade, isAnswer, isPicked)} is-multi`;
          return (
            <label key={c.id} className={cls} style={{ ["--i" as string]: idx }}>
              <input type="checkbox" className="k-sr" checked={isPicked} onChange={() => toggle(c.id)} />
              <span className="k-choice-key" aria-hidden="true">
                {isPicked || (grade && isAnswer) ? <CheckIcon size={13} /> : LETTERS[idx] ?? idx + 1}
              </span>
              <span className="k-choice-body">
                <span className="k-choice-text">{c.text}</span>
                {grade && c.why && <small className="k-why">{c.why}</small>}
              </span>
              {grade && isAnswer && isPicked && <span className="k-choice-verdict is-right">Correct</span>}
              {grade && isAnswer && !isPicked && <span className="k-choice-verdict is-right">Missed</span>}
              {grade && !isAnswer && isPicked && <span className="k-choice-verdict is-wrong">Wrong</span>}
            </label>
          );
        })}
      </div>
      {mode === "exam" && picked.length > 0 && picked.length !== n && (
        <p className="k-hint tabular">
          Selected {picked.length} of {n} required choices.
        </p>
      )}
      {mode === "practice" && !grade && (
        <CheckFooter disabled={picked.length !== n} onClick={() => submit({ choices: picked })} />
      )}
    </fieldset>
  );
}

function TrueFalseBody({ item, mode, value, onChange, grade, submit }: BodyProps<"tf">) {
  const locked = mode === "review" || !!grade;
  const picked = value?.answer;
  return (
    <div className="k-tf">
      <p className="k-stem">{item.statement}</p>
      <div className="k-tf-buttons">
        {[true, false].map((v) => {
          let cls = "k-choice k-tf-opt";
          if (grade) {
            if (v === item.answer) cls += " k-opt-right";
            else if (picked === v) cls += " k-opt-wrong";
          } else if (picked === v) {
            cls += " k-opt-selected";
          }
          return (
            <button
              key={String(v)}
              type="button"
              className={cls}
              disabled={locked}
              onClick={() => {
                if (mode === "practice") submit({ answer: v });
                else onChange({ answer: v });
              }}
            >
              <span className="k-choice-key">{v ? "T" : "F"}</span>
              <span className="k-choice-text">{v ? "True" : "False"}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function FlashcardBody({ item, mode, value, grade, submit }: BodyProps<"flashcard">) {
  const [revealed, setRevealed] = useState(mode === "review" || !!grade);
  const locked = mode === "review" || !!grade;
  const picked = value?.confidence;
  const ratings: Array<{ id: ResponseFor<"flashcard">["confidence"]; label: string; kbd: string; tone: string }> = [
    { id: "again", label: "Again", kbd: "1", tone: "rose" },
    { id: "hard", label: "Hard", kbd: "2", tone: "amber" },
    { id: "good", label: "Good", kbd: "3", tone: "cobalt" },
    { id: "easy", label: "Easy", kbd: "4", tone: "emerald" },
  ];

  return (
    <div className="k-flashcard">
      <div className="k-card-face k-card-front">
        <span className="k-face-label">Prompt</span>
        <p className="k-stem">{item.front}</p>
      </div>
      {revealed ? (
        <div className="k-card-face k-card-back">
          <span className="k-face-label">Answer</span>
          <p className="k-card-answer">{item.back}</p>
          {!locked && (
            <div className="k-rating-row">
              {ratings.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  className={`k-grade-key k-grade-${r.tone} ${picked === r.id ? "is-picked" : ""}`}
                  onClick={() => submit({ confidence: r.id })}
                >
                  <kbd className="k-keycap k-keycap-sm">{r.kbd}</kbd>
                  <span>{r.label}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="k-item-foot">
          <span className="k-muted-text">Recall the answer before revealing</span>
          <button type="button" className="k-btn k-btn-primary" onClick={() => setRevealed(true)}>
            Reveal answer
          </button>
        </div>
      )}
    </div>
  );
}

function ShortAnswerBody({ item, mode, value, onChange, grade, submit }: BodyProps<"short_answer">) {
  const text = value?.text ?? "";
  const locked = mode === "review" || !!grade;
  return (
    <form
      className="k-short-answer"
      onSubmit={(e) => {
        e.preventDefault();
        if (!locked && text.trim()) submit({ text });
      }}
    >
      <p className="k-stem">{item.prompt}</p>
      <div className="k-short-row">
        <input
          aria-label="Your answer"
          value={text}
          disabled={locked}
          placeholder={item.placeholder ?? "Type your answer…"}
          className={grade ? (grade.correct ? "k-opt-right" : "k-opt-wrong") : undefined}
          onChange={(e) => onChange({ text: e.target.value })}
        />
        {mode === "practice" && !grade && (
          <button type="submit" className="k-btn k-btn-primary" disabled={!text.trim()}>
            Check answer
          </button>
        )}
      </div>
      {grade && !grade.correct && (
        <p className="k-config-why">
          <strong>Accepted:</strong> {item.accepted.join(" or ")}
        </p>
      )}
    </form>
  );
}

function MatchingBody({ item, mode, value, onChange, grade, submit }: BodyProps<"matching">) {
  const pairs = value?.pairs ?? {};
  const locked = mode === "review" || !!grade;
  const complete = item.left.every((l) => pairs[l.id]);
  const rightText = (id: string) => item.right.find((r) => r.id === id)?.text;
  return (
    <div className="k-matching">
      <p className="k-stem">{item.prompt}</p>
      <ul>
        {item.left.map((l) => {
          const ok = grade?.perPair[l.id];
          return (
            <li key={l.id} className={grade ? (ok ? "k-pass" : "k-fail") : undefined}>
              <label>
                <span className="k-match-term">{l.text}</span>
                <select
                  value={pairs[l.id] ?? ""}
                  disabled={locked}
                  onChange={(e) => onChange({ pairs: { ...pairs, [l.id]: e.target.value } })}
                >
                  <option value="" disabled>
                    Choose match…
                  </option>
                  {item.right.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.text}
                    </option>
                  ))}
                </select>
              </label>
              {grade && !ok && <small className="k-row-verdict">Correct: {rightText(item.pairs[l.id]!)}</small>}
            </li>
          );
        })}
      </ul>
      {mode === "practice" && !grade && (
        <CheckFooter disabled={!complete} onClick={() => submit({ pairs })} />
      )}
    </div>
  );
}

function OrderingBody({ item, mode, value, onChange, grade, submit }: BodyProps<"ordering">) {
  const defaultOrder = item.steps.map((s) => s.id);
  const order = value?.order ?? defaultOrder;
  const locked = mode === "review" || !!grade;
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const text = (id: string) => item.steps.find((s) => s.id === id)?.text;
  const move = (i: number, d: -1 | 1) => {
    const next = [...order];
    [next[i], next[i + d]] = [next[i + d]!, next[i]!];
    onChange({ order: next });
  };
  const dropOn = (target: number) => {
    if (dragIdx === null || dragIdx === target || locked) return;
    const next = [...order];
    const [moved] = next.splice(dragIdx, 1);
    next.splice(target, 0, moved!);
    onChange({ order: next });
    setDragIdx(null);
  };

  return (
    <div className="k-ordering">
      <p className="k-stem">{item.prompt}</p>
      <ol>
        {order.map((id, i) => (
          <li
            key={id}
            draggable={!locked}
            onDragStart={() => setDragIdx(i)}
            onDragOver={(e) => {
              if (!locked) e.preventDefault();
            }}
            onDrop={() => dropOn(i)}
            onDragEnd={() => setDragIdx(null)}
            className={`${grade ? (grade.positionCorrect[i] ? "k-pass" : "k-fail") : ""} ${dragIdx === i ? "is-dragging" : ""}`.trim()}
          >
            <span className="k-order-pos tabular">{i + 1}</span>
            {!locked && (
              <span className="k-order-grip" aria-hidden="true">
                <GripIcon size={14} />
              </span>
            )}
            <span className="k-order-text">{text(id)}</span>
            {!locked && (
              <span className="k-row-actions">
                <button
                  type="button"
                  className="k-icon-btn-sm"
                  aria-label={`Move ${text(id)} up`}
                  disabled={i === 0}
                  onClick={() => move(i, -1)}
                >
                  <ArrowUpIcon size={13} />
                </button>
                <button
                  type="button"
                  className="k-icon-btn-sm"
                  aria-label={`Move ${text(id)} down`}
                  disabled={i === order.length - 1}
                  onClick={() => move(i, 1)}
                >
                  <ArrowDownIcon size={13} />
                </button>
              </span>
            )}
            {grade && !grade.positionCorrect[i] && (
              <small className="k-row-verdict">Should be: {text(item.correctOrder[i]!)}</small>
            )}
          </li>
        ))}
      </ol>
      {mode === "exam" && !value && (
        <div className="k-item-foot">
          <span className="k-muted-text">Reorder steps or confirm the initial order</span>
          <button type="button" className="k-btn k-btn-secondary" onClick={() => onChange({ order })}>
            Keep this order
          </button>
        </div>
      )}
      {mode === "practice" && !grade && (
        <CheckFooter disabled={false} onClick={() => submit({ order })} />
      )}
    </div>
  );
}

function FirewallBody({ item, mode, value, onChange, grade, submit }: BodyProps<"pbq.firewall">) {
  const rules: FirewallRule[] = value?.rules ?? [{ ...EMPTY_RULE }];
  const locked = mode === "review" || !!grade;
  return (
    <>
      <FirewallEditor
        item={item}
        rules={rules}
        onChange={(next) => onChange({ rules: next })}
        grade={grade}
        locked={locked}
      />
      {mode === "practice" && !grade && (
        <CheckFooter disabled={rules.length === 0} onClick={() => submit({ rules })} />
      )}
    </>
  );
}

function ConfigBody({ item, mode, value, onChange, grade, submit }: BodyProps<"pbq.config">) {
  const selections = value?.selections ?? {};
  const locked = mode === "review" || !!grade;
  const complete = item.fields.every((f) => selections[f.id]);
  return (
    <div className="k-config">
      <p className="k-scenario">{item.scenario}</p>
      <section className="k-config-panel" aria-label={item.panelTitle}>
        <header className="k-config-title">{item.panelTitle}</header>
        <div className="k-config-fields">
          {item.fields.map((f) => {
            const ok = grade?.perField[f.id];
            return (
              <div key={f.id} className={`k-config-row ${grade ? (ok ? "k-pass" : "k-fail") : ""}`}>
                <label>
                  <span>{f.label}</span>
                  <select
                    value={selections[f.id] ?? ""}
                    disabled={locked}
                    onChange={(e) => onChange({ selections: { ...selections, [f.id]: e.target.value } })}
                  >
                    <option value="" disabled>
                      Select setting…
                    </option>
                    {f.options.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                </label>
                {grade && (
                  <small className="k-config-why">
                    {!ok && <strong>Accepted: {f.accepted.join(" or ")}. </strong>}
                    {f.why}
                  </small>
                )}
              </div>
            );
          })}
        </div>
      </section>
      {mode === "practice" && !grade && (
        <CheckFooter disabled={!complete} onClick={() => submit({ selections })} />
      )}
    </div>
  );
}

function LogBody({ item, mode, value, onChange, grade, submit }: BodyProps<"pbq.log">) {
  const answers = value?.answers ?? {};
  const locked = mode === "review" || !!grade;
  const complete = item.questions.every((q) => (answers[q.id] ?? "").trim() !== "");
  const logLines = item.artifact.split(/\r?\n/);

  return (
    <div className="k-log">
      <p className="k-scenario">{item.scenario}</p>
      <section className="k-artifact" aria-label={item.artifactTitle}>
        <header className="k-config-title">{item.artifactTitle}</header>
        <pre className="k-artifact-code">
          {logLines.map((line, i) => (
            <div key={i} className="k-log-line">
              <span className="k-log-num tabular">{i + 1}</span>
              <code>{line}</code>
            </div>
          ))}
        </pre>
      </section>

      <div className="k-config-fields k-log-questions">
        {item.questions.map((q) => {
          const ok = grade?.perQuestion[q.id];
          return (
            <div key={q.id} className={`k-config-row ${grade ? (ok ? "k-pass" : "k-fail") : ""}`}>
              <label>
                <span>{q.prompt}</span>
                {q.options ? (
                  <select
                    value={answers[q.id] ?? ""}
                    disabled={locked}
                    onChange={(e) => onChange({ answers: { ...answers, [q.id]: e.target.value } })}
                  >
                    <option value="" disabled>
                      Choose…
                    </option>
                    {q.options.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    value={answers[q.id] ?? ""}
                    disabled={locked}
                    placeholder={q.placeholder ?? "Enter value…"}
                    onChange={(e) => onChange({ answers: { ...answers, [q.id]: e.target.value } })}
                  />
                )}
              </label>
              {grade && (
                <small className="k-config-why">
                  {!ok && <strong>Accepted: {q.accepted.join(" or ")}. </strong>}
                  {q.why}
                </small>
              )}
            </div>
          );
        })}
      </div>

      {mode === "practice" && !grade && <CheckFooter disabled={!complete} onClick={() => submit({ answers })} />}
    </div>
  );
}

function TopologyBody({ item, mode, value, onChange, grade, submit }: BodyProps<"pbq.topology">) {
  const placements = value?.placements ?? {};
  const locked = mode === "review" || !!grade;
  const allSlots = item.zones.flatMap((z) => z.slots);
  const complete = allSlots.every((s) => Boolean(placements[s.id]));
  const deviceLabel = (id: string) => item.devices.find((d) => d.id === id)?.text ?? id;

  return (
    <div className="k-topo">
      <p className="k-scenario">{item.scenario}</p>

      <div className="k-topo-palette" aria-label="Available appliances">
        <span className="k-muted-text">Drag a device onto a slot or pick from the menu:</span>
        <div className="k-topo-chips">
          {item.devices.map((dev) => (
            <span
              key={dev.id}
              className="k-topo-chip"
              draggable={!locked}
              onDragStart={(e) => e.dataTransfer.setData("text/plain", dev.id)}
            >
              <GripIcon size={12} />
              <span>{dev.text}</span>
            </span>
          ))}
        </div>
      </div>

      <div className="k-topo-zones">
        {item.zones.map((zone) => (
          <section key={zone.id} className="k-topo-zone" aria-label={zone.name}>
            <header className="k-topo-zone-head">
              <strong>{zone.name}</strong>
              {zone.cidr && <code className="tabular">{zone.cidr}</code>}
            </header>
            <div className="k-topo-slots">
              {zone.slots.map((slot) => {
                const ok = grade?.perSlot[slot.id];
                return (
                  <div
                    key={slot.id}
                    className={`k-topo-slot ${grade ? (ok ? "k-pass" : "k-fail") : ""}`}
                    onDragOver={(e) => {
                      if (!locked) e.preventDefault();
                    }}
                    onDrop={(e) => {
                      if (locked) return;
                      e.preventDefault();
                      const devId = e.dataTransfer.getData("text/plain");
                      if (item.devices.some((d) => d.id === devId)) {
                        onChange({ placements: { ...placements, [slot.id]: devId } });
                      }
                    }}
                  >
                    <label>
                      <span>{slot.label}</span>
                      <select
                        value={placements[slot.id] ?? ""}
                        disabled={locked}
                        onChange={(e) => onChange({ placements: { ...placements, [slot.id]: e.target.value } })}
                      >
                        <option value="" disabled>
                          Place appliance…
                        </option>
                        {item.devices.map((dev) => (
                          <option key={dev.id} value={dev.id}>
                            {dev.text}
                          </option>
                        ))}
                      </select>
                    </label>
                    {grade && (
                      <small className="k-config-why">
                        {!ok && <strong>Accepted: {slot.accepted.map(deviceLabel).join(" or ")}. </strong>}
                        {slot.why}
                      </small>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        ))}
      </div>

      {mode === "practice" && !grade && <CheckFooter disabled={!complete} onClick={() => submit({ placements })} />}
    </div>
  );
}

function TerminalBody({ item, mode, value, onChange, grade, submit }: BodyProps<"pbq.terminal">) {
  const history = value?.history ?? [];
  const answers = value?.answers ?? {};
  const locked = mode === "review" || !!grade;
  const [cmdInput, setCmdInput] = useState("");
  const [transcript, setTranscript] = useState<Array<{ cmd: string; output: string }>>(() =>
    history.map((c) => {
      const r = runTerminalCommand(item, c);
      return { cmd: c, output: r.output };
    }),
  );

  const exec = (raw: string) => {
    const res = runTerminalCommand(item, raw);
    if (!res.command) return;
    if (res.clear) {
      setTranscript([]);
    } else {
      setTranscript((t) => [...t, { cmd: res.command, output: res.output }]);
    }
    const nextHistory = [...history, res.command];
    onChange({ history: nextHistory, answers });
    setCmdInput("");
  };

  const complete = item.questions.every((q) => (answers[q.id] ?? "").trim() !== "");

  return (
    <div className="k-term">
      <p className="k-scenario">{item.scenario}</p>

      <section className="k-terminal-box" aria-label="Simulated terminal">
        <header className="k-terminal-head">
          <span className="k-term-title">
            <TerminalIcon size={14} />
            <span>Simulated Shell · {item.promptLabel}</span>
          </span>
          {!locked && (
            <button type="button" className="k-term-help" onClick={() => exec("help")}>
              help
            </button>
          )}
        </header>
        <div className="k-terminal-log">
          {item.welcome && <pre className="k-term-out k-term-welcome">{item.welcome}</pre>}
          {transcript.map((entry, i) => (
            <div key={i} className="k-term-entry">
              <div className="k-term-cmd">
                <span className="k-term-prompt">{item.promptLabel}</span> <code>{entry.cmd}</code>
              </div>
              {entry.output && <pre className="k-term-out">{entry.output}</pre>}
            </div>
          ))}
        </div>
        {!locked && (
          <form
            className="k-term-input-row"
            onSubmit={(e) => {
              e.preventDefault();
              exec(cmdInput);
            }}
          >
            <span className="k-term-prompt">{item.promptLabel}</span>
            <input
              aria-label="Terminal command"
              placeholder='Type a command (or "help") and press Enter…'
              value={cmdInput}
              onChange={(e) => setCmdInput(e.target.value)}
            />
            <button type="submit">Run</button>
          </form>
        )}
      </section>

      {grade && item.requiredCommands.length > 0 && (
        <ul className="k-term-reqs">
          {item.requiredCommands.map((req) => {
            const ok = grade.perCommand[req];
            return (
              <li key={req} className={ok ? "k-pass" : "k-fail"}>
                {ok ? <CheckCircleIcon size={14} /> : <XCircleIcon size={14} />}
                <span>
                  Required command: <code>{req}</code>
                </span>
              </li>
            );
          })}
        </ul>
      )}

      <div className="k-config-fields k-log-questions">
        {item.questions.map((q) => {
          const ok = grade?.perQuestion[q.id];
          return (
            <div key={q.id} className={`k-config-row ${grade ? (ok ? "k-pass" : "k-fail") : ""}`}>
              <label>
                <span>{q.prompt}</span>
                {q.options ? (
                  <select
                    value={answers[q.id] ?? ""}
                    disabled={locked}
                    onChange={(e) => onChange({ history, answers: { ...answers, [q.id]: e.target.value } })}
                  >
                    <option value="" disabled>
                      Choose…
                    </option>
                    {q.options.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    value={answers[q.id] ?? ""}
                    disabled={locked}
                    placeholder={q.placeholder ?? "Enter value…"}
                    onChange={(e) => onChange({ history, answers: { ...answers, [q.id]: e.target.value } })}
                  />
                )}
              </label>
              {grade && (
                <small className="k-config-why">
                  {!ok && <strong>Accepted: {q.accepted.join(" or ")}. </strong>}
                  {q.why}
                </small>
              )}
            </div>
          );
        })}
      </div>

      {mode === "practice" && !grade && (
        <CheckFooter disabled={!complete} onClick={() => submit({ history, answers })} />
      )}
    </div>
  );
}

function HotspotBody({ item, mode, value, onChange, grade, submit }: BodyProps<"pbq.hotspot">) {
  const assignments = value?.assignments ?? {};
  const locked = mode === "review" || !!grade;
  const [focusedPin, setFocusedPin] = useState<string | null>(item.hotspots[0]?.id ?? null);
  const complete = item.hotspots.every((h) => Boolean(assignments[h.id]));
  const labelText = (id: string) => item.labels.find((l) => l.id === id)?.text ?? id;

  return (
    <div className="k-hotspot">
      <p className="k-scenario">{item.scenario}</p>

      <section className="k-diagram-wrap" aria-label={item.diagramTitle}>
        <header className="k-config-title">{item.diagramTitle}</header>
        <svg
          className="k-diagram-svg"
          viewBox={`0 0 ${item.viewBox.width} ${item.viewBox.height}`}
          role="img"
          aria-label={item.diagramTitle}
        >
          {item.shapes.map((s, idx) => (
            <g key={idx}>
              <rect
                x={s.x}
                y={s.y}
                width={s.w}
                height={s.h}
                rx={s.tone === "board" ? 10 : 4}
                className={`k-svg-shape k-svg-${s.tone}`}
              />
              {s.label && (
                <text
                  x={s.x + s.w / 2}
                  y={s.tone === "board" || s.h >= 140 ? s.y + 18 : s.y + s.h / 2 + 4}
                  textAnchor="middle"
                  className="k-svg-label"
                >
                  {s.label}
                </text>
              )}
            </g>
          ))}
          {item.hotspots.map((h) => {
            const ok = grade?.perHotspot[h.id];
            const assigned = Boolean(assignments[h.id]);
            const pinClass = grade
              ? ok
                ? "k-pin-pass"
                : "k-pin-fail"
              : focusedPin === h.id
                ? "k-pin-active"
                : assigned
                  ? "k-pin-set"
                  : "k-pin-idle";
            return (
              <g
                key={h.id}
                className={`k-svg-pin ${pinClass}`}
                onClick={() => setFocusedPin(h.id)}
                style={{ cursor: "pointer" }}
              >
                <circle cx={h.x} cy={h.y} r={14} />
                <text x={h.x} y={h.y + 4} textAnchor="middle">
                  {h.marker}
                </text>
              </g>
            );
          })}
        </svg>
      </section>

      <div className="k-config-fields k-log-questions">
        {item.hotspots.map((h) => {
          const ok = grade?.perHotspot[h.id];
          return (
            <div
              key={h.id}
              className={`k-config-row ${grade ? (ok ? "k-pass" : "k-fail") : focusedPin === h.id ? "k-opt-selected" : ""}`}
              onClick={() => setFocusedPin(h.id)}
            >
              <label>
                <span>
                  Pin <strong>{h.marker}</strong>
                </span>
                <select
                  aria-label={`Pin ${h.marker} component`}
                  value={assignments[h.id] ?? ""}
                  disabled={locked}
                  onFocus={() => setFocusedPin(h.id)}
                  onChange={(e) => onChange({ assignments: { ...assignments, [h.id]: e.target.value } })}
                >
                  <option value="" disabled>
                    Identify component…
                  </option>
                  {item.labels.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.text}
                    </option>
                  ))}
                </select>
              </label>
              {grade && (
                <small className="k-config-why">
                  {!ok && <strong>Accepted: {h.accepted.map(labelText).join(" or ")}. </strong>}
                  {h.why}
                </small>
              )}
            </div>
          );
        })}
      </div>

      {mode === "practice" && !grade && (
        <CheckFooter disabled={!complete} onClick={() => submit({ assignments })} />
      )}
    </div>
  );
}

function choiceClass(grade: Grade | null, isAnswer: boolean, isPicked: boolean): string {
  if (!grade) return isPicked ? "k-choice k-opt-selected" : "k-choice";
  if (isAnswer && isPicked) return "k-choice k-opt-right";
  if (isAnswer && !isPicked) return "k-choice k-opt-missed";
  return isPicked ? "k-choice k-opt-wrong" : "k-choice k-opt-tempting";
}
