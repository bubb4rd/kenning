import { normalizeObjectiveId, primaryDomainForItem } from "./exam.ts";
import {
  cardRetrievability,
  ITEM_TYPE_BASELINE_MS,
  normalizeFluency,
  type ReviewCard,
} from "./fsrs.ts";
import type { Grade } from "./grading.ts";
import { IS_PBQ, type Item, type ItemType } from "./items.ts";
import {
  effectiveRd,
  extractMultiItemConcepts,
  GLICKO_DEFAULT_VOLATILITY,
  normalizeConceptKey,
  type ConceptMastery,
  type ObjectiveMastery,
} from "./mastery.ts";
import type { Exam } from "./pack.ts";
import { canProduceVariant } from "./variants.ts";

/** Minimal response history record consumed by the pattern engine (satisfied by StoredResponse). */
export interface ResponseSignal {
  itemId: string;
  score: number;
  correct: boolean;
  elapsedMs: number;
  createdAt: string;
  hintUsed?: boolean;
  eliminatedCount?: number;
}

export type CognitiveQuadrant =
  | "unstarted"
  | "mastered_fluent"
  | "accurate_hesitant"
  | "building"
  | "impulsive_errors"
  | "conceptual_block"
  | "volatile";

export type FormatBucket = "recall" | "mcq" | "applied";

export type StrongBoostAction =
  | "pbq_transfer"
  | "hard_unseen"
  | "variant_reroll"
  | "fluency_sharpen"
  | "bjork_checkin";

export interface WheelSpinSignal {
  targetKind: "objective" | "concept";
  targetId: string;
  label: string;
  /** Related objective ID (for direct links to Learn / Explain / Practice). */
  objectiveId: string;
  recentMisses: number;
  recentAttempts: number;
  assistedCount: number;
  pivot: "step_down" | "space_out";
}

export interface ConceptBottleneck {
  concept: string;
  displayLabel: string;
  score: number;
  attempts: number;
  lapses: number;
  itemCount: number;
  objectiveIds: string[];
  severity: number;
}

export interface ObjectivePatternSummary {
  objectiveId: string;
  domainId: string;
  title: string;
  score: number | null;
  attempts: number;
  effectiveRd: number;
  volatility: number;
  fluency: number;
  recentAccuracy: number | null;
  quadrant: CognitiveQuadrant;
  strongReady: boolean;
}

export interface FormatGapSummary {
  scope: "exam" | "domain";
  domainId?: string;
  label: string;
  strongerBucket: FormatBucket;
  weakerBucket: FormatBucket;
  strongerAccuracy: number;
  weakerAccuracy: number;
  strongerCount: number;
  weakerCount: number;
  gap: number;
}

export interface StrongBoostTarget {
  objectiveId: string;
  domainId: string;
  title: string;
  score: number;
  effectiveRd: number;
  fluency: number;
  action: StrongBoostAction;
  detail: string;
}

export interface LearnerProfile {
  generatedAt: string;
  totalResponses: number;
  /** Personal rolling median response times per ItemType (ms). */
  userTypeMediansMs: Partial<Record<ItemType, number>>;
  /** Multi-item concepts tracked for this exam (>= 2 items). */
  multiItemConcepts: ReadonlySet<string>;
  wheelSpinning: WheelSpinSignal[];
  bottleneckConcepts: ConceptBottleneck[];
  objectiveQuadrants: Record<string, ObjectivePatternSummary>;
  formatGaps: FormatGapSummary[];
  strongBoostTargets: StrongBoostTarget[];
}

export interface LearnerProfileInput {
  exam: Exam;
  items: ReadonlyArray<Item>;
  masteries: ReadonlyArray<ObjectiveMastery>;
  conceptMasteries?: ReadonlyArray<ConceptMastery>;
  reviewCards?: ReadonlyArray<ReviewCard>;
  latestGrades?: Readonly<Record<string, Pick<Grade, "correct" | "score">>>;
  /** Recent response history (any chronological order; sorted newest-first internally). */
  responses?: ReadonlyArray<ResponseSignal>;
  nowIso?: string;
}

const RECALL_TYPES = new Set<ItemType>(["flashcard", "tf", "short_answer"]);
const STRONG_MASTERY_THRESHOLD = 0.78;
const WHEEL_SPIN_WINDOW_MS = 7 * 86_400_000;
const CONCEPT_LAPSE_WINDOW_MS = 14 * 86_400_000;

function isWithinWindow(iso: string, nowMs: number, windowMs: number): boolean {
  const ts = Date.parse(iso);
  return Number.isFinite(ts) && nowMs - ts <= windowMs;
}

export function formatBucketForType(type: ItemType): FormatBucket {
  if (RECALL_TYPES.has(type)) return "recall";
  if (type === "mcq.single") return "mcq";
  return "applied";
}

export function formatBucketLabel(bucket: FormatBucket): string {
  if (bucket === "recall") return "Recall cards";
  if (bucket === "mcq") return "Multiple choice";
  return "PBQs & multi-select";
}

export function humanizeConcept(concept: string): string {
  return concept.replace(/[-_]+/g, " ");
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
}

/** Compute per-ItemType personal medians from winsorized response latencies. */
export function computeUserTypeMedians(
  responses: ReadonlyArray<ResponseSignal>,
  itemsById: ReadonlyMap<string, Item>,
): Partial<Record<ItemType, number>> {
  const samples = new Map<ItemType, number[]>();
  for (const r of responses) {
    if (!Number.isFinite(r.elapsedMs) || r.elapsedMs < 500) continue;
    const item = itemsById.get(r.itemId);
    if (!item) continue;
    const base = ITEM_TYPE_BASELINE_MS[item.type] ?? 22_000;
    if (r.elapsedMs > base * 3) continue; // drop AFK spikes from baseline estimation
    const list = samples.get(item.type) ?? [];
    if (list.length < 40) list.push(r.elapsedMs);
    samples.set(item.type, list);
  }
  const out: Partial<Record<ItemType, number>> = {};
  for (const [type, vals] of samples) {
    if (vals.length >= 3) {
      out[type] = Math.round(median(vals));
    }
  }
  return out;
}

/**
 * Deterministic, offline Learner Pattern Engine.
 * Mines existing objective mastery, multi-item concept mastery, FSRS cards, and response history
 * into actionable signals for live Dual-Track practice, UI insights, and optional AI tutor context.
 */
export function buildLearnerProfile(input: LearnerProfileInput): LearnerProfile {
  const parsedNow = Date.parse(input.nowIso ?? "");
  const nowIso = Number.isFinite(parsedNow) ? input.nowIso! : new Date().toISOString();
  const nowMs = Date.parse(nowIso);
  const { exam, items } = input;

  const examItems: Item[] = [];
  const itemsById = new Map<string, Item>();
  const itemsByObj = new Map<string, Item[]>();
  const itemsByConcept = new Map<string, Item[]>();
  const objIdsByConcept = new Map<string, Set<string>>();

  for (const item of items) {
    if (primaryDomainForItem(exam, item) === null) continue;
    examItems.push(item);
    itemsById.set(item.id, item);

    const itemObjs: string[] = [];
    for (const ref of item.objectives) {
      const id = normalizeObjectiveId(exam, ref);
      if (!id) continue;
      itemObjs.push(id);
      const list = itemsByObj.get(id) ?? [];
      list.push(item);
      itemsByObj.set(id, list);
    }

    const seenConcepts = new Set<string>();
    for (const raw of item.concepts) {
      const key = normalizeConceptKey(raw);
      if (!key || seenConcepts.has(key)) continue;
      seenConcepts.add(key);
      const list = itemsByConcept.get(key) ?? [];
      list.push(item);
      itemsByConcept.set(key, list);
      const objSet = objIdsByConcept.get(key) ?? new Set<string>();
      for (const id of itemObjs) objSet.add(id);
      objIdsByConcept.set(key, objSet);
    }
  }

  const multiItemConcepts = extractMultiItemConcepts(exam, examItems, 2);

  // Sort responses newest-first so slicing gives most recent window cleanly.
  const responses = [...(input.responses ?? [])]
    .filter((r) => itemsById.has(r.itemId))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

  const userTypeMediansMs = computeUserTypeMedians(responses, itemsById);

  const masteryByObj = new Map(
    input.masteries.filter((m) => m.examCode === exam.code).map((m) => [m.objectiveId, m]),
  );
  const conceptMasteryByKey = new Map(
    (input.conceptMasteries ?? [])
      .filter((c) => c.examCode === exam.code)
      .map((c) => [normalizeConceptKey(c.concept), c]),
  );
  const reviewByItem = new Map((input.reviewCards ?? []).map((c) => [c.itemId, c]));
  const latestGrades = input.latestGrades ?? {};

  // Group recent responses by objective and by multi-item concept.
  const recentByObj = new Map<string, Array<{ r: ResponseSignal; item: Item }>>();
  const recentByConcept = new Map<string, Array<{ r: ResponseSignal; item: Item }>>();

  // Format-bucket accumulators (exam-wide & per-domain).
  const examBuckets: Record<FormatBucket, { sum: number; count: number }> = {
    recall: { sum: 0, count: 0 },
    mcq: { sum: 0, count: 0 },
    applied: { sum: 0, count: 0 },
  };
  const domainBuckets = new Map<string, Record<FormatBucket, { sum: number; count: number }>>();

  for (const r of responses) {
    const item = itemsById.get(r.itemId);
    if (!item) continue;
    const domainId = primaryDomainForItem(exam, item);
    const bucket = formatBucketForType(item.type);
    examBuckets[bucket].sum += r.score;
    examBuckets[bucket].count += 1;

    if (domainId) {
      let db = domainBuckets.get(domainId);
      if (!db) {
        db = {
          recall: { sum: 0, count: 0 },
          mcq: { sum: 0, count: 0 },
          applied: { sum: 0, count: 0 },
        };
        domainBuckets.set(domainId, db);
      }
      db[bucket].sum += r.score;
      db[bucket].count += 1;
    }

    const seenObj = new Set<string>();
    for (const ref of item.objectives) {
      const id = normalizeObjectiveId(exam, ref);
      if (!id || seenObj.has(id)) continue;
      seenObj.add(id);
      const list = recentByObj.get(id) ?? [];
      if (list.length < 10) list.push({ r, item });
      recentByObj.set(id, list);
    }

    const seenC = new Set<string>();
    for (const raw of item.concepts) {
      const key = normalizeConceptKey(raw);
      if (!key || seenC.has(key) || !multiItemConcepts.has(key)) continue;
      seenC.add(key);
      const list = recentByConcept.get(key) ?? [];
      if (list.length < 10) list.push({ r, item });
      recentByConcept.set(key, list);
    }
  }

  // 1. Objective Cognitive Quadrants + Wheel-Spinning detection (objectives)
  const objectiveQuadrants: Record<string, ObjectivePatternSummary> = {};
  const wheelSpinning: WheelSpinSignal[] = [];

  for (const obj of exam.objectives) {
    const m = masteryByObj.get(obj.id);
    const recent = recentByObj.get(obj.id) ?? [];
    const attempts = m?.attempts ?? 0;
    const score = m && attempts > 0 ? m.score : null;
    const rd = effectiveRd(m, nowIso);
    const vol = m?.volatility ?? GLICKO_DEFAULT_VOLATILITY;
    const fluency = m?.fluency ?? 0.5;

    const recentWindow = recent.slice(0, 6);
    const recentAccuracy =
      recentWindow.length > 0
        ? Number((recentWindow.reduce((s, x) => s + x.r.score, 0) / recentWindow.length).toFixed(3))
        : null;

    // Fast-miss ratio for impulsive error detection
    const recentMisses = recentWindow.filter((x) => !x.r.correct);
    let fastMisses = 0;
    for (const miss of recentMisses) {
      const base = normalizeFluency(miss.item.type, miss.r.elapsedMs, userTypeMediansMs[miss.item.type]).baselineMs;
      if (miss.r.elapsedMs > 0 && miss.r.elapsedMs < base * 0.5) fastMisses++;
    }

    let quadrant: CognitiveQuadrant;
    if (score === null || attempts === 0) {
      quadrant = "unstarted";
    } else if (vol >= 0.085 && attempts >= 3) {
      quadrant = "volatile";
    } else if (score >= STRONG_MASTERY_THRESHOLD && fluency >= 0.52) {
      quadrant = "mastered_fluent";
    } else if (score >= 0.7 && fluency < 0.45) {
      quadrant = "accurate_hesitant";
    } else if (score < 0.65 && recentMisses.length >= 2 && fastMisses / recentMisses.length >= 0.6) {
      quadrant = "impulsive_errors";
    } else if (score < 0.65) {
      quadrant = "conceptual_block";
    } else {
      quadrant = "building";
    }

    const strongReady = Boolean(score !== null && attempts >= 2 && score >= STRONG_MASTERY_THRESHOLD && vol < 0.1);

    objectiveQuadrants[obj.id] = {
      objectiveId: obj.id,
      domainId: obj.domainId,
      title: obj.title,
      score,
      attempts,
      effectiveRd: rd,
      volatility: vol,
      fluency,
      recentAccuracy,
      quadrant,
      strongReady,
    };

    // Wheel-spinning check over last 5 responses within the recency window on this objective
    const spinWindow = recent
      .filter((x) => isWithinWindow(x.r.createdAt, nowMs, WHEEL_SPIN_WINDOW_MS))
      .slice(0, 5);
    if (spinWindow.length >= 3) {
      const missCount = spinWindow.filter((x) => !x.r.correct).length;
      const assistedCount = spinWindow.filter(
        (x) => Boolean(x.r.hintUsed) || (x.r.eliminatedCount ?? 0) > 0,
      ).length;
      const latestTwoMissed = !spinWindow[0]!.r.correct && !spinWindow[1]!.r.correct;
      const noLift = latestTwoMissed || missCount / spinWindow.length >= 0.65;
      if ((missCount >= 3 && noLift) || (missCount >= 2 && assistedCount >= 2 && !spinWindow[0]!.r.correct)) {
        wheelSpinning.push({
          targetKind: "objective",
          targetId: obj.id,
          label: `${obj.id} ${obj.title}`,
          objectiveId: obj.id,
          recentMisses: missCount,
          recentAttempts: spinWindow.length,
          assistedCount,
          pivot: missCount >= 3 ? "space_out" : "step_down",
        });
      }
    }
  }

  // 2. Multi-item Concept Wheel-Spinning & Concept Bottlenecks
  const bottleneckConcepts: ConceptBottleneck[] = [];
  for (const concept of multiItemConcepts) {
    const cm = conceptMasteryByKey.get(concept);
    const recent = recentByConcept.get(concept) ?? [];
    const objIds = [...(objIdsByConcept.get(concept) ?? [])];
    const primaryObjId = objIds[0] ?? exam.objectives[0]?.id ?? "";
    const itemCount = itemsByConcept.get(concept)?.length ?? 0;

    // Detect wheel-spinning at the concept level within the recency window too
    const spinWindow = recent
      .filter((x) => isWithinWindow(x.r.createdAt, nowMs, WHEEL_SPIN_WINDOW_MS))
      .slice(0, 5);
    if (spinWindow.length >= 3) {
      const missCount = spinWindow.filter((x) => !x.r.correct).length;
      const assistedCount = spinWindow.filter(
        (x) => Boolean(x.r.hintUsed) || (x.r.eliminatedCount ?? 0) > 0,
      ).length;
      if (missCount >= 3 && !spinWindow[0]!.r.correct) {
        wheelSpinning.push({
          targetKind: "concept",
          targetId: concept,
          label: humanizeConcept(concept),
          objectiveId: primaryObjId,
          recentMisses: missCount,
          recentAttempts: spinWindow.length,
          assistedCount,
          pivot: "space_out",
        });
      }
    }

    // Build concept bottleneck score from persisted conceptMastery or derived from recent responses.
    // Use recent misses (14-day window) when response history is present so old historical lapses
    // do not keep a recovered concept marked as a bottleneck forever.
    const recentConceptMisses = recent
      .filter((x) => isWithinWindow(x.r.createdAt, nowMs, CONCEPT_LAPSE_WINDOW_MS))
      .slice(0, 6)
      .filter((x) => !x.r.correct).length;

    let score: number | null = null;
    let attempts = 0;
    let lapses = 0;
    if (cm && cm.attempts >= 2) {
      score = cm.score;
      attempts = cm.attempts;
      lapses =
        recent.length > 0
          ? recentConceptMisses
          : isWithinWindow(cm.updatedAt, nowMs, CONCEPT_LAPSE_WINDOW_MS)
            ? cm.lapses
            : 0;
    } else if (recent.length >= 2) {
      attempts = recent.length;
      score = recent.reduce((s, x) => s + x.r.score, 0) / recent.length;
      lapses = recentConceptMisses;
    }

    if (score !== null && attempts >= 2 && (score < 0.62 || (lapses >= 2 && score < STRONG_MASTERY_THRESHOLD))) {
      const severity = Number(((1 - score) * Math.log2(itemCount + 1) * (1 + lapses * 0.2)).toFixed(3));
      bottleneckConcepts.push({
        concept,
        displayLabel: humanizeConcept(concept),
        score: Number(score.toFixed(3)),
        attempts,
        lapses,
        itemCount,
        objectiveIds: objIds,
        severity,
      });
    }
  }

  bottleneckConcepts.sort((a, b) => b.severity - a.severity || a.score - b.score);
  wheelSpinning.sort((a, b) => b.recentMisses - a.recentMisses || a.targetKind.localeCompare(b.targetKind));

  // 3. Domain & Exam Format Transfer Gaps
  const formatGaps: FormatGapSummary[] = [];
  const inspectBuckets = (
    scope: "exam" | "domain",
    label: string,
    buckets: Record<FormatBucket, { sum: number; count: number }>,
    domainId?: string,
  ) => {
    const qualified = (["recall", "mcq", "applied"] as FormatBucket[])
      .filter((b) => buckets[b].count >= 3)
      .map((b) => ({
        bucket: b,
        acc: buckets[b].sum / buckets[b].count,
        count: buckets[b].count,
      }));
    if (qualified.length < 2) return;
    qualified.sort((a, b) => b.acc - a.acc);
    const best = qualified[0]!;
    const worst = qualified[qualified.length - 1]!;
    const gap = best.acc - worst.acc;
    if (gap >= 0.16 && worst.acc < 0.78) {
      formatGaps.push({
        scope,
        domainId,
        label,
        strongerBucket: best.bucket,
        weakerBucket: worst.bucket,
        strongerAccuracy: Number(best.acc.toFixed(3)),
        weakerAccuracy: Number(worst.acc.toFixed(3)),
        strongerCount: best.count,
        weakerCount: worst.count,
        gap: Number(gap.toFixed(3)),
      });
    }
  };

  inspectBuckets("exam", exam.title, examBuckets);
  for (const domain of exam.blueprint.domains) {
    const db = domainBuckets.get(domain.id);
    if (db) inspectBuckets("domain", domain.title, db, domain.id);
  }
  formatGaps.sort((a, b) => b.gap - a.gap);

  // 4. Strong-Topic Boost & Transfer Targets
  const strongBoostTargets: StrongBoostTarget[] = [];
  for (const obj of exam.objectives) {
    const summary = objectiveQuadrants[obj.id];
    if (!summary || !summary.strongReady || summary.score === null) continue;
    const objItems = itemsByObj.get(obj.id) ?? [];
    if (objItems.length === 0) continue;

    const sortedDiffs = objItems.map((i) => i.difficulty).sort((a, b) => a - b);
    const medianDiff = sortedDiffs[Math.floor(sortedDiffs.length / 2)] ?? 0.5;

    const unseenApplied = objItems.some(
      (i) => (IS_PBQ[i.type] || i.type === "mcq.multi") && !latestGrades[i.id] && !reviewByItem.has(i.id),
    );
    const unseenHard = objItems.some(
      (i) => i.difficulty >= medianDiff && !latestGrades[i.id] && !reviewByItem.has(i.id),
    );
    const variantInWindow = objItems.some((i) => {
      if (!canProduceVariant(i)) return false;
      const card = reviewByItem.get(i.id);
      if (!card) return false;
      return cardRetrievability(card, nowIso) <= 0.92;
    });

    let action: StrongBoostAction;
    let detail: string;
    if (unseenApplied) {
      action = "pbq_transfer";
      detail = "Unseen PBQ or multi-select ready for applied transfer";
    } else if (unseenHard) {
      action = "hard_unseen";
      detail = "Higher-difficulty unseen scenarios ready to push mastery";
    } else if (summary.fluency < 0.48) {
      action = "fluency_sharpen";
      detail = "Accurate but hesitant — sharpen exam-pace recall";
    } else if (variantInWindow) {
      action = "variant_reroll";
      detail = "Fresh parameter variant in optimal retention window";
    } else {
      action = "bjork_checkin";
      detail =
        summary.effectiveRd >= 120
          ? "Uncertainty drifted — high-value spaced retention check-in"
          : "Spaced reinforcement check-in to lock long-term storage";
    }

    strongBoostTargets.push({
      objectiveId: obj.id,
      domainId: obj.domainId,
      title: obj.title,
      score: summary.score,
      effectiveRd: summary.effectiveRd,
      fluency: summary.fluency,
      action,
      detail,
    });
  }

  // Prefer strong targets with unseen transfer/PBQ work or higher uncertainty drift
  const actionRank: Record<StrongBoostAction, number> = {
    pbq_transfer: 5,
    hard_unseen: 4,
    fluency_sharpen: 3,
    variant_reroll: 2,
    bjork_checkin: 1,
  };
  strongBoostTargets.sort(
    (a, b) => actionRank[b.action] - actionRank[a.action] || b.effectiveRd - a.effectiveRd,
  );

  return {
    generatedAt: nowIso,
    totalResponses: responses.length,
    userTypeMediansMs,
    multiItemConcepts,
    wheelSpinning,
    bottleneckConcepts,
    objectiveQuadrants,
    formatGaps,
    strongBoostTargets,
  };
}

/**
 * Concise plain-text learner diagnostic summary appended to AI Tutor / Explain-it-back context
 * when BYO-AI is enabled. Returns an empty string when no meaningful signal exists yet.
 */
export function formatTutorDiagnosticContext(
  profile: LearnerProfile | null | undefined,
  item: Item,
  exam: Exam,
): string {
  if (!profile || profile.totalResponses === 0) return "";
  const lines: string[] = [];

  const objIds = item.objectives
    .map((ref) => normalizeObjectiveId(exam, ref))
    .filter((id): id is string => id !== null);

  for (const objId of objIds) {
    const q = profile.objectiveQuadrants[objId];
    if (!q || q.attempts === 0 || q.score === null) continue;
    const pct = Math.round(q.score * 100);
    lines.push(
      `Objective ${objId} state: ${pct}% mastery (${q.attempts} reps, pattern=${q.quadrant}, fluency=${Math.round(q.fluency * 100)}%).`,
    );
  }

  const itemConceptKeys = new Set(item.concepts.map(normalizeConceptKey));
  const hitBottlenecks = profile.bottleneckConcepts.filter((b) => itemConceptKeys.has(b.concept));
  if (hitBottlenecks.length > 0) {
    const top = hitBottlenecks[0]!;
    lines.push(
      `Recurring bottleneck concept: "${top.displayLabel}" (${Math.round(top.score * 100)}% across ${top.attempts} attempts, ${top.lapses} lapses).`,
    );
  }

  const spin = profile.wheelSpinning.find(
    (w) =>
      (w.targetKind === "objective" && objIds.includes(w.targetId)) ||
      (w.targetKind === "concept" && itemConceptKeys.has(w.targetId)),
  );
  if (spin) {
    lines.push(
      `Alert: learner is wheel-spinning on ${spin.label} (${spin.recentMisses}/${spin.recentAttempts} recent misses). Break down the mental model step-by-step and give a concrete contrasting example.`,
    );
  }

  const examGap = profile.formatGaps.find((g) => g.scope === "exam");
  if (examGap) {
    lines.push(
      `Format pattern: ${Math.round(examGap.strongerAccuracy * 100)}% on ${formatBucketLabel(examGap.strongerBucket)} vs ${Math.round(examGap.weakerAccuracy * 100)}% on ${formatBucketLabel(examGap.weakerBucket)}.`,
    );
  }

  return lines.slice(0, 4).join("\n");
}
