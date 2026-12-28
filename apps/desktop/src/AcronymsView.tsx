import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { gradeExplainItBack, PROVIDER_CATALOG, type AIConfig, type ExplainItBackFeedback } from "@kenning/ai";
import {
  acronymReviewItemId,
  buildConfusableChoices,
  classifyAcronymStatus,
  extractAcronymRoleKeywords,
  gradeAcronymExpansion,
  gradeAcronymTerm,
  scheduleReview,
  selectNextAcronym,
  type AcronymEntry,
  type AcronymGradeResult,
  type Pack,
  type ReviewCard,
  type ReviewRating,
} from "@kenning/core";
import type { Repository } from "@kenning/storage";
import {
  AnswerArt,
  Button,
  CpuIcon,
  FlagIcon,
  Kbd,
  SearchIcon,
  Segmented,
  Select,
  SparkleIcon,
  StatusBadge,
  StreakPill,
  Switch,
  useToast,
} from "@kenning/ui";
import { loadPinnedAcronyms, togglePinnedAcronym } from "./acronymPins.ts";
import { buildProvider } from "./aiRuntime.ts";
import { isRunMilestone } from "./milestones.ts";

type AcronymViewTab = "trainer" | "bank";
type RecallMode = "write_in" | "reverse" | "confusables" | "mixed";
type BankStatusFilter = "all" | "pinned" | "due" | "learning" | "unseen" | "mastered";

const ROLE_CHECK_PREF_KEY = "kenning.acronyms.roleCheck.v1";

function loadRoleCheckPref(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(ROLE_CHECK_PREF_KEY) === "true";
  } catch {
    return false;
  }
}

function scrubTermFromCue(entry: AcronymEntry): string {
  const raw = entry.examCue ?? entry.summary;
  const escaped = entry.term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return raw.replace(new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, "gi"), "____");
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function containsKeyword(draft: string, word: string): boolean {
  if (!word) return false;
  return new RegExp(`\\b${escapeRegExp(word)}`, "i").test(draft);
}

interface TrainerOutcome {
  kind: "correct" | "partial" | "miss" | "reveal";
  restored?: boolean;
  modeUsed: "write_in" | "reverse" | "confusables";
  typed: string;
  expansionResult?: AcronymGradeResult;
  ratingSaved: ReviewRating;
}

function TrainerFeedback({
  outcome,
  entry,
  streak,
}: {
  outcome: TrainerOutcome;
  entry: AcronymEntry;
  streak: number;
}) {
  const live = !outcome.restored;
  const kind = outcome.kind === "correct" && isRunMilestone(streak) ? "run" : outcome.kind;
  const { tone, headline } = {
    correct: { tone: "k-correct", headline: "Nailed it" },
    run: { tone: "k-correct", headline: `${streak} correct in a row` },
    partial: { tone: "k-partial", headline: `Close (${Math.round((outcome.expansionResult?.score ?? 0.5) * 100)}%)` },
    miss: { tone: "k-incorrect", headline: "Not quite" },
    reveal: { tone: "", headline: "Revealed. Scheduled for quick review." },
  }[kind];

  return (
    <div className="k-illustrated">
      <div
        className={`acr-result-head k-feedback k-art-panel ${tone}`}
        data-moment={kind}
        data-live={live || undefined}
        role="status"
      >
        <AnswerArt kind={kind} streak={streak} animate={live} concepts={[]} />
        <div className="k-feedback-title">
          <strong>{headline}</strong>
          {(kind === "miss" || kind === "partial") && (
            <span className="acr-typed-echo">You entered: &ldquo;{outcome.typed}&rdquo;</span>
          )}
        </div>
        <div className="k-feedback-copy acr-answer-reveal">
          <span className="acr-answer-term mono">{entry.term}</span>
          <span className="acr-answer-exp">{entry.expansion}</span>
        </div>
      </div>
    </div>
  );
}

export function AcronymsView({
  pack,
  examCode,
  reviewCards,
  repo,
  aiConfig,
  singleKeyShortcuts = true,
  initialTerm = null,
  onConsumeInitialTerm,
  onCardsChanged,
  onOpenSettings,
}: {
  pack: Pack;
  examCode: string;
  reviewCards: ReviewCard[];
  repo: Repository;
  aiConfig?: AIConfig;
  singleKeyShortcuts?: boolean;
  initialTerm?: string | null;
  onConsumeInitialTerm?: () => void;
  onCardsChanged: () => Promise<void>;
  onOpenSettings?: () => void;
}) {
  const { pushError } = useToast();
  const exam = pack.exams.find((e) => e.code === examCode) ?? pack.exams[0]!;
  const acronyms = useMemo(() => exam.acronyms ?? [], [exam]);

  const [viewTab, setViewTab] = useState<AcronymViewTab>("trainer");
  const [recallMode, setRecallMode] = useState<RecallMode>("write_in");
  const [domainFilter, setDomainFilter] = useState<string>("all");
  const [roleCheckEnabled, setRoleCheckEnabled] = useState<boolean>(loadRoleCheckPref);
  const [pinnedTerms, setPinnedTerms] = useState<Set<string>>(() => loadPinnedAcronyms(pack.id, exam.code));

  // Bank state
  const [bankQuery, setBankQuery] = useState("");
  const [bankStatusFilter, setBankStatusFilter] = useState<BankStatusFilter>("all");
  const [maskExpansions, setMaskExpansions] = useState(false);
  const [revealedBankTerms, setRevealedBankTerms] = useState<Set<string>>(() => new Set());

  // Trainer session state
  const [repSeed, setRepSeed] = useState(1);
  const [activeTerm, setActiveTerm] = useState<string | null>(initialTerm);
  const [recentTerms, setRecentTerms] = useState<string[]>([]);
  const [localCards, setLocalCards] = useState<Map<string, ReviewCard>>(() => new Map());
  const [answerInput, setAnswerInput] = useState("");
  const [outcome, setOutcome] = useState<TrainerOutcome | null>(null);
  const [streak, setStreak] = useState(0);
  const [sessionDone, setSessionDone] = useState(0);
  const [compareTerm, setCompareTerm] = useState<string | null>(null);
  const [roleDraft, setRoleDraft] = useState("");
  const [roleAiLoading, setRoleAiLoading] = useState(false);
  const [roleAiFeedback, setRoleAiFeedback] = useState<ExplainItBackFeedback | null>(null);
  const [roleAiError, setRoleAiError] = useState<string | null>(null);
  const roleAiReqIdRef = useRef(0);

  const startedAtRef = useRef<number>(Date.now());
  const inputRef = useRef<HTMLInputElement | null>(null);
  const onConsumeRef = useRef(onConsumeInitialTerm);
  onConsumeRef.current = onConsumeInitialTerm;

  useEffect(() => {
    setPinnedTerms(loadPinnedAcronyms(pack.id, exam.code));
    setDomainFilter("all");
    setActiveTerm(null);
    setRecentTerms([]);
    setLocalCards(new Map());
    setOutcome(null);
    setAnswerInput("");
    setCompareTerm(null);
    setRoleDraft("");
    setRoleAiFeedback(null);
    setRoleAiError(null);
    setStreak(0);
    setSessionDone(0);
    setRepSeed((s) => s + 1);
  }, [pack.id, exam.code]);

  useEffect(() => {
    if (!initialTerm) return;
    const matched = acronyms.find((a) => a.term.toLowerCase() === initialTerm.toLowerCase());
    if (matched) {
      setViewTab("trainer");
      setDomainFilter("all");
      setActiveTerm(matched.term);
      setOutcome(null);
      setAnswerInput("");
      setCompareTerm(null);
      setRoleDraft("");
      setRoleAiFeedback(null);
      setRoleAiError(null);
      startedAtRef.current = Date.now();
    }
    onConsumeRef.current?.();
  }, [initialTerm, acronyms]);

  const cardsByItemId = useMemo(() => {
    const map = new Map<string, ReviewCard>();
    for (const c of reviewCards) map.set(c.itemId, c);
    for (const [id, local] of localCards) {
      const persisted = map.get(id);
      if (!persisted || Date.parse(local.updatedAt) >= Date.parse(persisted.updatedAt)) {
        map.set(id, local);
      }
    }
    return map;
  }, [reviewCards, localCards]);

  const acronymByLower = useMemo(() => {
    const map = new Map<string, AcronymEntry>();
    for (const a of acronyms) map.set(a.term.toLowerCase(), a);
    return map;
  }, [acronyms]);

  const nowIso = useMemo(() => new Date().toISOString(), [reviewCards, localCards, repSeed]);

  const summaryCounts = useMemo(() => {
    let mastered = 0;
    let learning = 0;
    let due = 0;
    let unseen = 0;
    for (const a of acronyms) {
      const card = cardsByItemId.get(acronymReviewItemId(exam.code, a.term));
      const status = classifyAcronymStatus(card, nowIso);
      if (status === "mastered") mastered++;
      else if (status === "due") due++;
      else if (status === "learning") learning++;
      else unseen++;
    }
    return { mastered, learning, due, unseen };
  }, [acronyms, cardsByItemId, exam.code, nowIso]);

  const domainOptions = useMemo(() => {
    const opts = [{ value: "all", label: `All domains (${acronyms.length})` }];
    for (const d of exam.blueprint.domains) {
      const count = acronyms.filter((a) => a.objectives.some((o) => o.split(".")[0] === d.id)).length;
      if (count > 0) {
        opts.push({ value: d.id, label: `${d.id}.0 ${d.title} (${count})` });
      }
    }
    return opts;
  }, [exam.blueprint.domains, acronyms]);

  const currentEntry = useMemo<AcronymEntry | null>(() => {
    if (acronyms.length === 0) return null;
    if (activeTerm) {
      const found = acronyms.find((a) => a.term.toLowerCase() === activeTerm.toLowerCase());
      if (found) return found;
    }
    return selectNextAcronym(acronyms, cardsByItemId, {
      examCode: exam.code,
      domainId: domainFilter === "all" ? null : domainFilter,
      pinnedTerms,
      recentTerms,
      now: nowIso,
      seed: repSeed,
    });
  }, [acronyms, activeTerm, cardsByItemId, exam.code, domainFilter, pinnedTerms, recentTerms, nowIso, repSeed]);

  const effectiveMode: "write_in" | "reverse" | "confusables" = useMemo(() => {
    if (recallMode !== "mixed") return recallMode;
    const mod = repSeed % 3;
    if (mod === 0) return "confusables";
    return mod === 1 ? "write_in" : "reverse";
  }, [recallMode, repSeed]);

  const confusableChoices = useMemo(() => {
    if (!currentEntry || effectiveMode !== "confusables") return [];
    return buildConfusableChoices(currentEntry, acronyms, repSeed * 31 + currentEntry.term.length);
  }, [currentEntry, effectiveMode, acronyms, repSeed]);

  useEffect(() => {
    if (viewTab === "trainer" && !outcome && (effectiveMode === "write_in" || effectiveMode === "reverse")) {
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [viewTab, outcome, effectiveMode, currentEntry?.term]);

  const persistCardRating = useCallback(
    async (entry: AcronymEntry, rating: ReviewRating) => {
      const itemId = acronymReviewItemId(exam.code, entry.term);
      const existing = cardsByItemId.get(itemId) ?? null;
      const nextCard = scheduleReview(existing, pack.id, itemId, rating, new Date().toISOString());
      setLocalCards((prev) => {
        const next = new Map(prev);
        next.set(itemId, nextCard);
        return next;
      });
      try {
        await repo.upsertReviewCard(nextCard);
        await onCardsChanged();
      } catch (err) {
        setLocalCards((prev) => {
          const next = new Map(prev);
          if (existing) next.set(itemId, existing);
          else next.delete(itemId);
          return next;
        });
        pushError(err, { id: "save-progress-error", action: "Saving acronym progress" });
      }
    },
    [exam.code, cardsByItemId, pack.id, repo, onCardsChanged, pushError],
  );

  const advanceNext = useCallback(() => {
    if (acronyms.length === 0) return;
    const nextSeed = repSeed + 1;
    const nextRecent = currentEntry?.term
      ? [...recentTerms, currentEntry.term].slice(-24)
      : recentTerms;
    const nextPick = selectNextAcronym(acronyms, cardsByItemId, {
      examCode: exam.code,
      domainId: domainFilter === "all" ? null : domainFilter,
      pinnedTerms,
      excludeTerm: currentEntry?.term ?? null,
      recentTerms: nextRecent,
      now: new Date().toISOString(),
      seed: nextSeed,
    });
    setRepSeed(nextSeed);
    setRecentTerms(nextRecent);
    setActiveTerm(nextPick?.term ?? null);
    setOutcome(null);
    setAnswerInput("");
    setCompareTerm(null);
    roleAiReqIdRef.current += 1;
    setRoleAiLoading(false);
    setRoleDraft("");
    setRoleAiFeedback(null);
    setRoleAiError(null);
    startedAtRef.current = Date.now();
  }, [acronyms, repSeed, recentTerms, cardsByItemId, exam.code, domainFilter, pinnedTerms, currentEntry?.term]);

  const handleSubmitWriteIn = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!currentEntry || outcome) return;
    const trimmed = answerInput.trim();
    if (!trimmed) return;

    const elapsedMs = Date.now() - startedAtRef.current;
    let correct = false;
    let partial = false;
    let expansionResult: AcronymGradeResult | undefined;

    if (effectiveMode === "write_in") {
      expansionResult = gradeAcronymExpansion(currentEntry, trimmed);
      correct = expansionResult.correct;
      partial = expansionResult.partial;
    } else {
      const res = gradeAcronymTerm(currentEntry, trimmed);
      correct = res.correct;
    }

    const rating: ReviewRating = correct ? (elapsedMs < 7_000 ? 4 : 3) : partial ? 2 : 1;
    setActiveTerm(currentEntry.term);
    setOutcome({
      kind: correct ? "correct" : partial ? "partial" : "miss",
      modeUsed: effectiveMode,
      typed: trimmed,
      expansionResult,
      ratingSaved: rating,
    });
    setSessionDone((n) => n + 1);
    setStreak((s) => (correct ? s + 1 : 0));
    await persistCardRating(currentEntry, rating);
  };

  const handlePickConfusable = useCallback(
    async (pickedTerm: string) => {
      if (!currentEntry || outcome) return;
      const elapsedMs = Date.now() - startedAtRef.current;
      const correct = pickedTerm.toLowerCase() === currentEntry.term.toLowerCase();
      const rating: ReviewRating = correct ? (elapsedMs < 6_000 ? 4 : 3) : 1;
      setActiveTerm(currentEntry.term);
      setOutcome({
        kind: correct ? "correct" : "miss",
        modeUsed: "confusables",
        typed: pickedTerm,
        ratingSaved: rating,
      });
      setSessionDone((n) => n + 1);
      setStreak((s) => (correct ? s + 1 : 0));
      await persistCardRating(currentEntry, rating);
    },
    [currentEntry, outcome, persistCardRating],
  );

  const handleReveal = async () => {
    if (!currentEntry || outcome) return;
    setActiveTerm(currentEntry.term);
    setOutcome({
      kind: "reveal",
      modeUsed: effectiveMode,
      typed: answerInput.trim(),
      ratingSaved: 1,
    });
    setSessionDone((n) => n + 1);
    setStreak(0);
    await persistCardRating(currentEntry, 1);
  };

  const handleOverrideRating = async (rating: ReviewRating) => {
    if (!currentEntry || !outcome) return;
    setOutcome({ ...outcome, ratingSaved: rating });
    await persistCardRating(currentEntry, rating);
  };

  const handleTogglePin = (term: string) => {
    const next = togglePinnedAcronym(pack.id, exam.code, term);
    setPinnedTerms(next);
  };

  const handleToggleRoleCheck = (next: boolean) => {
    setRoleCheckEnabled(next);
    try {
      window.localStorage.setItem(ROLE_CHECK_PREF_KEY, String(next));
    } catch {
      // ignore
    }
  };

  const canUseAi = Boolean(
    aiConfig &&
      !aiConfig.noAiMode &&
      aiConfig.activeProviderId &&
      !aiConfig.disabledProviders?.[aiConfig.activeProviderId],
  );
  const providerDisplayName =
    (aiConfig?.activeProviderId
      ? PROVIDER_CATALOG.find((p) => p.id === aiConfig.activeProviderId)?.shortName
      : null) ?? aiConfig?.activeProviderId ?? "AI";

  const handleAiRoleCheck = async () => {
    if (!currentEntry || !aiConfig || !aiConfig.activeProviderId || !canUseAi || !roleDraft.trim()) return;
    const reqId = ++roleAiReqIdRef.current;
    setRoleAiLoading(true);
    setRoleAiError(null);
    try {
      const provider = buildProvider(aiConfig.activeProviderId, aiConfig);
      const fb = await gradeExplainItBack(provider, {
        topicTitle: `${currentEntry.term}: ${currentEntry.expansion} (${pack.title} ${exam.code})`,
        referenceFacts: [
          `${currentEntry.term} stands for ${currentEntry.expansion}.`,
          currentEntry.summary,
          ...(currentEntry.examCue ? [currentEntry.examCue] : []),
        ],
        userExplanation: roleDraft.trim(),
      });
      if (reqId !== roleAiReqIdRef.current) return;
      setRoleAiFeedback(fb);
    } catch (err) {
      if (reqId !== roleAiReqIdRef.current) return;
      const toastId = pushError(err, {
        id: "acronym-role-error",
        action: "Role check",
        providerName: providerDisplayName,
        actions: [
          { label: "Retry", onClick: () => void handleAiRoleCheck() },
          ...(onOpenSettings ? [{ label: "AI settings", onClick: onOpenSettings }] : []),
        ],
      });
      if (!toastId) {
        setRoleAiError(err instanceof Error ? err.message : "Could not grade explanation right now.");
      }
    } finally {
      if (reqId === roleAiReqIdRef.current) {
        setRoleAiLoading(false);
      }
    }
  };

  // Single-key shortcuts for Confusables mode (1-4) and Enter to advance after outcome
  useEffect(() => {
    if (viewTab !== "trainer") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      if (document.querySelector('[aria-modal="true"], [data-k-popover]')) return;
      const target = e.target as HTMLElement | null;
      const inField =
        target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable);
      const inInteractive =
        target &&
        (/^(BUTTON|A|SUMMARY)$/.test(target.tagName) ||
          Boolean(target.closest('button, a, summary, [role="button"], [role="link"], [role="tab"], aside.tutor-panel')));

      if (outcome && e.key === "Enter" && !inField && !inInteractive) {
        e.preventDefault();
        advanceNext();
        return;
      }
      if (!outcome && effectiveMode === "confusables" && singleKeyShortcuts && !inField) {
        const idx = Number(e.key) - 1;
        if (idx >= 0 && idx < confusableChoices.length) {
          e.preventDefault();
          void handlePickConfusable(confusableChoices[idx]!);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [viewTab, outcome, effectiveMode, singleKeyShortcuts, confusableChoices, advanceNext, handlePickConfusable]);

  const bankFiltered = useMemo(() => {
    const q = bankQuery.trim().toLowerCase();
    return acronyms
      .filter((a) => {
        if (domainFilter !== "all" && !a.objectives.some((o) => o.split(".")[0] === domainFilter)) {
          return false;
        }
        const card = cardsByItemId.get(acronymReviewItemId(exam.code, a.term));
        const status = classifyAcronymStatus(card, nowIso);
        if (bankStatusFilter === "pinned" && !pinnedTerms.has(a.term.toUpperCase())) return false;
        if (bankStatusFilter !== "all" && bankStatusFilter !== "pinned" && status !== bankStatusFilter) return false;
        if (!q) return true;
        return (
          a.term.toLowerCase().includes(q) ||
          a.expansion.toLowerCase().includes(q) ||
          a.summary.toLowerCase().includes(q) ||
          a.objectives.some((o) => o.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => a.term.localeCompare(b.term));
  }, [acronyms, domainFilter, cardsByItemId, exam.code, nowIso, bankStatusFilter, pinnedTerms, bankQuery]);

  if (acronyms.length === 0) {
    return (
      <div className="stack-page">
        <header className="screen-head">
          <div>
            <h1 className="screen-title">Acronyms</h1>
            <p className="screen-sub">No acronym bank is attached to {exam.title} yet.</p>
          </div>
        </header>
        <section className="sheet">
          <p className="k-muted-text">
            Curated packs (Security+, Network+, A+) include exam-aligned acronym banks automatically, and Personal Upload
            packs auto-extract definitions formatted like <code>SIEM (Security Information and Event Management)</code>.
          </p>
        </section>
      </div>
    );
  }

  const currentCard = currentEntry ? cardsByItemId.get(acronymReviewItemId(exam.code, currentEntry.term)) : null;
  const currentStatus = classifyAcronymStatus(currentCard, nowIso);
  const currentPinned = currentEntry ? pinnedTerms.has(currentEntry.term.toUpperCase()) : false;
  const currentDomain = currentEntry?.objectives[0]
    ? exam.blueprint.domains.find((d) => d.id === currentEntry.objectives[0]!.split(".")[0])
    : null;
  const roleKeywords = currentEntry ? extractAcronymRoleKeywords(currentEntry) : [];
  const comparedEntry = compareTerm ? acronymByLower.get(compareTerm.toLowerCase()) ?? null : null;

  return (
    <div className="stack-page acr-page">
      <header className="screen-head">
        <div>
          <h1 className="screen-title">Acronyms</h1>
          <p className="screen-sub acr-sub">
            {exam.code} active recall
          </p>
        </div>
        <div className="acr-head-controls">
          <Select
            aria-label="Filter by exam domain"
            className="acr-domain-select"
            value={domainFilter}
            options={domainOptions}
            onChange={(next) => {
              setDomainFilter(next);
              setActiveTerm(null);
              setRecentTerms([]);
              setOutcome(null);
              setAnswerInput("");
              setCompareTerm(null);
              setRepSeed((s) => s + 1);
            }}
          />
          <Segmented<AcronymViewTab>
            label="Acronyms view"
            value={viewTab}
            options={[
              { value: "trainer", label: "Trainer" },
              { value: "bank", label: `Bank (${acronyms.length})` },
            ]}
            onChange={(tab) => {
              if (tab === "bank" && outcome) setOutcome({ ...outcome, restored: true });
              setViewTab(tab);
            }}
          />
        </div>
      </header>

      <div className="acr-stats-strip" role="region" aria-label="Acronym mastery summary">
        <div className="acr-stat-pill is-mastered">
          <span className="acr-stat-num tabular">{summaryCounts.mastered}</span>
          <span className="acr-stat-label">Mastered</span>
        </div>
        <div className="acr-stat-pill is-due">
          <span className="acr-stat-num tabular">{summaryCounts.due}</span>
          <span className="acr-stat-label">Due</span>
        </div>
        <div className="acr-stat-pill is-learning">
          <span className="acr-stat-num tabular">{summaryCounts.learning}</span>
          <span className="acr-stat-label">Learning</span>
        </div>
        <div className="acr-stat-pill is-unseen">
          <span className="acr-stat-num tabular">{summaryCounts.unseen}</span>
          <span className="acr-stat-label">Unseen</span>
        </div>
        {pinnedTerms.size > 0 && (
          <div className="acr-stat-pill is-pinned">
            <span className="acr-stat-num tabular">{pinnedTerms.size}</span>
            <span className="acr-stat-label">Pinned</span>
          </div>
        )}
        <div className="acr-stats-right">
          {sessionDone > 0 && <span className="k-muted-text tabular">{sessionDone} reviewed this session</span>}
          {streak >= 2 && <StreakPill streak={streak} />}
        </div>
      </div>

      {viewTab === "trainer" && !currentEntry && (
        <section className="sheet">
          <p className="k-muted-text">No acronyms match this domain filter yet.</p>
          {domainFilter !== "all" && (
            <div className="form-actions" style={{ marginTop: 12 }}>
              <Button variant="secondary" size="sm" onClick={() => setDomainFilter("all")}>
                Show all domains
              </Button>
            </div>
          )}
        </section>
      )}

      {viewTab === "trainer" && currentEntry && (
        <section className="sheet acr-trainer-sheet">
          <div className="acr-trainer-toolbar">
            <Segmented<RecallMode>
              label="Recall mode"
              value={recallMode}
              options={[
                { value: "write_in", label: "Write-in" },
                { value: "reverse", label: "Reverse" },
                { value: "confusables", label: "Confusables" },
                { value: "mixed", label: "Mixed" },
              ]}
              onChange={(next) => {
                setRecallMode(next);
                setOutcome(null);
                setAnswerInput("");
                setCompareTerm(null);
                startedAtRef.current = Date.now();
              }}
            />
            <label className="acr-role-toggle">
              <Switch
                checked={roleCheckEnabled}
                label="What does it do? check"
                onChange={handleToggleRoleCheck}
              />
              <span>&ldquo;What does it do?&rdquo; check</span>
            </label>
          </div>

          <article className="acr-card">
            <div className="acr-card-meta">
              <div className="acr-card-tags">
                {currentDomain && (
                  <span className="acr-tag">
                    {currentDomain.id}.0 {currentDomain.title}
                  </span>
                )}
                {currentEntry.objectives.map((obj) => (
                  <span key={obj} className="acr-tag mono">
                    Obj {obj}
                  </span>
                ))}
                {currentStatus !== "unseen" && (
                  <StatusBadge
                    status={currentStatus}
                    label={
                      currentStatus === "mastered"
                        ? "Mastered"
                        : currentStatus === "due"
                          ? "Due for review"
                          : "Learning"
                    }
                  />
                )}
              </div>
              <Button
                variant={currentPinned ? "secondary" : "quiet"}
                size="sm"
                icon={<FlagIcon size={13} />}
                onClick={() => handleTogglePin(currentEntry.term)}
              >
                {currentPinned ? "Pinned" : "Pin"}
              </Button>
            </div>

            {effectiveMode === "write_in" ? (
              <div className="acr-prompt-block">
                <div className="acr-hero-term mono">{currentEntry.term}</div>
              </div>
            ) : (
              <div className="acr-prompt-block">
                <p className="acr-cue-text">{scrubTermFromCue(currentEntry)}</p>
              </div>
            )}

            {!outcome && (effectiveMode === "write_in" || effectiveMode === "reverse") && (
              <form className="acr-input-form" onSubmit={(e) => void handleSubmitWriteIn(e)}>
                <div className="acr-capsule">
                  <input
                    ref={inputRef}
                    className={`acr-capsule-input ${effectiveMode === "reverse" ? "mono" : ""}`}
                    aria-label={effectiveMode === "write_in" ? "Acronym expansion" : "Bare acronym"}
                    placeholder={
                      effectiveMode === "write_in"
                        ? `Expand ${currentEntry.term}…`
                        : "Type the acronym (e.g. SIEM, DAI, CI/CD)…"
                    }
                    value={answerInput}
                    onChange={(e) => setAnswerInput(e.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <button
                    type="button"
                    className="acr-capsule-reveal"
                    onClick={() => void handleReveal()}
                  >
                    Reveal
                  </button>
                  <span className="acr-capsule-divider" aria-hidden="true" />
                  <button
                    type="submit"
                    aria-label="Check answer"
                    className={`acr-capsule-submit ${answerInput.trim() ? "is-ready" : ""}`}
                    disabled={!answerInput.trim()}
                  >
                    <span>Check</span>
                    <span className="acr-capsule-kbd" aria-hidden="true">↵</span>
                  </button>
                </div>
              </form>
            )}

            {!outcome && effectiveMode === "confusables" && (
              <div className="acr-confusable-grid" role="group" aria-label="Bare acronym choices">
                {confusableChoices.map((choice, idx) => (
                  <button
                    key={choice}
                    type="button"
                    className="acr-choice-btn mono"
                    onClick={() => void handlePickConfusable(choice)}
                  >
                    {singleKeyShortcuts && <Kbd>{idx + 1}</Kbd>}
                    <span>{choice}</span>
                  </button>
                ))}
                <div className="acr-confusable-foot">
                  <Button type="button" variant="quiet" size="sm" onClick={() => void handleReveal()}>
                    Reveal answer
                  </Button>
                </div>
              </div>
            )}

            {outcome && (
              <div className="acr-result">
                <TrainerFeedback outcome={outcome} entry={currentEntry} streak={streak} />

                {outcome.expansionResult && outcome.expansionResult.tokenFeedback.length > 0 && (
                  <div className="acr-token-diff" aria-label="Word-by-word match">
                    {outcome.expansionResult.tokenFeedback.map((tok, i) => (
                      <span
                        key={`${tok.expected}-${i}`}
                        className={`acr-tok ${tok.matched ? "is-hit" : tok.optional ? "is-opt" : "is-miss"}`}
                      >
                        {tok.matched ? "✓" : tok.optional ? "·" : "✗"} {tok.expected}
                      </span>
                    ))}
                  </div>
                )}

                <p className="acr-summary-text">{currentEntry.summary}</p>

                {currentEntry.confusables && currentEntry.confusables.length > 0 && (
                  <div className="acr-compare-wrap">
                    <span className="acr-compare-label">Compare confusables:</span>
                    <div className="acr-compare-chips">
                      {currentEntry.confusables.map((c) => {
                        const hasEntry = acronymByLower.has(c.toLowerCase());
                        const isOpen = compareTerm?.toLowerCase() === c.toLowerCase();
                        return (
                          <button
                            key={c}
                            type="button"
                            className={`acr-chip mono ${isOpen ? "is-open" : ""}`}
                            disabled={!hasEntry}
                            onClick={() => setCompareTerm(isOpen ? null : c)}
                            title={hasEntry ? `Compare ${currentEntry.term} vs ${c}` : c}
                          >
                            {c}
                          </button>
                        );
                      })}
                    </div>
                    {comparedEntry && (
                      <div className="acr-compare-box">
                        <div>
                          <strong className="mono">{comparedEntry.term}</strong>: {comparedEntry.expansion}
                        </div>
                        <p>{comparedEntry.summary}</p>
                      </div>
                    )}
                  </div>
                )}

                {roleCheckEnabled && (
                  <div className="acr-role-check">
                    <label className="acr-role-label" htmlFor="acr-role-draft">
                      In one sentence, what does <strong className="mono">{currentEntry.term}</strong> do on the exam?
                    </label>
                    <textarea
                      id="acr-role-draft"
                      className="acr-role-textarea"
                      rows={2}
                      placeholder="Explain when you would pick it or how it differs from similar terms…"
                      value={roleDraft}
                      onChange={(e) => {
                        setRoleDraft(e.target.value);
                        setRoleAiFeedback(null);
                      }}
                    />
                    {roleKeywords.length > 0 && (
                      <div className="acr-role-keywords" aria-label="Key concept cues">
                        <span className="k-muted-text">Key ideas:</span>
                        {roleKeywords.map((kw) => {
                          const hit = containsKeyword(roleDraft, kw);
                          return (
                            <span key={kw} className={`acr-kw-pill ${hit ? "is-hit" : ""}`}>
                              {hit ? "✓ " : ""}
                              {kw}
                            </span>
                          );
                        })}
                      </div>
                    )}
                    {canUseAi && (
                      <div className="acr-role-ai-row">
                        <Button
                          variant="secondary"
                          size="sm"
                          icon={<SparkleIcon size={13} />}
                          disabled={roleAiLoading || !roleDraft.trim()}
                          onClick={() => void handleAiRoleCheck()}
                        >
                          {roleAiLoading ? "Checking…" : "Check role with AI"}
                        </Button>
                        {roleAiError && <span className="acr-role-err">{roleAiError}</span>}
                      </div>
                    )}
                    {roleAiFeedback && (
                      <div className="acr-role-ai-fb">
                        <div className="acr-role-ai-head">
                          <CpuIcon size={14} />
                          <strong>Score: {Math.round(roleAiFeedback.score * 100)}%</strong>
                        </div>
                        <p>{roleAiFeedback.summary}</p>
                        {roleAiFeedback.gaps.length > 0 && (
                          <p className="k-muted-text">Gaps: {roleAiFeedback.gaps.join("; ")}</p>
                        )}
                      </div>
                    )}
                  </div>
                )}

                <div className="acr-result-foot">
                  <div className="acr-fsrs-row" role="group" aria-label="Memory rating">
                    <span className="k-muted-text">Schedule:</span>
                    {(
                      [
                        { r: 1 as ReviewRating, label: "Again" },
                        { r: 2 as ReviewRating, label: "Hard" },
                        { r: 3 as ReviewRating, label: "Good" },
                        { r: 4 as ReviewRating, label: "Easy" },
                      ]
                    ).map(({ r, label }) => (
                      <button
                        key={r}
                        type="button"
                        className={`acr-rate-btn ${outcome.ratingSaved === r ? "is-active" : ""}`}
                        onClick={() => void handleOverrideRating(r)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <Button variant="primary" onClick={advanceNext}>
                    Next acronym <Kbd>↵</Kbd>
                  </Button>
                </div>
              </div>
            )}
          </article>
        </section>
      )}

      {viewTab === "bank" && (
        <section className="sheet acr-bank-sheet">
          <div className="acr-bank-controls">
            <div className="acr-bank-search">
              <SearchIcon size={14} />
              <input
                aria-label="Search acronyms"
                placeholder="Search by acronym, expansion, role, or objective…"
                value={bankQuery}
                onChange={(e) => setBankQuery(e.target.value)}
              />
            </div>
            <Segmented<BankStatusFilter>
              label="Filter by mastery status"
              value={bankStatusFilter}
              options={[
                { value: "all", label: "All" },
                { value: "pinned", label: `Pinned (${pinnedTerms.size})` },
                { value: "due", label: "Due" },
                { value: "unseen", label: "Unseen" },
                { value: "mastered", label: "Mastered" },
              ]}
              onChange={setBankStatusFilter}
            />
            <label className="acr-role-toggle">
              <Switch
                checked={maskExpansions}
                label="Hide expansions for self-test"
                onChange={(v) => {
                  setMaskExpansions(v);
                  setRevealedBankTerms(new Set());
                }}
              />
              <span>Hide expansions</span>
            </label>
          </div>

          {bankFiltered.length === 0 ? (
            <p className="k-muted-text">No acronyms match your current filter.</p>
          ) : (
            <div className="acr-bank-list">
              {bankFiltered.map((entry) => {
                const card = cardsByItemId.get(acronymReviewItemId(exam.code, entry.term));
                const status = classifyAcronymStatus(card, nowIso);
                const pinned = pinnedTerms.has(entry.term.toUpperCase());
                const masked = maskExpansions && !revealedBankTerms.has(entry.term);
                return (
                  <div key={entry.term} className="acr-bank-row">
                    <div className="acr-bank-term-col">
                      <span className="acr-bank-term mono">{entry.term}</span>
                      <StatusBadge
                        status={status === "unseen" ? "new" : status}
                        label={
                          status === "mastered"
                            ? "Mastered"
                            : status === "due"
                              ? "Due"
                              : status === "learning"
                                ? "Learning"
                                : "Unseen"
                        }
                      />
                    </div>
                    <div className="acr-bank-body">
                      {masked ? (
                        <button
                          type="button"
                          className="acr-reveal-inline"
                          onClick={() =>
                            setRevealedBankTerms((prev) => {
                              const next = new Set(prev);
                              next.add(entry.term);
                              return next;
                            })
                          }
                        >
                          Click to reveal expansion &amp; role
                        </button>
                      ) : (
                        <>
                          <div className="acr-bank-exp">{entry.expansion}</div>
                          <p className="acr-bank-sum">{entry.summary}</p>
                        </>
                      )}
                    </div>
                    <div className="acr-bank-actions">
                      <Button
                        variant={pinned ? "secondary" : "quiet"}
                        size="sm"
                        onClick={() => handleTogglePin(entry.term)}
                      >
                        {pinned ? "Pinned" : "Pin"}
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          setActiveTerm(entry.term);
                          setViewTab("trainer");
                          setOutcome(null);
                          setAnswerInput("");
                          setCompareTerm(null);
                          startedAtRef.current = Date.now();
                        }}
                      >
                        Drill
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
