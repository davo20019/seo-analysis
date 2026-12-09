import { describe, it, expect, beforeEach, vi } from "vitest";
import { Readable } from "node:stream";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { analyzeLogs } from "../../src/logs/index.js";
import { ANTHROPIC_RANGES, OPENAI_CHATGPT_USER_RANGES, OPENAI_GPTBOT_RANGES } from "../../src/logs/bots.js";
import type { DnsResolver, IpRangeFetcher } from "../../src/types.js";

const SITE = "https://example.com/";
const GB = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";

function dnsError(code: string): Error {
  return Object.assign(new Error(`query ${code}`), { code });
}

function line(ip: string, path: string, ua: string, status = 200): string {
  return `${ip} - - [25/Apr/2026:10:15:23 +0000] "GET ${path} HTTP/1.1" ${status} 1 "-" "${ua}"`;
}

const noRanges: IpRangeFetcher = async () => { throw new Error("offline"); };

describe("analyzeLogs bot verification", () => {
  beforeEach(() => {
    process.env.SEO_AUDIT_CRAWLS_DIR = mkdtempSync(join(tmpdir(), "seoaudit-logs-"));
  });

  it("keeps hits from IPs with transient DNS failures (reported as unverifiable), drops NXDOMAIN spoofers", async () => {
    const resolver: DnsResolver = {
      reverse: async (ip) => {
        if (ip === "8.8.8.8") return ["dns.google"];
        if (ip === "66.249.66.1") throw dnsError("ETIMEOUT");
        if (ip === "66.249.66.2") return ["crawl-66-249-66-2.googlebot.com"];
        throw dnsError("ENOTFOUND");
      },
      resolve4: async (h) => (h === "crawl-66-249-66-2.googlebot.com" ? ["66.249.66.2"] : []),
      resolve6: async () => { throw dnsError("ENODATA"); },
    };
    const log = [
      line("66.249.66.1", "/a", GB),
      line("66.249.66.1", "/b", GB),
      line("66.249.66.2", "/c", GB),
      line("6.6.6.6", "/d", GB),
      "",
    ].join("\n");
    const r = await analyzeLogs(Readable.from(log), { site: SITE, format: "combined", dnsResolver: resolver, ipRangeFetcher: noRanges });
    expect(r.spoofedHits).toBe(1);
    expect(r.unverifiedBotHits).toBe(2);
    const g = r.bots.find((b) => b.name === "googlebot");
    expect(g?.hits).toBe(3);
    expect(g?.verifiedHits).toBe(1);
    expect(g?.unverifiedHits).toBe(2);
    const stats = r.botVerification?.find((b) => b.name === "googlebot");
    expect(stats).toMatchObject({ verifiedHits: 1, spoofedHits: 1, unverifiableHits: 2, vendor: "Google", category: "search" });
  });

  it("verifies AI bots against published ranges, never trusting the UA alone, and splits crawler vs user fetch", async () => {
    const resolver: DnsResolver = {
      reverse: async (ip) => { if (ip === "8.8.8.8") return ["dns.google"]; throw dnsError("ENOTFOUND"); },
      resolve4: async () => [],
      resolve6: async () => [],
    };
    const fetcher = vi.fn<IpRangeFetcher>(async (url) => {
      if (url === OPENAI_GPTBOT_RANGES) return { prefixes: [{ ipv4Prefix: "20.15.240.64/28" }] };
      if (url === OPENAI_CHATGPT_USER_RANGES) return { prefixes: [{ ipv4Prefix: "23.98.142.176/28" }] };
      if (url === ANTHROPIC_RANGES) throw new Error("timeout");
      throw new Error(`unexpected ${url}`);
    });
    const log = [
      line("20.15.240.70", "/a", "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.1; +https://openai.com/gptbot)"),
      line("20.15.240.71", "/b", "GPTBot/1.1"),
      line("1.1.1.1", "/c", "GPTBot/1.1"),
      line("23.98.142.180", "/d", "Mozilla/5.0 (compatible; ChatGPT-User/1.0; +https://openai.com/bot)"),
      line("216.73.216.5", "/e", "ClaudeBot/1.0"),
      line("9.9.9.9", "/f", "Bytespider"),
      "",
    ].join("\n");
    const r = await analyzeLogs(Readable.from(log), { site: SITE, format: "combined", dnsResolver: resolver, ipRangeFetcher: fetcher });

    const by = (n: string) => r.botVerification?.find((b) => b.name === n);
    expect(by("gptbot")).toMatchObject({ verifiedHits: 2, spoofedHits: 1, unverifiableHits: 0, method: "ip-ranges", category: "ai-crawler" });
    expect(by("chatgpt-user")).toMatchObject({ verifiedHits: 1, category: "ai-user" });
    expect(by("claudebot")).toMatchObject({ verifiedHits: 0, unverifiableHits: 1 });
    expect(by("bytespider")).toMatchObject({ verifiedHits: 0, unverifiableHits: 1, method: "none" });
    expect(r.aiTraffic).toEqual({ crawlerHits: 4, crawlerVerifiedHits: 2, userFetchHits: 1, userFetchVerifiedHits: 1 });
    // each list fetched once per run
    expect(fetcher.mock.calls.filter(([u]) => u === OPENAI_GPTBOT_RANGES)).toHaveLength(1);
  });

  it("verifies with bounded concurrency and per-IP dedup, then cancels the resolver", async () => {
    let active = 0;
    let maxActive = 0;
    const reverse = vi.fn(async (ip: string) => {
      if (ip === "8.8.8.8") return ["dns.google"];
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((res) => setTimeout(res, 5));
      active--;
      return [`msnbot-${ip.replace(/\./g, "-")}.search.msn.com`];
    });
    const cancel = vi.fn();
    const resolver: DnsResolver = {
      reverse,
      resolve4: async (h) => [h.replace(/^msnbot-/, "").replace(/\.search\.msn\.com$/, "").replace(/-/g, ".")],
      resolve6: async () => [],
      cancel,
    };
    const lines: string[] = [];
    for (let i = 0; i < 100; i++) {
      for (let j = 0; j < 3; j++) lines.push(line(`40.77.${i}.${j === 0 ? 1 : 1}`, `/p${j}`, "Mozilla/5.0 (compatible; bingbot/2.0)"));
    }
    const r = await analyzeLogs(Readable.from(lines.join("\n") + "\n"), {
      site: SITE, format: "combined", dnsResolver: resolver, ipRangeFetcher: noRanges, verifyConcurrency: 8,
    });
    expect(r.bots.find((b) => b.name === "bingbot")?.hits).toBe(300);
    expect(r.bots.find((b) => b.name === "bingbot")?.verifiedHits).toBe(300);
    expect(reverse.mock.calls.filter(([ip]) => ip !== "8.8.8.8")).toHaveLength(100);
    expect(maxActive).toBeGreaterThan(1);
    expect(maxActive).toBeLessThanOrEqual(8);
    expect(cancel).toHaveBeenCalled();
  });
});
