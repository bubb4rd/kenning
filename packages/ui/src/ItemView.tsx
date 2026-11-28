import { useState } from "react";
import {
  grade as gradeItem,
  isResponseAnswered,
  TYPE_LABEL,
  type AnyResponse,
  type FirewallRule,
  type Grade,
  type Item,
  type ItemOf,
  type ResponseFor,
} from "@kenning/core";
import { EMPTY_RULE, FirewallEditor } from "./FirewallEditor.tsx";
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
        {mode !== "exam" && <span className="k-objectives">Objective {item.objectives.join(", ")}</span>}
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
          <h3>
            {activeGrade.correct
              ? "Correct"
              : unansweredInReview
                ? "Unanswered · 0%"
                : `Not quite: ${Math.round(activeGrade.score * 100)}%`}
          </h3>
          <p>{item.explanation}</p>
          {mode === "practice" && (
            <button type="button" className="k-secondary" onClick={retry}>
              Try again
            </button>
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
  }
}

function CheckButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  return (
    <button type="button" className="k-primary" disabled={disabled} onClick={onClick}>
      Check answer
    </button>
  );
}

function McqSingleBody({ item, mode, value, onChange, grade, submit }: BodyProps<"mcq.single">) {
  const choice = value?.choice ?? null;
  const locked = mode === "review" || !!grade;
  return (
    <fieldset className="k-choices" disabled={locked}>
      <legend className="k-stem">{item.stem}</legend>
      {item.choices.map((c) => (
        <label key={c.id} className={choiceClass(grade, c.id === item.answer, c.id === choice)}>
          <input
            type="radio"
            name={`${mode}-${item.id}`}
            checked={choice === c.id}
            onChange={() => onChange({ choice: c.id })}
          />
          <span>{c.text}</span>
          {grade && <small className="k-why">{c.why}</small>}
        </label>
      ))}
      {mode === "practice" && !grade && (
        <CheckButton disabled={!choice} onClick={() => submit({ choice: choice! })} />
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
      <legend className="k-stem">
        {item.stem} <em>(Choose {n}.)</em>
      </legend>
      {item.choices.map((c) => (
        <label key={c.id} className={choiceClass(grade, item.answers.includes(c.id), picked.includes(c.id))}>
          <input type="checkbox" checked={picked.includes(c.id)} onChange={() => toggle(c.id)} />
          <span>{c.text}</span>
          {grade && <small className="k-why">{c.why}</small>}
        </label>
      ))}
      {mode === "exam" && picked.length > 0 && picked.length !== n && (
        <p className="k-hint">
          Selected {picked.length} of {n} required choices.
        </p>
      )}
      {mode === "practice" && !grade && (
        <CheckButton disabled={picked.length !== n} onClick={() => submit({ choices: picked })} />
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
          let cls = "k-opt";
          if (grade) {
            if (v === item.answer) cls = "k-opt k-opt-right";
            else if (picked === v) cls = "k-opt k-opt-wrong";
          } else if (picked === v) {
            cls = "k-opt k-opt-selected";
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
              {v ? "True" : "False"}
            </button>
          );
        })}
      </div>
    </div>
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
                <span>{l.text}</span>
                <select
                  value={pairs[l.id] ?? ""}
                  disabled={locked}
                  onChange={(e) => onChange({ pairs: { ...pairs, [l.id]: e.target.value } })}
                >
                  <option value="" disabled>
                    Choose…
                  </option>
                  {item.right.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.text}
                    </option>
                  ))}
                </select>
              </label>
              {grade && !ok && <small>Correct: {rightText(item.pairs[l.id]!)}</small>}
            </li>
          );
        })}
      </ul>
      {mode === "practice" && !grade && (
        <CheckButton disabled={!complete} onClick={() => submit({ pairs })} />
      )}
    </div>
  );
}

function OrderingBody({ item, mode, value, onChange, grade, submit }: BodyProps<"ordering">) {
  const defaultOrder = item.steps.map((s) => s.id);
  const order = value?.order ?? defaultOrder;
  const locked = mode === "review" || !!grade;
  const text = (id: string) => item.steps.find((s) => s.id === id)?.text;
  const move = (i: number, d: -1 | 1) => {
    const next = [...order];
    [next[i], next[i + d]] = [next[i + d]!, next[i]!];
    onChange({ order: next });
  };
  return (
    <div className="k-ordering">
      <p className="k-stem">{item.prompt}</p>
      <ol>
        {order.map((id, i) => (
          <li key={id} className={grade ? (grade.positionCorrect[i] ? "k-pass" : "k-fail") : undefined}>
            <span>{text(id)}</span>
            {!locked && (
              <span className="k-row-actions">
                <button type="button" aria-label={`Move ${text(id)} up`} disabled={i === 0} onClick={() => move(i, -1)}>
                  ↑
                </button>
                <button
                  type="button"
                  aria-label={`Move ${text(id)} down`}
                  disabled={i === order.length - 1}
                  onClick={() => move(i, 1)}
                >
                  ↓
                </button>
              </span>
            )}
            {grade && !grade.positionCorrect[i] && <small>Should be: {text(item.correctOrder[i]!)}</small>}
          </li>
        ))}
      </ol>
      {mode === "exam" && !value && (
        <button type="button" className="k-secondary" onClick={() => onChange({ order })}>
          Keep this order
        </button>
      )}
      {mode === "practice" && !grade && <CheckButton disabled={false} onClick={() => submit({ order })} />}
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
        <CheckButton disabled={rules.length === 0} onClick={() => submit({ rules })} />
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
        <CheckButton disabled={!complete} onClick={() => submit({ selections })} />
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
              <span className="k-log-num">{i + 1}</span>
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

      {mode === "practice" && !grade && <CheckButton disabled={!complete} onClick={() => submit({ answers })} />}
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
        <span className="k-muted-text">Available devices (drag onto a slot or pick from dropdown):</span>
        <div className="k-topo-chips">
          {item.devices.map((dev) => (
            <span
              key={dev.id}
              className="k-topo-chip"
              draggable={!locked}
              onDragStart={(e) => e.dataTransfer.setData("text/plain", dev.id)}
            >
              {dev.text}
            </span>
          ))}
        </div>
      </div>

      <div className="k-topo-zones">
        {item.zones.map((zone) => (
          <section key={zone.id} className="k-topo-zone" aria-label={zone.name}>
            <header className="k-topo-zone-head">
              <strong>{zone.name}</strong>
              {zone.cidr && <code>{zone.cidr}</code>}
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

      {mode === "practice" && !grade && <CheckButton disabled={!complete} onClick={() => submit({ placements })} />}
    </div>
  );
}

function choiceClass(grade: Grade | null, isAnswer: boolean, isPicked: boolean): string {
  if (!grade) return isPicked ? "k-choice k-opt-selected" : "k-choice";
  if (isAnswer) return "k-choice k-opt-right";
  return isPicked ? "k-choice k-opt-wrong" : "k-choice";
}
