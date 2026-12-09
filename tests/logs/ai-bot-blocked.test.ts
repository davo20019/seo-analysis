import { describe, it, expect, beforeEach } from "vitest";
import { Readable } from "node:stream";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { analyzeLogs } from "../../src/logs/index.js";
import {
  findAiBotBlocked,
  isAiSearchOrUserBot,
  isRefusedStatus,
} from "../../src/logs/ai-bot-blocked.js";
import {
  ANTHROPIC_RANGES,
  OPENAI_CHATGPT_USER_RANGES,
  OPENAI_GPTBOT_RANGES,
  OPENAI_SEARCHBOT_RANGES,
} from "../../src/logs/bots.js";
import type { DnsResolver, IpRangeFetcher } from "../../src/types.js";

describe("isRefusedStatus", () => {
  it("counts 403, 429 and 5xx only", () => {
    expect(isRefusedStatus(403)).toBe(true);
    expect(isRefusedStatus(429)).toBe(true);
    expect(isRefusedStatus(500)).toBe(true);
    expect(isRefusedStatus(503)).toBe(true);
    expect(isRefusedStatus(599)).toBe(true);
    expect(isRefusedStatus(200)).toBe(false);
    expect(isRefusedStatus(301)).toBe(false);
    expect(isRefusedStatus(404)).toBe(false);
    expect(isRefusedStatus(401)).toBe(false);
    expect(isRefusedStatus(410)).toBe(false);
  });
});

describe("isAiSearchOrUserBot", () => {
  it("includes AI search and user-triggered fetchers, excludes training crawlers", () => {
    for (const b of ["oai-searchbot", "chatgpt-user", "claude-searchbot", "claude-user", "perplexitybot", "perplexity-user"] as const) {
      expect(isAiSearchOrUserBot(b)).toBe(true);
    }
    for (const b of ["gptbot", "claudebot", "ccbot", "bytespider", "googlebot", "bingbot"] as const) {
      expect(isAiSearchOrUserBot(b)).toBe(false);
    }
  });
});

describe("findAiBotBlocked", () => {
  it("fires one high-severity issue for a bot refused >=10% of >=20 verified hits", () => {
    const issues = findAiBotBlocked([{ bot: "oai-searchbot", verifiedHits: 40, refusedHits: 10 }]);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toEqual({
      code: "LOG_AI_BOT_BLOCKED",
      severity: "high",
      message: "Verified OAI-SearchBot requests are being refused 25% of the time (10 of 40 verified hits returned 403/429/5xx).",
      recommendation:
        "Allow-list verified AI search crawlers at the edge (CDN/WAF bot settings). Blocked AI search and user fetchers can't read pages to show or cite them.",
    });
  });

  it("fires at exactly 10% and exactly 20 hits", () => {
    const issues = findAiBotBlocked([{ bot: "chatgpt-user", verifiedHits: 20, refusedHits: 2 }]);
    expect(issues).toHaveLength(1);
    expect(issues[0].message).toContain("Verified ChatGPT-User requests are being refused 10% of the time (2 of 20");
  });

  it("lists several blocked bots in one issue, worst first", () => {
    const issues = findAiBotBlocked([
      { bot: "claude-user", verifiedHits: 20, refusedHits: 4 },
      { bot: "perplexitybot", verifiedHits: 50, refusedHits: 50 },
      { bot: "oai-searchbot", verifiedHits: 100, refusedHits: 1 },
    ]);
    expect(issues).toHaveLength(1);
    expect(issues[0].message).toBe(
      "Verified PerplexityBot requests are being refused 100% of the time (50 of 50 verified hits returned 403/429/5xx). " +
        "Verified Claude-User requests are being refused 20% of the time (4 of 20 verified hits returned 403/429/5xx)."
    );
  });

  it("stays silent at 9% refused", () => {
    expect(findAiBotBlocked([{ bot: "oai-searchbot", verifiedHits: 100, refusedHits: 9 }])).toEqual([]);
  });

  it("stays silent below 20 verified hits", () => {
    expect(findAiBotBlocked([{ bot: "oai-searchbot", verifiedHits: 19, refusedHits: 19 }])).toEqual([]);
  });

  it("stays silent for training crawlers", () => {
    expect(
      findAiBotBlocked([
        { bot: "gptbot", verifiedHits: 100, refusedHits: 100 },
        { bot: "claudebot", verifiedHits: 100, refusedHits: 100 },
        { bot: "ccbot", verifiedHits: 100, refusedHits: 100 },
      ])
    ).toEqual([]);
  });
});

const SITE = "https://example.com/";
const SEARCHBOT_UA = "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; OAI-SearchBot/1.0; +https://openai.com/searchbot";
const CHATGPT_USER_UA = "Mozilla/5.0 (compatible; ChatGPT-User/1.0; +https://openai.com/bot)";
const GPTBOT_UA = "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.1; +https://openai.com/gptbot)";
const CLAUDE_USER_UA = "Claude-User/1.0";

function line(ip: string, path: string, ua: string, status: number): string {
  return `${ip} - - [25/Apr/2026:10:15:23 +0000] "GET ${path} HTTP/1.1" ${status} 1 "-" "${ua}"`;
}

function dnsError(code: string): Error {
  return Object.assign(new Error(`query ${code}`), { code });
}

const resolver: DnsResolver = {
  reverse: async (ip) => { if (ip === "8.8.8.8") return ["dns.google"]; throw dnsError("ENOTFOUND"); },
  resolve4: async () => [],
  resolve6: async () => [],
};

const fetcher: IpRangeFetcher = async (url) => {
  if (url === OPENAI_SEARCHBOT_RANGES) return { prefixes: [{ ipv4Prefix: "20.42.10.176/28" }] };
  if (url === OPENAI_CHATGPT_USER_RANGES) return { prefixes: [{ ipv4Prefix: "23.98.142.176/28" }] };
  if (url === OPENAI_GPTBOT_RANGES) return { prefixes: [{ ipv4Prefix: "20.15.240.64/28" }] };
  if (url === ANTHROPIC_RANGES) return { prefixes: [{ ipv4Prefix: "160.79.104.0/23" }] };
  throw new Error(`unexpected ${url}`);
};

/** `total` hits from `ip`, the first `refused` of which get `refusedStatus`. */
function hits(ip: string, ua: string, total: number, refused: number, refusedStatus = 403): string[] {
  const out: string[] = [];
  for (let i = 0; i < total; i++) out.push(line(ip, `/p${i}`, ua, i < refused ? refusedStatus : 200));
  return out;
}

async function run(lines: string[]) {
  return analyzeLogs(Readable.from(lines.join("\n") + "\n"), {
    site: SITE,
    format: "combined",
    dnsResolver: resolver,
    ipRangeFetcher: fetcher,
  });
}

const blocked = (r: Awaited<ReturnType<typeof run>>) => r.issues.filter((i) => i.code === "LOG_AI_BOT_BLOCKED");

describe("analyzeLogs LOG_AI_BOT_BLOCKED", () => {
  beforeEach(() => {
    process.env.SEO_AUDIT_CRAWLS_DIR = mkdtempSync(join(tmpdir(), "seoaudit-logs-"));
  });

  it("flags verified AI search / user bots refused on >=10% of verified hits, mixing 403/429/5xx", async () => {
    const r = await run([
      ...hits("20.42.10.180", SEARCHBOT_UA, 15, 3, 403),
      ...hits("20.42.10.181", SEARCHBOT_UA, 15, 3, 429),
      ...hits("23.98.142.180", CHATGPT_USER_UA, 20, 5, 503),
    ]);
    const issues = blocked(r);
    expect(issues).toHaveLength(1);
    expect(issues[0].severity).toBe("high");
    expect(issues[0].message).toBe(
      "Verified ChatGPT-User requests are being refused 25% of the time (5 of 20 verified hits returned 403/429/5xx). " +
        "Verified OAI-SearchBot requests are being refused 20% of the time (6 of 30 verified hits returned 403/429/5xx)."
    );
    // never print raw IPs
    expect(issues[0].message).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
    expect(issues[0].recommendation).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
  });

  it("is silent at 9% refused", async () => {
    const r = await run(hits("20.42.10.180", SEARCHBOT_UA, 100, 9, 403));
    expect(blocked(r)).toEqual([]);
  });

  it("is silent with only 19 verified hits", async () => {
    const r = await run(hits("160.79.104.10", CLAUDE_USER_UA, 19, 19, 403));
    expect(blocked(r)).toEqual([]);
  });

  it("ignores spoofed hits refused with 403", async () => {
    const r = await run([
      // 30 spoofed (outside the published range) all refused
      ...hits("6.6.6.6", SEARCHBOT_UA, 30, 30, 403),
      // 20 genuine, none refused
      ...hits("20.42.10.180", SEARCHBOT_UA, 20, 0),
    ]);
    expect(r.spoofedHits).toBe(30);
    expect(blocked(r)).toEqual([]);
  });

  it("ignores unverified hits (range list unreachable) refused with 403", async () => {
    const offline: IpRangeFetcher = async () => { throw new Error("offline"); };
    const r = await analyzeLogs(Readable.from(hits("20.42.10.180", SEARCHBOT_UA, 30, 30, 403).join("\n") + "\n"), {
      site: SITE, format: "combined", dnsResolver: resolver, ipRangeFetcher: offline,
    });
    expect(blocked(r)).toEqual([]);
  });

  it("ignores training crawlers (GPTBot) even when verified and refused", async () => {
    const r = await run(hits("20.15.240.70", GPTBOT_UA, 50, 50, 403));
    expect(r.botVerification?.find((b) => b.name === "gptbot")?.verifiedHits).toBe(50);
    expect(blocked(r)).toEqual([]);
  });
});
