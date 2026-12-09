import { describe, expect, it } from "vitest";
import { canonicalizeIp, createCidrMatcher, ipEquals } from "../../src/logs/ip.js";

describe("canonicalizeIp", () => {
  it("normalizes IPv4", () => {
    expect(canonicalizeIp("66.249.66.1")).toBe("66.249.66.1");
    expect(canonicalizeIp(" 66.249.66.1 ")).toBe("66.249.66.1");
  });
  it("unwraps IPv4-mapped IPv6", () => {
    expect(canonicalizeIp("::ffff:66.249.66.1")).toBe("66.249.66.1");
    expect(canonicalizeIp("::FFFF:4207:4201")).toBe("66.7.66.1");
    expect(canonicalizeIp("0:0:0:0:0:ffff:42f9:4201")).toBe("66.249.66.1");
  });
  it("compresses and lowercases IPv6 (RFC 5952)", () => {
    expect(canonicalizeIp("2001:0DB8:0000:0000:0000:0000:0000:0001")).toBe("2001:db8::1");
    expect(canonicalizeIp("2001:db8:0:0:1:0:0:1")).toBe("2001:db8::1:0:0:1");
    expect(canonicalizeIp("2001:4860:4801:0010:0000:0000:0000:0000")).toBe("2001:4860:4801:10::");
    expect(canonicalizeIp("::1")).toBe("::1");
    expect(canonicalizeIp("fe80::1%eth0")).toBe("fe80::1");
  });
  it("returns null for garbage", () => {
    expect(canonicalizeIp("not-an-ip")).toBeNull();
    expect(canonicalizeIp("256.1.1.1")).toBeNull();
    expect(canonicalizeIp("1:2:3")).toBeNull();
  });
  it("ipEquals compares canonical forms", () => {
    expect(ipEquals("2001:4860:4801:10::1", "2001:4860:4801:0010:0:0:0:0001")).toBe(true);
    expect(ipEquals("::ffff:1.2.3.4", "1.2.3.4")).toBe(true);
    expect(ipEquals("1.2.3.4", "1.2.3.5")).toBe(false);
  });
});

describe("createCidrMatcher", () => {
  const m = createCidrMatcher(["66.249.64.0/27", "2001:4860:4801:10::/64", "34.162.230.222/32", "bogus", "1.2.3.0/40"]);
  it("matches IPv4 ranges", () => {
    expect(m.contains("66.249.64.1")).toBe(true);
    expect(m.contains("66.249.64.31")).toBe(true);
    expect(m.contains("66.249.64.32")).toBe(false);
    expect(m.contains("34.162.230.222")).toBe(true);
    expect(m.contains("34.162.230.223")).toBe(false);
  });
  it("matches IPv6 ranges and non-canonical spellings", () => {
    expect(m.contains("2001:4860:4801:10::abcd")).toBe(true);
    expect(m.contains("2001:4860:4801:0010:ffff:ffff:ffff:ffff")).toBe(true);
    expect(m.contains("2001:4860:4801:11::1")).toBe(false);
  });
  it("matches IPv4-mapped IPv6 against IPv4 ranges", () => {
    expect(m.contains("::ffff:66.249.64.5")).toBe(true);
  });
  it("ignores invalid prefixes and invalid IPs", () => {
    expect(m.size).toBe(3);
    expect(m.contains("garbage")).toBe(false);
  });
  it("handles /0", () => {
    expect(createCidrMatcher(["0.0.0.0/0"]).contains("8.8.8.8")).toBe(true);
    expect(createCidrMatcher(["0.0.0.0/0"]).contains("2001:db8::1")).toBe(false);
  });
});
