import { describe, expect, it } from "vitest";

import { renderHtmlReport, renderLogAnalysisReport, safeHref } from "../src/report.js";
import type { LogAnalysisReport, SiteReport } from "../src/types.js";

describe("safeHref", () => {
  it("allows only absolute http(s) URLs", () => {
    expect(safeHref("https://example.com/a?b=1&c=2")).toBe("https://example.com/a?b=1&amp;c=2");
    expect(safeHref("http://example.com/")).toBe("http://example.com/");
    expect(safeHref("javascript:alert(1)")).toBeNull();
    expect(safeHref(" JavaScript:alert(1)")).toBeNull();
    expect(safeHref("data:text/html,<script>")).toBeNull();
    expect(safeHref("/relative")).toBeNull();
    expect(safeHref("not a url")).toBeNull();
  });
});

const EVIL = "javascript:alert(document.domain)";

describe("HTML reports never emit non-http hrefs", () => {
  it("log analysis report renders hostile URLs as text", () => {
    const report = {
      source: "x.log", format: "combined",
      timeWindow: { earliest: "", latest: "", durationHours: 0 },
      baselineCrawl: null, totalLines: 1, parseErrors: 0, spoofedHits: 0, unverifiedBotHits: 0,
      bots: [],
      orphans: [{ url: EVIL, hits: 1, bots: ["Googlebot"] }],
      stalePriorities: [{ url: EVIL, pageRank: 0.1, daysSinceLastCrawl: null, hitsInWindow: 0 }],
      statusMismatches: [{ url: EVIL, crawlStatus: 200, worstStatus: 500, hits: 1 }],
      issues: [],
    } as unknown as LogAnalysisReport;
    const html = renderLogAnalysisReport(report);
    expect(html).not.toMatch(/href="javascript:/i);
    expect(html).toContain("javascript:alert(document.domain)");
  });

  it("site report renders hostile page URLs as text", () => {
    const page = {
      url: EVIL, finalUrl: EVIL, status: 200, redirectChain: [],
      checks: { title: "t" },
      issues: [{ code: "X", severity: "high", message: "m", recommendation: "r" }],
    };
    const fixture = {
      startUrl: "https://example.com/",
      infrastructure: { issues: [] },
      summary: {
        crawledPages: 1, issueTotals: { high: 1, medium: 0, low: 0 }, internalLinksChecked: 0,
        pagesWithBrokenInternalLinks: 0, orphanCandidatePages: 0, pagesWithHreflangIssues: 0,
        topIssues: [{ code: "X", count: 1 }],
      },
      pages: [page],
      lighthouse: [],
      linkGraph: { pagesAnalyzed: 2, edges: 1, damping: 0.85, iterations: 10, topPages: [{ url: EVIL, pageRank: 1, wordCount: 1, incomingInternalLinks: 0 }], underLinkedImportantPages: [] },
    } as unknown as SiteReport;
    const html = renderHtmlReport(fixture);
    expect(html).toContain("javascript:alert(document.domain)");
    expect(html).not.toMatch(/href="javascript:/i);
  });
});
