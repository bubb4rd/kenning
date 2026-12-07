import { useRef } from "react";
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
  const nextKeyRef = useRef(0);
  const rowKeysRef = useRef<string[]>([]);
  while (rowKeysRef.current.length < rules.length) {
    rowKeysRef.current.push(`fw-row-${nextKeyRef.current++}`);
  }
  if (rowKeysRef.current.length > rules.length) {
    rowKeysRef.current = rowKeysRef.current.slice(0, rules.length);
  }

  const set = (i: number, patch: Partial<FirewallRule>) =>
    onChange(rules.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const move = (i: number, d: -1 | 1) => {
    const next = [...rules];
    const [r] = next.splice(i, 1);
    next.splice(i + d, 0, r!);
    const nextKeys = [...rowKeysRef.current];
    const [k] = nextKeys.splice(i, 1);
    nextKeys.splice(i + d, 0, k!);
    rowKeysRef.current = nextKeys;
    onChange(next);
  };
  const remove = (i: number) => {
    rowKeysRef.current = rowKeysRef.current.filter((_, j) => j !== i);
    onChange(rules.filter((_, j) => j !== i));
  };
  const add = () => {
    rowKeysRef.current = [...rowKeysRef.current, `fw-row-${nextKeyRef.current++}`];
    onChange([...rules, { ...EMPTY_RULE }]);
  };
  const errorFor = (i: number, field: "src" | "dst" | "port") =>
    grade?.ruleErrors.find((e) => e.rule === i && e.field === field)?.message;

  return (
    <div className="k-fw">
      <p className="k-scenario">{inlineCode(item.scenario)}</p>

      <div className="k-zones" aria-label="Network zones">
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
            {rules.map((r, i) => (
              <tr key={rowKeysRef.current[i]}>
                <td className="tabular k-muted-text">{i + 1}</td>
                <td>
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
                  return (
                    <td key={f}>
                      <input
                        aria-label={`Rule ${i + 1} ${FIELD_NAME[f]}`}
                        aria-invalid={err ? true : undefined}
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
                <td>
                  <Select
                    variant="inline"
                    aria-label={`Rule ${i + 1} protocol`}
                    value={r.proto}
                    disabled={locked}
                    options={PROTO_OPTIONS}
                    onChange={(proto) => set(i, { proto })}
                  />
                </td>
                <td className="k-row-actions">
                  <button
                    type="button"
                    className="k-icon-btn-sm"
                    aria-label={`Move rule ${i + 1} up`}
                    disabled={locked || i === 0}
                    onClick={() => move(i, -1)}
                  >
                    <ArrowUpIcon size={13} />
                  </button>
                  <button
                    type="button"
                    className="k-icon-btn-sm"
                    aria-label={`Move rule ${i + 1} down`}
                    disabled={locked || i === rules.length - 1}
                    onClick={() => move(i, 1)}
                  >
                    <ArrowDownIcon size={13} />
                  </button>
                  <button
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
            ))}
          </tbody>
        </table>
      </div>

      <div>
        <button
          type="button"
          className="k-btn k-btn-secondary k-btn-sm"
          disabled={locked || rules.length >= item.editor.maxRules}
          onClick={add}
        >
          <PlusIcon size={14} />
          <span>
            Add rule ({rules.length}/{item.editor.maxRules})
          </span>
        </button>
      </div>

      {grade && grade.ruleErrors.length > 0 && (
        <ul className="k-errors" role="alert">
          {grade.ruleErrors.map((e, i) => (
            <li key={i}>
              Rule {e.rule + 1}: {e.message}
            </li>
          ))}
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
