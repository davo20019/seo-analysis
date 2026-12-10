import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";

import { analyzeLogs } from "../../src/logs/index.js";
import { parseLine } from "../../src/logs/parse.js";

const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

function line(path: string, referer: string, ua = CHROME, method = "GET"): string {
  return `203.0.113.7 - - [08/Dec/2026:10:00:00 +0000] "${method} ${path} HTTP/1.1" 200 512 "${referer}" "${ua}"`;
}

describe("log referer parsing", () => {
  it("keeps the referer for combined, Cloudflare and JSON lines and drops '-'", () => {
    expect(parseLine(line("/a", "https://chatgpt.com/"), "combined")?.referer).toBe("https://chatgpt.com/");
    expect(parseLine(line("/a", "-"), "combined")?.referer).toBeUndefined();
    expect(parseLine(JSON.stringify({ ClientIP: "1.1.1.1", EdgeStartTimestamp: "2026-12-08T10:00:00Z", ClientRequestMethod: "GET", ClientRequestURI: "/a", EdgeResponseStatus: 200, ClientRequestUserAgent: CHROME, ClientRequestReferer: "https://claude.ai/" }), "cloudflare")?.referer).toBe("https://claude.ai/");
    expect(parseLine(JSON.stringify({ ip: "1.1.1.1", timestamp: "2026-12-08T10:00:00Z", method: "GET", url: "/a", status: 200, userAgent: CHROME, referrer: "https://www.perplexity.ai/" }), "json")?.referer).toBe("https://www.perplexity.ai/");
  });
});

describe("analyzeLogs aiReferrals", () => {
  it("counts human page visits referred by AI assistants", async () => {
    const log = [
      line("/guide", "https://chatgpt.com/"),
      line("/guide?utm_source=chatgpt.com", "https://chatgpt.com/"),
      line("/pricing", "https://www.perplexity.ai/search/x"),
      line("/pricing", "https://www.google.com/"),
      line("/app.js", "https://chatgpt.com/"),
      line("/guide", "https://chatgpt.com/", "python-requests/2.31"),
      line("/guide", "https://chatgpt.com/", CHROME, "POST"),
      line("/guide", "https://claude.ai/", "Mozilla/5.0 (compatible; GPTBot/1.2; +https://openai.com/gptbot)"),
    ].join("\n") + "\n";
    const r = await analyzeLogs(Readable.from(log), { site: "https://example.com", format: "combined", verifyBots: false });
    expect(r.aiReferrals).toEqual({
      visits: 3,
      bySource: { chatgpt: 2, perplexity: 1 },
      topPages: [
        // resolveLogUrl drops tracking parameters, so both /guide visits count together.
        { url: "https://example.com/guide", visits: 2 },
        { url: "https://example.com/pricing", visits: 1 },
      ],
    });
  });
});
