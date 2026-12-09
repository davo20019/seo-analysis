import { describe, expect, it, vi } from "vitest";
import {
  classifyDnsError,
  createBotVerifier,
  createSystemDnsResolver,
  probeDnsAvailable,
} from "../../src/logs/verify.js";
import { classifyBotFromUserAgent, BOT_DEFINITIONS, ANTHROPIC_RANGES, GOOGLEBOT_RANGES, OPENAI_GPTBOT_RANGES } from "../../src/logs/bots.js";
import { createIpRangeRegistry, parseIpRangeJson } from "../../src/logs/ip-ranges.js";
import type { DnsResolver } from "../../src/types.js";

function dnsError(code: string): Error {
  return Object.assign(new Error(`query ${code}`), { code });
}

function fakeResolver(map: Record<string, { ptr?: string[]; a?: string[]; aaaa?: string[] }>): DnsResolver {
  return {
    reverse: async (ip) => {
      const e = map[ip];
      if (e?.ptr === undefined) throw dnsError("ENOTFOUND");
      return e.ptr;
    },
    resolve4: async (host) => {
      for (const e of Object.values(map)) {
        if (e.ptr?.includes(host) && e.a) return e.a;
      }
      throw dnsError("ENOTFOUND");
    },
    resolve6: async () => { throw dnsError("ENODATA"); }
  };
}

const ranges = (byUrl: Record<string, string[]>) =>
  createIpRangeRegistry(async (url) => {
    const p = byUrl[url];
    if (p === undefined) throw new Error("offline");
    return { prefixes: p.map((x) => (x.includes(":") ? { ipv6Prefix: x } : { ipv4Prefix: x })) };
  });

describe("classifyBotFromUserAgent", () => {
  it("classifies search engines", () => {
    expect(classifyBotFromUserAgent("Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)")).toBe("googlebot");
    expect(classifyBotFromUserAgent("Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)")).toBe("bingbot");
    expect(classifyBotFromUserAgent("Mozilla/5.0 (compatible; Google-InspectionTool/1.0;)")).toBe("google-inspectiontool");
    expect(classifyBotFromUserAgent("GoogleOther")).toBe("googleother");
    expect(classifyBotFromUserAgent("Mozilla/5.0 (compatible; YandexBot/3.0; +http://yandex.com/bots)")).toBe("yandexbot");
    expect(classifyBotFromUserAgent("Mozilla/5.0 (compatible; Baiduspider/2.0)")).toBe("baiduspider");
  });
  it("classifies AI crawlers and AI user agents separately", () => {
    expect(classifyBotFromUserAgent("ClaudeBot/1.0")).toBe("claudebot");
    expect(classifyBotFromUserAgent("Mozilla/5.0 (compatible; Claude-User/1.0; +Claude-User@anthropic.com)")).toBe("claude-user");
    expect(classifyBotFromUserAgent("Claude-SearchBot/1.0")).toBe("claude-searchbot");
    expect(classifyBotFromUserAgent("GPTBot/1.0")).toBe("gptbot");
    expect(classifyBotFromUserAgent("Mozilla/5.0 (compatible; OAI-SearchBot/1.0; +https://openai.com/searchbot)")).toBe("oai-searchbot");
    expect(classifyBotFromUserAgent("Mozilla/5.0 (compatible; ChatGPT-User/1.0; +https://openai.com/bot)")).toBe("chatgpt-user");
    expect(classifyBotFromUserAgent("PerplexityBot/1.0")).toBe("perplexitybot");
    expect(classifyBotFromUserAgent("Perplexity-User/1.0")).toBe("perplexity-user");
    expect(classifyBotFromUserAgent("meta-externalagent/1.1")).toBe("meta-externalagent");
    expect(classifyBotFromUserAgent("meta-externalfetcher/1.1")).toBe("meta-externalfetcher");
    expect(classifyBotFromUserAgent("Bytespider")).toBe("bytespider");
    expect(classifyBotFromUserAgent("CCBot/2.0")).toBe("ccbot");
    expect(classifyBotFromUserAgent("Amazonbot/0.1")).toBe("amazonbot");
    expect(classifyBotFromUserAgent("MistralAI-User/1.0")).toBe("mistralai-user");
    expect(classifyBotFromUserAgent("cohere-ai")).toBe("cohere-ai");
    const cat = (n: string) => BOT_DEFINITIONS.find((d) => d.name === n)?.category;
    expect(cat("claudebot")).toBe("ai-crawler");
    expect(cat("chatgpt-user")).toBe("ai-user");
    expect(cat("claude-user")).toBe("ai-user");
    expect(cat("perplexity-user")).toBe("ai-user");
  });
  it("does not treat robots-only tokens as UAs, and returns null for browsers", () => {
    expect(BOT_DEFINITIONS.some((d) => d.ua.test("Google-Extended"))).toBe(false);
    expect(classifyBotFromUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X)")).toBeNull();
  });
});

describe("parseIpRangeJson", () => {
  it("reads ipv4Prefix and ipv6Prefix entries", () => {
    expect(parseIpRangeJson({ creationTime: "x", prefixes: [{ ipv4Prefix: "1.2.3.0/24" }, { ipv6Prefix: "2001:db8::/32" }, {}] }))
      .toEqual(["1.2.3.0/24", "2001:db8::/32"]);
    expect(parseIpRangeJson(null)).toEqual([]);
  });
});

describe("probeDnsAvailable", () => {
  it("returns true when reverse-lookup of a known IP succeeds", async () => {
    const r = fakeResolver({ "8.8.8.8": { ptr: ["dns.google"], a: ["8.8.8.8"] } });
    expect(await probeDnsAvailable(r)).toBe(true);
  });
  it("returns false when reverse-lookup fails", async () => {
    expect(await probeDnsAvailable(fakeResolver({}))).toBe(false);
  });
});

describe("classifyDnsError", () => {
  it("treats NXDOMAIN-style errors as definitive and the rest as transient", () => {
    expect(classifyDnsError(dnsError("ENOTFOUND"))).toBe("not-found");
    expect(classifyDnsError(dnsError("ENODATA"))).toBe("not-found");
    expect(classifyDnsError(dnsError("ETIMEOUT"))).toBe("transient");
    expect(classifyDnsError(dnsError("ESERVFAIL"))).toBe("transient");
    expect(classifyDnsError(dnsError("ECONNREFUSED"))).toBe("transient");
    expect(classifyDnsError(new Error("ENOTFOUND"))).toBe("not-found");
    expect(classifyDnsError(new Error("boom"))).toBe("transient");
  });
});

describe("createBotVerifier — reverse DNS", () => {
  it("verifies a real Googlebot via reverse → forward DNS", async () => {
    const r = fakeResolver({ "66.249.66.1": { ptr: ["crawl-66-249-66-1.googlebot.com"], a: ["66.249.66.1"] } });
    const v = await createBotVerifier({ dnsResolver: r }).verify("66.249.66.1", "googlebot");
    expect(v.status).toBe("verified");
  });

  it("flags a spoofer whose PTR is outside the vendor domain", async () => {
    const r = fakeResolver({ "1.2.3.4": { ptr: ["evil.example.com"], a: ["1.2.3.4"] } });
    expect((await createBotVerifier({ dnsResolver: r }).verify("1.2.3.4", "googlebot")).status).toBe("spoofed");
  });

  it("flags a spoofer whose forward DNS doesn't match", async () => {
    const r = fakeResolver({ "1.2.3.4": { ptr: ["fake.googlebot.com"], a: ["9.9.9.9"] } });
    expect((await createBotVerifier({ dnsResolver: r }).verify("1.2.3.4", "googlebot")).status).toBe("spoofed");
  });

  it("rejects suffix look-alikes (evilgooglebot.com)", async () => {
    const r = fakeResolver({ "1.2.3.4": { ptr: ["crawl.evilgooglebot.com"], a: ["1.2.3.4"] } });
    expect((await createBotVerifier({ dnsResolver: r }).verify("1.2.3.4", "googlebot")).status).toBe("spoofed");
  });

  it("treats NXDOMAIN on PTR as spoofed (definitively not that bot)", async () => {
    const v = await createBotVerifier({ dnsResolver: fakeResolver({}) }).verify("1.2.3.4", "bingbot");
    expect(v.status).toBe("spoofed");
  });

  it("retries a transient failure once and succeeds", async () => {
    const reverse = vi.fn()
      .mockRejectedValueOnce(dnsError("ETIMEOUT"))
      .mockResolvedValue(["msnbot-1-2-3-4.search.msn.com"]);
    const r: DnsResolver = { reverse, resolve4: async () => ["1.2.3.4"], resolve6: async () => [] };
    const v = await createBotVerifier({ dnsResolver: r }).verify("1.2.3.4", "bingbot");
    expect(v.status).toBe("verified");
    expect(reverse).toHaveBeenCalledTimes(2);
  });

  it("returns unknown (not spoofed) on repeated transient failure and does not cache it permanently", async () => {
    let now = 0;
    const reverse = vi.fn().mockRejectedValue(dnsError("ESERVFAIL"));
    const r: DnsResolver = { reverse, resolve4: async () => [], resolve6: async () => [] };
    const verifier = createBotVerifier({ dnsResolver: r, unknownTtlMs: 1000, now: () => now });
    expect((await verifier.verify("1.2.3.4", "bingbot")).status).toBe("unknown");
    expect(reverse).toHaveBeenCalledTimes(2);
    await verifier.verify("1.2.3.4", "bingbot");
    expect(reverse).toHaveBeenCalledTimes(2); // short-lived cache
    now = 5000;
    reverse.mockResolvedValue(["x.search.msn.com"]);
    const r2 = await verifier.verify("1.2.3.4", "bingbot");
    expect(r2.status).toBe("spoofed"); // forward lookup returned nothing matching
    expect(reverse).toHaveBeenCalledTimes(3);
  });

  it("times out a hung lookup as unknown", async () => {
    const r: DnsResolver = {
      reverse: () => new Promise<string[]>(() => { /* never settles */ }),
      resolve4: async () => [],
      resolve6: async () => [],
    };
    const v = await createBotVerifier({ dnsResolver: r, timeoutMs: 20 }).verify("1.2.3.4", "bingbot");
    expect(v.status).toBe("unknown");
  });

  it("reports unknown for DNS-verified bots when DNS is unavailable", async () => {
    const v = await createBotVerifier({ dnsResolver: fakeResolver({}), dnsAvailable: false }).verify("1.2.3.4", "bingbot");
    expect(v.status).toBe("unknown");
  });

  it("caches per IP and dedups concurrent lookups", async () => {
    const reverseSpy = vi.fn().mockResolvedValue(["crawl-66-249-66-1.googlebot.com"]);
    const resolve4Spy = vi.fn().mockResolvedValue(["66.249.66.1"]);
    const r: DnsResolver = { reverse: reverseSpy, resolve4: resolve4Spy, resolve6: vi.fn().mockRejectedValue(dnsError("ENODATA")) };
    const verifier = createBotVerifier({ dnsResolver: r });
    await Promise.all([verifier.verify("66.249.66.1", "googlebot"), verifier.verify("66.249.66.1", "googlebot")]);
    await verifier.verify("66.249.66.1", "googlebot");
    expect(reverseSpy).toHaveBeenCalledTimes(1);
    expect(resolve4Spy).toHaveBeenCalledTimes(1);
  });

  it("forward-confirms IPv6 and IPv4-mapped addresses regardless of spelling", async () => {
    const r: DnsResolver = {
      reverse: async () => ["crawl-x.googlebot.com"],
      resolve4: async () => ["66.249.66.1"],
      resolve6: async () => ["2001:4860:4801:10::1"],
    };
    const verifier = createBotVerifier({ dnsResolver: r });
    expect((await verifier.verify("2001:4860:4801:0010:0000:0000:0000:0001", "googlebot")).status).toBe("verified");
    expect((await verifier.verify("::ffff:66.249.66.1", "googlebot")).status).toBe("verified");
  });
});

describe("createBotVerifier — published IP ranges", () => {
  const noDns: DnsResolver = {
    reverse: vi.fn().mockRejectedValue(new Error("should not be called")),
    resolve4: vi.fn().mockRejectedValue(new Error("should not be called")),
    resolve6: vi.fn().mockRejectedValue(new Error("should not be called")),
  };

  it("verifies GPTBot inside OpenAI's published ranges and flags one outside", async () => {
    const verifier = createBotVerifier({ dnsResolver: noDns, ipRanges: ranges({ [OPENAI_GPTBOT_RANGES]: ["20.15.240.64/28"] }) });
    expect((await verifier.verify("20.15.240.70", "gptbot")).status).toBe("verified");
    expect((await verifier.verify("5.5.5.5", "gptbot")).status).toBe("spoofed");
  });

  it("verifies Claude agents against Anthropic's list (IPv4 + IPv6)", async () => {
    const verifier = createBotVerifier({ dnsResolver: noDns, ipRanges: ranges({ [ANTHROPIC_RANGES]: ["216.73.216.0/22", "2600:1f28:365:80b0::/60"] }) });
    expect((await verifier.verify("216.73.217.5", "claudebot")).status).toBe("verified");
    expect((await verifier.verify("2600:1f28:365:80b1::9", "claude-user")).status).toBe("verified");
    expect((await verifier.verify("8.8.4.4", "claude-searchbot")).status).toBe("spoofed");
  });

  it("falls back to unknown — never verified — when the range list can't be fetched", async () => {
    const verifier = createBotVerifier({ dnsResolver: noDns, ipRanges: ranges({}) });
    const v = await verifier.verify("20.15.240.70", "gptbot");
    expect(v.status).toBe("unknown");
  });

  it("marks bots without a published method as unverifiable, not verified", async () => {
    const verifier = createBotVerifier({ dnsResolver: noDns, ipRanges: ranges({}) });
    expect((await verifier.verify("1.2.3.4", "bytespider")).status).toBe("unverifiable");
    expect((await verifier.verify("1.2.3.4", "meta-externalagent")).status).toBe("unverifiable");
  });

  it("uses googlebot.json as a fast path before DNS, and falls back to DNS outside it", async () => {
    const reverse = vi.fn().mockResolvedValue(["rate-limited-proxy-1.google.com"]);
    const r: DnsResolver = { reverse, resolve4: async () => ["66.102.0.1"], resolve6: async () => [] };
    const verifier = createBotVerifier({ dnsResolver: r, ipRanges: ranges({ [GOOGLEBOT_RANGES]: ["66.249.64.0/27"] }) });
    expect((await verifier.verify("66.249.64.3", "googlebot")).status).toBe("verified");
    expect(reverse).not.toHaveBeenCalled();
    expect((await verifier.verify("66.102.0.1", "googlebot")).status).toBe("verified");
    expect(reverse).toHaveBeenCalledTimes(1);
  });

  it("fetches each range list once per registry", async () => {
    const fetcher = vi.fn().mockResolvedValue({ prefixes: [{ ipv4Prefix: "20.15.240.64/28" }] });
    const verifier = createBotVerifier({ dnsResolver: noDns, ipRanges: createIpRangeRegistry(fetcher) });
    await Promise.all([verifier.verify("20.15.240.65", "gptbot"), verifier.verify("20.15.240.66", "gptbot"), verifier.verify("9.9.9.9", "gptbot")]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe("createSystemDnsResolver", () => {
  it("exposes cancel() so pending lookups can be torn down", () => {
    const r = createSystemDnsResolver({ timeoutMs: 100, tries: 1 });
    expect(typeof r.cancel).toBe("function");
    r.cancel?.();
  });
});
