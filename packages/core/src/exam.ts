import { grade, type Grade, type ResponseFor } from "./grading.ts";
import { EXAM_ELIGIBLE, IS_PBQ, TYPE_LABEL, type Item, type ItemType } from "./items.ts";
import type { Exam, Pack } from "./pack.ts";
import type { Origin } from "./provenance.ts";

export type ExamSessionStatus = "in_progress" | "completed" | "abandoned";

/** True when enough of an exam was answered to count as a meaningful simulation (at least half). */
export function isSubstantialExamReport(report: ExamReport | null | undefined): boolean {
  if (!report || report.totalItems <= 0) return false;
  return report.answeredCount >= Math.ceil(report.totalItems * 0.5);
}

export type AnyResponse = ResponseFor<ItemType>;

export interface ExamItemResult {
  itemId: string;
  type: ItemType;
  objectives: string[];
  domainId: string;
  answered: boolean;
  flagged: boolean;
  elapsedMs: number;
  grade: Grade;
}

export interface ExamDomainBreakdown {
  domainId: string;
  title: string;
  weight: number;
  itemCount: number;
  earnedScore: number;
  correctCount: number;
  scorePct: number;
}

export interface ExamObjectiveBreakdown {
  objectiveId: string;
  domainId: string;
  title: string;
  itemCount: number;
  earnedScore: number;
  correctCount: number;
  scorePct: number;
}

export interface ExamTypeBreakdown {
  type: ItemType;
  label: string;
  itemCount: number;
  earnedScore: number;
  correctCount: number;
  scorePct: number;
}

export interface ExamReport {
  examCode: string;
  totalItems: number;
  answeredCount: number;
  correctCount: number;
  /** Mean score across all items in [0, 1]. */
  rawScore: number;
  /**
   * Estimated scaled score on blueprint.scale.
   * CompTIA does not publish its scaling formula, so this is always labeled an estimate.
   */
  estimatedScaledScore: number;
  passingScore: number;
  scaleMin: number;
  scaleMax: number;
  passed: boolean;
  isEstimate: true;
  totalTimeSeconds: number;
  byDomain: ExamDomainBreakdown[];
  byObjective: ExamObjectiveBreakdown[];
  byType: ExamTypeBreakdown[];
  items: ExamItemResult[];
}

export interface ExamSession {
  id: string;
  packId: string;
  examCode: string;
  status: ExamSessionStatus;
  strict: boolean;
  durationSeconds: number;
  remainingSeconds: number;
  itemIds: string[];
  answers: Record<string, AnyResponse>;
  flaggedIds: string[];
  timePerItemMs: Record<string, number>;
  currentIndex: number;
  startedAt: string;
  completedAt: string | null;
  updatedAt: string;
  report: ExamReport | null;
}

export interface ExamItemExposure {
  /** Number of prior exam simulations in which this item appeared. */
  count: number;
  /** Timestamp (epoch ms or ISO string) of the most recent appearance. */
  lastSeenAt?: number | string;
}

export interface BuildExamOptions {
  id?: string;
  maxQuestions?: number;
  durationSeconds?: number;
  strict?: boolean;
  seed?: number;
  sourceFilter?: Origin[];
  pbqLimit?: number;
  now?: string;
  /**
   * Prior item exposure across earlier simulations. Unseen items (count 0) are drawn first
   * within each domain and PBQ bucket; when unseen items are exhausted, least-exposed and
   * oldest-seen items backfill first.
   */
  priorExposure?:
    | ReadonlySet<string>
    | ReadonlyArray<string>
    | Readonly<Record<string, ExamItemExposure>>;
}

/** Aggregate per-item exposure counts and latest timestamps across prior exam sessions. */
export function summarizeExamExposure(
  sessions: ReadonlyArray<Pick<ExamSession, "itemIds" | "startedAt" | "completedAt" | "updatedAt">>,
): Record<string, { count: number; lastSeenAt: number }> {
  const out: Record<string, { count: number; lastSeenAt: number }> = {};
  for (const session of sessions) {
    const ts = Math.max(
      Date.parse(session.completedAt ?? "") || 0,
      Date.parse(session.updatedAt ?? "") || 0,
      Date.parse(session.startedAt ?? "") || 0,
    );
    const uniqueInSession = new Set(session.itemIds);
    for (const itemId of uniqueInSession) {
      const prev = out[itemId];
      if (!prev) {
        out[itemId] = { count: 1, lastSeenAt: ts };
      } else {
        prev.count += 1;
        if (ts > prev.lastSeenAt) prev.lastSeenAt = ts;
      }
    }
  }
  return out;
}

/** Deterministic PRNG (mulberry32) for reproducible exam generation in tests. */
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

function shuffle<T>(items: T[], rng: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

function normalizeExposure(
  prior: BuildExamOptions["priorExposure"],
): Map<string, { count: number; lastSeenAt: number }> | null {
  if (!prior) return null;
  const map = new Map<string, { count: number; lastSeenAt: number }>();
  if (prior instanceof Set || Array.isArray(prior)) {
    for (const id of prior) {
      const prev = map.get(id);
      map.set(id, { count: (prev?.count ?? 0) + 1, lastSeenAt: 0 });
    }
  } else {
    for (const [id, entry] of Object.entries(prior)) {
      if (!entry || entry.count <= 0) continue;
      const ts =
        typeof entry.lastSeenAt === "number"
          ? entry.lastSeenAt
          : typeof entry.lastSeenAt === "string"
            ? Date.parse(entry.lastSeenAt) || 0
            : 0;
      map.set(id, { count: entry.count, lastSeenAt: ts });
    }
  }
  return map.size > 0 ? map : null;
}

function orderPoolByExposure(
  pool: Item[],
  exposure: Map<string, { count: number; lastSeenAt: number }> | null,
  rng: () => number,
): Item[] {
  const shuffled = shuffle(pool, rng);
  if (!exposure) return shuffled;
  return shuffled.sort((a, b) => {
    const ea = exposure.get(a.id);
    const eb = exposure.get(b.id);
    const ca = ea?.count ?? 0;
    const cb = eb?.count ?? 0;
    if (ca !== cb) return ca - cb;
    return (ea?.lastSeenAt ?? 0) - (eb?.lastSeenAt ?? 0);
  });
}

/** Resolve an objective reference (bare "4.5" or qualified "SY0-701:4.5") against an exam. */
export function normalizeObjectiveId(exam: Exam, ref: string): string | null {
  const prefix = `${exam.code}:`;
  const bare = ref.startsWith(prefix) ? ref.slice(prefix.length) : ref;
  return exam.objectives.some((o) => o.id === bare) ? bare : null;
}

/** Primary domain id for an item within a given exam. */
export function primaryDomainForItem(exam: Exam, item: Item): string | null {
  for (const ref of item.objectives) {
    const objId = normalizeObjectiveId(exam, ref);
    if (!objId) continue;
    const obj = exam.objectives.find((o) => o.id === objId);
    if (obj) return obj.domainId;
  }
  return null;
}

/** Check whether a user response counts as answered for an item. */
export function isResponseAnswered(item: Item, response: AnyResponse | undefined): boolean {
  if (!response) return false;
  switch (item.type) {
    case "mcq.single":
      return Boolean((response as ResponseFor<"mcq.single">).choice);
    case "mcq.multi":
      return (response as ResponseFor<"mcq.multi">).choices.length > 0;
    case "tf":
      return typeof (response as ResponseFor<"tf">).answer === "boolean";
    case "flashcard":
      return Boolean((response as ResponseFor<"flashcard">).confidence);
    case "short_answer":
      return (response as ResponseFor<"short_answer">).text.trim().length > 0;
    case "matching": {
      const pairs = (response as ResponseFor<"matching">).pairs;
      return Object.values(pairs).some(Boolean);
    }
    case "ordering":
      return (response as ResponseFor<"ordering">).order.length === item.steps.length;
    case "pbq.firewall": {
      const rules = (response as ResponseFor<"pbq.firewall">).rules;
      return rules.some((r) => r.src.trim() !== "" || r.dst.trim() !== "" || r.port.trim() !== "");
    }
    case "pbq.config": {
      const selections = (response as ResponseFor<"pbq.config">).selections;
      return Object.values(selections).some(Boolean);
    }
    case "pbq.log": {
      const answers = (response as ResponseFor<"pbq.log">).answers;
      return Object.values(answers).some((v) => v.trim() !== "");
    }
    case "pbq.topology": {
      const placements = (response as ResponseFor<"pbq.topology">).placements;
      return Object.values(placements).some(Boolean);
    }
    case "pbq.terminal": {
      const r = response as ResponseFor<"pbq.terminal">;
      if (item.questions.length === 0) return r.history.length > 0;
      return Object.values(r.answers).some((v) => v.trim() !== "");
    }
    case "pbq.hotspot": {
      const assignments = (response as ResponseFor<"pbq.hotspot">).assignments;
      return Object.values(assignments).some(Boolean);
    }
  }
}

/**
 * Build an Exam Simulation session from a pack's blueprint (plan §7).
 * - Excludes practice-only item types (such as T/F).
 * - Allocates items proportionally to blueprint domain weights.
 * - Places PBQs first when blueprint.pbqFirst is true.
 */
export function buildExamSimulation(pack: Pack, examCode?: string, options: BuildExamOptions = {}): ExamSession {
  const exam = examCode ? pack.exams.find((e) => e.code === examCode) : pack.exams[0];
  if (!exam) {
    throw new Error(`Unknown exam code: ${examCode ?? "(none)"}`);
  }

  const rng = makeRng(options.seed);
  const allowedOrigins = options.sourceFilter ? new Set(options.sourceFilter) : null;
  const exposure = normalizeExposure(options.priorExposure);

  const eligible = pack.items.filter((item) => {
    if (!EXAM_ELIGIBLE[item.type]) return false;
    if (allowedOrigins && !allowedOrigins.has(item.provenance.origin)) return false;
    return primaryDomainForItem(exam, item) !== null;
  });

  if (eligible.length === 0) {
    throw new Error(`No exam-eligible items available for ${exam.code}`);
  }

  const requestedMax =
    options.maxQuestions !== undefined && Number.isFinite(options.maxQuestions)
      ? Math.max(1, Math.floor(options.maxQuestions))
      : exam.blueprint.maxQuestions;
  const targetCount = Math.min(requestedMax, eligible.length);
  const pbqPool = orderPoolByExposure(
    eligible.filter((i) => IS_PBQ[i.type]),
    exposure,
    rng,
  );
  const stdPool = orderPoolByExposure(
    eligible.filter((i) => !IS_PBQ[i.type]),
    exposure,
    rng,
  );

  // Reserve PBQ slots (up to 5 on a full exam, or options.pbqLimit).
  const defaultPbqCap = Math.min(5, Math.max(1, Math.round(targetCount * 0.15)));
  const pbqCap = Math.min(options.pbqLimit ?? defaultPbqCap, pbqPool.length, targetCount);

  // Group standard items by domain for weight-proportional selection.
  // Because stdPool is already ordered unseen-first -> least-exposed -> oldest-seen,
  // each domain bucket preserves that priority while remaining randomized within equal exposure.
  const byDomain = new Map<string, Item[]>();
  for (const d of exam.blueprint.domains) byDomain.set(d.id, []);
  for (const item of stdPool) {
    const dId = primaryDomainForItem(exam, item);
    if (dId && byDomain.has(dId)) byDomain.get(dId)!.push(item);
  }

  const selectedPbqs = pbqPool.slice(0, pbqCap);
  const selectedIds = new Set(selectedPbqs.map((i) => i.id));
  const stdTarget = targetCount - selectedPbqs.length;
  const selectedStd: Item[] = [];

  if (stdTarget > 0) {
    // Largest-remainder apportionment across domains by blueprint weight.
    const quotas = exam.blueprint.domains.map((d) => {
      const exact = d.weight * stdTarget;
      const base = Math.floor(exact);
      return { domainId: d.id, count: base, remainder: exact - base };
    });
    let remaining = stdTarget - quotas.reduce((s, q) => s + q.count, 0);
    for (const q of [...quotas].sort((a, b) => b.remainder - a.remainder)) {
      if (remaining <= 0) break;
      q.count++;
      remaining--;
    }

    for (const q of quotas) {
      const pool = byDomain.get(q.domainId) ?? [];
      const take = pool.splice(0, q.count);
      for (const item of take) {
        selectedStd.push(item);
        selectedIds.add(item.id);
      }
    }

    // Backfill any unfilled domain quota from remaining standard items, then remaining PBQs.
    if (selectedStd.length < stdTarget) {
      const leftoverStd = orderPoolByExposure(
        [...byDomain.values()].flat(),
        exposure,
        rng,
      );
      for (const item of leftoverStd) {
        if (selectedStd.length >= stdTarget) break;
        if (selectedIds.has(item.id)) continue;
        selectedStd.push(item);
        selectedIds.add(item.id);
      }
    }
    // Only backfill extra PBQs when the caller did not specify an explicit pbqLimit AND standard items are exhausted.
    const maxAllowedPbqs = options.pbqLimit !== undefined ? pbqCap : Math.max(pbqCap, defaultPbqCap);
    if (selectedPbqs.length < maxAllowedPbqs && selectedPbqs.length + selectedStd.length < targetCount) {
      for (const item of pbqPool.slice(pbqCap)) {
        if (selectedPbqs.length >= maxAllowedPbqs || selectedPbqs.length + selectedStd.length >= targetCount) break;
        if (selectedIds.has(item.id)) continue;
        selectedPbqs.push(item);
        selectedIds.add(item.id);
      }
    }
  }

  const ordered = exam.blueprint.pbqFirst
    ? [...selectedPbqs, ...shuffle(selectedStd, rng)]
    : shuffle([...selectedPbqs, ...selectedStd], rng);

  // Scale exam clock proportionally whenever the built exam has fewer questions than the full blueprint
  // (whether from a shorter preset or from a pack whose pool is smaller than blueprint.maxQuestions).
  const durationSeconds =
    options.durationSeconds ??
    (ordered.length < exam.blueprint.maxQuestions
      ? Math.max(60, Math.round((ordered.length / exam.blueprint.maxQuestions) * exam.blueprint.minutes * 60))
      : exam.blueprint.minutes * 60);

  const now = options.now ?? new Date().toISOString();
  const id =
    options.id ??
    `exam-${exam.code.toLowerCase()}-${Date.now().toString(36)}-${Math.floor(rng() * 1e6).toString(36)}`;

  return {
    id,
    packId: pack.id,
    examCode: exam.code,
    status: "in_progress",
    strict: options.strict ?? false,
    durationSeconds,
    remainingSeconds: durationSeconds,
    itemIds: ordered.map((i) => i.id),
    answers: {},
    flaggedIds: [],
    timePerItemMs: {},
    currentIndex: 0,
    startedAt: now,
    completedAt: null,
    updatedAt: now,
    report: null,
  };
}

function emptyGradeFor(item: Item): Grade {
  switch (item.type) {
    case "mcq.single":
    case "tf":
    case "flashcard":
    case "short_answer":
      return { type: item.type, score: 0, correct: false };
    case "mcq.multi":
      return { type: "mcq.multi", score: 0, correct: false, missed: [...item.answers], wrong: [] };
    case "matching": {
      const perPair: Record<string, boolean> = {};
      for (const l of item.left) perPair[l.id] = false;
      return { type: "matching", score: 0, correct: false, perPair };
    }
    case "ordering":
      return { type: "ordering", score: 0, correct: false, positionCorrect: item.correctOrder.map(() => false) };
    case "pbq.firewall":
      return { type: "pbq.firewall", score: 0, correct: false, ruleErrors: [], results: [] };
    case "pbq.config": {
      const perField: Record<string, boolean> = {};
      for (const f of item.fields) perField[f.id] = false;
      return { type: "pbq.config", score: 0, correct: false, perField };
    }
    case "pbq.log": {
      const perQuestion: Record<string, boolean> = {};
      for (const q of item.questions) perQuestion[q.id] = false;
      return { type: "pbq.log", score: 0, correct: false, perQuestion };
    }
    case "pbq.topology": {
      const perSlot: Record<string, boolean> = {};
      for (const s of item.zones.flatMap((z) => z.slots)) perSlot[s.id] = false;
      return { type: "pbq.topology", score: 0, correct: false, perSlot };
    }
    case "pbq.terminal": {
      const perQuestion: Record<string, boolean> = {};
      for (const q of item.questions) perQuestion[q.id] = false;
      const perCommand: Record<string, boolean> = {};
      for (const c of item.requiredCommands) perCommand[c] = false;
      return { type: "pbq.terminal", score: 0, correct: false, perQuestion, perCommand };
    }
    case "pbq.hotspot": {
      const perHotspot: Record<string, boolean> = {};
      for (const h of item.hotspots) perHotspot[h.id] = false;
      return { type: "pbq.hotspot", score: 0, correct: false, perHotspot };
    }
  }
}

/**
 * Grade a completed exam simulation and produce the full score report
 * by domain, objective, and item type (plan §7).
 */
export function scoreExamSession(pack: Pack, session: ExamSession): ExamReport {
  const exam = pack.exams.find((e) => e.code === session.examCode) ?? pack.exams[0]!;
  const itemsById = new Map(pack.items.map((i) => [i.id, i]));
  const flaggedSet = new Set(session.flaggedIds);

  const itemResults: ExamItemResult[] = [];
  for (const itemId of session.itemIds) {
    const item = itemsById.get(itemId);
    if (!item) continue;
    const response = session.answers[itemId];
    const answered = isResponseAnswered(item, response);
    // Unanswered items always score 0 (even firewall PBQs with default deny).
    const itemGrade = answered
      ? grade(item as never, response as never)
      : emptyGradeFor(item);
    const domainId = primaryDomainForItem(exam, item) ?? exam.blueprint.domains[0]!.id;
    itemResults.push({
      itemId,
      type: item.type,
      objectives: item.objectives,
      domainId,
      answered,
      flagged: flaggedSet.has(itemId),
      elapsedMs: session.timePerItemMs[itemId] ?? 0,
      grade: itemGrade,
    });
  }

  const totalItems = itemResults.length;
  const answeredCount = itemResults.filter((r) => r.answered).length;
  const correctCount = itemResults.filter((r) => r.grade.correct).length;
  const earnedTotal = itemResults.reduce((s, r) => s + r.grade.score, 0);
  const rawScore = totalItems === 0 ? 0 : earnedTotal / totalItems;

  const { min, max } = exam.blueprint.scale;
  const estimatedScaledScore = Math.round(min + rawScore * (max - min));
  const passed = estimatedScaledScore >= exam.blueprint.passingScore;

  const byDomain: ExamDomainBreakdown[] = exam.blueprint.domains.map((d) => {
    const group = itemResults.filter((r) => r.domainId === d.id);
    const earned = group.reduce((s, r) => s + r.grade.score, 0);
    const correct = group.filter((r) => r.grade.correct).length;
    return {
      domainId: d.id,
      title: d.title,
      weight: d.weight,
      itemCount: group.length,
      earnedScore: earned,
      correctCount: correct,
      scorePct: group.length === 0 ? 0 : Math.round((earned / group.length) * 100),
    };
  });

  const byObjective: ExamObjectiveBreakdown[] = exam.objectives
    .map((o) => {
      const group = itemResults.filter((r) =>
        r.objectives.some((ref) => normalizeObjectiveId(exam, ref) === o.id),
      );
      if (group.length === 0) return null;
      const earned = group.reduce((s, r) => s + r.grade.score, 0);
      const correct = group.filter((r) => r.grade.correct).length;
      return {
        objectiveId: o.id,
        domainId: o.domainId,
        title: o.title,
        itemCount: group.length,
        earnedScore: earned,
        correctCount: correct,
        scorePct: Math.round((earned / group.length) * 100),
      };
    })
    .filter((x): x is ExamObjectiveBreakdown => x !== null);

  const typesPresent = [...new Set(itemResults.map((r) => r.type))];
  const byType: ExamTypeBreakdown[] = typesPresent.map((t) => {
    const group = itemResults.filter((r) => r.type === t);
    const earned = group.reduce((s, r) => s + r.grade.score, 0);
    const correct = group.filter((r) => r.grade.correct).length;
    return {
      type: t,
      label: TYPE_LABEL[t],
      itemCount: group.length,
      earnedScore: earned,
      correctCount: correct,
      scorePct: Math.round((earned / group.length) * 100),
    };
  });

  const totalTimeSeconds = Math.max(0, session.durationSeconds - session.remainingSeconds);

  return {
    examCode: exam.code,
    totalItems,
    answeredCount,
    correctCount,
    rawScore,
    estimatedScaledScore,
    passingScore: exam.blueprint.passingScore,
    scaleMin: min,
    scaleMax: max,
    passed,
    isEstimate: true,
    totalTimeSeconds,
    byDomain,
    byObjective,
    byType,
    items: itemResults,
  };
}
