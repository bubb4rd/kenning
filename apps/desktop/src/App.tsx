import { useMemo, useState } from "react";
import { checkPack, IS_PBQ, Pack, provenanceLabel, TYPE_LABEL, type Grade, type Origin } from "@kenning/core";
import { ItemView } from "@kenning/ui";
import raw from "../../../packs/secplus-701/pack.json";

const parsed = Pack.safeParse(raw);

type SourceFilter = "all" | Origin;

export function App() {
  if (!parsed.success) {
    return (
      <main className="app-error">
        <h1>Pack failed validation</h1>
        <pre>{JSON.stringify(parsed.error.issues, null, 2)}</pre>
      </main>
    );
  }
  return <Practice pack={parsed.data} />;
}

function Practice({ pack }: { pack: Pack }) {
  const exam = pack.exams[0]!;
  const issues = useMemo(() => checkPack(pack), [pack]);
  const [source, setSource] = useState<SourceFilter>("all");
  const [results, setResults] = useState<Record<string, Grade>>({});

  // PBQs first, as on the real exam.
  const items = useMemo(
    () =>
      pack.items
        .filter((i) => source === "all" || i.provenance.origin === source)
        .sort((a, b) => Number(IS_PBQ[b.type]) - Number(IS_PBQ[a.type])),
    [pack, source],
  );
  const [selectedId, setSelectedId] = useState(items[0]?.id);
  const selected = items.find((i) => i.id === selectedId) ?? items[0];
  const origins = [...new Set(pack.items.map((i) => i.provenance.origin))];

  return (
    <div className="app">
      <nav className="sidebar" aria-label="Items">
        <h1>Kenning</h1>
        <p className="pack-title">
          {pack.title} <span>v{pack.version}</span>
        </p>
        <p className="exam-meta">
          {exam.blueprint.maxQuestions} questions · {exam.blueprint.minutes} min · pass {exam.blueprint.passingScore}/
          {exam.blueprint.scale.max}
        </p>

        <label className="filter">
          Source
          <select value={source} onChange={(e) => setSource(e.target.value as SourceFilter)}>
            <option value="all">All sources</option>
            {origins.map((o) => (
              <option key={o} value={o}>
                {provenanceLabel({ origin: o, method: "human" }).badge}
              </option>
            ))}
          </select>
        </label>

        <ul>
          {items.map((i) => {
            const g = results[i.id];
            return (
              <li key={i.id}>
                <button
                  type="button"
                  aria-current={i.id === selected?.id ? "true" : undefined}
                  onClick={() => setSelectedId(i.id)}
                >
                  <span className="item-type">{TYPE_LABEL[i.type]}</span>
                  <span className="item-obj">{i.objectives.join(", ")}</span>
                  {g && (
                    <span className={g.correct ? "mark pass" : "mark fail"} aria-label={g.correct ? "correct" : "incorrect"}>
                      {g.correct ? "✓" : `${Math.round(g.score * 100)}%`}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
        <p className="license">Pack content: {pack.license}. Not affiliated with CompTIA.</p>
      </nav>

      <main className="content">
        {issues.length > 0 && (
          <div className="pack-issues" role="status">
            <strong>{issues.length} pack check issue(s):</strong>
            <ul>
              {issues.map((x, i) => (
                <li key={i}>
                  {x.itemId}: {x.message}
                </li>
              ))}
            </ul>
          </div>
        )}
        {selected ? (
          <ItemView
            key={selected.id}
            item={selected}
            onGraded={(g) => setResults((r) => ({ ...r, [selected.id]: g }))}
          />
        ) : (
          <p>No items match this source.</p>
        )}
      </main>
    </div>
  );
}
