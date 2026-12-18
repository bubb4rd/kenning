import { normalizeObjectiveId } from "./exam.ts";
import type { Item } from "./items.ts";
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

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function collectItemStrings(item: Item): string[] {
  const out: string[] = [item.explanation];
  switch (item.type) {
    case "mcq.single":
    case "mcq.multi":
      out.push(item.stem);
      for (const c of item.choices) out.push(c.text, c.why);
      break;
    case "tf":
      out.push(item.statement);
      break;
    case "flashcard":
      out.push(item.front, item.back);
      break;
    case "short_answer":
      out.push(item.prompt, ...item.accepted);
      break;
    case "matching":
      out.push(item.prompt);
      for (const c of item.left) out.push(c.text);
      for (const c of item.right) out.push(c.text);
      break;
    case "ordering":
      out.push(item.prompt);
      for (const s of item.steps) out.push(s.text);
      break;
    case "pbq.firewall":
      out.push(item.scenario);
      for (const z of item.topology.zones) {
        out.push(z.name);
        if (z.cidr) out.push(z.cidr);
      }
      for (const t of item.tests) out.push(t.src, t.dst);
      for (const r of item.referenceSolution) out.push(r.src, r.dst);
      break;
    case "pbq.config":
      out.push(item.scenario, item.panelTitle);
      for (const f of item.fields) {
        out.push(f.label, f.why, ...f.options, ...f.accepted);
      }
      break;
    case "pbq.log":
      out.push(item.scenario, item.artifactTitle, item.artifact);
      for (const q of item.questions) {
        out.push(q.prompt, q.why, ...q.accepted);
        if (q.options) out.push(...q.options);
      }
      break;
    case "pbq.topology":
      out.push(item.scenario);
      for (const d of item.devices) out.push(d.text);
      for (const z of item.zones) {
        out.push(z.name);
        if (z.cidr) out.push(z.cidr);
        for (const s of z.slots) out.push(s.label, s.why);
      }
      break;
    case "pbq.terminal":
      out.push(item.scenario, item.promptLabel);
      if (item.welcome) out.push(item.welcome);
      for (const cmd of item.commands) {
        out.push(cmd.match, cmd.output);
        if (cmd.hint) out.push(cmd.hint);
      }
      out.push(...(item.requiredCommands ?? []));
      for (const q of item.questions) {
        out.push(q.prompt, q.why, ...q.accepted);
        if (q.options) out.push(...q.options);
      }
      break;
    case "pbq.hotspot":
      out.push(item.scenario, item.diagramTitle);
      for (const sh of item.shapes) if (sh.label) out.push(sh.label);
      for (const l of item.labels) out.push(l.text);
      for (const h of item.hotspots) out.push(h.why);
      break;
  }
  return out;
}

function mapItemStrings<T extends Item>(item: T, fn: (s: string) => string): T {
  const explanation = fn(item.explanation);
  switch (item.type) {
    case "mcq.single":
    case "mcq.multi":
      return {
        ...item,
        explanation,
        stem: fn(item.stem),
        choices: item.choices.map((c) => ({ ...c, text: fn(c.text), why: fn(c.why) })),
      };
    case "tf":
      return { ...item, explanation, statement: fn(item.statement) };
    case "flashcard":
      return { ...item, explanation, front: fn(item.front), back: fn(item.back) };
    case "short_answer":
      return {
        ...item,
        explanation,
        prompt: fn(item.prompt),
        accepted: item.accepted.map(fn),
      };
    case "matching":
      return {
        ...item,
        explanation,
        prompt: fn(item.prompt),
        left: item.left.map((c) => ({ ...c, text: fn(c.text) })),
        right: item.right.map((c) => ({ ...c, text: fn(c.text) })),
      };
    case "ordering":
      return {
        ...item,
        explanation,
        prompt: fn(item.prompt),
        steps: item.steps.map((s) => ({ ...s, text: fn(s.text) })),
      };
    case "pbq.firewall":
      return {
        ...item,
        explanation,
        scenario: fn(item.scenario),
        topology: {
          zones: item.topology.zones.map((z) => ({
            ...z,
            name: fn(z.name),
            cidr: z.cidr !== undefined ? fn(z.cidr) : undefined,
          })),
        },
        tests: item.tests.map((t) => ({ ...t, src: fn(t.src), dst: fn(t.dst) })),
        referenceSolution: item.referenceSolution.map((r) => ({ ...r, src: fn(r.src), dst: fn(r.dst) })),
      };
    case "pbq.config":
      return {
        ...item,
        explanation,
        scenario: fn(item.scenario),
        panelTitle: fn(item.panelTitle),
        fields: item.fields.map((f) => ({
          ...f,
          label: fn(f.label),
          why: fn(f.why),
          options: f.options.map(fn),
          accepted: f.accepted.map(fn),
        })),
      };
    case "pbq.log":
      return {
        ...item,
        explanation,
        scenario: fn(item.scenario),
        artifactTitle: fn(item.artifactTitle),
        artifact: fn(item.artifact),
        questions: item.questions.map((q) => ({
          ...q,
          prompt: fn(q.prompt),
          why: fn(q.why),
          accepted: q.accepted.map(fn),
          options: q.options ? q.options.map(fn) : undefined,
        })),
      };
    case "pbq.topology":
      return {
        ...item,
        explanation,
        scenario: fn(item.scenario),
        devices: item.devices.map((d) => ({ ...d, text: fn(d.text) })),
        zones: item.zones.map((z) => ({
          ...z,
          name: fn(z.name),
          cidr: z.cidr !== undefined ? fn(z.cidr) : undefined,
          slots: z.slots.map((s) => ({ ...s, label: fn(s.label), why: fn(s.why) })),
        })),
      };
    case "pbq.terminal":
      return {
        ...item,
        explanation,
        scenario: fn(item.scenario),
        promptLabel: fn(item.promptLabel),
        welcome: item.welcome !== undefined ? fn(item.welcome) : undefined,
        commands: item.commands.map((cmd) => ({
          ...cmd,
          match: fn(cmd.match),
          output: fn(cmd.output),
          hint: cmd.hint !== undefined ? fn(cmd.hint) : undefined,
        })),
        requiredCommands: (item.requiredCommands ?? []).map(fn),
        questions: item.questions.map((q) => ({
          ...q,
          prompt: fn(q.prompt),
          why: fn(q.why),
          accepted: q.accepted.map(fn),
          options: q.options ? q.options.map(fn) : undefined,
        })),
      };
    case "pbq.hotspot":
      return {
        ...item,
        explanation,
        scenario: fn(item.scenario),
        diagramTitle: fn(item.diagramTitle),
        shapes: item.shapes.map((sh) => ({
          ...sh,
          label: sh.label !== undefined ? fn(sh.label) : undefined,
        })),
        labels: item.labels.map((l) => ({ ...l, text: fn(l.text) })),
        hotspots: item.hotspots.map((h) => ({ ...h, why: fn(h.why) })),
      };
  }
}

/**
 * Apply one author-defined parameter substitution map in a single simultaneous pass
 * (longest keys matched first so overlapping tokens never double-replace).
 */
export function applyVariantParameterSet<T extends Item>(
  item: T,
  params: Readonly<Record<string, string>>,
): T {
  const keys = Object.keys(params)
    .filter((k) => k.length > 0)
    .sort((a, b) => b.length - a.length);
  if (keys.length === 0) return structuredClone(item);
  const pattern = new RegExp(keys.map(escapeRegExp).join("|"), "g");
  const rewritten = mapItemStrings(item, (s) =>
    s.replace(pattern, (m) => (Object.prototype.hasOwnProperty.call(params, m) ? params[m]! : m)),
  );
  // Strip variantParams on the materialized instance so repeated createItemVariant calls
  // on an already-substituted item cannot partially re-apply base keys.
  return { ...rewritten, variantParams: undefined };
}

const RFC1918_PATTERN =
  "\\b(?:(10)\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})|(192\\.168)\\.(\\d{1,3})\\.(\\d{1,3})|(172\\.(?:1[6-9]|2\\d|3[01]))\\.(\\d{1,3})\\.(\\d{1,3}))(\\/\\d{1,2})?\\b";

const APIPA_HOST_PATTERN = "\\b169\\.254\\.(\\d{1,3})\\.(\\d{1,3})(?!\\/\\d)\\b";
const RFC5737_HOST_PATTERN = "\\b(192\\.0\\.2|198\\.51\\.100|203\\.0\\.113)\\.(\\d{1,3})(\\/32)?(?!\\/\\d)\\b";

const CANONICAL_RFC1918_BOUNDARIES = new Set([
  "10.0.0.0/8",
  "172.16.0.0/12",
  "172.16.0.0",
  "172.31.255.255",
  "192.168.0.0/16",
]);

function makeRfc1918Re(): RegExp {
  return new RegExp(RFC1918_PATTERN, "g");
}

function makeApipaHostRe(): RegExp {
  return new RegExp(APIPA_HOST_PATTERN, "g");
}

function makeRfc5737HostRe(): RegExp {
  return new RegExp(RFC5737_HOST_PATTERN, "g");
}

function isRerollableRfc1918Match(full: string, p10?: string, mask?: string): boolean {
  if (CANONICAL_RFC1918_BOUNDARIES.has(full)) return false;
  if (mask) {
    const bits = Number(mask.slice(1));
    if (p10 && bits < 16) return false;
    if (!p10 && bits < 24) return false;
  }
  return true;
}

function isRerollableApipaHost(full: string, o3: number, o4: number): boolean {
  // Never touch cloud IMDS (169.254.169.254) or link-local boundary/zero octets.
  if (full === "169.254.169.254") return false;
  return o3 >= 1 && o3 <= 254 && o4 >= 1 && o4 <= 254;
}

function isRerollableTestNetHost(o4: number): boolean {
  return o4 >= 1 && o4 <= 254;
}

function blockedPrefixesInStrings(strings: readonly string[]): {
  blockedRfc: Set<string>;
  blockedTestNet: Set<string>;
} {
  const blockedRfc = new Set<string>();
  const blockedTestNet = new Set<string>();
  const testNetCidrRe = /\b(192\.0\.2|198\.51\.100|203\.0\.113)\.\d{1,3}\/(\d{1,2})\b/g;

  for (const s of strings) {
    for (const m of s.matchAll(makeRfc1918Re())) {
      if (CANONICAL_RFC1918_BOUNDARIES.has(m[0])) continue;
      const mask = m[11];
      if (!mask) continue;
      const bits = Number(mask.slice(1));
      if (m[1] && bits < 16) blockedRfc.add("10");
      else if (m[5] && bits < 24) blockedRfc.add("192.168");
      else if (m[8] && bits < 24) blockedRfc.add(m[8]);
    }
    for (const m of s.matchAll(testNetCidrRe)) {
      const bits = Number(m[2]);
      if (bits < 32) blockedTestNet.add(m[1]!);
    }
  }
  return { blockedRfc, blockedTestNet };
}

function hasRerollableNetworkValues(item: Item): boolean {
  const strings = collectItemStrings(item);
  if (strings.some((s) => /in-addr\.arpa/i.test(s))) return false;
  const { blockedRfc, blockedTestNet } = blockedPrefixesInStrings(strings);
  for (const s of strings) {
    for (const m of s.matchAll(makeRfc1918Re())) {
      if (!isRerollableRfc1918Match(m[0], m[1], m[11])) continue;
      const prefix = m[1] ? "10" : m[5] ? "192.168" : m[8] ?? "";
      if (prefix && !blockedRfc.has(prefix)) return true;
    }
    for (const m of s.matchAll(makeApipaHostRe())) {
      if (isRerollableApipaHost(m[0], Number(m[1]), Number(m[2]))) return true;
    }
    for (const m of s.matchAll(makeRfc5737HostRe())) {
      if (!blockedTestNet.has(m[1]!) && isRerollableTestNetHost(Number(m[2]))) return true;
    }
  }
  return false;
}

function hasValueVariant(item: Item): boolean {
  if (item.variantParams && item.variantParams.length > 0) return true;
  return hasRerollableNetworkValues(item);
}

/**
 * Consistently re-roll concrete IPv4 values across any item type while preserving
 * subnet relationships, grading logic, and canonical RFC range definitions:
 * - RFC 1918 subnets: 10.X.y.z -> shifts X; 192.168.Y.z -> shifts Y; 172.16-31.Y.z -> shifts Y
 * - APIPA host addresses: 169.254.X.Y -> shifts X,Y (skipping 169.254.169.254 IMDS and /16 base)
 * - RFC 5737 TEST-NET hosts: 192.0.2.X / 198.51.100.X / 203.0.113.X -> shifts X (skipping CIDRs)
 */
function rerollNetworkAddresses<T extends Item>(item: T, rng: () => number): T {
  const strings = collectItemStrings(item);
  if (strings.some((s) => /in-addr\.arpa/i.test(s))) return structuredClone(item);
  const { blockedRfc, blockedTestNet } = blockedPrefixesInStrings(strings);

  const rfcKeys = new Set<string>();
  const apipaHosts = new Set<string>();
  const testNetKeys = new Set<string>();

  for (const s of strings) {
    for (const m of s.matchAll(makeRfc1918Re())) {
      if (!isRerollableRfc1918Match(m[0], m[1], m[11])) continue;
      if (m[1] && !blockedRfc.has("10")) rfcKeys.add(`10:${Number(m[2])}`);
      else if (m[5] && !blockedRfc.has("192.168")) rfcKeys.add(`192.168:${Number(m[6])}`);
      else if (m[8] && !blockedRfc.has(m[8])) rfcKeys.add(`${m[8]}:${Number(m[9])}`);
    }
    for (const m of s.matchAll(makeApipaHostRe())) {
      const o3 = Number(m[1]);
      const o4 = Number(m[2]);
      if (isRerollableApipaHost(m[0], o3, o4)) apipaHosts.add(m[0]);
    }
    for (const m of s.matchAll(makeRfc5737HostRe())) {
      const o4 = Number(m[2]);
      if (!blockedTestNet.has(m[1]!) && isRerollableTestNetHost(o4)) testNetKeys.add(`${m[1]}:${o4}`);
    }
  }

  if (rfcKeys.size === 0 && apipaHosts.size === 0 && testNetKeys.size === 0) {
    return structuredClone(item);
  }

  // 1. Bijective RFC 1918 subnet octet map
  const rfcMap = new Map<string, number>();
  const usedRfcByPrefix = new Map<string, Set<number>>();
  for (const key of rfcKeys) {
    const [prefix, oldStr] = key.split(":") as [string, string];
    const oldOctet = Number(oldStr);
    let used = usedRfcByPrefix.get(prefix);
    if (!used) {
      used = new Set<number>();
      for (const other of rfcKeys) {
        if (other.startsWith(`${prefix}:`)) used.add(Number(other.split(":")[1]));
      }
      usedRfcByPrefix.set(prefix, used);
    }
    let candidate = 10 + Math.floor(rng() * 180);
    let found = false;
    for (let attempt = 0; attempt < 240; attempt++) {
      if (candidate !== oldOctet && !used.has(candidate)) {
        found = true;
        break;
      }
      candidate = 10 + ((candidate + 7) % 200);
    }
    if (!found) continue;
    rfcMap.set(key, candidate);
    used.add(candidate);
  }

  // 2. Bijective APIPA host map
  const apipaMap = new Map<string, string>();
  const usedApipa = new Set<string>(["169.254.169.254", ...apipaHosts]);
  for (const host of apipaHosts) {
    let next = host;
    for (let attempt = 0; attempt < 32; attempt++) {
      let o3 = 10 + Math.floor(rng() * 230);
      if (o3 === 169) o3 = 170;
      const o4 = 10 + Math.floor(rng() * 230);
      const candidate = `169.254.${o3}.${o4}`;
      if (!usedApipa.has(candidate)) {
        next = candidate;
        break;
      }
    }
    apipaMap.set(host, next);
    usedApipa.add(next);
  }

  // 3. Bijective RFC 5737 TEST-NET host octet map
  const testNetMap = new Map<string, number>();
  const usedTestNetByPrefix = new Map<string, Set<number>>();
  for (const key of testNetKeys) {
    const [prefix, oldStr] = key.split(":") as [string, string];
    const oldOctet = Number(oldStr);
    let used = usedTestNetByPrefix.get(prefix);
    if (!used) {
      used = new Set<number>();
      for (const other of testNetKeys) {
        if (other.startsWith(`${prefix}:`)) used.add(Number(other.split(":")[1]));
      }
      usedTestNetByPrefix.set(prefix, used);
    }
    let candidate = 10 + Math.floor(rng() * 230);
    let found = false;
    for (let attempt = 0; attempt < 240; attempt++) {
      if (candidate !== oldOctet && !used.has(candidate)) {
        found = true;
        break;
      }
      candidate = 10 + ((candidate + 11) % 230);
    }
    if (!found) continue;
    testNetMap.set(key, candidate);
    used.add(candidate);
  }

  const rewrite = (s: string): string => {
    let out = s;
    if (rfcMap.size > 0) {
      out = out.replace(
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
          if (!isRerollableRfc1918Match(full, p10, mask)) return full;
          if (p10 && b10 !== undefined && c10 !== undefined && d10 !== undefined) {
            const next = rfcMap.get(`10:${Number(b10)}`);
            return next === undefined ? full : `10.${next}.${c10}.${d10}${mask ?? ""}`;
          }
          if (p192 && c192 !== undefined && d192 !== undefined) {
            const next = rfcMap.get(`192.168:${Number(c192)}`);
            return next === undefined ? full : `192.168.${next}.${d192}${mask ?? ""}`;
          }
          if (p172 && c172 !== undefined && d172 !== undefined) {
            const next = rfcMap.get(`${p172}:${Number(c172)}`);
            return next === undefined ? full : `${p172}.${next}.${d172}${mask ?? ""}`;
          }
          return full;
        },
      );
    }
    if (apipaMap.size > 0) {
      out = out.replace(makeApipaHostRe(), (full) => apipaMap.get(full) ?? full);
    }
    if (testNetMap.size > 0) {
      out = out.replace(makeRfc5737HostRe(), (full, prefix: string, o4: string, mask?: string) => {
        const next = testNetMap.get(`${prefix}:${Number(o4)}`);
        return next === undefined ? full : `${prefix}.${next}${mask ?? ""}`;
      });
    }
    return out;
  };

  return mapItemStrings(item, rewrite);
}

/** True when `createItemVariant` meaningfully changes presentation or values for this item. */
export function canProduceVariant(item: Item): boolean {
  if (hasValueVariant(item)) return true;
  switch (item.type) {
    case "mcq.single":
    case "mcq.multi":
      return item.choices.length > 1;
    case "matching":
      return item.right.length > 1 || item.left.length > 1;
    case "ordering":
      return item.steps.length > 1;
    case "pbq.firewall":
      return false;
    case "pbq.config":
      return item.fields.some((f) => f.options.length > 1);
    case "pbq.log":
    case "pbq.terminal":
      return item.questions.some((q) => (q.options?.length ?? 0) > 1);
    case "pbq.topology":
      return item.devices.length > 1;
    case "pbq.hotspot":
      return item.labels.length > 1;
    case "tf":
    case "flashcard":
    case "short_answer":
      return false;
  }
}

/**
 * Deterministic No-AI item variant generator (plan §10b):
 * - Applies author-defined `variantParams` substitution sets when present
 * - Consistently re-rolls RFC 1918 private subnets, APIPA host addresses, and
 *   RFC 5737 TEST-NET host IPs across ALL item types (MCQs, firewall, terminal,
 *   log, config, topology, hotspot, short-answer, etc.)
 * - Shuffles MCQ choice order while guaranteeing the answer moves to a new slot
 * - Shuffles matching cards, ordering steps (never already solved & differs from input),
 *   config/log/terminal dropdown options, topology devices, and hotspot labels
 */
export function createItemVariant<T extends Item>(item: T, seed = Date.now()): T {
  const rng = makeRng(seed);

  // 1. Optional author-defined parameter substitution set
  let current: T = item;
  let paramSetRewritesIpv4 = false;
  if (item.variantParams && item.variantParams.length > 0) {
    const idx = Math.floor(rng() * item.variantParams.length);
    const chosen = item.variantParams[idx]!;
    const ipv4Token = /\b\d{1,3}(?:\.\d{1,3}){3}\b/;
    paramSetRewritesIpv4 = Object.entries(chosen).some(([k, v]) => ipv4Token.test(k) || ipv4Token.test(v));
    current = applyVariantParameterSet(current, chosen);
  }

  // 2. Universal semantics-preserving IPv4 value re-rolling (skipped only when variantParams already rewrote IPs)
  if (!paramSetRewritesIpv4) {
    current = rerollNetworkAddresses(current, rng);
  }

  // 3. Structural presentation shuffling
  switch (current.type) {
    case "mcq.single": {
      const prevAnswerIdx = current.choices.findIndex((c) => c.id === current.answer);
      const choices = shuffleDifferent(
        current.choices,
        rng,
        (c) => c.id,
        (cand) => cand.findIndex((c) => c.id === current.answer) !== prevAnswerIdx,
      );
      return { ...current, choices };
    }

    case "mcq.multi": {
      const answerSet = new Set(current.answers);
      const prevMask = current.choices.map((c) => (answerSet.has(c.id) ? "1" : "0")).join("");
      const canMoveMask = answerSet.size > 0 && answerSet.size < current.choices.length;
      const choices = shuffleDifferent(
        current.choices,
        rng,
        (c) => c.id,
        canMoveMask
          ? (cand) => cand.map((c) => (answerSet.has(c.id) ? "1" : "0")).join("") !== prevMask
          : undefined,
      );
      return { ...current, choices };
    }

    case "matching": {
      const left = shuffleDifferent(current.left, rng, (c) => c.id);
      const right = shuffleDifferent(current.right, rng, (c) => c.id);
      return { ...current, left, right };
    }

    case "ordering": {
      const notSolved = (cand: readonly { id: string }[]) =>
        !cand.every((s, i) => s.id === current.correctOrder[i]);
      let steps = shuffleDifferent(current.steps, rng, (s) => s.id, current.steps.length > 2 ? notSolved : undefined);
      // Guarantee shuffled steps are not accidentally in the solved order.
      if (!notSolved(steps) && steps.length > 1) {
        steps = [...steps.slice(1), steps[0]!];
      }
      return { ...current, steps };
    }

    case "pbq.firewall":
      return current;

    case "pbq.config": {
      const fields = current.fields.map((f) => ({
        ...f,
        options: shuffleDifferent(f.options, rng, (o) => o),
      }));
      return { ...current, fields };
    }

    case "pbq.log":
    case "pbq.terminal": {
      const questions = current.questions.map((q) =>
        q.options && q.options.length > 1
          ? { ...q, options: shuffleDifferent(q.options, rng, (o) => o) }
          : { ...q },
      );
      return { ...current, questions };
    }

    case "pbq.topology": {
      const devices = shuffleDifferent(current.devices, rng, (d) => d.id);
      return { ...current, devices };
    }

    case "pbq.hotspot": {
      const labels = shuffleDifferent(current.labels, rng, (l) => l.id);
      return { ...current, labels };
    }

    case "tf":
    case "flashcard":
    case "short_answer":
      return current;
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
