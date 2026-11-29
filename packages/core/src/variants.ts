import type { Item, ItemOf } from "./items.ts";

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
 * Deterministic No-AI item variant generator (plan §10b):
 * - Shuffles MCQ choice order (preserving answer keys and choice IDs)
 * - Shuffles matching right-hand cards and ordering starting steps (never already solved)
 * - Re-rolls RFC 1918 10.X.Y.Z second octets across firewall PBQs consistently
 *   so users practice the firewall rule logic rather than memorizing exact IPs.
 */
export function createItemVariant<T extends Item>(item: T, seed = Date.now()): T {
  const rng = makeRng(seed);

  switch (item.type) {
    case "mcq.single":
    case "mcq.multi": {
      const choices = shuffleWithRng(item.choices, rng);
      return { ...item, choices };
    }

    case "matching": {
      const left = shuffleWithRng(item.left, rng);
      const right = shuffleWithRng(item.right, rng);
      return { ...item, left, right };
    }

    case "ordering": {
      let steps = shuffleWithRng(item.steps, rng);
      // Guarantee shuffled steps are not accidentally in the solved order.
      if (steps.every((s, i) => s.id === item.correctOrder[i]) && steps.length > 1) {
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
        options: shuffleWithRng(f.options, rng),
      }));
      return { ...item, fields };
    }

    case "pbq.topology": {
      const devices = shuffleWithRng(item.devices, rng);
      return { ...item, devices };
    }

    case "pbq.hotspot": {
      const labels = shuffleWithRng(item.labels, rng);
      return { ...item, labels };
    }

    case "tf":
    case "flashcard":
    case "short_answer":
    case "pbq.log":
    case "pbq.terminal":
      return structuredClone(item);
  }
}

/**
 * Consistently shift the second octet of private 10.x.y.z addresses (e.g. 10.0.2.10 -> 10.74.2.10)
 * across scenario, topology zones, tests, referenceSolution, and explanation so every packet test remains equivalent.
 */
function rerollFirewallSubnets(item: ItemOf<"pbq.firewall">, rng: () => number): ItemOf<"pbq.firewall"> {
  const regex = /\b10\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(\/\d{1,2})?\b/g;
  const secondOctets = new Set<number>();
  const scan = (s: string) => {
    for (const m of s.matchAll(regex)) {
      secondOctets.add(Number(m[1]));
    }
  };
  scan(item.scenario);
  for (const z of item.topology.zones) if (z.cidr) scan(z.cidr);
  for (const t of item.tests) {
    scan(t.src);
    scan(t.dst);
  }
  for (const r of item.referenceSolution) {
    scan(r.src);
    scan(r.dst);
  }

  if (secondOctets.size === 0) return structuredClone(item);

  const mapping = new Map<number, number>();
  const used = new Set<number>();
  for (const oldOctet of secondOctets) {
    let candidate = 10 + Math.floor(rng() * 180);
    while (candidate === oldOctet || used.has(candidate)) {
      candidate = 10 + ((candidate + 7) % 200);
    }
    mapping.set(oldOctet, candidate);
    used.add(candidate);
  }

  const rewrite = (s: string): string =>
    s.replace(regex, (full, b: string, c: string, d: string, mask?: string) => {
      const nextB = mapping.get(Number(b));
      if (nextB === undefined) return full;
      return `10.${nextB}.${c}.${d}${mask ?? ""}`;
    });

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
