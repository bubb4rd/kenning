import { normalizeObjectiveId } from "./exam.ts";
import type { Item, ItemOf } from "./items.ts";
import type { Exam } from "./pack.ts";

function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleWithRng<T>(arr: readonly T[], rng: () => number): T[] {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/**
 * Shuffle `arr` while guaranteeing the result differs from the original order
 * (and optionally satisfies an extra predicate, e.g. moving the answer slot)
 * whenever `arr.length > 1`.
 */
function shuffleDifferent<T>(
  arr: readonly T[],
  rng: () => number,
  keyOf: (v: T) => string,
  mustDiffer?: (shuffled: readonly T[]) => boolean,
): T[] {
  if (arr.length <= 1) return [...arr];
  const origKeys = arr.map(keyOf);
  const isDifferent = (candidate: readonly T[]) => {
    const sameOrder = candidate.every((v, i) => keyOf(v) === origKeys[i]);
    if (sameOrder) return false;
    return mustDiffer ? mustDiffer(candidate) : true;
  };

  for (let attempt = 0; attempt < 8; attempt++) {
    const candidate = shuffleWithRng(arr, rng);
    if (isDifferent(candidate)) return candidate;
  }

  // Deterministic cyclic rotation fallback guarantees every element shifts position.
  for (let shift = 1; shift < arr.length; shift++) {
    const rotated = [...arr.slice(shift), ...arr.slice(0, shift)];
    if (isDifferent(rotated)) return rotated;
  }
  return [...arr.slice(1), arr[0]!];
}

/** True when `createItemVariant` meaningfully changes presentation or values for this item. */
export function canProduceVariant(item: Item): boolean {
  switch (item.type) {
    case "mcq.single":
    case "mcq.multi":
      return item.choices.length > 1;
    case "matching":
      return item.right.length > 1 || item.left.length > 1;
    case "ordering":
      return item.steps.length > 1;
    case "pbq.firewall":
      return hasRerollablePrivateIp(item);
    case "pbq.config":
      return item.fields.some((f) => f.options.length > 1);
    case "pbq.log":
      return item.questions.some((q) => (q.options?.length ?? 0) > 1);
    case "pbq.topology":
      return item.devices.length > 1;
    case "pbq.hotspot":
      return item.labels.length > 1;
    case "tf":
    case "flashcard":
    case "short_answer":
    case "pbq.terminal":
      return false;
  }
}

/**
 * Deterministic No-AI item variant generator (plan §10b):
 * - Shuffles MCQ choice order while guaranteeing the answer moves to a new slot
 * - Shuffles matching cards, ordering steps (never already solved & differs from input),
 *   config & log dropdown options, topology devices, and hotspot labels
 * - Re-rolls RFC 1918 10.X.Y.Z second octets across firewall PBQs consistently
 *   so users practice the firewall rule logic rather than memorizing exact IPs.
 */
export function createItemVariant<T extends Item>(item: T, seed = Date.now()): T {
  const rng = makeRng(seed);

  switch (item.type) {
    case "mcq.single": {
      const prevAnswerIdx = item.choices.findIndex((c) => c.id === item.answer);
      const choices = shuffleDifferent(
        item.choices,
        rng,
        (c) => c.id,
        (cand) => cand.findIndex((c) => c.id === item.answer) !== prevAnswerIdx,
      );
      return { ...item, choices };
    }

    case "mcq.multi": {
      const answerSet = new Set(item.answers);
      const prevMask = item.choices.map((c) => (answerSet.has(c.id) ? "1" : "0")).join("");
      const canMoveMask = answerSet.size > 0 && answerSet.size < item.choices.length;
      const choices = shuffleDifferent(
        item.choices,
        rng,
        (c) => c.id,
        canMoveMask
          ? (cand) => cand.map((c) => (answerSet.has(c.id) ? "1" : "0")).join("") !== prevMask
          : undefined,
      );
      return { ...item, choices };
    }

    case "matching": {
      const left = shuffleDifferent(item.left, rng, (c) => c.id);
      const right = shuffleDifferent(item.right, rng, (c) => c.id);
      return { ...item, left, right };
    }

    case "ordering": {
      const notSolved = (cand: readonly { id: string }[]) =>
        !cand.every((s, i) => s.id === item.correctOrder[i]);
      let steps = shuffleDifferent(item.steps, rng, (s) => s.id, item.steps.length > 2 ? notSolved : undefined);
      // Guarantee shuffled steps are not accidentally in the solved order.
      if (!notSolved(steps) && steps.length > 1) {
        steps = [...steps.slice(1), steps[0]!];
      }
      return { ...item, steps };
    }

    case "pbq.firewall": {
      return rerollFirewallSubnets(item, rng) as T;
    }

    case "pbq.config": {
      const fields = item.fields.map((f) => ({
        ...f,
        options: shuffleDifferent(f.options, rng, (o) => o),
      }));
      return { ...item, fields };
    }

    case "pbq.log": {
      const questions = item.questions.map((q) =>
        q.options && q.options.length > 1
          ? { ...q, options: shuffleDifferent(q.options, rng, (o) => o) }
          : { ...q },
      );
      return { ...item, questions };
    }

    case "pbq.topology": {
      const devices = shuffleDifferent(item.devices, rng, (d) => d.id);
      return { ...item, devices };
    }

    case "pbq.hotspot": {
      const labels = shuffleDifferent(item.labels, rng, (l) => l.id);
      return { ...item, labels };
    }

    case "tf":
    case "flashcard":
    case "short_answer":
    case "pbq.terminal":
      return structuredClone(item);
  }
}

export interface RelatedItemMatch {
  item: Item;
  score: number;
  sharedConcepts: string[];
  sharedObjectives: string[];
  /** Human-readable reason, e.g. "Same concept: Port 443" or "Same objective: 1.2". */
  reason: string;
}

export interface FindRelatedOptions {
  exam?: Exam;
  /** Item IDs to exclude (e.g., recently shown siblings in the current session). */
  excludeIds?: ReadonlySet<string>;
  /** Already-solved item IDs (deprioritized so fresh questions come first). */
  solvedIds?: ReadonlySet<string>;
}

function normalizeConcept(c: string): string {
  return c.trim().toLowerCase();
}

function itemObjectiveKeys(item: Item, exam?: Exam): string[] {
  if (!exam) return item.objectives;
  return item.objectives
    .map((ref) => normalizeObjectiveId(exam, ref))
    .filter((id): id is string => id !== null);
}

/**
 * Rank other questions in `pool` that test the same concept or exam objective as `target`.
 * Used after a missed question to propose a fresh angle instead of repeating the exact same stem.
 */
export function findRelatedItems(
  target: Item,
  pool: readonly Item[],
  options: FindRelatedOptions = {},
): RelatedItemMatch[] {
  const targetConcepts = new Map<string, string>();
  for (const c of target.concepts) {
    const key = normalizeConcept(c);
    if (key) targetConcepts.set(key, c);
  }
  const targetObjectives = new Set(itemObjectiveKeys(target, options.exam));

  const matches: RelatedItemMatch[] = [];
  for (const candidate of pool) {
    if (candidate.id === target.id) continue;
    if (options.excludeIds?.has(candidate.id)) continue;

    const sharedConcepts: string[] = [];
    for (const c of candidate.concepts) {
      const key = normalizeConcept(c);
      if (targetConcepts.has(key) && !sharedConcepts.includes(targetConcepts.get(key)!)) {
        sharedConcepts.push(targetConcepts.get(key)!);
      }
    }

    const candObjs = itemObjectiveKeys(candidate, options.exam);
    const sharedObjectives = candObjs.filter((o) => targetObjectives.has(o));

    if (sharedConcepts.length === 0 && sharedObjectives.length === 0) continue;

    let score = sharedConcepts.length * 4 + sharedObjectives.length * 2;
    if (!options.solvedIds?.has(candidate.id)) score += 1.5;
    if (candidate.type !== target.type) score += 0.35;
    // Slight preference for similar difficulty so the follow-up feels well-matched.
    score += Math.max(0, 0.4 - Math.abs(candidate.difficulty - target.difficulty));

    const reason =
      sharedConcepts.length > 0
        ? `Same concept: ${sharedConcepts[0]}`
        : `Same objective: ${sharedObjectives[0]}`;

    matches.push({
      item: candidate,
      score,
      sharedConcepts,
      sharedObjectives,
      reason,
    });
  }

  return matches.sort((a, b) => b.score - a.score || a.item.id.localeCompare(b.item.id));
}

/** Pick the single best sibling question for `target`, or null if none share a concept/objective. */
export function findSiblingItem(
  target: Item,
  pool: readonly Item[],
  options: FindRelatedOptions = {},
): RelatedItemMatch | null {
  return findRelatedItems(target, pool, options)[0] ?? null;
}

const RFC1918_PATTERN =
  "\\b(?:(10)\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})|(192\\.168)\\.(\\d{1,3})\\.(\\d{1,3})|(172\\.(?:1[6-9]|2\\d|3[01]))\\.(\\d{1,3})\\.(\\d{1,3}))(\\/\\d{1,2})?\\b";

function makeRfc1918Re(): RegExp {
  return new RegExp(RFC1918_PATTERN, "g");
}

function firewallStrings(item: ItemOf<"pbq.firewall">): string[] {
  const out = [item.scenario];
  for (const z of item.topology.zones) if (z.cidr) out.push(z.cidr);
  for (const t of item.tests) {
    out.push(t.src, t.dst);
  }
  for (const r of item.referenceSolution) {
    out.push(r.src, r.dst);
  }
  return out;
}

function hasRerollablePrivateIp(item: ItemOf<"pbq.firewall">): boolean {
  const re = new RegExp(RFC1918_PATTERN);
  return firewallStrings(item).some((s) => re.test(s));
}

/**
 * Consistently shift a distinguishing subnet octet across RFC 1918 private ranges:
 * - 10.X.y.z       -> shifts X
 * - 192.168.Y.z    -> shifts Y
 * - 172.16-31.Y.z  -> shifts Y
 * Rewritten consistently across scenario, topology zones, tests, referenceSolution,
 * and explanation so every packet test remains semantically equivalent.
 */
function rerollFirewallSubnets(item: ItemOf<"pbq.firewall">, rng: () => number): ItemOf<"pbq.firewall"> {
  // Keyed by `<prefix>:<octet>` so 10.x, 192.168.y, and 172.16-31.y each remap cleanly without collisions.
  const keys = new Set<string>();
  const scan = (s: string) => {
    for (const m of s.matchAll(makeRfc1918Re())) {
      if (m[1]) keys.add(`10:${Number(m[2])}`);
      else if (m[5]) keys.add(`192.168:${Number(m[6])}`);
      else if (m[8]) keys.add(`${m[8]}:${Number(m[9])}`);
    }
  };
  for (const s of firewallStrings(item)) scan(s);

  if (keys.size === 0) return structuredClone(item);

  const mapping = new Map<string, number>();
  const usedByPrefix = new Map<string, Set<number>>();
  for (const key of keys) {
    const [prefix, oldStr] = key.split(":") as [string, string];
    const oldOctet = Number(oldStr);
    let used = usedByPrefix.get(prefix);
    if (!used) {
      used = new Set<number>();
      usedByPrefix.set(prefix, used);
    }
    // Also reserve all existing octets under this prefix so two distinct subnets never collide.
    for (const other of keys) {
      if (other.startsWith(`${prefix}:`)) used.add(Number(other.split(":")[1]));
    }
    let candidate = 10 + Math.floor(rng() * 180);
    while (candidate === oldOctet || used.has(candidate)) {
      candidate = 10 + ((candidate + 7) % 200);
    }
    mapping.set(key, candidate);
    used.add(candidate);
  }

  const rewrite = (s: string): string =>
    s.replace(
      makeRfc1918Re(),
      (
        full,
        p10?: string,
        b10?: string,
        c10?: string,
        d10?: string,
        p192?: string,
        c192?: string,
        d192?: string,
        p172?: string,
        c172?: string,
        d172?: string,
        mask?: string,
      ) => {
        if (p10 && b10 !== undefined && c10 !== undefined && d10 !== undefined) {
          const next = mapping.get(`10:${Number(b10)}`);
          return next === undefined ? full : `10.${next}.${c10}.${d10}${mask ?? ""}`;
        }
        if (p192 && c192 !== undefined && d192 !== undefined) {
          const next = mapping.get(`192.168:${Number(c192)}`);
          return next === undefined ? full : `192.168.${next}.${d192}${mask ?? ""}`;
        }
        if (p172 && c172 !== undefined && d172 !== undefined) {
          const next = mapping.get(`${p172}:${Number(c172)}`);
          return next === undefined ? full : `${p172}.${next}.${d172}${mask ?? ""}`;
        }
        return full;
      },
    );

  return {
    ...item,
    scenario: rewrite(item.scenario),
    explanation: rewrite(item.explanation),
    topology: {
      zones: item.topology.zones.map((z) => ({
        ...z,
        cidr: z.cidr ? rewrite(z.cidr) : undefined,
      })),
    },
    tests: item.tests.map((t) => ({
      ...t,
      src: rewrite(t.src),
      dst: rewrite(t.dst),
    })),
    referenceSolution: item.referenceSolution.map((r) => ({
      ...r,
      src: rewrite(r.src),
      dst: rewrite(r.dst),
    })),
  };
}
