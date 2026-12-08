import { normalizeObjectiveId, primaryDomainForItem } from "./exam.ts";
import { cardRetrievability, isReviewDue, type ReviewCard } from "./fsrs.ts";
import type { Grade } from "./grading.ts";
import { IS_PBQ, type Item, type ItemType } from "./items.ts";
import {
  humanizeConcept,
  type LearnerProfile,
  type WheelSpinSignal,
} from "./learnerProfile.ts";
import {
  effectiveRd,
  normalizeConceptKey,
  objectiveNeedScore,
  summarizeDomainMastery,
  type ConceptMastery,
  type ObjectiveMastery,
} from "./mastery.ts";
import type { Exam } from "./pack.ts";
import { canProduceVariant } from "./variants.ts";

export type AdaptiveTrack =
  | "weak_zpd"
  | "scaffold_stepdown"
  | "fluency_maintenance"
  | "strong_boost"
  | "curveball";

export interface TrackBudget {
  weakShare: number;
  fluencyShare: number;
  strongShare: number;
  wheelSpinActive: boolean;
}

export interface DualTrackRecentItem {
  id: string;
  objectiveId: string;
  domainId: string;
  type: ItemType;
}

export interface DualTrackSessionState {
  turnIndex: number;
  answeredIds: ReadonlySet<string>;
  recentItems: ReadonlyArray<DualTrackRecentItem>;
  recentSessionScores: ReadonlyArray<number>;
  trackCounts: {
    weak: number;
    fluency: number;
    strong: number;
    curveball: number;
  };
  /** Consecutive misses per objective within the current session. */
  topicMissStreaks: Readonly<Record<string, number>>;
  /** Remaining cooldown turns per objective after a wheel-spinning pivot. */
  topicCooldowns: Readonly<Record<string, number>>;
  /** Most recently triggered wheel-spin pivot in this session, if any. */
  lastWheelSpinAlert?: WheelSpinSignal | null;
}

export interface DualTrackStepInput {
  exam: Exam;
  /** Filtered candidate items eligible for this session (honoring topic/status/source filters). */
  candidateItems: ReadonlyArray<Item>;
  /** Full exam items for optional outside-focus memory curveballs. */
  allExamItems?: ReadonlyArray<Item>;
  /** Optional set of user-selected objective IDs for resolving multi-objective items. */
  selectedObjectiveIds?: ReadonlySet<string>;
  profile: LearnerProfile;
  masteries: ReadonlyArray<ObjectiveMastery>;
  conceptMasteries?: ReadonlyArray<ConceptMastery>;
  reviewCards?: ReadonlyArray<ReviewCard>;
  latestGrades?: Readonly<Record<string, Pick<Grade, "correct" | "score">>>;
  session: DualTrackSessionState;
  currentItemId?: string | null;
  memoryCurveballs?: boolean;
  shuffleVariants?: boolean;
  nowIso?: string;
  seed?: number;
}

export interface DualTrackDecision {
  item: Item;
  objectiveId: string;
  domainId: string;
  track: AdaptiveTrack;
  isCurveball: boolean;
  /** Short UI pill label (e.g., "ZPD focus", "Step-down scaffold", "Strength boost"). */
  badge: string;
  /** Concise human-readable explanation of why this question was chosen. */
  reason: string;
  variantSeed: number | null;
  budget: TrackBudget;
  wheelSpinAlert: WheelSpinSignal | null;
}

const STRONG_THRESHOLD = 0.78;
const RECALL_TYPES = new Set<ItemType>(["flashcard", "tf", "short_answer"]);

function clamp(min: number, max: number, value: number): number {
  return Math.min(max, Math.max(min, value));
}

function makeRng(seed?: number): () => number {
  if (seed === undefined) return Math.random;
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createDualTrackSessionState(): DualTrackSessionState {
  return {
    turnIndex: 0,
    answeredIds: new Set<string>(),
    recentItems: [],
    recentSessionScores: [],
    trackCounts: { weak: 0, fluency: 0, strong: 0, curveball: 0 },
    topicMissStreaks: {},
    topicCooldowns: {},
    lastWheelSpinAlert: null,
  };
}

/**
 * Pure reducer called after each graded answer in a live Dual-Track session.
 * Updates track counters, rolling accuracy, per-topic miss streaks, and triggers a
 * 4-turn cooldown + wheel-spinning alert once an objective hits 3 consecutive misses.
 */
export function advanceDualTrackSessionState(
  prev: DualTrackSessionState,
  outcome: {
    item: Item;
    objectiveId: string;
    domainId: string;
    objectiveTitle?: string;
    track: AdaptiveTrack;
    score: number;
    correct: boolean;
  },
): DualTrackSessionState {
  const answeredIds = new Set(prev.answeredIds);
  answeredIds.add(outcome.item.id);

  const recentItems = [
    ...prev.recentItems.slice(-29),
    {
      id: outcome.item.id,
      objectiveId: outcome.objectiveId,
      domainId: outcome.domainId,
      type: outcome.item.type,
    },
  ];
  const recentSessionScores = [...prev.recentSessionScores.slice(-9), clamp(0, 1, outcome.score)];

  const trackCounts = { ...prev.trackCounts };
  if (outcome.track === "weak_zpd" || outcome.track === "scaffold_stepdown") trackCounts.weak += 1;
  else if (outcome.track === "fluency_maintenance") trackCounts.fluency += 1;
  else if (outcome.track === "strong_boost") trackCounts.strong += 1;
  else trackCounts.curveball += 1;

  // Tick down existing cooldowns by 1 turn.
  const topicCooldowns: Record<string, number> = {};
  for (const [objId, turns] of Object.entries(prev.topicCooldowns)) {
    if (turns > 1) topicCooldowns[objId] = turns - 1;
  }

  const topicMissStreaks: Record<string, number> = { ...prev.topicMissStreaks };
  let lastWheelSpinAlert: WheelSpinSignal | null = null;

  if (outcome.correct) {
    topicMissStreaks[outcome.objectiveId] = 0;
  } else {
    const nextStreak = (topicMissStreaks[outcome.objectiveId] ?? 0) + 1;
    topicMissStreaks[outcome.objectiveId] = nextStreak;
    if (nextStreak >= 3) {
      topicCooldowns[outcome.objectiveId] = 4;
      lastWheelSpinAlert = {
        targetKind: "objective",
        targetId: outcome.objectiveId,
        label: outcome.objectiveTitle ? `${outcome.objectiveId} ${outcome.objectiveTitle}` : outcome.objectiveId,
        objectiveId: outcome.objectiveId,
        recentMisses: nextStreak,
        recentAttempts: nextStreak,
        assistedCount: 0,
        pivot: "space_out",
      };
    }
  }

  return {
    turnIndex: prev.turnIndex + 1,
    answeredIds,
    recentItems,
    recentSessionScores,
    trackCounts,
    topicMissStreaks,
    topicCooldowns,
    lastWheelSpinAlert,
  };
}

/**
 * Compute dynamic Dual-Track session shares matching the pacing model:
 * - Strong-topic boost scales between ~18% and ~28% inversely with exam-weighted weakness gap,
 *   and expands up to ~34% during wheel-spinning or low rolling accuracy to restore ZPD flow.
 * - Fluency / stale-RD maintenance takes ~22% (~26% during wheel-spinning).
 * - Weak-topic ZPD acceleration receives the remaining share (~45–60%).
 */
export function computeTrackBudget(
  exam: Exam,
  masteries: ReadonlyArray<ObjectiveMastery>,
  session: Pick<DualTrackSessionState, "recentSessionScores" | "topicMissStreaks" | "topicCooldowns">,
  profile?: LearnerProfile,
): TrackBudget {
  const examMasteries = masteries.filter((m) => m.examCode === exam.code);
  const summaries = summarizeDomainMastery(exam, examMasteries);
  const weightedNeedGap = summaries.reduce((sum, d) => {
    const avg = d.averageScore ?? 0.45;
    return sum + d.weight * Math.max(0, 0.75 - avg);
  }, 0);

  const hasSessionSpin =
    Object.values(session.topicMissStreaks).some((s) => s >= 3) ||
    Object.keys(session.topicCooldowns).length > 0;
  const recent3 = session.recentSessionScores.slice(-3);
  const recentAcc = recent3.length >= 2 ? recent3.reduce((a, b) => a + b, 0) / recent3.length : 0.82;
  const momentumDip = recent3.length >= 2 && recentAcc < 0.65;
  const wheelSpinActive = hasSessionSpin || Boolean(profile && profile.wheelSpinning.length > 0 && recentAcc < 0.75);

  let strongShare = clamp(0.18, 0.28, 0.28 - weightedNeedGap * 0.22);
  if (wheelSpinActive || momentumDip) {
    strongShare = Math.min(0.34, strongShare + 0.08);
  }
  const fluencyShare = wheelSpinActive ? 0.26 : 0.22;
  const weakShare = Math.max(0.4, 1 - strongShare - fluencyShare);

  return {
    weakShare: Number(weakShare.toFixed(3)),
    fluencyShare: Number(fluencyShare.toFixed(3)),
    strongShare: Number(strongShare.toFixed(3)),
    wheelSpinActive,
  };
}

interface ResolvedCandidate {
  item: Item;
  objectiveId: string;
  domainId: string;
  objTitle: string;
  isUnseen: boolean;
  isMissed: boolean;
  isDue: boolean;
  retrievability: number;
}

function resolveCandidate(
  exam: Exam,
  item: Item,
  selectedObjectiveIds: ReadonlySet<string> | undefined,
  objTitleById: ReadonlyMap<string, string>,
  latestGrades: Readonly<Record<string, Pick<Grade, "correct" | "score">>>,
  reviewByItem: ReadonlyMap<string, ReviewCard>,
  nowIso: string,
): ResolvedCandidate | null {
  const normalized: string[] = [];
  for (const ref of item.objectives) {
    const id = normalizeObjectiveId(exam, ref);
    if (id) normalized.push(id);
  }
  if (normalized.length === 0) return null;
  const objectiveId =
    (selectedObjectiveIds ? normalized.find((id) => selectedObjectiveIds.has(id)) : undefined) ?? normalized[0]!;
  const obj = exam.objectives.find((o) => o.id === objectiveId);
  const domainId = obj?.domainId ?? primaryDomainForItem(exam, item);
  if (!domainId) return null;

  const grade = latestGrades[item.id];
  const card = reviewByItem.get(item.id);
  const isUnseen = !grade && !card;
  const isMissed = Boolean(grade && !grade.correct);
  const isDue = Boolean(card && isReviewDue(card, nowIso));
  const retrievability = card ? cardRetrievability(card, nowIso) : 1;

  return {
    item,
    objectiveId,
    domainId,
    objTitle: objTitleById.get(objectiveId) ?? objectiveId,
    isUnseen,
    isMissed,
    isDue,
    retrievability,
  };
}

function interleaveMultiplier(
  cand: ResolvedCandidate,
  recentItems: ReadonlyArray<DualTrackRecentItem>,
  hasOtherDomain: boolean,
): number {
  const last = recentItems[recentItems.length - 1];
  const secondLast = recentItems[recentItems.length - 2];
  let mult = 1;
  if (last && cand.objectiveId === last.objectiveId) mult *= 0.28;
  else if (secondLast && cand.objectiveId === secondLast.objectiveId) mult *= 0.6;
  if (hasOtherDomain && last && cand.domainId === last.domainId) mult *= 0.65;
  if (last && cand.item.type === last.type) mult *= 0.88;
  return mult;
}

function pickFromTopBand<T extends { score: number }>(scored: T[], rng: () => number, bandPct = 0.04): T {
  let maxScore = -Infinity;
  for (const s of scored) {
    if (Number.isFinite(s.score) && s.score > maxScore) maxScore = s.score;
  }
  if (!Number.isFinite(maxScore)) {
    return scored[0]!;
  }
  const threshold = maxScore - Math.abs(maxScore) * bandPct;
  const band = scored.filter((s) => Number.isFinite(s.score) && s.score >= threshold);
  return band[Math.floor(rng() * band.length)] ?? scored[0]!;
}

/**
 * Live Dual-Track Policy Engine: selects the next optimal practice question after every answer.
 * - Track A (`weak_zpd` / `scaffold_stepdown`): accelerates weak objectives & cross-objective
 *   bottleneck concepts via ZPD difficulty matching, stepping down on 2-miss streaks and cooling
 *   down wheel-spinning topics.
 * - Track B (`fluency_maintenance`): reinforces FSRS-due items, drifted Glicko RD objectives, and
 *   accurate-but-hesitant recall.
 * - Track C (`strong_boost`): prevents strong-topic starvation by escalating strong topics into
 *   unseen PBQs/multi-selects, harder scenarios, Bjork-window parameter variants, or fluency reps.
 */
export function selectNextDualTrackItem(input: DualTrackStepInput): DualTrackDecision | null {
  const { exam, candidateItems, profile, masteries, session } = input;
  if (candidateItems.length === 0) return null;

  const parsedNow = Date.parse(input.nowIso ?? "");
  const nowIso = Number.isFinite(parsedNow) ? input.nowIso! : new Date().toISOString();
  const rng = makeRng(input.seed);
  const latestGrades = input.latestGrades ?? {};
  const reviewByItem = new Map((input.reviewCards ?? []).map((c) => [c.itemId, c]));
  const masteryByObj = new Map(masteries.filter((m) => m.examCode === exam.code).map((m) => [m.objectiveId, m]));
  const conceptMasteryByKey = new Map(
    (input.conceptMasteries ?? [])
      .filter((c) => c.examCode === exam.code)
      .map((c) => [normalizeConceptKey(c.concept), c]),
  );
  const bottleneckByConcept = new Map(profile.bottleneckConcepts.map((b) => [b.concept, b]));
  const weightByDomain = new Map(exam.blueprint.domains.map((d) => [d.id, d.weight]));
  const objTitleById = new Map(exam.objectives.map((o) => [o.id, o.title]));

  const allResolved: ResolvedCandidate[] = [];
  for (const item of candidateItems) {
    const r = resolveCandidate(
      exam,
      item,
      input.selectedObjectiveIds,
      objTitleById,
      latestGrades,
      reviewByItem,
      nowIso,
    );
    if (r) allResolved.push(r);
  }
  if (allResolved.length === 0) return null;

  // Prefer items not yet answered in this session; exclude currentItemId whenever possible.
  const withoutCurrent =
    input.currentItemId && allResolved.length > 1
      ? allResolved.filter((c) => c.item.id !== input.currentItemId)
      : allResolved;
  const unanswered = withoutCurrent.filter((c) => !session.answeredIds.has(c.item.id));
  const workingPool = unanswered.length > 0 ? unanswered : withoutCurrent;

  const budget = computeTrackBudget(exam, masteries, session, profile);
  const resolveWheelSpinAlert = (chosen: ResolvedCandidate): WheelSpinSignal | null => {
    if (session.lastWheelSpinAlert) return session.lastWheelSpinAlert;
    const chosenConcepts = new Set(chosen.item.concepts.map(normalizeConceptKey));
    return (
      profile.wheelSpinning.find(
        (w) =>
          (w.targetKind === "objective" && w.objectiveId === chosen.objectiveId) ||
          (w.targetKind === "concept" && chosenConcepts.has(w.targetId)),
      ) ?? null
    );
  };

  // Compute median difficulty per objective for strong-topic escalation scoring.
  const objMedianDiff = new Map<string, number>();
  const diffsByObj = new Map<string, number[]>();
  for (const c of allResolved) {
    const arr = diffsByObj.get(c.objectiveId) ?? [];
    arr.push(c.item.difficulty);
    diffsByObj.set(c.objectiveId, arr);
  }
  for (const [objId, arr] of diffsByObj) {
    const s = [...arr].sort((a, b) => a - b);
    objMedianDiff.set(objId, s[Math.floor(s.length / 2)] ?? 0.5);
  }

  // Optional outside-focus memory curveball (~every 6th turn starting at turn >= 3)
  if (
    input.memoryCurveballs &&
    input.allExamItems &&
    session.turnIndex >= 3 &&
    session.turnIndex % 6 === 3
  ) {
    const mainIds = new Set(candidateItems.map((i) => i.id));
    const curveballPool: ResolvedCandidate[] = [];
    for (const item of input.allExamItems) {
      if (mainIds.has(item.id) || session.answeredIds.has(item.id) || item.id === input.currentItemId) continue;
      if (!latestGrades[item.id] && !reviewByItem.has(item.id)) continue;
      const r = resolveCandidate(exam, item, undefined, objTitleById, latestGrades, reviewByItem, nowIso);
      if (r && (session.topicCooldowns[r.objectiveId] ?? 0) === 0) curveballPool.push(r);
    }
    if (curveballPool.length > 0) {
      const scoredCb = curveballPool.map((c) => {
        const urgency = c.isMissed ? 1.5 : c.isDue ? 1.35 : 1.1 - c.retrievability;
        return { cand: c, score: Math.max(0.1, urgency) * (0.9 + rng() * 0.2) };
      });
      const picked = pickFromTopBand(scoredCb, rng, 0.12).cand;
      const seed = canProduceVariant(picked.item) ? Math.floor(rng() * 1_000_000) + 1 : null;
      return {
        item: picked.item,
        objectiveId: picked.objectiveId,
        domainId: picked.domainId,
        track: "curveball",
        isCurveball: true,
        badge: "Memory curveball",
        reason: picked.isMissed
          ? `Memory curveball — missed earlier in ${picked.objectiveId}`
          : picked.isDue
            ? `Memory curveball — due recall in ${picked.objectiveId}`
            : `Memory curveball — long-term recall (${picked.objectiveId})`,
        variantSeed: seed,
        budget,
        wheelSpinAlert: resolveWheelSpinAlert(picked),
      };
    }
  }

  // Enforce objective cooldowns consistently across all tracks (falling back only if every candidate is cooling down).
  const nonCooldownPool = workingPool.filter((c) => (session.topicCooldowns[c.objectiveId] ?? 0) === 0);
  const eligiblePool = nonCooldownPool.length > 0 ? nonCooldownPool : workingPool;

  // Partition eligiblePool into eligibility buckets for the 3 tracks.
  const strongPool = eligiblePool.filter((c) => {
    const m = masteryByObj.get(c.objectiveId);
    const q = profile.objectiveQuadrants[c.objectiveId];
    return Boolean((m && m.attempts >= 2 && m.score >= STRONG_THRESHOLD) || q?.strongReady);
  });

  const fluencyPool = eligiblePool.filter((c) => {
    if (c.isDue) return true;
    const m = masteryByObj.get(c.objectiveId);
    if (m && m.attempts > 0 && effectiveRd(m, nowIso) >= 140) return true;
    const q = profile.objectiveQuadrants[c.objectiveId];
    if (q?.quadrant === "accurate_hesitant") return true;
    return false;
  });

  const nonCooldownWeak = eligiblePool.filter((c) => {
    const m = masteryByObj.get(c.objectiveId);
    return !m || m.attempts === 0 || m.score < STRONG_THRESHOLD || c.isMissed;
  });
  const weakPool = nonCooldownWeak.length > 0 ? nonCooldownWeak : eligiblePool;

  // Check whether any active objective is on a 2-miss streak (step-down scaffold)
  const lastObjId = session.recentItems[session.recentItems.length - 1]?.objectiveId;
  const stepDownObjId =
    lastObjId &&
    (session.topicMissStreaks[lastObjId] ?? 0) === 2 &&
    (session.topicCooldowns[lastObjId] ?? 0) === 0
      ? lastObjId
      : null;

  // Choose the winning track by largest deficit vs target track budget (or immediate strong anchor after wheel-spin).
  const totalNonCb =
    session.trackCounts.weak + session.trackCounts.fluency + session.trackCounts.strong;
  const actualWeak = totalNonCb > 0 ? session.trackCounts.weak / totalNonCb : 0;
  const actualFluency = totalNonCb > 0 ? session.trackCounts.fluency / totalNonCb : 0;
  const actualStrong = totalNonCb > 0 ? session.trackCounts.strong / totalNonCb : 0;

  let chosenTrack: "weak" | "fluency" | "strong" = "weak";
  if (session.lastWheelSpinAlert && strongPool.length > 0) {
    // Immediate confidence/flow anchor right after a wheel-spinning pivot!
    chosenTrack = "strong";
  } else if (stepDownObjId && weakPool.some((c) => c.objectiveId === stepDownObjId)) {
    chosenTrack = "weak";
  } else {
    const deficits: Array<{ track: "weak" | "fluency" | "strong"; deficit: number }> = [];
    if (weakPool.length > 0) deficits.push({ track: "weak", deficit: budget.weakShare - actualWeak });
    if (fluencyPool.length > 0 && session.turnIndex >= 1) {
      deficits.push({ track: "fluency", deficit: budget.fluencyShare - actualFluency });
    }
    if (strongPool.length > 0 && session.turnIndex >= 1) {
      deficits.push({ track: "strong", deficit: budget.strongShare - actualStrong });
    }
    deficits.sort((a, b) => b.deficit - a.deficit);
    chosenTrack = deficits[0]?.track ?? "weak";
  }

  const lastDomain = session.recentItems[session.recentItems.length - 1]?.domainId ?? null;
  const hasExamPbqGap = profile.formatGaps.some((g) => g.weakerBucket === "applied");

  // --- TRACK C: Strong-Topic Boost & Transfer ---
  if (chosenTrack === "strong" && strongPool.length > 0) {
    const hasOtherDomain = lastDomain !== null && strongPool.some((c) => c.domainId !== lastDomain);
    const scored = strongPool.map((cand) => {
      const m = masteryByObj.get(cand.objectiveId);
      const q = profile.objectiveQuadrants[cand.objectiveId];
      const medDiff = objMedianDiff.get(cand.objectiveId) ?? 0.5;
      const isApplied = IS_PBQ[cand.item.type] || cand.item.type === "mcq.multi";
      const hasVariant = canProduceVariant(cand.item);
      const hasParams = Boolean(cand.item.variantParams && cand.item.variantParams.length > 0);
      const rd = effectiveRd(m, nowIso);

      let boostValue = 1.0;
      let detail = "Applied reinforcement";
      if (cand.isUnseen && isApplied) {
        boostValue = hasExamPbqGap ? 3.2 : 2.6;
        detail = IS_PBQ[cand.item.type] ? "PBQ transfer escalation" : "Multi-select escalation";
      } else if (cand.isUnseen && cand.item.difficulty >= medDiff) {
        boostValue = 2.15;
        detail = "Upper-difficulty challenge";
      } else if (!cand.isUnseen && hasVariant && cand.retrievability <= 0.92 && cand.retrievability >= 0.65) {
        boostValue = hasParams ? 2.1 : 1.75;
        detail = "Optimal-window variant re-roll";
      } else if (q?.quadrant === "accurate_hesitant") {
        boostValue = 1.7;
        detail = "Exam-pace fluency sharpening";
      } else if (cand.isUnseen) {
        boostValue = 1.55;
        detail = "Fresh scenario coverage";
      } else {
        // Bjork spaced check-in: highest value when retrievability dipped into 0.72..0.90 or RD drifted
        const bjorkSweetSpot = 1 - Math.abs(cand.retrievability - 0.82);
        const rdBoost = rd >= 115 ? 1.35 : 1.0;
        boostValue = Math.max(0.6, bjorkSweetSpot * 1.35) * rdBoost;
        detail = rd >= 115 ? "Spaced confidence check-in" : "Long-term retention lock";
      }

      const interleave = interleaveMultiplier(cand, session.recentItems, hasOtherDomain);
      const score = boostValue * interleave * (0.92 + rng() * 0.16);
      return { cand, score, detail };
    });

    const winner = pickFromTopBand(scored, rng);
    const shouldVariant = Boolean(
      (input.shuffleVariants || !winner.cand.isUnseen) && canProduceVariant(winner.cand.item),
    );
    const pct = Math.round((masteryByObj.get(winner.cand.objectiveId)?.score ?? 0.85) * 100);
    return {
      item: winner.cand.item,
      objectiveId: winner.cand.objectiveId,
      domainId: winner.cand.domainId,
      track: "strong_boost",
      isCurveball: false,
      badge: "Strength boost",
      reason: `${winner.detail} · ${winner.cand.objectiveId} (${pct}% mastery)`,
      variantSeed: shouldVariant ? Math.floor(rng() * 1_000_000) + 1 : null,
      budget,
      wheelSpinAlert: resolveWheelSpinAlert(winner.cand),
    };
  }

  // --- TRACK B: Fluency & Stale-RD Maintenance ---
  if (chosenTrack === "fluency" && fluencyPool.length > 0) {
    const hasOtherDomain = lastDomain !== null && fluencyPool.some((c) => c.domainId !== lastDomain);
    const scored = fluencyPool.map((cand) => {
      const m = masteryByObj.get(cand.objectiveId);
      const q = profile.objectiveQuadrants[cand.objectiveId];
      const rd = effectiveRd(m, nowIso);
      const weight = weightByDomain.get(cand.domainId) ?? 0.15;

      let urgency = 1.0;
      let detail = "Fluency check-in";
      if (cand.isDue) {
        urgency = (1.25 - cand.retrievability) * 2.2;
        detail = "Due for spaced recall";
      } else if (q?.quadrant === "accurate_hesitant") {
        urgency = 1.7;
        detail = "Building exam-pace fluency";
      } else if (rd >= 140) {
        urgency = 1.5 + (rd - 140) / 160;
        detail = "Stale topic verification";
      }

      const interleave = interleaveMultiplier(cand, session.recentItems, hasOtherDomain);
      const score = urgency * (0.65 + weight) * interleave * (0.92 + rng() * 0.16);
      return { cand, score, detail };
    });

    const winner = pickFromTopBand(scored, rng);
    const shouldVariant = Boolean(
      (input.shuffleVariants || !winner.cand.isUnseen) && canProduceVariant(winner.cand.item),
    );
    return {
      item: winner.cand.item,
      objectiveId: winner.cand.objectiveId,
      domainId: winner.cand.domainId,
      track: "fluency_maintenance",
      isCurveball: false,
      badge: "Fluency check",
      reason: `${winner.detail} · ${winner.cand.objectiveId}`,
      variantSeed: shouldVariant ? Math.floor(rng() * 1_000_000) + 1 : null,
      budget,
      wheelSpinAlert: resolveWheelSpinAlert(winner.cand),
    };
  }

  // --- TRACK A: Weak-Topic ZPD Acceleration (or Step-Down Scaffold) ---
  const stepDownCandidates = stepDownObjId
    ? weakPool.filter((c) => c.objectiveId === stepDownObjId)
    : [];
  const isStepDown = stepDownCandidates.length > 0;
  const activeWeakPool = isStepDown ? stepDownCandidates : weakPool;
  const hasOtherDomain = lastDomain !== null && activeWeakPool.some((c) => c.domainId !== lastDomain);

  const scoredWeak = activeWeakPool.map((cand) => {
    const weight = weightByDomain.get(cand.domainId) ?? 0.15;
    const m = masteryByObj.get(cand.objectiveId);
    const skillScore = m && m.attempts > 0 ? m.score : 0.4;
    const baseNeed = objectiveNeedScore(weight, m, nowIso);

    // Check if this item hits a cross-objective bottleneck concept.
    let conceptBoost = 1.0;
    let bottleneckHit: string | null = null;
    for (const raw of cand.item.concepts) {
      const key = normalizeConceptKey(raw);
      const bn = bottleneckByConcept.get(key);
      if (bn) {
        const bFactor = 1.25 + Math.min(0.45, (0.65 - bn.score) * 0.8);
        if (bFactor > conceptBoost) {
          conceptBoost = bFactor;
          bottleneckHit = bn.displayLabel;
        }
      } else {
        const cm = conceptMasteryByKey.get(key);
        if (cm && cm.attempts >= 2 && cm.score < 0.6) {
          conceptBoost = Math.max(conceptBoost, 1.2);
          bottleneckHit = bottleneckHit ?? humanizeConcept(key);
        }
      }
    }

    // ZPD difficulty matching vs Step-Down scaffolding
    let diffFit: number;
    if (isStepDown) {
      // Strongly prefer lowest difficulty and recall/single-concept formats to rebuild mental model
      const recallBonus = RECALL_TYPES.has(cand.item.type) ? 1.35 : cand.item.type === "mcq.single" ? 1.1 : 0.7;
      diffFit = (1.3 - cand.item.difficulty) * recallBonus;
    } else {
      const targetDiff = clamp(0.15, 0.8, skillScore + 0.05);
      const dist = Math.abs(cand.item.difficulty - targetDiff);
      diffFit = Math.max(0.45, 1.25 - dist * 1.1);
    }

    const freshnessBoost = cand.isUnseen ? 1.3 : cand.isMissed ? 1.25 : cand.isDue ? 1.15 : 0.75;
    const interleave = isStepDown ? 1.0 : interleaveMultiplier(cand, session.recentItems, hasOtherDomain);
    const score = baseNeed * conceptBoost * diffFit * freshnessBoost * interleave * (0.92 + rng() * 0.16);

    return { cand, score, bottleneckHit, skillScore };
  });

  const winner = pickFromTopBand(scoredWeak, rng);
  const shouldVariant = Boolean(
    (input.shuffleVariants || !winner.cand.isUnseen) && canProduceVariant(winner.cand.item),
  );
  const m = masteryByObj.get(winner.cand.objectiveId);
  const masteryLabel = m && m.attempts > 0 ? `${Math.round(m.score * 100)}% mastery` : "unpracticed";

  let reason: string;
  if (isStepDown) {
    reason = `Step-down scaffold in ${winner.cand.objectiveId} — rebuilding fundamentals`;
  } else if (winner.bottleneckHit) {
    reason = `Targeting bottleneck concept "${winner.bottleneckHit}" · ${winner.cand.objectiveId}`;
  } else if (winner.cand.isMissed) {
    reason = `Recovering missed item in ${winner.cand.objectiveId} (${masteryLabel})`;
  } else {
    reason = `ZPD focus · ${winner.cand.objectiveId} (${masteryLabel})`;
  }

  return {
    item: winner.cand.item,
    objectiveId: winner.cand.objectiveId,
    domainId: winner.cand.domainId,
    track: isStepDown ? "scaffold_stepdown" : "weak_zpd",
    isCurveball: false,
    badge: isStepDown ? "Step-down scaffold" : winner.bottleneckHit ? "Concept focus" : "ZPD focus",
    reason,
    variantSeed: shouldVariant ? Math.floor(rng() * 1_000_000) + 1 : null,
    budget,
    wheelSpinAlert: resolveWheelSpinAlert(winner.cand),
  };
}
