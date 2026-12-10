import { describe, expect, it } from "vitest";

import { findPage, pageDetail, renderPageAgent, similarPages } from "../src/commands/page.js";
import type { PageReport, SiteReport } from "../src/types.js";

const page = (url: string, finalUrl = url): PageReport =>
  ({
    url,
    finalUrl,
    status: 200,
    contentType: "text/html",
    issues: [{ code: "TITLE_MISSING", severity: "high", message: "No <title>.", recommendation: "" }],
    checks: { title: null, titleLength: 0, h1s: ["Hi"], wordCount: 120, schemaTypes: ["Article"] },
    discoveredLinks: [],
  }) as unknown as PageReport;

const report = {
  startUrl: "https://x.test/",
  pages: [page("https://x.test/", "https://www.x.test/en"), page("https://www.x.test/en/blog")],
} as unknown as SiteReport;

describe("get_page lookup", () => {
  it("finds a page by URL (requested or final, trailing slash ignored) or by path on any crawled origin", () => {
    expect(findPage(report, "https://x.test/")?.finalUrl).toBe("https://www.x.test/en");
    expect(findPage(report, "https://www.x.test/en/")?.finalUrl).toBe("https://www.x.test/en");
    expect(findPage(report, "/en/blog")?.finalUrl).toBe("https://www.x.test/en/blog");
    expect(findPage(report, "/nope")).toBeNull();
    expect(similarPages(report, "/en/blo")).toEqual(["https://www.x.test/en/blog"]);
  });

  it("renders the page's checks and issues with the catalog fix", () => {
    const d = pageDetail(report, findPage(report, "/en/blog")!);
    expect(d).toMatchObject({ status: 200, title: null, wordCount: 120, schemaTypes: ["Article"] });
    expect(d.issues[0]).toMatchObject({ code: "TITLE_MISSING", severity: "high", message: "No <title>." });
    expect(d.issues[0].fix.length).toBeGreaterThan(0);
    const text = renderPageAgent(d);
    expect(text).toMatch(/^PAGE https:\/\/www\.x\.test\/en\/blog$/m);
    expect(text).toMatch(/ISSUE TITLE_MISSING severity=high/);
    expect(text.trimEnd()).toMatch(/END$/);
  });
});
