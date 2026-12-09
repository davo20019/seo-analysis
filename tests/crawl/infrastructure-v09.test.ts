import { describe, expect, it } from "vitest";

import { inspectInfrastructure } from "../../src/crawl/infrastructure.js";
import { withSite } from "../helpers/site-server.js";

const OPTS = { retries: 0, timeoutMs: 2000, userAgent: "test-agent" };
const codes = (issues: Array<{ code: string }>) => issues.map((i) => i.code);

describe("robots.txt handling (C16)", () => {
  it("reports 5xx as ROBOTS_TXT_SERVER_ERROR after one retry, not ROBOTS_MISSING", async () => {
    let hits = 0;
    await withSite({
      "/robots.txt": (_req, res) => {
        hits += 1;
        res.statusCode = 503;
        res.end("down");
      },
    }, async (origin) => {
      const result = await inspectInfrastructure(`${origin}/`, OPTS, false, 0, { robotsRetryDelayMs: 1 });
      const issue = result.report.issues.find((i) => i.code === "ROBOTS_TXT_SERVER_ERROR");
      expect(issue?.severity).toBe("high");
      expect(issue?.message).toMatch(/503/);
      expect(codes(result.report.issues)).not.toContain("ROBOTS_MISSING");
      expect(hits).toBe(2);
    });
  });

  it("does not report a server error when the retry succeeds", async () => {
    let hits = 0;
    await withSite({
      "/robots.txt": (_req, res) => {
        hits += 1;
        res.statusCode = hits === 1 ? 429 : 200;
        res.setHeader("content-type", "text/plain");
        res.end("User-agent: *\nAllow: /\nSitemap: http://x.test/s.xml\n");
      },
    }, async (origin) => {
      const result = await inspectInfrastructure(`${origin}/`, OPTS, false, 0, { robotsRetryDelayMs: 1 });
      expect(codes(result.report.issues)).not.toContain("ROBOTS_TXT_SERVER_ERROR");
      expect(result.report.robotsTxt.present).toBe(true);
    });
  });

  it("keeps 404 as ROBOTS_MISSING", async () => {
    await withSite({}, async (origin) => {
      const result = await inspectInfrastructure(`${origin}/`, OPTS, false, 0, { robotsRetryDelayMs: 1 });
      expect(codes(result.report.issues)).toContain("ROBOTS_MISSING");
      expect(codes(result.report.issues)).not.toContain("ROBOTS_TXT_SERVER_ERROR");
    });
  });

  it("parses only the first 500 KiB and notes ROBOTS_TXT_TRUNCATED", async () => {
    const filler = `# ${"x".repeat(100)}\n`.repeat(5200);
    await withSite({
      "/robots.txt": { headers: { "content-type": "text/plain" }, body: `User-agent: *\nAllow: /\nSitemap: http://x.test/s.xml\n${filler}User-agent: *\nDisallow: /\n` },
    }, async (origin) => {
      const result = await inspectInfrastructure(`${origin}/`, OPTS, false, 0, { robotsRetryDelayMs: 1 });
      expect(result.report.issues.find((i) => i.code === "ROBOTS_TXT_TRUNCATED")?.severity).toBe("low");
      expect(result.report.robotsTxt.blocksAllCrawlers).toBe(false);
    });
  });
});

describe("llms.txt handling (C9)", () => {
  it("does not mention a missing llms.txt in a default audit", async () => {
    await withSite({}, async (origin) => {
      const result = await inspectInfrastructure(`${origin}/`, OPTS, false, 0, { robotsRetryDelayMs: 1 });
      expect(codes(result.report.issues).filter((c) => c.startsWith("LLMSTXT"))).toEqual([]);
    });
  });

  it("notes a missing llms.txt as info under agent readiness, with neutral copy", async () => {
    await withSite({}, async (origin) => {
      const result = await inspectInfrastructure(`${origin}/`, OPTS, false, 0, { robotsRetryDelayMs: 1, agentReadiness: true });
      const issue = result.report.issues.find((i) => i.code === "LLMSTXT_MISSING");
      expect(issue?.severity).toBe("info");
      expect(issue?.message).toMatch(/Google Search doesn't use llms\.txt/);
    });
  });

  it("treats a 5xx llms.txt as an error under agent readiness", async () => {
    await withSite({ "/llms.txt": { status: 500, body: "boom" } }, async (origin) => {
      const result = await inspectInfrastructure(`${origin}/`, OPTS, false, 0, { robotsRetryDelayMs: 1, agentReadiness: true });
      expect(result.report.issues.find((i) => i.code === "LLMSTXT_UNREACHABLE")?.severity).toBe("low");
      expect(codes(result.report.issues)).not.toContain("LLMSTXT_MISSING");
    });
  });
});
