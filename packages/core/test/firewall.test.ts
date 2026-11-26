import { describe, expect, it } from "vitest";
import { compileRules, evaluatePacket, parseIPv4, type FirewallRule, type PacketTest } from "../src/index.ts";

const pkt = (src: string, dst: string, port: number, proto: PacketTest["proto"] = "tcp"): PacketTest => ({
  src,
  dst,
  port,
  proto,
  expect: "allow",
});

function compile(rules: FirewallRule[]) {
  const c = compileRules(rules);
  if (!c.ok) throw new Error(JSON.stringify(c.errors));
  return c.rules;
}

describe("parseIPv4", () => {
  it("parses dotted quads", () => {
    expect(parseIPv4("10.0.2.10")).toBe(0x0a00020a);
    expect(parseIPv4("255.255.255.255")).toBe(0xffffffff);
  });
  it("rejects malformed addresses", () => {
    for (const bad of ["10.0.2", "10.0.2.256", "a.b.c.d", "10.0.2.10.1", ""]) expect(parseIPv4(bad)).toBeNull();
  });
});

describe("compileRules", () => {
  it("reports the bad field per rule", () => {
    const c = compileRules([
      { action: "allow", src: "10.0.0.0/33", dst: "any", port: "443", proto: "tcp" },
      { action: "allow", src: "any", dst: "any", port: "70000", proto: "tcp" },
    ]);
    expect(c.ok).toBe(false);
    if (!c.ok) {
      expect(c.errors).toEqual([
        expect.objectContaining({ rule: 0, field: "src" }),
        expect.objectContaining({ rule: 1, field: "port" }),
      ]);
    }
  });
  it("rejects inverted port ranges", () => {
    expect(compileRules([{ action: "allow", src: "any", dst: "any", port: "2000-1000", proto: "tcp" }]).ok).toBe(false);
  });
});

describe("evaluatePacket", () => {
  it("first match wins", () => {
    const rules = compile([
      { action: "deny", src: "203.0.113.5", dst: "any", port: "any", proto: "any" },
      { action: "allow", src: "any", dst: "10.0.2.10", port: "443", proto: "tcp" },
    ]);
    expect(evaluatePacket(rules, "deny", pkt("203.0.113.5", "10.0.2.10", 443))).toMatchObject({ actual: "deny", matchedRule: 0 });
    expect(evaluatePacket(rules, "deny", pkt("198.51.100.7", "10.0.2.10", 443))).toMatchObject({ actual: "allow", matchedRule: 1 });
  });

  it("applies the default policy when nothing matches", () => {
    const rules = compile([{ action: "allow", src: "any", dst: "10.0.2.10", port: "443", proto: "tcp" }]);
    expect(evaluatePacket(rules, "deny", pkt("1.2.3.4", "10.0.2.10", 80))).toMatchObject({ actual: "deny", matchedRule: null });
  });

  it("matches CIDR sources, port ranges and protocols", () => {
    const rules = compile([{ action: "allow", src: "10.0.9.0/24", dst: "any", port: "1000-2000", proto: "udp" }]);
    expect(evaluatePacket(rules, "deny", pkt("10.0.9.200", "10.0.2.10", 1500, "udp")).actual).toBe("allow");
    expect(evaluatePacket(rules, "deny", pkt("10.0.8.200", "10.0.2.10", 1500, "udp")).actual).toBe("deny");
    expect(evaluatePacket(rules, "deny", pkt("10.0.9.200", "10.0.2.10", 2001, "udp")).actual).toBe("deny");
    expect(evaluatePacket(rules, "deny", pkt("10.0.9.200", "10.0.2.10", 1500, "tcp")).actual).toBe("deny");
  });

  it("never matches ICMP against a port-specific rule", () => {
    const rules = compile([{ action: "allow", src: "any", dst: "any", port: "443", proto: "any" }]);
    expect(evaluatePacket(rules, "deny", pkt("1.2.3.4", "10.0.2.10", 0, "icmp")).actual).toBe("deny");
  });

  it("normalizes CIDR bases that have host bits set", () => {
    const rules = compile([{ action: "allow", src: "10.0.9.77/24", dst: "any", port: "any", proto: "any" }]);
    expect(evaluatePacket(rules, "deny", pkt("10.0.9.1", "10.0.2.10", 22)).actual).toBe("allow");
  });
});
