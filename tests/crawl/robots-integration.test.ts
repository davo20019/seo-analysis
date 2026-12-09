import { describe, expect, it } from "vitest";

import { analyzeSite } from "../../src/analyzer.js";
import { FAST, html, withSite } from "../helpers/site-server.js";

describe("robots.txt integration", () => {
  it("checks the start page against robots.txt", async () => {
    await withSite({
      "/robots.txt": { headers: { "content-type": "text/plain" }, body: "User-agent: *\n\nDisallow: /\n" },
      "/": { body: html("<p>home</p>") },
    }, async (origin) => {
      const report = await analyzeSite(origin, { ...FAST, maxPages: 1 });
      const codes = report.pages[0].issues.map((issue) => issue.code);
      expect(codes).toContain("ROBOTS_DISALLOWS_URL");
      expect(report.infrastructure.robotsTxt.blocksAllCrawlers).toBe(true);
    });
  });

  it("applies wildcard rules to crawled pages", async () => {
    await withSite({
      "/robots.txt": { headers: { "content-type": "text/plain" }, body: "User-agent: *\nDisallow: /*.php$\n" },
      "/": { body: html('<a href="/a.php">a</a> <a href="/b">b</a>') },
      "/a.php": { body: html("<p>a</p>") },
      "/b": { body: html("<p>b</p>") },
    }, async (origin) => {
      const report = await analyzeSite(origin, { ...FAST, maxPages: 3, concurrency: 1 });
      const byPath = new Map(report.pages.map((page) => [new URL(page.finalUrl).pathname, page]));
      expect(byPath.get("/a.php")?.issues.map((i) => i.code)).toContain("ROBOTS_DISALLOWS_URL");
      expect(byPath.get("/b")?.issues.map((i) => i.code)).not.toContain("ROBOTS_DISALLOWS_URL");
      expect(byPath.get("/")?.issues.map((i) => i.code)).not.toContain("ROBOTS_DISALLOWS_URL");
    });
  });
});
