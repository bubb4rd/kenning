import { z } from "zod";

export const Proto = z.enum(["tcp", "udp", "icmp", "any"]);
export type Proto = z.infer<typeof Proto>;

export const Action = z.enum(["allow", "deny"]);
export type Action = z.infer<typeof Action>;

/** A rule as the user (or a reference solution) writes it. Fields are strings, as typed into the editor. */
export const FirewallRule = z.object({
  action: Action,
  /** "any", an IPv4 address, or IPv4 CIDR. */
  src: z.string(),
  dst: z.string(),
  /** "any", a port, or a range "1000-2000". */
  port: z.string(),
  proto: Proto,
});
export type FirewallRule = z.infer<typeof FirewallRule>;

const IPv4String = z.string().refine((s) => parseIPv4(s) !== null, "invalid IPv4 address");

export const PacketTest = z.object({
  src: IPv4String,
  dst: IPv4String,
  port: z.number().int().min(0).max(65535),
  proto: Proto.exclude(["any"]),
  expect: Action,
});
export type PacketTest = z.infer<typeof PacketTest>;

type AddrMatcher = { kind: "any" } | { kind: "cidr"; base: number; mask: number };
type PortMatcher = { kind: "any" } | { kind: "range"; lo: number; hi: number };

export interface CompiledRule {
  action: Action;
  src: AddrMatcher;
  dst: AddrMatcher;
  port: PortMatcher;
  proto: Proto;
}

export function parseIPv4(s: string): number | null {
  const parts = s.trim().split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const v = Number(p);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n >>> 0;
}

function parseAddr(s: string): AddrMatcher | string {
  const t = s.trim().toLowerCase();
  if (!t) return "Enter an IP, CIDR, or any";
  if (t === "any" || t === "*" || t === "0.0.0.0/0") return { kind: "any" };
  const [ip, bitsStr, extra] = t.split("/");
  if (extra !== undefined || ip === undefined) return "Enter a valid IPv4, CIDR, or any";
  const base = parseIPv4(ip);
  if (base === null) return "Enter a valid IPv4, CIDR, or any";
  if (bitsStr !== undefined && !/^\d{1,2}$/.test(bitsStr)) return "Prefix must be /0 to /32";
  const bits = bitsStr === undefined ? 32 : Number(bitsStr);
  if (bits > 32) return "Prefix must be /0 to /32";
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return { kind: "cidr", base: (base & mask) >>> 0, mask };
}

function parsePort(s: string): PortMatcher | string {
  const t = s.trim().toLowerCase();
  if (!t) return "Enter a port or any";
  if (t === "any" || t === "*") return { kind: "any" };
  const m = /^(\d{1,5})(?:\s*-\s*(\d{1,5}))?$/.exec(t);
  if (!m) return "Enter 0-65535, a range, or any";
  const lo = Number(m[1]);
  const hi = m[2] === undefined ? lo : Number(m[2]);
  if (lo > 65535 || hi > 65535) return "Port must be 0 to 65535";
  if (lo > hi) return "Start port must be <= end port";
  return { kind: "range", lo, hi };
}

export interface RuleError {
  rule: number;
  field: "src" | "dst" | "port";
  message: string;
}

/** Compile a ruleset; returns per-field errors so the editor can point at the bad cell. */
export function compileRules(
  rules: FirewallRule[],
): { ok: true; rules: CompiledRule[] } | { ok: false; errors: RuleError[] } {
  const compiled: CompiledRule[] = [];
  const errors: RuleError[] = [];
  rules.forEach((r, i) => {
    const src = parseAddr(r.src);
    const dst = parseAddr(r.dst);
    const port = parsePort(r.port);
    if (typeof src === "string") errors.push({ rule: i, field: "src", message: src });
    if (typeof dst === "string") errors.push({ rule: i, field: "dst", message: dst });
    if (typeof port === "string") {
      errors.push({ rule: i, field: "port", message: port });
    } else if (r.proto === "icmp" && port.kind !== "any") {
      errors.push({ rule: i, field: "port", message: 'ICMP has no ports; use "any"' });
    }
    if (
      typeof src !== "string" &&
      typeof dst !== "string" &&
      typeof port !== "string" &&
      !(r.proto === "icmp" && port.kind !== "any")
    ) {
      compiled.push({ action: r.action, src, dst, port, proto: r.proto });
    }
  });
  return errors.length ? { ok: false, errors } : { ok: true, rules: compiled };
}

function addrMatches(m: AddrMatcher, ip: number): boolean {
  return m.kind === "any" || ((ip & m.mask) >>> 0) === m.base;
}

function portMatches(m: PortMatcher, port: number, proto: PacketTest["proto"]): boolean {
  if (m.kind === "any") return true;
  if (proto === "icmp") return false; // ICMP has no ports; a port-specific rule never matches it
  return port >= m.lo && port <= m.hi;
}

export interface PacketResult {
  test: PacketTest;
  actual: Action;
  /** Index of the first matching rule, or null if the default policy applied. */
  matchedRule: number | null;
  pass: boolean;
}

/** Top-down, first match wins; unmatched traffic gets the default policy. */
export function evaluatePacket(rules: CompiledRule[], defaultPolicy: Action, test: PacketTest): PacketResult {
  const src = parseIPv4(test.src);
  const dst = parseIPv4(test.dst);
  if (src === null || dst === null) throw new Error(`invalid test packet ${test.src} -> ${test.dst}`);
  for (let i = 0; i < rules.length; i++) {
    const r = rules[i]!;
    if (
      (r.proto === "any" || r.proto === test.proto) &&
      addrMatches(r.src, src) &&
      addrMatches(r.dst, dst) &&
      portMatches(r.port, test.port, test.proto)
    ) {
      return { test, actual: r.action, matchedRule: i, pass: r.action === test.expect };
    }
  }
  return { test, actual: defaultPolicy, matchedRule: null, pass: defaultPolicy === test.expect };
}
