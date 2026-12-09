import { describe, it, expect } from "vitest";
import { diffSiteReports } from "../src/diff.js";
import type { SiteReport } from "../src/types.js";

function fixture(overrides: Partial<SiteReport>): SiteReport {
  const base: SiteReport = {
    startUrl: "https://x/",
    infrastructure: {
      robotsTxt: { url: "", present: true, status: 200, sitemaps: [], blocksAllCrawlers: false },
      sitemap: { url: "", present: true, status: 200, urlCount: 0, knownUrls: 0, coverageLimited: false, isIndex: false },
      llmsTxt: { url: "", present: false, status: 404, isEmpty: false },
      issues: [],
    },
    summary: {
      crawledPages: 0,
      issueTotals: { high: 0, medium: 0, low: 0 },
      pagesWithNoindex: 0, pagesMissingTitle: 0, pagesMissingDescription: 0,
      internalLinksChecked: 0, pagesWithBrokenInternalLinks: 0, pagesWithRedirectingInternalLinks: 0,
      pagesWithAnchorTextIssues: 0, pagesWithFewIncomingInternalLinks: 0, orphanCandidatePages: 0,
      pagesMissingFromSitemap: 0, pagesWithHreflangIssues: 0,
      topIssues: [], duplicateTitles: [], duplicateMetaDescriptions: [],
    },
    pages: [], lighthouse: [],
  };
  return { ...base, ...overrides };
}

function page(url: string, status: number, codes: string[] = [], severity: "high" | "medium" | "low" | "info" = "medium") {
  return {
    url, finalUrl: url, status, contentType: "text/html",
    redirectChain: [],
    checks: {
      title: null, titleLength: 0, metaDescription: null, metaDescriptionLength: 0,
      canonical: null, htmlLang: null, expectedLocale: null, hreflang: [],
      robotsMeta: null, h1s: [], wordCount: 0,
      imagesTotal: 0, imagesMissingAlt: 0,
      internalLinks: 0, incomingInternalLinks: 0,
      internalLinksWithoutAnchorText: 0, internalLinksWithNonDescriptiveAnchorText: 0,
      externalLinks: 0, inSitemap: true,
      openGraph: { title: null, description: null, image: null },
      schemaTypes: [], bodyText: null,
    },
    issues: codes.map((code) => ({ code, severity, message: "", recommendation: "" })),
    discoveredLinks: [],
  };
}

describe("diffSiteReports", () => {
  it("detects added and removed pages", () => {
    const oldR = fixture({ pages: [page("https://x/a", 200), page("https://x/b", 200)] });
    const newR = fixture({ pages: [page("https://x/a", 200), page("https://x/c", 200)] });
    const diff = diffSiteReports(oldR, newR);
    expect(diff.pageSet.added).toEqual(["https://x/c"]);
    expect(diff.pageSet.removed).toEqual(["https://x/b"]);
    expect(diff.pageSet.common).toBe(1);
  });

  it("detects new and resolved issue codes", () => {
    const oldR = fixture({ pages: [page("https://x/a", 200, ["TITLE_MISSING"])] });
    const newR = fixture({ pages: [page("https://x/a", 200, ["IMAGES_MISSING_ALT"])] });
    const diff = diffSiteReports(oldR, newR);
    expect(diff.issuesByCode.new.map((d) => d.code)).toEqual(["IMAGES_MISSING_ALT"]);
    expect(diff.issuesByCode.resolved.map((d) => d.code)).toEqual(["TITLE_MISSING"]);
  });

  it("detects increased and decreased counts", () => {
    const oldR = fixture({ pages: [page("https://x/a", 200, ["X"]), page("https://x/b", 200, ["Y", "Y"])] });
    const newR = fixture({ pages: [page("https://x/a", 200, ["X", "X", "X"]), page("https://x/b", 200, ["Y"])] });
    const diff = diffSiteReports(oldR, newR);
    expect(diff.issuesByCode.increased.map((d) => d.code)).toEqual(["X"]);
    expect(diff.issuesByCode.decreased.map((d) => d.code)).toEqual(["Y"]);
  });

  it("computes severity deltas from issue instances, not summary totals", () => {
    const oldR = fixture({
      pages: [page("https://x/a", 200, ["H1", "H2", "H3"], "high"), page("https://x/b", 200, ["M"])],
      summary: { ...fixture({}).summary, issueTotals: { high: 99, medium: 99, low: 99 } },
    });
    const newR = fixture({
      pages: [page("https://x/a", 200, ["H1", "H2", "H3", "H4", "H5"], "high"), page("https://x/b", 200, [])],
    });
    const diff = diffSiteReports(oldR, newR);
    expect(diff.severityDelta).toEqual({ high: 2, medium: -1, low: 0 });
    expect(diff.bySeverity.high).toEqual({ new: 2, resolved: 0, persisting: 3 });
    expect(diff.bySeverity.medium).toEqual({ new: 0, resolved: 1, persisting: 0 });
  });

  it("detects status code changes on common pages", () => {
    const oldR = fixture({ pages: [page("https://x/a", 200), page("https://x/b", 200)] });
    const newR = fixture({ pages: [page("https://x/a", 404), page("https://x/b", 200)] });
    const diff = diffSiteReports(oldR, newR);
    expect(diff.statusChanges).toEqual([{ url: "https://x/a", oldStatus: 200, newStatus: 404 }]);
  });

  it("returns empty deltas for identical reports", () => {
    const sameR = fixture({ pages: [page("https://x/a", 200, ["X"])] });
    const diff = diffSiteReports(sameR, sameR);
    expect(diff.issuesByCode.new).toEqual([]);
    expect(diff.issuesByCode.resolved).toEqual([]);
    expect(diff.issuesByCode.increased).toEqual([]);
    expect(diff.issuesByCode.decreased).toEqual([]);
    expect(diff.pageSet.added).toEqual([]);
    expect(diff.pageSet.removed).toEqual([]);
    expect(diff.statusChanges).toEqual([]);
  });
});

import { renderDiffText, renderDiffJson } from "../src/diff.js";

describe("renderDiffText", () => {
  it("highlights regressions with - and improvements with +", () => {
    const oldR = fixture({ pages: [page("https://x/a", 200, ["FOO"], "high")] });
    const newR = fixture({ pages: [page("https://x/a", 200, ["FOO", "FOO", "BAR"], "high")] });
    const diff = diffSiteReports(oldR, newR);
    const text = renderDiffText(diff);
    expect(text).toContain("New issues");
    expect(text).toContain("BAR");
    expect(text).toContain("[high] FOO — https://x/a");
    expect(text).toMatch(/high:\s+\+2 \/ -0 \/ 1/);
  });

  it("reports a healthy diff cleanly", () => {
    const sameR = fixture({});
    const diff = diffSiteReports(sameR, sameR);
    const text = renderDiffText(diff);
    expect(text).toContain("No regressions");
  });
});

describe("renderDiffJson", () => {
  it("returns a valid JSON string round-trippable to the diff", () => {
    const oldR = fixture({});
    const newR = fixture({ pages: [page("https://x/new", 200)] });
    const diff = diffSiteReports(oldR, newR);
    const json = renderDiffJson(diff);
    expect(JSON.parse(json)).toEqual(diff);
  });
});

import { countNewAtOrAbove, evaluateFailOn, failOnSeverities } from "../src/diff.js";

describe("evaluateFailOn", () => {
  const highOn = (codes: string[]) => fixture({ pages: [page("https://x/a", 200, codes, "high")] });

  it("does not fail when previous is null (first run)", () => {
    const decision = evaluateFailOn(highOn(["A", "B"]), null, "high");
    expect(decision.shouldFail).toBe(false);
    expect(decision.reason).toMatch(/skipping/i);
    expect(decision.delta).toBe(0);
  });

  it("does not fail on pre-existing issues", () => {
    const decision = evaluateFailOn(highOn(["A", "B"]), highOn(["A", "B"]), "high");
    expect(decision.shouldFail).toBe(false);
    expect(decision.delta).toBe(0);
  });

  it("fails on new instances (regression)", () => {
    const decision = evaluateFailOn(highOn(["A", "B", "C", "D"]), highOn(["A"]), "high");
    expect(decision.shouldFail).toBe(true);
    expect(decision.delta).toBe(3);
    expect(decision.reason).toMatch(/3 new high/i);
  });

  it("does not fail on improvements", () => {
    const decision = evaluateFailOn(highOn(["A"]), highOn(["A", "B", "C"]), "high");
    expect(decision.shouldFail).toBe(false);
    expect(decision.delta).toBe(0);
  });

  it("fails when a new instance appears even if another one was resolved (same count)", () => {
    const decision = evaluateFailOn(highOn(["B"]), highOn(["A"]), "high");
    expect(decision.shouldFail).toBe(true);
    expect(decision.delta).toBe(1);
  });

  it("counts severities at or above the threshold", () => {
    const prev = fixture({ pages: [page("https://x/a", 200, [])] });
    const cur = fixture({ pages: [page("https://x/a", 200, ["H"], "high")] });
    expect(evaluateFailOn(cur, prev, "medium").shouldFail).toBe(true);
    expect(evaluateFailOn(cur, prev, "low").shouldFail).toBe(true);
    const curLow = fixture({ pages: [page("https://x/a", 200, ["L"], "low")] });
    expect(evaluateFailOn(curLow, prev, "medium").shouldFail).toBe(false);
  });

  it("never counts info findings, whatever the threshold", () => {
    const prev = fixture({ pages: [page("https://x/a", 200, [])] });
    const curInfo = fixture({ pages: [page("https://x/a", 200, ["LLMSTXT_MISSING", "URL_REDIRECTS_OFFSITE"], "info")] });
    expect(evaluateFailOn(curInfo, prev, "low").shouldFail).toBe(false);
    expect(evaluateFailOn(curInfo, prev, "info").shouldFail).toBe(false);
    const diff = diffSiteReports(prev, curInfo);
    expect(diff.bySeverity.info.new).toBe(2);
    expect(countNewAtOrAbove(diff, "low")).toBe(0);
    expect(countNewAtOrAbove(diff, "info")).toBe(0);
    expect(failOnSeverities("info")).toEqual(["high", "medium", "low"]);
    expect(failOnSeverities("low")).toEqual(["high", "medium", "low"]);
  });
});

describe("diffSiteReports: identities, infrastructure and coverage", () => {
  const infra = (codes: Array<[string, "high" | "medium" | "low"]>) => ({
    ...fixture({}).infrastructure,
    issues: codes.map(([code, severity]) => ({ code, severity, message: "", recommendation: "" })),
  });

  it("treats a site-level infrastructure issue as a new instance (text and fail-on agree)", () => {
    const oldR = fixture({ pages: [page("https://x/a", 200)] });
    const newR = fixture({ pages: [page("https://x/a", 200)], infrastructure: infra([["ROBOTS_MISSING", "high"]]) });
    const diff = diffSiteReports(oldR, newR);
    expect(diff.issues.new).toEqual([
      { scope: "site", url: null, code: "ROBOTS_MISSING", severity: "high", count: 1 },
    ]);
    const text = renderDiffText(diff);
    expect(text).not.toMatch(/equivalent/);
    expect(text).toContain("ROBOTS_MISSING");
    expect(evaluateFailOn(newR, oldR, "high").shouldFail).toBe(true);
  });

  it("identifies page issues by (url, code): moving an issue is one new + one resolved", () => {
    const oldR = fixture({ pages: [page("https://x/a", 200, ["T"]), page("https://x/b", 200)] });
    const newR = fixture({ pages: [page("https://x/a", 200), page("https://x/b", 200, ["T"])] });
    const diff = diffSiteReports(oldR, newR);
    expect(diff.issues.new.map((d) => d.url)).toEqual(["https://x/b"]);
    expect(diff.issues.resolved.map((d) => d.url)).toEqual(["https://x/a"]);
    expect(diff.issuesByCode.unchanged.map((d) => d.code)).toEqual(["T"]);
  });

  it("reports coverage and flags issues on newly crawled pages", () => {
    const oldR = fixture({ pages: [page("https://x/a", 200)], summary: { ...fixture({}).summary, crawledPages: 1 } });
    const newR = fixture({
      pages: [page("https://x/a", 200), page("https://x/new", 200, ["T"])],
      summary: { ...fixture({}).summary, crawledPages: 2 },
    });
    const diff = diffSiteReports(oldR, newR);
    expect(diff.coverage).toMatchObject({ oldPagesCrawled: 1, newPagesCrawled: 2, scopeChanged: false });
    expect(diff.issues.new[0]).toMatchObject({ url: "https://x/new", onAddedPage: true });
    expect(diff.coverage.warnings.join(" ")).toMatch(/coverage differs/);
    expect(renderDiffText(diff)).toContain("Pages crawled: 1 → 2");
  });

  it("warns when start URLs or persisted scopes differ", () => {
    const a = fixture({ startUrl: "https://x.test/" });
    const b = fixture({ startUrl: "https://x.test/blog" });
    expect(diffSiteReports(a, b).coverage.scopeChanged).toBe(true);

    const scope = {
      startUrl: "x.test/", includePathPatterns: [], excludePathPatterns: [], maxPages: 10,
      fullSitemap: false, sampleSitemap: false, seedSitemap: true, render: false,
    };
    const d = diffSiteReports(a, a, { oldScope: scope, newScope: { ...scope, maxPages: 50, render: true } });
    expect(d.coverage.scopeChanged).toBe(true);
    expect(d.coverage.scopeDifferences).toEqual(["maxPages", "render"]);
    expect(renderDiffText(d)).toMatch(/Warning: Crawl scope options differ \(maxPages, render\)/);
  });
});
