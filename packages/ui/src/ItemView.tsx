import { useState } from "react";
import { grade as gradeItem, TYPE_LABEL, type FirewallRule, type Grade, type Item, type ItemOf } from "@kenning/core";
import { EMPTY_RULE, FirewallEditor } from "./FirewallEditor.tsx";
import { ProvenanceBadge } from "./ProvenanceBadge.tsx";

type BodyProps<T extends Item["type"]> = {
  item: ItemOf<T>;
  grade: Extract<Grade, { type: T }> | null;
  submit: (g: Grade) => void;
};

/** Renders any item in practice mode: answer, check, immediate feedback. */
export function ItemView({ item, onGraded }: { item: Item; onGraded?: (g: Grade) => void }) {
  const [grade, setGrade] = useState<Grade | null>(null);
  const [attempt, setAttempt] = useState(0);
  const submit = (g: Grade) => {
    setGrade(g);
    onGraded?.(g);
  };
  const retry = () => {
    setGrade(null);
    setAttempt((a) => a + 1); // remounts the body, clearing its answer
  };

  return (
    <article className="k-item" aria-labelledby={`item-${item.id}-type`}>
      <header className="k-item-head">
        <span id={`item-${item.id}-type`} className="k-type">
          {TYPE_LABEL[item.type]}
        </span>
        <span className="k-objectives">Objective {item.objectives.join(", ")}</span>
        <ProvenanceBadge provenance={item.provenance} />
      </header>

      <Body key={attempt} item={item} grade={grade} submit={submit} />

      {grade && (
        <section className={`k-feedback ${grade.correct ? "k-correct" : "k-incorrect"}`} aria-live="polite">
          <h3>{grade.correct ? "Correct" : `Not quite: ${Math.round(grade.score * 100)}%`}</h3>
          <p>{item.explanation}</p>
          <button type="button" className="k-secondary" onClick={retry}>
            Try again
          </button>
        </section>
      )}
    </article>
  );
}

function Body({ item, grade, submit }: { item: Item; grade: Grade | null; submit: (g: Grade) => void }) {
  // grade.type always matches item.type; the casts just carry that across the switch.
  switch (item.type) {
    case "mcq.single":
      return <McqSingleBody item={item} grade={grade as BodyProps<"mcq.single">["grade"]} submit={submit} />;
    case "mcq.multi":
      return <McqMultiBody item={item} grade={grade as BodyProps<"mcq.multi">["grade"]} submit={submit} />;
    case "tf":
      return <TrueFalseBody item={item} grade={grade as BodyProps<"tf">["grade"]} submit={submit} />;
    case "matching":
      return <MatchingBody item={item} grade={grade as BodyProps<"matching">["grade"]} submit={submit} />;
    case "ordering":
      return <OrderingBody item={item} grade={grade as BodyProps<"ordering">["grade"]} submit={submit} />;
    case "pbq.firewall":
      return <FirewallBody item={item} grade={grade as BodyProps<"pbq.firewall">["grade"]} submit={submit} />;
  }
}

function CheckButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  return (
    <button type="button" className="k-primary" disabled={disabled} onClick={onClick}>
      Check answer
    </button>
  );
}

function McqSingleBody({ item, grade, submit }: BodyProps<"mcq.single">) {
  const [choice, setChoice] = useState<string | null>(null);
  return (
    <fieldset className="k-choices" disabled={!!grade}>
      <legend className="k-stem">{item.stem}</legend>
      {item.choices.map((c) => (
        <label key={c.id} className={choiceClass(grade, c.id === item.answer, c.id === choice)}>
          <input type="radio" name={item.id} checked={choice === c.id} onChange={() => setChoice(c.id)} />
          <span>{c.text}</span>
          {grade && <small className="k-why">{c.why}</small>}
        </label>
      ))}
      {!grade && <CheckButton disabled={!choice} onClick={() => submit(gradeItem(item, { choice: choice! }))} />}
    </fieldset>
  );
}

function McqMultiBody({ item, grade, submit }: BodyProps<"mcq.multi">) {
  const [picked, setPicked] = useState<string[]>([]);
  const n = item.answers.length;
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  return (
    <fieldset className="k-choices" disabled={!!grade}>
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
      {!grade && <CheckButton disabled={picked.length !== n} onClick={() => submit(gradeItem(item, { choices: picked }))} />}
    </fieldset>
  );
}

function TrueFalseBody({ item, grade, submit }: BodyProps<"tf">) {
  return (
    <div className="k-tf">
      <p className="k-stem">{item.statement}</p>
      <div className="k-tf-buttons">
        {[true, false].map((v) => (
          <button
            key={String(v)}
            type="button"
            className={grade && v === item.answer ? "k-opt k-opt-right" : "k-opt"}
            disabled={!!grade}
            onClick={() => submit(gradeItem(item, { answer: v }))}
          >
            {v ? "True" : "False"}
          </button>
        ))}
      </div>
    </div>
  );
}

function MatchingBody({ item, grade, submit }: BodyProps<"matching">) {
  const [pairs, setPairs] = useState<Record<string, string>>({});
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
                  disabled={!!grade}
                  onChange={(e) => setPairs((p) => ({ ...p, [l.id]: e.target.value }))}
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
      {!grade && <CheckButton disabled={!complete} onClick={() => submit(gradeItem(item, { pairs }))} />}
    </div>
  );
}

function OrderingBody({ item, grade, submit }: BodyProps<"ordering">) {
  const [order, setOrder] = useState(item.steps.map((s) => s.id));
  const text = (id: string) => item.steps.find((s) => s.id === id)?.text;
  const move = (i: number, d: -1 | 1) =>
    setOrder((o) => {
      const next = [...o];
      [next[i], next[i + d]] = [next[i + d]!, next[i]!];
      return next;
    });
  return (
    <div className="k-ordering">
      <p className="k-stem">{item.prompt}</p>
      <ol>
        {order.map((id, i) => (
          <li key={id} className={grade ? (grade.positionCorrect[i] ? "k-pass" : "k-fail") : undefined}>
            <span>{text(id)}</span>
            {!grade && (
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
      {!grade && <CheckButton disabled={false} onClick={() => submit(gradeItem(item, { order }))} />}
    </div>
  );
}

function FirewallBody({ item, grade, submit }: BodyProps<"pbq.firewall">) {
  const [rules, setRules] = useState<FirewallRule[]>([{ ...EMPTY_RULE }]);
  return (
    <>
      <FirewallEditor item={item} rules={rules} onChange={setRules} grade={grade} locked={!!grade} />
      {!grade && <CheckButton disabled={rules.length === 0} onClick={() => submit(gradeItem(item, { rules }))} />}
    </>
  );
}

function choiceClass(grade: Grade | null, isAnswer: boolean, isPicked: boolean): string {
  if (!grade) return "k-choice";
  if (isAnswer) return "k-choice k-opt-right";
  return isPicked ? "k-choice k-opt-wrong" : "k-choice";
}
