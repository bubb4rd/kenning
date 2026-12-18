import { useEffect, useMemo, useRef, useState } from "react";
import { gradeExplainItBack, PROVIDER_CATALOG, type AIConfig, type ExplainItBackFeedback } from "@kenning/ai";
import {
  normalizeObjectiveId,
  updateMastery,
  type LearnerProfile,
  type ObjectiveMastery,
  type Pack,
} from "@kenning/core";
import type { Repository } from "@kenning/storage";
import { Button, CheckCircleIcon, CpuIcon, GearIcon, InlineMarkdown, Markdown, Select, StatusBadge, useToast } from "@kenning/ui";
import { buildProvider } from "./aiRuntime.ts";
import { objectiveGroups } from "./pickerOptions.tsx";

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function draftContainsWord(draft: string, word: string): boolean {
  if (!word) return false;
  return new RegExp(`\\b${escapeRegExp(word)}\\b`, "i").test(draft);
}

export function ExplainView({
  pack,
  examCode,
  aiConfig,
  repo,
  masteries,
  learnerProfile = null,
  initialObjectiveId = null,
  onConsumeInitialObjective,
  onMasteryChanged,
  onOpenSettings,
}: {
  pack: Pack;
  examCode: string;
  aiConfig: AIConfig;
  repo?: Repository;
  masteries?: ObjectiveMastery[];
  learnerProfile?: LearnerProfile | null;
  initialObjectiveId?: string | null;
  onConsumeInitialObjective?: () => void;
  onMasteryChanged?: () => Promise<void>;
  onOpenSettings: () => void;
}) {
  const exam = pack.exams.find((e) => e.code === examCode) ?? pack.exams[0]!;
  const { pushError } = useToast();
  const [objectiveId, setObjectiveId] = useState(() => {
    if (initialObjectiveId && exam.objectives.some((o) => o.id === initialObjectiveId)) {
      return initialObjectiveId;
    }
    return exam.objectives[0]?.id ?? "";
  });
  const [draft, setDraft] = useState("");

  const [checklistOpen, setChecklistOpen] = useState(false);
  const [checkedFacts, setCheckedFacts] = useState<Record<number, boolean>>({});
  const [selfSaved, setSelfSaved] = useState(false);

  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiFeedback, setAiFeedback] = useState<ExplainItBackFeedback | null>(null);
  const aiReqIdRef = useRef(0);

  const onConsumeRef = useRef(onConsumeInitialObjective);
  onConsumeRef.current = onConsumeInitialObjective;

  useEffect(() => {
    if (!initialObjectiveId) return;
    if (exam.objectives.some((o) => o.id === initialObjectiveId)) {
      aiReqIdRef.current += 1;
      setAiLoading(false);
      setObjectiveId(initialObjectiveId);
      setDraft("");
      setChecklistOpen(false);
      setCheckedFacts({});
      setSelfSaved(false);
      setAiFeedback(null);
      setAiError(null);
    }
    onConsumeRef.current?.();
  }, [initialObjectiveId, exam.objectives]);

  const objective = exam.objectives.find((o) => o.id === objectiveId) ?? exam.objectives[0] ?? null;

  const referenceFacts = useMemo(() => {
    if (!objective) return [];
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
    if (!objective) return [];
    const matchingItems = pack.items.filter((item) =>
      item.objectives.some((ref) => normalizeObjectiveId(exam, ref) === objective.id),
    );
    return [...new Set(matchingItems.flatMap((i) => i.concepts))];
  }, [pack, exam, objective]);

  const resetForObjective = (nextId: string) => {
    aiReqIdRef.current += 1;
    setAiLoading(false);
    setObjectiveId(nextId);
    setDraft("");
    setChecklistOpen(false);
    setCheckedFacts({});
    setSelfSaved(false);
    setAiFeedback(null);
    setAiError(null);
  };

  const recordExplainMastery = async (score01: number): Promise<boolean> => {
    if (!repo || !objective) return true;
    try {
      const clamped = Math.max(0, Math.min(1, score01));
      const existing = masteries?.find((m) => m.objectiveId === objective.id) ?? null;
      const next = updateMastery(existing, 0.55, clamped, clamped >= 0.75);
      await repo.upsertMastery({
        packId: pack.id,
        examCode: exam.code,
        objectiveId: objective.id,
        score: next.score,
        attempts: next.attempts,
        correctCount: next.correctCount,
        rating: next.rating,
        rd: next.rd,
        volatility: next.volatility,
        fluency: next.fluency,
        updatedAt: new Date().toISOString(),
      });
      if (onMasteryChanged) await onMasteryChanged();
      return true;
    } catch (err) {
      pushError(err, { id: "save-progress-error", action: "Saving mastery score" });
      return false;
    }
  };

  const canUseAi =
    !aiConfig.noAiMode &&
    aiConfig.activeProviderId !== null &&
    !aiConfig.disabledProviders?.[aiConfig.activeProviderId];
  const providerDisplayName =
    (aiConfig.activeProviderId
      ? PROVIDER_CATALOG.find((p) => p.id === aiConfig.activeProviderId)?.shortName
      : null) ?? aiConfig.activeProviderId ?? "AI";

  const handleGradeWithAi = async () => {
    if (!canUseAi || !aiConfig.activeProviderId || !draft.trim() || !objective) return;
    const reqId = ++aiReqIdRef.current;
    setAiLoading(true);
    setAiError(null);
    setAiFeedback(null);
    try {
      const provider = buildProvider(aiConfig.activeProviderId, aiConfig);
      const diagnosticFacts = [...referenceFacts];
      if (learnerProfile) {
        const bottlenecks = learnerProfile.bottleneckConcepts.filter((b) =>
          b.objectiveIds.includes(objective.id),
        );
        if (bottlenecks.length > 0) {
          diagnosticFacts.push(
            `Learner recurring bottleneck concepts on this objective: ${bottlenecks
              .slice(0, 3)
              .map((b) => `${b.displayLabel} (${Math.round(b.score * 100)}%)`)
              .join(", ")}. Check whether their explanation clears these up.`,
          );
        }
        const spin = learnerProfile.wheelSpinning.find((w) => w.objectiveId === objective.id);
        if (spin) {
          diagnosticFacts.push(
            `Learner recently missed ${spin.recentMisses}/${spin.recentAttempts} questions on ${spin.label}. Highlight any lingering misconception clearly.`,
          );
        }
      }
      const fb = await gradeExplainItBack(provider, {
        topicTitle: `${objective.id} ${objective.title}`,
        referenceFacts: diagnosticFacts,
        userExplanation: draft.trim(),
      });
      if (reqId !== aiReqIdRef.current) return;
      setAiFeedback(fb);
      await recordExplainMastery(fb.score);
    } catch (err) {
      if (reqId !== aiReqIdRef.current) return;
      const toastId = pushError(err, {
        id: "explain-ai-error",
        action: "AI review",
        providerName: providerDisplayName,
        actions: [
          { label: "Retry", onClick: () => void handleGradeWithAi() },
          { label: "AI settings", onClick: onOpenSettings },
        ],
      });
      if (!toastId) {
        setAiError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (reqId === aiReqIdRef.current) {
        setAiLoading(false);
      }
    }
  };

  const coveredCount = referenceFacts.filter((_, i) => checkedFacts[i]).length;
  const selfScorePct = Math.round((coveredCount / Math.max(1, referenceFacts.length)) * 100);

  const handleSaveSelfCheck = async () => {
    const saved = await recordExplainMastery(coveredCount / Math.max(1, referenceFacts.length));
    if (saved) setSelfSaved(true);
  };

  const wordCount = draft.trim() ? draft.trim().split(/\s+/).length : 0;
  const termUse = useMemo(
    () =>
      concepts.map((c) => {
        const words = c.toLowerCase().split(/[-_\s]+/).filter(Boolean);
        return {
          term: c.replace(/[-_]+/g, " "),
          used: words.length > 0 && words.every((w) => draftContainsWord(draft, w)),
        };
      }),
    [concepts, draft],
  );
  const usedTerms = termUse.filter((t) => t.used).length;

  if (!objective) {
    return (
      <div className="stack-page">
        <header className="screen-head">
          <div>
            <h1 className="screen-title">Explain it back</h1>
            <p className="screen-sub">Explain an objective from memory, then check it against the pack&apos;s facts.</p>
          </div>
        </header>
        <section className="sheet">
          <p className="k-muted-text">This exam has no objectives defined yet. Choose another pack or add objectives first.</p>
        </section>
      </div>
    );
  }

  return (
    <div className="stack-page">
      <header className="screen-head">
        <div>
          <h1 className="screen-title">Explain it back</h1>
          <p className="screen-sub">Explain an objective from memory, then check it against the pack&apos;s facts.</p>
        </div>
      </header>

      <div className="explain-layout">
        <section className="sheet form-stack">
          <label className="field-label">
            <span>Objective</span>
            <Select
              size="sm"
              aria-label="Objective"
              value={objective.id}
              onChange={resetForObjective}
              options={objectiveGroups(exam)}
            />
          </label>

          <label className="field-label">
            <span>
              Explain <strong>{objective.title}</strong> to a teammate
            </span>
            <textarea
              rows={11}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="What it is, why it matters, where people trip up, and one real example."
            />
          </label>

          <div className="form-actions">
            <Button
              variant="primary"
              icon={<CheckCircleIcon size={14} />}
              disabled={!draft.trim()}
              onClick={() => setChecklistOpen(true)}
            >
              Check against facts
            </Button>

            {canUseAi ? (
              <Button
                variant="secondary"
                icon={<CpuIcon size={14} />}
                disabled={!draft.trim() || aiLoading}
                onClick={() => void handleGradeWithAi()}
              >
                {aiLoading ? "Grading…" : `Grade with ${providerDisplayName}`}
              </Button>
            ) : (
              <Button variant="quiet" icon={<GearIcon size={14} />} onClick={onOpenSettings}>
                {aiConfig.noAiMode ? "AI grading is off (No-AI mode)" : "Connect an AI tutor"}
              </Button>
            )}
            <span className="explain-count tabular">
              {wordCount} word{wordCount === 1 ? "" : "s"}
            </span>
          </div>
        </section>

        {termUse.length > 0 && (
          <aside className="explain-terms" aria-label="Key terms">
            <p className="explain-terms-head tabular">
              <strong>Key terms</strong> {usedTerms} of {termUse.length} used
            </p>
            <ul>
              {termUse.map((t) => (
                <li key={t.term} className={t.used ? "is-used" : ""}>
                  {t.used ? <CheckCircleIcon size={14} /> : <span className="explain-term-dot" aria-hidden="true" />}
                  <span>{t.term}</span>
                  <span className="sr-only">{t.used ? "used" : "not used yet"}</span>
                </li>
              ))}
            </ul>
          </aside>
        )}
      </div>

      {aiError && (
        <div className="pack-issues" role="alert">
          {aiError}
        </div>
      )}

      {checklistOpen && (
        <section className="sheet">
          <div className="k-section-head">
            <h2 className="sheet-title" style={{ margin: 0 }}>
              Fact checklist
            </h2>
            <StatusBadge
              status={selfScorePct >= 75 ? "correct" : selfScorePct > 0 ? "partial" : "unanswered"}
              label={`${coveredCount} of ${referenceFacts.length}, ${selfScorePct}%`}
            />
          </div>
          <p className="k-muted-text" style={{ marginBottom: 12 }}>
            Tick each fact your explanation got right.
          </p>
          <ul className="explain-checklist">
            {referenceFacts.map((fact, idx) => (
              <li key={idx}>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={Boolean(checkedFacts[idx])}
                    onChange={(e) => {
                      setCheckedFacts((prev) => ({ ...prev, [idx]: e.target.checked }));
                      setSelfSaved(false);
                    }}
                  />
                  <span>{fact}</span>
                </label>
              </li>
            ))}
          </ul>
          {repo && (
            <div className="form-actions" style={{ marginTop: 14 }}>
              <Button
                variant="secondary"
                size="sm"
                icon={<CheckCircleIcon size={13} />}
                disabled={selfSaved}
                onClick={() => void handleSaveSelfCheck()}
              >
                {selfSaved ? "Saved to mastery" : "Save self-check to mastery"}
              </Button>
            </div>
          )}
        </section>
      )}

      {aiFeedback && (
        <section className="sheet form-stack">
          <div className="k-section-head" style={{ marginBottom: 0 }}>
            <h2 className="sheet-title" style={{ margin: 0 }}>
              AI tutor feedback
            </h2>
            <StatusBadge
              status={aiFeedback.score >= 0.75 ? "correct" : "partial"}
              label={`${Math.round(aiFeedback.score * 100)}%, ${providerDisplayName}`}
            />
          </div>
          <Markdown content={aiFeedback.summary} baseHeadingLevel={3} breaks className="explain-ai-summary" />
          {aiFeedback.covered.length > 0 && (
            <div>
              <strong>Covered well</strong>
              <ul className="learn-notes-list">
                {aiFeedback.covered.map((c, i) => (
                  <li key={i}>
                    <InlineMarkdown content={c} />
                  </li>
                ))}
              </ul>
            </div>
          )}
          {aiFeedback.gaps.length > 0 && (
            <div>
              <strong>Gaps to review</strong>
              <ul className="learn-notes-list">
                {aiFeedback.gaps.map((g, i) => (
                  <li key={i}>
                    <InlineMarkdown content={g} />
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p>
            <strong>Try next:</strong> <InlineMarkdown content={aiFeedback.followUpQuestion} />
          </p>
        </section>
      )}
    </div>
  );
}
