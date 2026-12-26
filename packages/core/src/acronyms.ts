import { cardRetrievability, isReviewDue, type ReviewCard } from "./fsrs.ts";
import type { AcronymEntry, Exam } from "./pack.ts";

const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;

/** Namespace prefix storing acronym FSRS cards inside the existing review_cards table. */
export const ACRONYM_CARD_PREFIX = "acr:";

export function acronymReviewItemId(examCode: string, term: string): string {
  return `${ACRONYM_CARD_PREFIX}${examCode.trim().toUpperCase()}:${term.trim().toUpperCase()}`;
}

export function isAcronymReviewItemId(itemId: string): boolean {
  return itemId.startsWith(ACRONYM_CARD_PREFIX);
}

export type AcronymMasteryStatus = "unseen" | "due" | "learning" | "mastered";

export function classifyAcronymStatus(
  card: ReviewCard | null | undefined,
  now: string = new Date().toISOString(),
): AcronymMasteryStatus {
  if (!card || (card.reps === 0 && card.lapses === 0)) return "unseen";
  if (isReviewDue(card, now)) return "due";
  if (card.reps >= 2 && card.stability >= 6) return "mastered";
  return "learning";
}

function isRelearningAcronymCard(card: ReviewCard): boolean {
  if (card.reps === 0 && card.lapses > 0) return true;
  const dueMs = Date.parse(card.dueAt);
  const updMs = Date.parse(card.updatedAt);
  return Number.isFinite(dueMs) && Number.isFinite(updMs) && dueMs > updMs && dueMs - updMs <= MS_PER_HOUR;
}

const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "as",
  "at",
  "by",
  "for",
  "from",
  "in",
  "into",
  "of",
  "on",
  "or",
  "over",
  "the",
  "to",
  "via",
  "with",
]);

function normalizeText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[’'`]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function tokenizeExpansion(raw: string): string[] {
  const norm = normalizeText(raw);
  return norm ? norm.split(/\s+/) : [];
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j]!;
  }
  return prev[b.length]!;
}

function tokensClose(expected: string, typed: string): boolean {
  if (expected === typed) return true;
  // Simple plural/singular tolerance (e.g. "extension" vs "extensions", "service" vs "services")
  if (expected.length >= 4 && typed.length >= 4) {
    if (`${expected}s` === typed || expected === `${typed}s`) return true;
    if (`${expected}es` === typed || expected === `${typed}es`) return true;
  }
  const maxDist = expected.length >= 8 ? 2 : expected.length >= 4 ? 1 : 0;
  if (maxDist === 0) return false;
  return levenshtein(expected, typed) <= maxDist;
}

export interface AcronymTokenFeedback {
  expected: string;
  matched: boolean;
  optional: boolean;
  typed?: string;
}

export interface AcronymGradeResult {
  correct: boolean;
  partial: boolean;
  score: number;
  matchedExpansion: string;
  tokenFeedback: AcronymTokenFeedback[];
}

function scoreAgainstCandidate(candidate: string, input: string): AcronymGradeResult {
  const expectedDisplay = candidate
    .replace(/&/g, "and")
    .split(/[\s/]+/)
    .map((w) => w.replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9-]+$/g, ""))
    .filter(Boolean);
  const expectedNorm = tokenizeExpansion(candidate);
  const typedNorm = tokenizeExpansion(input);

  if (expectedNorm.length === 0) {
    return { correct: false, partial: false, score: 0, matchedExpansion: candidate, tokenFeedback: [] };
  }

  // Fast path: exact normalized match
  if (typedNorm.join(" ") === expectedNorm.join(" ")) {
    return {
      correct: true,
      partial: false,
      score: 1,
      matchedExpansion: candidate,
      tokenFeedback: expectedNorm.map((w, idx) => ({
        expected: expectedDisplay[idx] ?? w,
        matched: true,
        optional: STOP_WORDS.has(w),
        typed: typedNorm[idx],
      })),
    };
  }

  // Greedy one-to-one token matching preserving approximate order, tolerating minor typos
  const usedTyped = new Set<number>();
  const tokenFeedback: AcronymTokenFeedback[] = expectedNorm.map((exp, idx) => {
    const optional = STOP_WORDS.has(exp);
    let bestIdx = -1;
    let bestDist = Infinity;
    for (let j = 0; j < typedNorm.length; j++) {
      if (usedTyped.has(j)) continue;
      if (tokensClose(exp, typedNorm[j]!)) {
        const d = levenshtein(exp, typedNorm[j]!) + Math.abs(idx - j) * 0.05;
        if (d < bestDist) {
          bestDist = d;
          bestIdx = j;
        }
      }
    }
    if (bestIdx !== -1) {
      usedTyped.add(bestIdx);
      return {
        expected: expectedDisplay[idx] ?? exp,
        matched: true,
        optional,
        typed: typedNorm[bestIdx],
      };
    }
    return {
      expected: expectedDisplay[idx] ?? exp,
      matched: false,
      optional,
    };
  });

  const requiredTokens = tokenFeedback.filter((t) => !t.optional);
  const scoredTokens = requiredTokens.length > 0 ? requiredTokens : tokenFeedback;
  const matchedRequired = scoredTokens.filter((t) => t.matched).length;
  const rawRecall = matchedRequired / scoredTokens.length;

  // Penalize noisy stuffing (typing way more unrelated words than expected)
  const extraUnmatched = Math.max(0, typedNorm.length - usedTyped.size - 1);
  const precisionPenalty = extraUnmatched > 0 ? Math.min(0.35, extraUnmatched * 0.12) : 0;
  const score = Math.max(0, Math.min(1, Number((rawRecall - precisionPenalty).toFixed(2))));

  const allRequiredMatched = matchedRequired === scoredTokens.length && extraUnmatched === 0;
  // Allow full pass when all required content words match (or >= 85% on long 5+ word expansions with no junk)
  const correct = allRequiredMatched || (scoredTokens.length >= 5 && rawRecall >= 0.85 && extraUnmatched === 0);
  const partial = !correct && score >= 0.45;

  return {
    correct,
    partial,
    score: correct ? 1 : score,
    matchedExpansion: candidate,
    tokenFeedback,
  };
}

/**
 * Tolerant offline write-in grader for acronym expansions.
 * Checks canonical expansion plus any accepted aliases and returns the highest-scoring breakdown.
 */
export function gradeAcronymExpansion(entry: AcronymEntry, input: string): AcronymGradeResult {
  const candidates = [entry.expansion, ...(entry.aliases ?? [])];
  let best = scoreAgainstCandidate(candidates[0]!, input);
  for (let i = 1; i < candidates.length; i++) {
    const res = scoreAgainstCandidate(candidates[i]!, input);
    if (res.correct && !best.correct) {
      best = res;
    } else if (res.score > best.score) {
      best = res;
    }
  }
  return best;
}

function compactAcronym(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9+]+/g, "");
}

/**
 * Grade a reverse-cue write-in where the learner types the bare acronym (e.g. "DAI", "CI/CD", "802.1X").
 */
export function gradeAcronymTerm(entry: AcronymEntry, input: string): { correct: boolean; score: number } {
  const typed = compactAcronym(input);
  if (!typed) return { correct: false, score: 0 };
  const expected = compactAcronym(entry.term);
  if (typed === expected) return { correct: true, score: 1 };
  // Also accept typing the full expansion cleanly if the learner typed the full name instead of the acronym
  if (gradeAcronymExpansion(entry, input).correct) {
    return { correct: true, score: 1 };
  }
  return { correct: false, score: 0 };
}

function makeRng(seed: number): () => number {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleWithRng<T>(items: readonly T[], rng: () => number): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j]!, arr[i]!];
  }
  return arr;
}

/**
 * Build 4 bare-acronym choices for non-gimmicky confusable discrimination:
 * never exposes expansions, prioritizes curated confusables, then same-objective / same-letter peers.
 */
export function buildConfusableChoices(
  entry: AcronymEntry,
  pool: readonly AcronymEntry[],
  seed: number = 1,
): string[] {
  const rng = makeRng(seed);
  const targetKey = entry.term.toLowerCase();
  const chosen: string[] = [entry.term];
  const chosenKeys = new Set<string>([targetKey]);

  const tryAdd = (term: string) => {
    const k = term.trim().toLowerCase();
    if (!k || chosenKeys.has(k) || chosen.length >= 4) return;
    chosenKeys.add(k);
    chosen.push(term.trim());
  };

  // 1. Author-curated confusables first (shuffled so order varies)
  if (entry.confusables && entry.confusables.length > 0) {
    for (const c of shuffleWithRng(entry.confusables, rng)) {
      tryAdd(c);
    }
  }

  // 2. Same-objective or same-first-letter / similar-length acronyms from the exam pool
  const objSet = new Set(entry.objectives);
  const targetDomain = entry.objectives[0]?.split(".")[0];
  const scoredPeers = pool
    .filter((p) => p.term.toLowerCase() !== targetKey && !chosenKeys.has(p.term.toLowerCase()))
    .map((p) => {
      let score = 0;
      if (p.objectives.some((o) => objSet.has(o))) score += 4;
      else if (targetDomain && p.objectives.some((o) => o.split(".")[0] === targetDomain)) score += 2;
      if (p.term[0]?.toLowerCase() === entry.term[0]?.toLowerCase()) score += 2.5;
      if (Math.abs(p.term.length - entry.term.length) <= 1) score += 1;
      score += rng() * 0.5;
      return { term: p.term, score };
    })
    .sort((a, b) => b.score - a.score);

  for (const peer of scoredPeers) {
    tryAdd(peer.term);
    if (chosen.length >= 4) break;
  }

  return shuffleWithRng(chosen, rng);
}

export interface SelectAcronymOptions {
  examCode: string;
  domainId?: string | null;
  objectiveId?: string | null;
  pinnedTerms?: ReadonlySet<string>;
  excludeTerm?: string | null;
  /** Recently seen terms in this session (oldest -> newest) used for cooldown anti-repeat. */
  recentTerms?: readonly string[];
  now?: string;
  seed?: number;
}

/**
 * Adaptive FSRS-backed selector for the Acronym Trainer.
 * Respects FSRS `dueAt` scheduling so not-yet-due learning cards wait until due instead of
 * cutting ahead of unseen terms or ping-ponging between two cards:
 *   1. Pinned & due FSRS cards (relearning / lowest retrievability first)
 *   2. Pinned & unseen cards
 *   3. Due FSRS cards (relearning / lowest retrievability / lowest stability first)
 *   4. Unseen cards
 *   5. Not-yet-due learning cards outside the session cooldown window
 *   6. Not-yet-due mastered cards outside the session cooldown window (oldest reviewed first)
 *   7. Session cooldown fallback (oldest-seen in session first when pool is small)
 */
export function selectNextAcronym(
  acronyms: readonly AcronymEntry[],
  cardsByItemId: ReadonlyMap<string, ReviewCard>,
  options: SelectAcronymOptions,
): AcronymEntry | null {
  const now = options.now ?? new Date().toISOString();
  const parsedNow = Date.parse(now);
  const nowMs = Number.isFinite(parsedNow) ? parsedNow : Date.now();
  const rng = makeRng(options.seed ?? 42);

  let pool = [...acronyms];
  if (options.objectiveId) {
    pool = pool.filter((a) => a.objectives.includes(options.objectiveId!));
  } else if (options.domainId) {
    pool = pool.filter((a) => a.objectives.some((o) => o.split(".")[0] === options.domainId));
  }
  if (pool.length === 0) return null;

  const excludeKey = options.excludeTerm?.trim().toLowerCase() ?? null;
  const nonImmediate =
    excludeKey && pool.length > 1
      ? pool.filter((a) => a.term.toLowerCase() !== excludeKey)
      : pool;

  // Build deduplicated recent history (most recent first) for cooldown anti-repeat on not-yet-due cards.
  const rawRecent = [...(options.recentTerms ?? [])];
  if (excludeKey) rawRecent.push(excludeKey);
  const distinctRecent: string[] = [];
  const recentIndexByKey = new Map<string, number>();
  for (let i = rawRecent.length - 1; i >= 0; i--) {
    const key = rawRecent[i]!.trim().toLowerCase();
    if (!key || recentIndexByKey.has(key)) continue;
    recentIndexByKey.set(key, distinctRecent.length);
    distinctRecent.push(key);
  }
  const cooldownCap = Math.min(8, Math.max(0, pool.length - 1));
  const cooldownKeys = new Set(distinctRecent.slice(0, cooldownCap));

  const scored = nonImmediate.map((entry) => {
    const termKey = entry.term.toLowerCase();
    const cardId = acronymReviewItemId(options.examCode, entry.term);
    const card = cardsByItemId.get(cardId);
    const status = classifyAcronymStatus(card, now);
    const pinned = Boolean(options.pinnedTerms?.has(entry.term.toUpperCase()));
    const inCooldown = cooldownKeys.has(termKey);

    let priority = 0;
    if (status === "due") {
      const retr = card ? cardRetrievability(card, now) : 0.5;
      const relearningBoost = card && isRelearningAcronymCard(card) ? 6 : 0;
      const stabilityBoost = card ? Math.max(0, 4 - Math.min(4, card.stability)) : 2;
      const dueUrgency = relearningBoost + (1 - retr) * 6 + stabilityBoost;
      priority = (pinned ? 110 : 80) + dueUrgency;
    } else if (pinned && status === "unseen") {
      priority = 100;
    } else if (status === "unseen") {
      priority = 60;
    } else if (inCooldown) {
      // Recently seen not-yet-due card: defer behind any non-cooldown card; break ties oldest-first.
      const recencyPos = recentIndexByKey.get(termKey) ?? 0;
      priority = ((recencyPos + 1) / Math.max(1, distinctRecent.length)) * 8;
    } else if (status === "learning") {
      // Extra-practice fallback (nothing due or unseen): prefer soonest dueAt, weaker stability, and pinned.
      const pinBoost = pinned ? 4 : 0;
      const weakBoost = Math.max(0, 6 - Math.min(6, card?.stability ?? 0));
      const dueMs = card ? Date.parse(card.dueAt) : Number.NaN;
      const hoursUntilDue = Number.isFinite(dueMs) ? Math.max(0, (dueMs - nowMs) / MS_PER_HOUR) : 24;
      const soonBoost = Math.max(0, 6 - Math.min(6, hoursUntilDue / 12));
      priority = 30 + pinBoost + weakBoost + soonBoost;
    } else {
      // Mastered maintenance fallback: prefer oldest updatedAt (plus a small pinned nudge).
      const pinBoost = pinned ? 4 : 0;
      const updMs = card?.updatedAt ? Date.parse(card.updatedAt) : Number.NaN;
      const ageDays = Number.isFinite(updMs) ? Math.max(0, (nowMs - updMs) / MS_PER_DAY) : 0;
      priority = 10 + pinBoost + Math.min(12, ageDays);
    }

    // Small deterministic tie-breaker jitter so unseen/equal items vary naturally
    priority += rng() * (inCooldown && status !== "due" && status !== "unseen" ? 0.05 : 0.9);
    return { entry, priority };
  });

  scored.sort((a, b) => b.priority - a.priority);
  return scored[0]?.entry ?? null;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Find recognized acronyms from `acronyms` inside arbitrary question/explanation/lesson text.
 * Uses alphanumeric boundary assertions so terms with punctuation (CI/CD, 802.1X, TACACS+) match cleanly.
 */
export function extractRecognizedAcronyms(
  text: string,
  acronyms: readonly AcronymEntry[],
  limit = 12,
): AcronymEntry[] {
  if (!text || acronyms.length === 0) return [];
  const matches: Array<{ entry: AcronymEntry; index: number }> = [];
  const seen = new Set<string>();

  for (const entry of acronyms) {
    const key = entry.term.toLowerCase();
    if (seen.has(key)) continue;
    // Match exact uppercase or exact-cased term (avoid matching common lowercase words like "at", "do", "id")
    const flags = entry.term.length <= 3 && /^[A-Z]+$/.test(entry.term) ? "" : "i";
    const re = new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(entry.term)}(?![A-Za-z0-9])`, flags);
    const m = re.exec(text);
    if (m) {
      seen.add(key);
      matches.push({ entry, index: m.index });
    }
  }

  return matches
    .sort((a, b) => a.index - b.index)
    .slice(0, limit)
    .map((m) => m.entry);
}

/**
 * Extract 4–6 concise content keywords from an acronym's exam role summary for offline
 * "What does it do?" self-check highlighting.
 */
export function extractAcronymRoleKeywords(entry: AcronymEntry): string[] {
  const source = `${entry.summary} ${entry.examCue ?? ""}`;
  const expansionWords = new Set(tokenizeExpansion(entry.expansion));
  const rawTokens = normalizeText(source).split(/\s+/);
  const out: string[] = [];
  const seen = new Set<string>();

  for (const w of rawTokens) {
    if (w.length < 4 || STOP_WORDS.has(w) || seen.has(w)) continue;
    if (w === entry.term.toLowerCase()) continue;
    seen.add(w);
    // Prefer functional role words over mere words from the expansion itself, but keep both if needed
    if (!expansionWords.has(w)) out.push(w);
    if (out.length >= 6) break;
  }

  if (out.length < 3) {
    for (const w of rawTokens) {
      if (w.length < 4 || STOP_WORDS.has(w) || out.includes(w)) continue;
      out.push(w);
      if (out.length >= 5) break;
    }
  }

  return out;
}

/**
 * Filter exam acronyms to those belonging to a specific exam objective (bare or qualified).
 */
export function acronymsForObjective(exam: Exam, objectiveId: string): AcronymEntry[] {
  const list = exam.acronyms ?? [];
  return list.filter((a) => a.objectives.includes(objectiveId));
}

/**
 * Auto-extract `ACRONYM (Full Expansion)` or `Full Expansion (ACRONYM)` definitions
 * from uploaded Markdown/PDF notes so Personal Upload packs get an Acronym Trainer too.
 */
export function extractAcronymsFromNotes(
  markdown: string,
  objectiveByTopic: ReadonlyMap<string, string>,
  outlineOverrides?: Record<string, string>,
): AcronymEntry[] {
  const results: AcronymEntry[] = [];
  const seen = new Set<string>();
  let currentTopic = "General";

  const addEntry = (term: string, expansion: string, summary: string) => {
    const cleanTerm = term.trim();
    const cleanExp = expansion.trim().replace(/[.,;:]+$/, "");
    if (cleanTerm.length < 2 || cleanTerm.length > 12) return;
    if (!/^[A-Z0-9][A-Z0-9/.-]*[A-Z0-9+]$/.test(cleanTerm)) return;
    const words = cleanExp.split(/\s+/).filter(Boolean);
    if (words.length < 2 || words.length > 9) return;
    const key = cleanTerm.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    const objId = objectiveByTopic.get(currentTopic);
    results.push({
      term: cleanTerm,
      expansion: cleanExp,
      summary: summary.trim() || `${cleanTerm} stands for ${cleanExp}.`,
      objectives: objId ? [objId] : [],
    });
  };

  for (const rawLine of markdown.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const heading = line.match(/^#{1,4}\s+(.+)$/);
    if (heading) {
      const rawTopic = heading[1]!.trim();
      currentTopic = (outlineOverrides?.[rawTopic] ?? rawTopic).trim() || "General";
      continue;
    }

    // Pattern 1: "SIEM (Security Information and Event Management) — aggregates logs..."
    for (const m of line.matchAll(/\b([A-Z][A-Z0-9/.-]{1,10})\s*\(([A-Z][A-Za-z0-9/\- &]{4,80})\)/g)) {
      const term = m[1]!;
      const exp = m[2]!;
      const expWords = exp.split(/\s+/).filter((w) => !STOP_WORDS.has(w.toLowerCase()));
      // Sanity check: first letter of expansion matches first letter of acronym
      if (expWords.length >= 2 && exp[0]!.toUpperCase() === term[0]!.toUpperCase()) {
        addEntry(term, exp, line.replace(/^[-*]\s+/, "").replace(/\*\*/g, ""));
      }
    }

    // Pattern 2: "Security Information and Event Management (SIEM)"
    for (const m of line.matchAll(/\b((?:[A-Z][a-zA-Z0-9-]+\s+){1,6}[A-Z][a-zA-Z0-9-]+)\s*\(([A-Z][A-Z0-9/.-]{1,10})\)/g)) {
      const exp = m[1]!;
      const term = m[2]!;
      if (exp[0]!.toUpperCase() === term[0]!.toUpperCase()) {
        addEntry(term, exp, line.replace(/^[-*]\s+/, "").replace(/\*\*/g, ""));
      }
    }
  }

  return results;
}
