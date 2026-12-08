import { useId, useLayoutEffect, useRef, useState } from "react";
import type { FirewallRule, Grade, ItemOf } from "@kenning/core";
import { inlineCode } from "./inline.tsx";
import { Select } from "./Select.tsx";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckCircleIcon,
  CloseIcon,
  PlusIcon,
  XCircleIcon,
} from "./Icons.tsx";

type FirewallGrade = Extract<Grade, { type: "pbq.firewall" }>;

export const EMPTY_RULE: FirewallRule = { action: "allow", src: "", dst: "", port: "", proto: "tcp" };

interface Props {
  item: ItemOf<"pbq.firewall">;
  rules: FirewallRule[];
  onChange: (rules: FirewallRule[]) => void;
  grade: FirewallGrade | null;
  locked: boolean;
}

const FIELD_NAME = { src: "source", dst: "destination", port: "port" } as const;

const ACTION_OPTIONS = (["allow", "deny"] as const).map((a) => ({ value: a, label: a }));
const PROTO_OPTIONS = (["tcp", "udp", "icmp", "any"] as const).map((p) => ({ value: p, label: p }));

export function FirewallEditor({ item, rules, onChange, grade, locked }: Props) {
  const uid = useId();
  const nextKeyRef = useRef(0);
  const makeKey = () => `fw-rule-${++nextKeyRef.current}`;
  const [rowKeys, setRowKeys] = useState<string[]>(() => rules.map(() => makeKey()));
  const [liveMessage, setLiveMessage] = useState("");

  let keys = rowKeys;
  if (keys.length !== rules.length) {
    keys =
      keys.length < rules.length
        ? [...keys, ...Array.from({ length: rules.length - keys.length }, () => makeKey())]
        : keys.slice(0, rules.length);
    setRowKeys(keys);
  }

  const addBtnRef = useRef<HTMLButtonElement>(null);
  const upBtnsRef = useRef<Map<string, HTMLButtonElement | null>>(new Map());
  const downBtnsRef = useRef<Map<string, HTMLButtonElement | null>>(new Map());
  const removeBtnsRef = useRef<Map<string, HTMLButtonElement | null>>(new Map());
  const pendingFocusRef = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    const fn = pendingFocusRef.current;
    if (fn) {
      pendingFocusRef.current = null;
      fn();
    }
  }, [rules, keys]);

  const set = (i: number, patch: Partial<FirewallRule>) =>
    onChange(rules.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  const move = (i: number, d: -1 | 1) => {
    const newIdx = i + d;
    if (newIdx < 0 || newIdx >= rules.length) return;
    const movedKey = keys[i]!;
    const nextRules = [...rules];
    const [r] = nextRules.splice(i, 1);
    nextRules.splice(newIdx, 0, r!);
    const nextKeys = [...keys];
    const [k] = nextKeys.splice(i, 1);
    nextKeys.splice(newIdx, 0, k!);

    if (d === -1 && newIdx === 0) {
      pendingFocusRef.current = () => {
        const down = downBtnsRef.current.get(movedKey);
        if (down && !down.disabled) down.focus({ preventScroll: true });
        else removeBtnsRef.current.get(movedKey)?.focus({ preventScroll: true });
      };
    } else if (d === 1 && newIdx === nextRules.length - 1) {
      pendingFocusRef.current = () => {
        const up = upBtnsRef.current.get(movedKey);
        if (up && !up.disabled) up.focus({ preventScroll: true });
        else removeBtnsRef.current.get(movedKey)?.focus({ preventScroll: true });
      };
    }

    setRowKeys(nextKeys);
    setLiveMessage(`Moved rule ${i + 1} to position ${newIdx + 1} of ${nextRules.length}.`);
    onChange(nextRules);
  };

  const remove = (i: number) => {
    const nextRules = rules.filter((_, j) => j !== i);
    const nextKeys = keys.filter((_, j) => j !== i);

    if (nextKeys.length > 0) {
      const targetKey = nextKeys[Math.min(i, nextKeys.length - 1)]!;
      pendingFocusRef.current = () => {
        removeBtnsRef.current.get(targetKey)?.focus({ preventScroll: true });
      };
    } else {
      pendingFocusRef.current = () => {
        addBtnRef.current?.focus({ preventScroll: true });
      };
    }

    setRowKeys(nextKeys);
    setLiveMessage(
      `Removed rule ${i + 1}. ${nextRules.length} ${nextRules.length === 1 ? "rule" : "rules"} remaining.`,
    );
    onChange(nextRules);
  };

  const addRule = () => {
    const nextKeys = [...keys, makeKey()];
    setRowKeys(nextKeys);
    setLiveMessage(`Added rule ${rules.length + 1}.`);
    onChange([...rules, { ...EMPTY_RULE }]);
  };
  const errorFor = (i: number, field: "src" | "dst" | "port") =>
    grade?.ruleErrors.find((e) => e.rule === i && e.field === field)?.message;

  return (
    <div className="k-fw">
      <div className="k-sr" role="status" aria-live="polite" aria-atomic="true">
        {liveMessage}
      </div>

      <p className="k-scenario">{inlineCode(item.scenario)}</p>

      <div className="k-zones" role="group" aria-label="Network zones">
        {item.topology.zones.map((z) => (
          <span key={z.name} className="k-zone">
            <strong>{z.name}</strong>
            {z.cidr && <code className="tabular">{z.cidr}</code>}
          </span>
        ))}
      </div>

      <div className="k-table-frame">
        <table className="k-fw-rules">
          <caption>
            Rules evaluate top to bottom; first match wins. Default policy:{" "}
            <strong>{item.editor.defaultPolicy}</strong>.
          </caption>
          <thead>
            <tr>
              <th scope="col">#</th>
              <th scope="col">Action</th>
              <th scope="col">Source</th>
              <th scope="col">Destination</th>
              <th scope="col">Port</th>
              <th scope="col">Protocol</th>
              <th scope="col">
                <span className="k-sr">Reorder or remove</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rules.map((r, i) => {
              const rowKey = keys[i] ?? `fw-fallback-${i}`;
              return (
                <tr key={rowKey}>
                  <td className="tabular k-muted-text k-fw-num">{i + 1}</td>
                  <td data-label="Action" className="k-fw-action">
                    <Select
                      variant="inline"
                      aria-label={`Rule ${i + 1} action`}
                      value={r.action}
                      disabled={locked}
                      options={ACTION_OPTIONS}
                      onChange={(action) => set(i, { action })}
                    />
                  </td>
                  {(["src", "dst", "port"] as const).map((f) => {
                    const err = errorFor(i, f);
                    const fieldLabel = f === "src" ? "Source" : f === "dst" ? "Destination" : "Port";
                    return (
                      <td key={f} data-label={fieldLabel} className={`k-fw-${f}`}>
                        <input
                          aria-label={`Rule ${i + 1} ${FIELD_NAME[f]}`}
                          aria-invalid={err ? true : undefined}
                          aria-describedby={err ? `${uid}-err-${i}-${f}` : undefined}
                          title={err}
                          className={`mono ${err ? "k-invalid" : ""}`.trim()}
                          placeholder={f === "port" ? "443, 1000-2000, any" : "10.0.0.0/24, any"}
                          value={r[f]}
                          disabled={locked}
                          onChange={(e) => set(i, { [f]: e.target.value })}
                        />
                      </td>
                    );
                  })}
                  <td data-label="Protocol" className="k-fw-proto">
                    <Select
                      variant="inline"
                      aria-label={`Rule ${i + 1} protocol`}
                      value={r.proto}
                      disabled={locked}
                      options={PROTO_OPTIONS}
                      onChange={(proto) => set(i, { proto })}
                    />
                  </td>
                  <td className="k-row-actions k-fw-actions">
                    <button
                      ref={(el) => {
                        if (el) upBtnsRef.current.set(rowKey, el);
                        else upBtnsRef.current.delete(rowKey);
                      }}
                      type="button"
                      className="k-icon-btn-sm"
                      aria-label={`Move rule ${i + 1} up`}
                      disabled={locked || i === 0}
                      onClick={() => move(i, -1)}
                    >
                      <ArrowUpIcon size={13} />
                    </button>
                    <button
                      ref={(el) => {
                        if (el) downBtnsRef.current.set(rowKey, el);
                        else downBtnsRef.current.delete(rowKey);
                      }}
                      type="button"
                      className="k-icon-btn-sm"
                      aria-label={`Move rule ${i + 1} down`}
                      disabled={locked || i === rules.length - 1}
                      onClick={() => move(i, 1)}
                    >
                      <ArrowDownIcon size={13} />
                    </button>
                    <button
                      ref={(el) => {
                        if (el) removeBtnsRef.current.set(rowKey, el);
                        else removeBtnsRef.current.delete(rowKey);
                      }}
                      type="button"
                      className="k-icon-btn-sm"
                      aria-label={`Remove rule ${i + 1}`}
                      disabled={locked}
                      onClick={() => remove(i)}
                    >
                      <CloseIcon size={13} />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div>
        <button
          ref={addBtnRef}
          type="button"
          className="k-btn k-btn-secondary k-btn-sm"
          disabled={locked || rules.length >= item.editor.maxRules}
          onClick={addRule}
        >
          <PlusIcon size={14} />
          <span>
            Add rule ({rules.length}/{item.editor.maxRules})
          </span>
        </button>
      </div>

      {grade && grade.ruleErrors.length > 0 && (
        <ul className="k-errors" role="alert">
          {grade.ruleErrors.map((e, i) => {
            const isFirst =
              grade.ruleErrors.findIndex((x) => x.rule === e.rule && x.field === e.field) === i;
            return (
              <li
                key={`${e.rule}-${e.field}-${i}`}
                id={isFirst ? `${uid}-err-${e.rule}-${e.field}` : undefined}
              >
                Rule {e.rule + 1}: {e.message}
              </li>
            );
          })}
        </ul>
      )}

      {grade && grade.results.length > 0 && (
        <div className="k-table-frame k-fw-results">
          <table className="k-table">
            <caption>Test traffic evaluated against your rules</caption>
            <thead>
              <tr>
                <th scope="col">Traffic</th>
                <th scope="col">Expected</th>
                <th scope="col">Got</th>
                <th scope="col">Decided by</th>
                <th scope="col">Result</th>
              </tr>
            </thead>
            <tbody>
              {grade.results.map((r, i) => (
                <tr key={i} className={r.pass ? "k-pass" : "k-fail"}>
                  <td>
                    <code className="tabular">
                      {r.test.src} -&gt; {r.test.dst}:{r.test.port}/{r.test.proto}
                    </code>
                  </td>
                  <td className="mono">{r.test.expect}</td>
                  <td className="mono">{r.actual}</td>
                  <td className="tabular">
                    {r.matchedRule === null ? `Default ${item.editor.defaultPolicy}` : `Rule ${r.matchedRule + 1}`}
                  </td>
                  <td>
                    <span className={`k-inline-verdict ${r.pass ? "is-pass" : "is-fail"}`}>
                      {r.pass ? <CheckCircleIcon size={14} /> : <XCircleIcon size={14} />}
                      <span>{r.pass ? "Pass" : "Fail"}</span>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
