import { useMemo, useState } from "react";
import { gradeExplainItBack, type AIConfig, type ExplainItBackFeedback } from "@kenning/ai";
import { normalizeObjectiveId, type Pack } from "@kenning/core";
import { buildProvider } from "./aiRuntime.ts";

export function ExplainView({
  pack,
  examCode,
  aiConfig,
  onOpenSettings,
}: {
  pack: Pack;
  examCode: string;
  aiConfig: AIConfig;
  onOpenSettings: () => void;
}) {
  const exam = pack.exams.find((e) => e.code === examCode) ?? pack.exams[0]!;
  const [objectiveId, setObjectiveId] = useState(exam.objectives[0]!.id);
  const [draft, setDraft] = useState("");

  // No-AI self-grade state
  const [checklistOpen, setChecklistOpen] = useState(false);
  const [checkedFacts, setCheckedFacts] = useState<Record<number, boolean>>({});

  // AI grade state
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiFeedback, setAiFeedback] = useState<ExplainItBackFeedback | null>(null);

  const objective = exam.objectives.find((o) => o.id === objectiveId) ?? exam.objectives[0]!;

  const referenceFacts = useMemo(() => {
    const matchingItems = pack.items.filter((item) =>
      item.objectives.some((ref) => normalizeObjectiveId(exam, ref) === objective.id),
    );
    const facts: string[] = [];
    for (const item of matchingItems) {
      if (item.explanation && !facts.includes(item.explanation)) {
        facts.push(item.explanation);
      }
    }
    if (facts.length === 0) {
      facts.push(`Define ${objective.title} and explain when it applies in practice.`);
    }
    return facts;
  }, [pack, exam, objective]);

  const concepts = useMemo(() => {
    const matchingItems = pack.items.filter((item) =>
      item.objectives.some((ref) => normalizeObjectiveId(exam, ref) === objective.id),
    );
    return [...new Set(matchingItems.flatMap((i) => i.concepts))];
  }, [pack, exam, objective]);

  const resetForObjective = (nextId: string) => {
    setObjectiveId(nextId);
    setDraft("");
    setChecklistOpen(false);
    setCheckedFacts({});
    setAiFeedback(null);
    setAiError(null);
  };

  const canUseAi = !aiConfig.noAiMode && aiConfig.activeProviderId !== null;

  const handleGradeWithAi = async () => {
    if (!canUseAi || !aiConfig.activeProviderId || !draft.trim()) return;
    setAiLoading(true);
    setAiError(null);
    setAiFeedback(null);
    try {
      const provider = buildProvider(aiConfig.activeProviderId, aiConfig);
      const fb = await gradeExplainItBack(provider, {
        topicTitle: `${objective.id} ${objective.title}`,
        referenceFacts,
        userExplanation: draft.trim(),
      });
      setAiFeedback(fb);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : String(err));
    } finally {
      setAiLoading(false);
    }
  };

  const coveredCount = referenceFacts.filter((_, i) => checkedFacts[i]).length;
  const selfScorePct = Math.round((coveredCount / Math.max(1, referenceFacts.length)) * 100);

  return (
    <div className="explain-page">
      <header className="mastery-head">
        <div>
          <h2>Explain-it-Back · {exam.code}</h2>
          <p className="k-muted-text">
            Feynman check: teach the objective in plain language from memory. Grade yourself with the offline fact checklist
            (No-AI) or grade against a connected AI provider.
          </p>
        </div>
      </header>

      <section className="exam-card noai-form">
        <label>
          Objective to explain
          <select value={objective.id} onChange={(e) => resetForObjective(e.target.value)}>
            {exam.objectives.map((o) => (
              <option key={o.id} value={o.id}>
                {o.id} · {o.title}
              </option>
            ))}
          </select>
        </label>

        {concepts.length > 0 && (
          <div className="explain-concepts">
            <span className="k-muted-text">Key concepts:</span>
            {concepts.map((c) => (
              <span key={c} className="storage-pill">
                {c}
              </span>
            ))}
          </div>
        )}

        <label>
          Explain <strong>{objective.title}</strong> as if teaching a teammate
          <textarea
            rows={6}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Write what this concept does, why it matters, common pitfalls, and a concrete example…"
          />
        </label>

        <div className="explain-actions">
          <button
            type="button"
            className="k-primary k-inline-btn"
            disabled={!draft.trim()}
            onClick={() => setChecklistOpen(true)}
          >
            Self-grade with fact checklist (No-AI)
          </button>

          {canUseAi ? (
            <button
              type="button"
              disabled={!draft.trim() || aiLoading}
              onClick={() => void handleGradeWithAi()}
            >
              {aiLoading ? "Grading with AI…" : `Grade with AI (${aiConfig.activeProviderId})`}
            </button>
          ) : (
            <button type="button" onClick={onOpenSettings}>
              {aiConfig.noAiMode ? "No-AI Mode active (AI Settings)" : "Connect AI for tutor grading"}
            </button>
          )}
        </div>
      </section>

      {aiError && (
        <div className="pack-issues" role="alert">
          {aiError}
        </div>
      )}

      {checklistOpen && (
        <section className="exam-card">
          <div className="k-section-head">
            <h3>Self-Grade Fact Checklist ({coveredCount}/{referenceFacts.length} · {selfScorePct}%)</h3>
            <span className="k-muted-text">Tick each point you covered accurately in your explanation</span>
          </div>
          <ul className="explain-checklist">
            {referenceFacts.map((fact, idx) => (
              <li key={idx}>
                <label className="exam-checkbox">
                  <input
                    type="checkbox"
                    checked={Boolean(checkedFacts[idx])}
                    onChange={(e) => setCheckedFacts((prev) => ({ ...prev, [idx]: e.target.checked }))}
                  />
                  <span>{fact}</span>
                </label>
              </li>
            ))}
          </ul>
        </section>
      )}

      {aiFeedback && (
        <section className="exam-card">
          <div className="k-section-head">
            <h3>AI Tutor Feedback · {Math.round(aiFeedback.score * 100)}%</h3>
            <span className="k-muted-text">Provider: {aiConfig.activeProviderId}</span>
          </div>
          <p>{aiFeedback.summary}</p>
          {aiFeedback.covered.length > 0 && (
            <>
              <strong>Covered well</strong>
              <ul>
                {aiFeedback.covered.map((c, i) => (
                  <li key={i}>{c}</li>
                ))}
              </ul>
            </>
          )}
          {aiFeedback.gaps.length > 0 && (
            <>
              <strong>Gaps to review</strong>
              <ul>
                {aiFeedback.gaps.map((g, i) => (
                  <li key={i}>{g}</li>
                ))}
              </ul>
            </>
          )}
          <p className="provider-notice">
            <strong>Follow-up question:</strong> {aiFeedback.followUpQuestion}
          </p>
        </section>
      )}
    </div>
  );
}
