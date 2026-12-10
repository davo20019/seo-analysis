import { describe, expect, it } from "vitest";

import { applySearchTrafficPageIssues, checkUncrawledTrafficUrls, type SearchDataInput } from "../../src/checks/search-data-checks.js";
import { aiReferrerSource, aiSessionSource } from "../../src/checks/ai-referrers.js";
import { indexByCanonicalUrl } from "../../src/enrichment/url-match.js";
import { mergeGscMetrics } from "../../src/enrichment/gsc.js";
import { createEmptyChecks, makeIssue } from "../../src/crawl/util.js";
import type { GscPageMetrics, Issue, PageReport } from "../../src/types.js";

function page(path: string, opts: { status?: number; issues?: Issue[]; clicks?: number; impressions?: number; sessions?: number; from?: string } = {}): PageReport {
  const url = `https://a.test${path}`;
  const p: PageReport = {
    url: opts.from ? `https://a.test${opts.from}` : url,
    finalUrl: url,
    status: opts.status ?? 200,
    contentType: "text/html",
    redirectChain: opts.from ? [{ fromUrl: `https://a.test${opts.from}`, toUrl: url, status: 301 }] : [],
    checks: createEmptyChecks(),
    issues: opts.issues ?? [],
    discoveredLinks: [],
  };
  if (opts.clicks !== undefined || opts.impressions !== undefined) {
    p.metrics = { gsc: { clicks: opts.clicks ?? 0, impressions: opts.impressions ?? 0, ctr: 0, position: 5 } };
  }
  if (opts.sessions !== undefined) {
    p.metrics = { ...(p.metrics ?? {}), ga4: { sessions: opts.sessions, screenPageViews: 0, totalUsers: 0, engagementRate: 0 } };
  }
  return p;
}

const gscMap = (rows: Array<[string, number, number]>) =>
  indexByCanonicalUrl<GscPageMetrics>(rows.map(([u, clicks, impressions]) => [`https://a.test${u}`, { clicks, impressions, ctr: 0, position: 3 }]), mergeGscMetrics);

function input(pages: PageReport[], extra: Partial<SearchDataInput> = {}): SearchDataInput {
  return {
    pages,
    redirectSources: [],
    isCandidate: (u) => u.startsWith("https://a.test/"),
    crawlComplete: true,
    fetcher: null,
    ...extra,
  };
}

describe("applySearchTrafficPageIssues", () => {
  it("flags noindex and broken pages that have traffic, with severity by clicks", () => {
    const noindex = page("/old-guide", { clicks: 12, impressions: 300, issues: [makeIssue("ROBOTS_NOINDEX", "high", "", "")] });
    const impressionsOnly = page("/tag/x", { impressions: 40, issues: [makeIssue("ROBOTS_NOINDEX", "high", "", "")] });
    const broken = page("/gone", { status: 404, sessions: 7 });
    const quietBroken = page("/never", { status: 404 });
    const healthy = page("/fine", { clicks: 99 });
    applySearchTrafficPageIssues(input([noindex, impressionsOnly, broken, quietBroken, healthy]));
    expect(noindex.issues.map((i) => [i.code, i.severity])).toContainEqual(["SEARCH_TRAFFIC_PAGE_NOINDEX", "high"]);
    expect(impressionsOnly.issues.map((i) => [i.code, i.severity])).toContainEqual(["SEARCH_TRAFFIC_PAGE_NOINDEX", "medium"]);
    expect(broken.issues.map((i) => [i.code, i.severity])).toEqual([["SEARCH_TRAFFIC_PAGE_BROKEN", "high"]]);
    expect(broken.issues[0].message).toContain("7 GA4 sessions");
    expect(quietBroken.issues).toEqual([]);
    expect(healthy.issues).toEqual([]);
  });

  it("notes redirected URLs that still get clicks on the page they lead to (info)", () => {
    const target = page("/new", { from: "/old" });
    applySearchTrafficPageIssues(input([target], { gsc: gscMap([["/old", 5, 50], ["/new", 3, 30]]) }));
    expect(target.issues.map((i) => [i.code, i.severity])).toEqual([["SEARCH_TRAFFIC_PAGE_REDIRECTS", "info"]]);
    expect(target.issues[0].message).toContain("https://a.test/old (5 clicks, HTTP 301)");
  });
});

describe("checkUncrawledTrafficUrls", () => {
  const crawled = [page("/"), page("/blog/"), page("/pricing")];

  it("lists uncrawled same-site URLs with traffic and ignores crawled, parameter and slash variants", async () => {
    const { issues, report } = await checkUncrawledTrafficUrls(input(crawled, {
      gsc: gscMap([["/blog", 9, 90], ["/pricing?ref=x", 4, 10], ["/lost-page", 20, 500], ["/other", 0, 15]]),
      crawlComplete: false,
    }));
    expect(issues).toEqual([]);
    expect(report.crawlComplete).toBe(false);
    expect(report.uncrawledWithTraffic.map((u) => [u.url, u.clicks, u.status])).toEqual([
      ["https://a.test/lost-page", 20, null],
      ["https://a.test/other", 0, null],
    ]);
  });

  it("fetches clicked URLs: errors are always reported, orphans only after a complete crawl", async () => {
    const fetched: string[] = [];
    const fetcher = async (url: string) => {
      fetched.push(url);
      if (url.endsWith("/deleted")) return { status: 404, finalUrl: url, text: "", headers: {}, contentType: "text/html" };
      if (url.endsWith("/moved")) return { status: 200, finalUrl: "https://a.test/blog/", text: "", headers: {}, contentType: "text/html" };
      if (url.endsWith("/hidden")) return { status: 200, finalUrl: url, text: '<meta name="robots" content="noindex">', headers: {}, contentType: "text/html" };
      return { status: 200, finalUrl: url, text: "<title>x</title>", headers: {}, contentType: "text/html" };
    };
    const gsc = gscMap([["/deleted", 30, 900], ["/moved", 10, 100], ["/hidden", 8, 50], ["/orphan", 5, 40], ["/impressions-only", 0, 99]]);

    const complete = await checkUncrawledTrafficUrls(input(crawled, { gsc, fetcher }));
    expect(fetched).not.toContain("https://a.test/impressions-only");
    expect(complete.report.fetched).toBe(4);
    expect(complete.issues.map((i) => [i.code, i.severity])).toEqual([
      ["SEARCH_TRAFFIC_UNCRAWLED_BROKEN", "high"],
      ["SEARCH_TRAFFIC_ORPHAN", "medium"],
    ]);
    expect(complete.issues[0].message).toContain("https://a.test/deleted (HTTP 404, 30 clicks)");
    expect(complete.issues[1].message).toContain("https://a.test/orphan (5 clicks)");
    expect(complete.issues[1].message).not.toMatch(/moved|hidden/);

    const capped = await checkUncrawledTrafficUrls(input(crawled, { gsc, fetcher, crawlComplete: false }));
    expect(capped.issues.map((i) => i.code)).toEqual(["SEARCH_TRAFFIC_UNCRAWLED_BROKEN"]);
  });
});

describe("AI referrer sources", () => {
  it("maps referrer hosts and GA4 session sources to assistant names", () => {
    expect(aiReferrerSource("https://chatgpt.com/")).toBe("chatgpt");
    expect(aiReferrerSource("https://www.perplexity.ai/search?q=x")).toBe("perplexity");
    expect(aiReferrerSource("claude.ai")).toBe("claude");
    expect(aiReferrerSource("https://www.google.com/")).toBeNull();
    expect(aiReferrerSource("https://notchatgpt.com/")).toBeNull();
    expect(aiSessionSource("copilot.microsoft.com")).toBe("copilot");
    expect(aiSessionSource("perplexity")).toBe("perplexity");
    expect(aiSessionSource("google")).toBeNull();
  });
});
