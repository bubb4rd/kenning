import type { AdaptiveTrack } from "./adaptivePolicy.ts";
import { normalizeObjectiveId, primaryDomainForItem } from "./exam.ts";
import { isReviewDue, type ReviewCard } from "./fsrs.ts";
import type { Grade } from "./grading.ts";
import type { Item } from "./items.ts";
import { objectivePriority, type ObjectiveMastery } from "./mastery.ts";
import type { Exam } from "./pack.ts";
import type { Origin } from "./provenance.ts";
import { canProduceVariant } from "./variants.ts";

export type PracticeOrderMode = "interleaved" | "shuffle" | "in_order";
export type PracticeStatusFilter = "all" | "unseen_or_missed" | "missed";

export interface PracticeSessionConfig {
  /**
   * Selected objective IDs (subtopics) within the exam.
   * When omitted (`undefined`), all objectives in the exam are included.
   * When provided as an empty array (`[]`), no objectives are selected.
   */
  objectiveIds?: string[];
  /** Question ordering mode. */
  order: PracticeOrderMode;
  /** Filter by learner history status. */
  statusFilter: PracticeStatusFilter;
  /** Optional item provenance filter. */
  source: "all" | Origin;
  /** Optional session cap (`null` = all matching items). */
  limit: number | null;
  /**
   * Weave occasional (~15–20%) surprise recall items at unpredictable intervals
   * to force context switching and long-term retrieval.
   */
  memoryCurveballs: boolean;
  /** Automatically schedule missed items to return shuffled a few questions later. */
  autoRetestMisses: boolean;
  /** Randomize answer choices and deterministic parameters so concepts are tested, not option positions. */
  shuffleVariants: boolean;
}

export interface PracticeQueueEntry {
  item: Item;
  objectiveId: string;
  domainId: string;
  isCurveball: boolean;
  reason: string | null;
  variantSeed: number | null;
  track?: AdaptiveTrack;
  badge?: string | null;
}

export interface PracticeSessionPlan {
  entries: PracticeQueueEntry[];
  /** Number of items matching the topic/status/source filters before applying `limit` or curveballs. */
  matchingCount: number;
  /** Number of memory curveball items woven into `entries`. */
  curveballCount: number;
  /** Normalized objective IDs covered by the selected configuration. */
  selectedObjectiveIds: string[];
}

export interface BuildPracticeOptions {
  masteries?: ReadonlyArray<ObjectiveMastery>;
  latestGrades?: Readonly<Record<string, Grade>>;
  reviewCards?: ReadonlyArray<ReviewCard>;
  /** Optional PRNG seed for reproducible tests. */
  seed?: number;
  nowIso?: string;
}

export interface PracticeSubtopicSummary {
  objectiveId: string;
  domainId: string;
  title: string;
  total: number;
  unseen: number;
  missed: number;
  solved: number;
  masteryScore: number | null;
  attempts: number;
}

export interface PracticeTopicSummary {
  domainId: string;
  title: string;
  weight: number;
  total: number;
  unseen: number;
  missed: number;
  solved: number;
  averageMastery: number | null;
  subtopics: PracticeSubtopicSummary[];
}

export const DEFAULT_PRACTICE_CONFIG: Omit<PracticeSessionConfig, "objectiveIds"> = {
  order: "interleaved",
  statusFilter: "all",
  source: "all",
  limit: null,
  memoryCurveballs: true,
  autoRetestMisses: true,
  shuffleVariants: true,
};

const MS_PER_DAY = 86_400_000;

function makePracticeRng(seed?: number): () => number {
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

function shuffleWithRng<T>(items: ReadonlyArray<T>, rng: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

function resolveItemObjective(
  exam: Exam,
  item: Item,
  preferredObjectives?: ReadonlySet<string>,
): { objectiveId: string; domainId: string } | null {
  const normalized: string[] = [];
  for (const ref of item.objectives) {
    const id = normalizeObjectiveId(exam, ref);
    if (id) normalized.push(id);
  }
  if (normalized.length === 0) return null;

  const chosenObjId =
    (preferredObjectives ? normalized.find((id) => preferredObjectives.has(id)) : undefined) ?? normalized[0]!;
  const obj = exam.objectives.find((o) => o.id === chosenObjId);
  const domainId = obj?.domainId ?? primaryDomainForItem(exam, item);
  if (!domainId) return null;
  return { objectiveId: chosenObjId, domainId };
}

function matchesStatus(item: Item, statusFilter: PracticeStatusFilter, latestGrades?: Readonly<Record<string, Grade>>): boolean {
  if (statusFilter === "all") return true;
  const g = latestGrades?.[item.id];
  if (statusFilter === "missed") return Boolean(g && !g.correct);
  // unseen_or_missed
  return !g || !g.correct;
}

/**
 * Filter exam items according to selected objectives, source, and learner status.
 */
export function filterPracticeItems(
  exam: Exam,
  examItems: ReadonlyArray<Item>,
  config: Pick<PracticeSessionConfig, "objectiveIds" | "statusFilter" | "source">,
  latestGrades?: Readonly<Record<string, Grade>>,
): Item[] {
  const selectedSet =
    config.objectiveIds !== undefined ? new Set(config.objectiveIds) : null;
  if (selectedSet !== null && selectedSet.size === 0) return [];

  return examItems.filter((item) => {
    if (primaryDomainForItem(exam, item) === null) return false;
    if (config.source !== "all" && item.provenance.origin !== config.source) return false;
    if (!matchesStatus(item, config.statusFilter, latestGrades)) return false;
    if (selectedSet !== null) {
      const hasSelected = item.objectives.some((ref) => {
        const id = normalizeObjectiveId(exam, ref);
        return id !== null && selectedSet.has(id);
      });
      if (!hasSelected) return false;
    }
    return true;
  });
}

/**
 * Summarize topics (domains) and subtopics (objectives) for the Practice setup picker.
 */
export function summarizePracticeTopics(
  exam: Exam,
  examItems: ReadonlyArray<Item>,
  masteries: ReadonlyArray<ObjectiveMastery> = [],
  latestGrades: Readonly<Record<string, Grade>> = {},
  source: "all" | Origin = "all",
): PracticeTopicSummary[] {
  const masteryByObj = new Map(
    masteries.filter((m) => m.examCode === exam.code).map((m) => [m.objectiveId, m]),
  );

  const itemsByObj = new Map<string, Item[]>();
  for (const item of examItems) {
    if (source !== "all" && item.provenance.origin !== source) continue;
    const seenInItem = new Set<string>();
    for (const ref of item.objectives) {
      const id = normalizeObjectiveId(exam, ref);
      if (!id || seenInItem.has(id)) continue;
      seenInItem.add(id);
      const list = itemsByObj.get(id) ?? [];
      list.push(item);
      itemsByObj.set(id, list);
    }
  }

  return exam.blueprint.domains.map((domain) => {
    const domainObjs = exam.objectives.filter((o) => o.domainId === domain.id);
    const subtopics: PracticeSubtopicSummary[] = domainObjs.map((obj) => {
      const objItems = itemsByObj.get(obj.id) ?? [];
      let unseen = 0;
      let missed = 0;
      let solved = 0;
      for (const item of objItems) {
        const g = latestGrades[item.id];
        if (!g) unseen++;
        else if (g.correct) solved++;
        else missed++;
      }
      const m = masteryByObj.get(obj.id);
      return {
        objectiveId: obj.id,
        domainId: domain.id,
        title: obj.title,
        total: objItems.length,
        unseen,
        missed,
        solved,
        masteryScore: m && m.attempts > 0 ? m.score : null,
        attempts: m?.attempts ?? 0,
      };
    });

    // Deduplicate items across objectives inside the same domain for accurate domain totals.
    const domainItemIds = new Set<string>();
    let domainUnseen = 0;
    let domainMissed = 0;
    let domainSolved = 0;
    for (const sub of subtopics) {
      for (const item of itemsByObj.get(sub.objectiveId) ?? []) {
        if (domainItemIds.has(item.id)) continue;
        domainItemIds.add(item.id);
        const g = latestGrades[item.id];
        if (!g) domainUnseen++;
        else if (g.correct) domainSolved++;
        else domainMissed++;
      }
    }

    const attemptedSubs = subtopics.filter((s) => s.masteryScore !== null);
    const averageMastery =
      attemptedSubs.length > 0
        ? attemptedSubs.reduce((sum, s) => sum + (s.masteryScore ?? 0), 0) / attemptedSubs.length
        : null;

    return {
      domainId: domain.id,
      title: domain.title,
      weight: domain.weight,
      total: domainItemIds.size,
      unseen: domainUnseen,
      missed: domainMissed,
      solved: domainSolved,
      averageMastery,
      subtopics,
    };
  });
}

/**
 * Pick the highest-need subtopics (objectives) for a "Weakest areas" quick preset:
 * - Prefer objectives with attempted mastery < 75% or with missed questions.
 * - If all attempted objectives are >= 75%, pick the lowest-mastery half.
 * - If nothing has been attempted yet, pick the top 2 highest exam-weight domains.
 */
export function pickWeakestObjectives(
  topics: ReadonlyArray<PracticeTopicSummary>,
  masteryThreshold = 0.75,
): string[] {
  const populated = topics.flatMap((t) => t.subtopics).filter((s) => s.total > 0);
  if (populated.length === 0) return [];

  const weakOrMissed = populated.filter(
    (s) => s.missed > 0 || (s.masteryScore !== null && s.masteryScore < masteryThreshold),
  );
  if (weakOrMissed.length > 0) return weakOrMissed.map((s) => s.objectiveId);

  const attempted = populated.filter((s) => s.masteryScore !== null);
  if (attempted.length > 0) {
    const sorted = [...attempted].sort((a, b) => (a.masteryScore ?? 0) - (b.masteryScore ?? 0));
    const take = Math.max(1, Math.ceil(sorted.length / 2));
    return sorted.slice(0, take).map((s) => s.objectiveId);
  }

  // Brand-new learner: focus on highest-weighted domains first so it's a useful subset.
  const populatedTopics = topics.filter((t) => t.total > 0).sort((a, b) => b.weight - a.weight);
  const topCount = populatedTopics.length <= 2 ? 1 : 2;
  return populatedTopics
    .slice(0, topCount)
    .flatMap((t) => t.subtopics)
    .filter((s) => s.total > 0)
    .map((s) => s.objectiveId);
}

/**
 * Pick all objectives that still have at least one unseen or missed question.
 */
export function pickUnseenOrMissedObjectives(topics: ReadonlyArray<PracticeTopicSummary>): string[] {
  return topics
    .flatMap((t) => t.subtopics)
    .filter((s) => s.unseen > 0 || s.missed > 0)
    .map((s) => s.objectiveId);
}

function nextVariantSeed(item: Item, enabled: boolean, rng: () => number): number | null {
  if (!enabled || !canProduceVariant(item)) return null;
  return Math.floor(rng() * 1_000_000) + 1;
}

interface TaggedCandidate {
  item: Item;
  objectiveId: string;
  domainId: string;
  originalIndex: number;
}

function buildInterleavedEntries(
  exam: Exam,
  candidates: ReadonlyArray<TaggedCandidate>,
  targetCount: number,
  options: BuildPracticeOptions,
  rng: () => number,
  shuffleVariants: boolean,
): PracticeQueueEntry[] {
  const parsedNow = Date.parse(options.nowIso ?? "");
  const nowMs = Number.isFinite(parsedNow) ? parsedNow : Date.now();
  const nowIso = Number.isFinite(parsedNow) ? options.nowIso! : new Date(nowMs).toISOString();

  const masteryByObj = new Map(
    (options.masteries ?? []).filter((m) => m.examCode === exam.code).map((m) => [m.objectiveId, m]),
  );
  const weightByDomain = new Map(exam.blueprint.domains.map((d) => [d.id, d.weight]));
  const reviewByItem = new Map((options.reviewCards ?? []).map((c) => [c.itemId, c]));
  const latestGrades = options.latestGrades;

  // Freshness tiers: unseen -> missed/due -> solved
  const tiers: [TaggedCandidate[], TaggedCandidate[], TaggedCandidate[]] = [[], [], []];
  for (const cand of candidates) {
    const g = latestGrades?.[cand.item.id];
    const card = reviewByItem.get(cand.item.id);
    if (!g && !card) {
      tiers[0].push(cand);
    } else if ((g && !g.correct) || (card && isReviewDue(card, nowIso))) {
      tiers[1].push(cand);
    } else {
      tiers[2].push(cand);
    }
  }

  // Pre-assign a subtle per-session random factor so every session feels fresh while respecting priority.
  const sessionNoise = new Map<string, number>();
  for (const cand of candidates) {
    sessionNoise.set(cand.item.id, 0.65 + rng() * 0.7);
  }

  const out: PracticeQueueEntry[] = [];
  let lastObj: string | null = null;
  let secondLastObj: string | null = null;
  let lastDomain: string | null = null;
  let lastType: Item["type"] | null = null;

  for (let tierIdx = 0; tierIdx < tiers.length && out.length < targetCount; tierIdx++) {
    const remaining = [...tiers[tierIdx]!];
    while (remaining.length > 0 && out.length < targetCount) {
      const hasOtherDomain = lastDomain !== null && remaining.some((c) => c.domainId !== lastDomain);
      let bestIdx = 0;
      let bestScore = -1;

      for (let i = 0; i < remaining.length; i++) {
        const cand = remaining[i]!;
        const w = weightByDomain.get(cand.domainId) ?? 0.1;
        const m = masteryByObj.get(cand.objectiveId);
        const parsedUpd = m ? Date.parse(m.updatedAt) : Number.NaN;
        const daysSince = Number.isFinite(parsedUpd) ? Math.max(0, (nowMs - parsedUpd) / MS_PER_DAY) : 7;
        const base = objectivePriority(w, m && m.attempts > 0 ? m.score : null, daysSince);

        let interleave = 1;
        if (cand.objectiveId === lastObj) interleave *= 0.22;
        else if (cand.objectiveId === secondLastObj) interleave *= 0.55;
        if (hasOtherDomain && cand.domainId === lastDomain) interleave *= 0.58;
        if (cand.item.type === lastType) interleave *= 0.86;

        const g = latestGrades?.[cand.item.id];
        const missedBoost = tierIdx === 1 && g && !g.correct ? 1.2 : 1.0;
        const noise = sessionNoise.get(cand.item.id) ?? 1;
        const score = base * interleave * missedBoost * noise;

        if (score > bestScore) {
          bestScore = score;
          bestIdx = i;
        }
      }

      const [picked] = remaining.splice(bestIdx, 1);
      if (!picked) break;

      const g = latestGrades?.[picked.item.id];
      const card = reviewByItem.get(picked.item.id);
      const m = masteryByObj.get(picked.objectiveId);
      const reason =
        tierIdx === 1 && g && !g.correct
          ? `Missed earlier in ${picked.objectiveId}`
          : tierIdx === 1 && card && isReviewDue(card, nowIso)
            ? `Due for review in ${picked.objectiveId}`
            : m && m.attempts > 0 && m.score < 0.7
              ? `Building ${picked.objectiveId} (${Math.round(m.score * 100)}% mastery)`
              : null;

      out.push({
        item: picked.item,
        objectiveId: picked.objectiveId,
        domainId: picked.domainId,
        isCurveball: false,
        reason,
        variantSeed: nextVariantSeed(picked.item, shuffleVariants, rng),
      });

      secondLastObj = lastObj;
      lastObj = picked.objectiveId;
      lastDomain = picked.domainId;
      lastType = picked.item.type;
    }
  }

  return out;
}

/**
 * Count how many memory curveball candidates exist in the exam outside a given item set
 * (used to preview expected curveballs accurately on the setup screen).
 */
export function countAvailableCurveballs(
  exam: Exam,
  examItems: ReadonlyArray<Item>,
  mainItemIds: ReadonlySet<string>,
  config: Pick<PracticeSessionConfig, "source" | "order">,
  options: BuildPracticeOptions = {},
): number {
  const latestGrades = options.latestGrades ?? {};
  const reviewByItem = new Map((options.reviewCards ?? []).map((c) => [c.itemId, c]));

  let historyCandidates = 0;
  for (const item of examItems) {
    if (mainItemIds.has(item.id)) continue;
    if (primaryDomainForItem(exam, item) === null) continue;
    if (config.source !== "all" && item.provenance.origin !== config.source) continue;
    if (latestGrades[item.id] || reviewByItem.has(item.id)) {
      historyCandidates++;
    }
  }
  if (historyCandidates > 0) return historyCandidates;

  // In "in_order" across multiple objectives, we can pull out-of-sequence topic switches from the main pool itself.
  if (config.order === "in_order" && mainItemIds.size >= 6) {
    const objs = new Set<string>();
    for (const item of examItems) {
      if (!mainItemIds.has(item.id)) continue;
      const obj = resolveItemObjective(exam, item);
      if (obj) objs.add(obj.objectiveId);
    }
    if (objs.size >= 2) {
      return Math.max(1, Math.floor(mainItemIds.size * 0.16));
    }
  }
  return 0;
}

/**
 * Build a personalized practice queue honoring topic/subtopic selection, ordering mode,
 * session length cap, randomized variants, and optional memory curveballs.
 */
export function buildPracticeQueue(
  exam: Exam,
  examItems: ReadonlyArray<Item>,
  config: PracticeSessionConfig,
  options: BuildPracticeOptions = {},
): PracticeSessionPlan {
  const rng = makePracticeRng(options.seed);
  const parsedNow = Date.parse(options.nowIso ?? "");
  const nowIso = Number.isFinite(parsedNow) ? options.nowIso! : new Date().toISOString();

  const selectedObjectiveIds =
    config.objectiveIds !== undefined
      ? exam.objectives.filter((o) => config.objectiveIds!.includes(o.id)).map((o) => o.id)
      : exam.objectives.map((o) => o.id);
  const selectedObjSet = new Set(selectedObjectiveIds);

  const filtered = filterPracticeItems(exam, examItems, config, options.latestGrades);
  const matchingCount = filtered.length;

  if (matchingCount === 0) {
    return {
      entries: [],
      matchingCount: 0,
      curveballCount: 0,
      selectedObjectiveIds,
    };
  }

  const tagged: TaggedCandidate[] = [];
  filtered.forEach((item, idx) => {
    const resolved = resolveItemObjective(exam, item, selectedObjSet);
    if (resolved) {
      tagged.push({
        item,
        objectiveId: resolved.objectiveId,
        domainId: resolved.domainId,
        originalIndex: idx,
      });
    }
  });

  const effectiveTotalTarget =
    config.limit !== null && config.limit > 0 ? Math.min(config.limit, tagged.length) : tagged.length;

  // Gather prior-history curveball candidates outside the selected focus (missed -> due -> solved).
  const latestGrades = options.latestGrades ?? {};
  const reviewByItem = new Map((options.reviewCards ?? []).map((c) => [c.itemId, c]));

  const desiredCurveballs =
    config.memoryCurveballs && effectiveTotalTarget >= 4
      ? Math.max(1, Math.round(effectiveTotalTarget * 0.16))
      : 0;

  // Build outside-focus curveball pool first so we know whether we should reserve slots within `limit`.
  const filteredIdSet = new Set(tagged.map((t) => t.item.id));
  const outsideMissed: TaggedCandidate[] = [];
  const outsideDue: TaggedCandidate[] = [];
  const outsideSolved: TaggedCandidate[] = [];

  if (desiredCurveballs > 0) {
    examItems.forEach((item, idx) => {
      if (filteredIdSet.has(item.id)) return;
      if (config.source !== "all" && item.provenance.origin !== config.source) return;
      const resolved = resolveItemObjective(exam, item);
      if (!resolved) return;
      const g = latestGrades[item.id];
      const card = reviewByItem.get(item.id);
      if (!g && !card) return;
      const cand: TaggedCandidate = {
        item,
        objectiveId: resolved.objectiveId,
        domainId: resolved.domainId,
        originalIndex: idx,
      };
      if (g && !g.correct) outsideMissed.push(cand);
      else if (card && isReviewDue(card, nowIso)) outsideDue.push(cand);
      else outsideSolved.push(cand);
    });
  }

  const externalCurveballPool: Array<{ cand: TaggedCandidate; reason: string }> = [
    ...shuffleWithRng(outsideMissed, rng).map((cand) => ({
      cand,
      reason: `Memory curveball — missed earlier in ${cand.objectiveId}`,
    })),
    ...shuffleWithRng(outsideDue, rng).map((cand) => ({
      cand,
      reason: `Memory curveball — due for recall (${cand.objectiveId})`,
    })),
    ...shuffleWithRng(outsideSolved, rng).map((cand) => ({
      cand,
      reason: `Memory curveball — long-term recall (${cand.objectiveId})`,
    })),
  ];

  const externalToInject =
    desiredCurveballs > 0 ? externalCurveballPool.slice(0, desiredCurveballs) : [];

  // When a numeric session limit is set and we're injecting external curveballs, reserve room so total <= limit.
  const mainTargetCount =
    config.limit !== null && config.limit > 0 && externalToInject.length > 0
      ? Math.max(3, effectiveTotalTarget - externalToInject.length)
      : effectiveTotalTarget;

  let mainEntries: PracticeQueueEntry[];
  if (config.order === "in_order") {
    const domainRank = new Map(exam.blueprint.domains.map((d, i) => [d.id, i]));
    const objRank = new Map(exam.objectives.map((o, i) => [o.id, i]));
    const sorted = [...tagged].sort((a, b) => {
      const dr = (domainRank.get(a.domainId) ?? 999) - (domainRank.get(b.domainId) ?? 999);
      if (dr !== 0) return dr;
      const or = (objRank.get(a.objectiveId) ?? 999) - (objRank.get(b.objectiveId) ?? 999);
      if (or !== 0) return or;
      if (a.item.difficulty !== b.item.difficulty) return a.item.difficulty - b.item.difficulty;
      return a.originalIndex - b.originalIndex;
    });
    mainEntries = sorted.slice(0, mainTargetCount).map((c) => ({
      item: c.item,
      objectiveId: c.objectiveId,
      domainId: c.domainId,
      isCurveball: false,
      reason: null,
      variantSeed: nextVariantSeed(c.item, config.shuffleVariants, rng),
    }));
  } else if (config.order === "shuffle") {
    const shuffled = shuffleWithRng(tagged, rng).slice(0, mainTargetCount);
    mainEntries = shuffled.map((c) => ({
      item: c.item,
      objectiveId: c.objectiveId,
      domainId: c.domainId,
      isCurveball: false,
      reason: null,
      variantSeed: nextVariantSeed(c.item, config.shuffleVariants, rng),
    }));
  } else {
    mainEntries = buildInterleavedEntries(
      exam,
      tagged,
      mainTargetCount,
      options,
      rng,
      config.shuffleVariants,
    );
  }

  let curveballCount = 0;

  if (externalToInject.length > 0 && mainEntries.length >= 3) {
    // Weave external curveballs at jittered intervals (starting at index >= 3 so session opens on chosen topics).
    const combined = [...mainEntries];
    const step = Math.max(4, Math.floor(combined.length / (externalToInject.length + 1)));
    let cursor = Math.min(combined.length, 3 + Math.floor(rng() * 2));
    for (const cb of externalToInject) {
      const entry: PracticeQueueEntry = {
        item: cb.cand.item,
        objectiveId: cb.cand.objectiveId,
        domainId: cb.cand.domainId,
        isCurveball: true,
        reason: cb.reason,
        variantSeed: nextVariantSeed(cb.cand.item, true, rng),
      };
      const insertAt = Math.min(combined.length, cursor);
      combined.splice(insertAt, 0, entry);
      curveballCount++;
      cursor = insertAt + step + Math.floor(rng() * 3);
    }
    mainEntries = combined;
  } else if (
    config.memoryCurveballs &&
    config.order === "in_order" &&
    desiredCurveballs > 0 &&
    mainEntries.length >= 6
  ) {
    // No external history yet: for multi-subtopic "in_order" sessions, pull a few later-subtopic
    // items forward into jittered slots so the learner still gets surprise context switches.
    const distinctObjs = new Set(mainEntries.map((e) => e.objectiveId));
    if (distinctObjs.size >= 2) {
      const combined = [...mainEntries];
      const count = Math.min(desiredCurveballs, Math.floor(combined.length / 5));
      for (let k = 0; k < count; k++) {
        const insertAt = Math.min(combined.length - 2, 3 + k * 5 + Math.floor(rng() * 2));
        const anchorObj = combined[insertAt - 1]?.objectiveId;
        // Find a later item from a different objective to pull forward.
        const donorCandidates: number[] = [];
        for (let j = Math.max(insertAt + 2, Math.floor(combined.length / 2)); j < combined.length; j++) {
          if (!combined[j]!.isCurveball && combined[j]!.objectiveId !== anchorObj) {
            donorCandidates.push(j);
          }
        }
        if (donorCandidates.length === 0) break;
        const donorIdx = donorCandidates[Math.floor(rng() * donorCandidates.length)]!;
        const [pulled] = combined.splice(donorIdx, 1);
        if (!pulled) break;
        combined.splice(insertAt, 0, {
          ...pulled,
          isCurveball: true,
          reason: `Memory curveball — surprise switch to ${pulled.objectiveId}`,
          variantSeed: pulled.variantSeed ?? nextVariantSeed(pulled.item, true, rng),
        });
        curveballCount++;
      }
      mainEntries = combined;
    }
  }

  return {
    entries: mainEntries,
    matchingCount,
    curveballCount,
    selectedObjectiveIds,
  };
}
