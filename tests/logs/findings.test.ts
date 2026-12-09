import { describe, expect, it } from "vitest";
import {
  findOrphans,
  findStalePriorities,
  findStatusMismatches,
} from "../../src/logs/findings.js";
import type { AggResult, UrlAgg } from "../../src/logs/aggregate.js";
import type { SiteReport } from "../../src/types.js";

function urlAgg(over: Partial<UrlAgg>): UrlAgg {
  return {
    hits: 1,
    bots: new Set(["googlebot"]),
    statusCounts: new Map([[200, over.hits ?? 1]]),
    firstSeen: "2026-04-25T10:00:00Z",
    lastSeen: "2026-04-25T10:00:00Z",
    ...over
  };
}

function aggOf(urls: Record<string, UrlAgg>): AggResult {
  return {
    urls: new Map(Object.entries(urls)),
    bots: [],
    timeWindow: { earliest: "2026-04-25T00:00:00Z", latest: "2026-04-26T00:00:00Z", durationHours: 24 },
  };
}

function crawlOf(pages: Array<{ url: string; status?: number; pageRank?: number }>): SiteReport {
  return {
    startUrl: "https://example.com/",
    pages: pages.map((p) => ({
      url: p.url,
      finalUrl: p.url,
      status: p.status ?? 200,
      contentType: "text/html",
      redirectChain: [],
      checks: {} as never,
      issues: [],
      discoveredLinks: [],
      ...(p.pageRank !== undefined ? { linkGraph: { pageRank: p.pageRank, incomingInternalLinks: 0, outgoingInternalLinks: 0, wordCount: 0 } } : {}),
    })),
    summary: {} as never,
    infrastructure: {} as never,
    lighthouse: [],
  } as unknown as SiteReport;
}

describe("findOrphans", () => {
  it("returns URLs in agg not in crawl", () => {
    const agg = aggOf({
      "https://example.com/in":  urlAgg({ hits: 5 }),
      "https://example.com/out": urlAgg({ hits: 3 }),
    });
    const crawl = crawlOf([{ url: "https://example.com/in" }]);
    const out = findOrphans(agg, crawl, true);
    expect(out.findings.map((f) => f.url)).toEqual(["https://example.com/out"]);
    expect(out.issues).toHaveLength(1);
    expect(out.issues[0].code).toBe("LOG_ORPHAN_PAGE");
    expect(out.issues[0].severity).toBe("low");
  });

  it("ranks by hit count descending and caps at 200", () => {
    const urls: Record<string, UrlAgg> = {};
    for (let i = 0; i < 250; i++) {
      urls[`https://example.com/p${i}`] = urlAgg({ hits: i });
    }
    const out = findOrphans(aggOf(urls), crawlOf([]), true);
    expect(out.findings).toHaveLength(200);
    expect(out.findings[0].hits).toBe(249);
  });
});

describe("findStalePriorities", () => {
  it("flags top-PageRank URLs not seen in window", () => {
    const crawl = crawlOf([
      { url: "https://example.com/hot",  pageRank: 0.5 },
      { url: "https://example.com/cold", pageRank: 0.4 },
    ]);
    const agg = aggOf({
      "https://example.com/hot": urlAgg({ lastSeen: "2026-04-25T10:00:00Z" }),
    });
    const out = findStalePriorities(agg, crawl, "2026-04-26T00:00:00Z");
    expect(out.findings).toHaveLength(1);
    expect(out.findings[0]).toMatchObject({
      url: "https://example.com/cold",
      daysSinceLastCrawl: null,
    });
    expect(out.issues[0].code).toBe("LOG_STALE_PRIORITY_PAGE");
  });

  it("flags URLs whose last visit is > 30 days before window end", () => {
    const crawl = crawlOf([{ url: "https://example.com/old", pageRank: 0.5 }]);
    const agg = aggOf({
      "https://example.com/old": urlAgg({ lastSeen: "2026-02-01T00:00:00Z" }),
    });
    const out = findStalePriorities(agg, crawl, "2026-04-26T00:00:00Z");
    expect(out.findings).toHaveLength(1);
    expect(out.findings[0].daysSinceLastCrawl).toBeGreaterThan(30);
  });

  it("does NOT flag freshly-crawled top URLs", () => {
    const crawl = crawlOf([{ url: "https://example.com/fresh", pageRank: 0.5 }]);
    const agg = aggOf({
      "https://example.com/fresh": urlAgg({ lastSeen: "2026-04-25T23:00:00Z" }),
    });
    const out = findStalePriorities(agg, crawl, "2026-04-26T00:00:00Z");
    expect(out.findings).toHaveLength(0);
    expect(out.issues).toHaveLength(0);
  });
});

describe("findStatusMismatches", () => {
  it("flags 200-in-crawl with 5xx in logs", () => {
    const agg = aggOf({
      "https://example.com/x": urlAgg({
        hits: 4,
        statusCounts: new Map([[200, 1], [503, 3]]),
      }),
    });
    const crawl = crawlOf([{ url: "https://example.com/x", status: 200 }]);
    const out = findStatusMismatches(agg, crawl);
    expect(out.findings).toHaveLength(1);
    expect(out.findings[0]).toMatchObject({
      url: "https://example.com/x",
      crawlStatus: 200,
      worstStatus: 503,
    });
    expect(out.issues[0].code).toBe("LOG_STATUS_MISMATCH");
  });

  it("does NOT flag URLs with only 200s in logs", () => {
    const agg = aggOf({
      "https://example.com/x": urlAgg({ statusCounts: new Map([[200, 5]]) }),
    });
    const crawl = crawlOf([{ url: "https://example.com/x", status: 200 }]);
    const out = findStatusMismatches(agg, crawl);
    expect(out.findings).toHaveLength(0);
  });

  it("does NOT flag URLs that crawled non-200", () => {
    const agg = aggOf({
      "https://example.com/x": urlAgg({ statusCounts: new Map([[503, 3]]) }),
    });
    const crawl = crawlOf([{ url: "https://example.com/x", status: 404 }]);
    const out = findStatusMismatches(agg, crawl);
    expect(out.findings).toHaveLength(0);
  });
});

describe("log/crawl join normalization", () => {
  it("does not report non-page resources, non-2xx hits or tracking-param variants as orphans", () => {
    const agg = aggOf({
      "https://example.com/robots.txt": urlAgg({ hits: 50 }),
      "https://example.com/sitemap.xml": urlAgg({ hits: 40 }),
      "https://example.com/sitemap-posts-1.xml": urlAgg({ hits: 40 }),
      "https://example.com/wp-content/themes/x/style.css?ver=6": urlAgg({ hits: 30 }),
      "https://example.com/img/hero.webp": urlAgg({ hits: 30 }),
      "https://example.com/fonts/a.woff2": urlAgg({ hits: 30 }),
      "https://example.com/docs/guide.pdf": urlAgg({ hits: 30 }),
      "https://example.com/.well-known/security.txt": urlAgg({ hits: 30 }),
      "https://example.com/favicon.ico": urlAgg({ hits: 30 }),
      "https://example.com/wp-json/wp/v2/posts": urlAgg({ hits: 30 }),
      "https://example.com/api/v1/items": urlAgg({ hits: 30 }),
      "https://example.com/gone": urlAgg({ hits: 30, statusCounts: new Map([[404, 30]]) }),
      "https://example.com/moved": urlAgg({ hits: 30, statusCounts: new Map([[301, 30]]) }),
      "https://example.com/about?utm_source=newsletter": urlAgg({ hits: 30 }),
      "https://example.com/real-orphan": urlAgg({ hits: 3 }),
    });
    const crawl = crawlOf([{ url: "https://example.com/about" }]);
    const out = findOrphans(agg, crawl, true);
    expect(out.findings.map((f) => f.url)).toEqual(["https://example.com/real-orphan"]);
  });

  it("collapses tracking-param variants of an uncrawled page into one finding", () => {
    const agg = aggOf({
      "https://example.com/new": urlAgg({ hits: 2 }),
      "https://example.com/new?utm_source=x": urlAgg({ hits: 3 }),
      "https://example.com/new?gclid=abc&utm_medium=y": urlAgg({ hits: 1 }),
    });
    const out = findOrphans(agg, crawlOf([]), true);
    expect(out.findings).toHaveLength(1);
    expect(out.findings[0].url).toBe("https://example.com/new");
    expect(out.findings[0].hits).toBe(6);
  });

  it("joins across trailing slash and www / non-www differences", () => {
    const agg = aggOf({
      "https://example.com/about/": urlAgg({ hits: 5, lastSeen: "2026-04-25T10:00:00Z" }),
      "https://example.com/pricing/": urlAgg({ hits: 4, statusCounts: new Map([[200, 1], [503, 3]]) }),
    });
    const crawl = crawlOf([
      { url: "https://www.example.com/about", pageRank: 0.9 },
      { url: "https://www.example.com/pricing", status: 200 },
    ]);
    expect(findOrphans(agg, crawl, true).findings).toHaveLength(0);
    expect(findStalePriorities(agg, crawl, "2026-04-26T00:00:00Z").findings).toHaveLength(0);
    const sm = findStatusMismatches(agg, crawl);
    expect(sm.findings).toHaveLength(1);
    expect(sm.findings[0].worstStatus).toBe(503);
  });
});

describe("urlJoinKey", () => {
  it("ignores trailing slash, default port, scheme/host case, www, fragment and tracking params", async () => {
    const { urlJoinKey } = await import("../../src/logs/url-key.js");
    const k = urlJoinKey("https://example.com/a");
    expect(urlJoinKey("HTTPS://WWW.Example.com:443/a/#frag")).toBe(k);
    expect(urlJoinKey("https://example.com/a?utm_source=x&fbclid=y")).toBe(k);
    expect(urlJoinKey("http://example.com:80/a/")).toBe(k);
    expect(urlJoinKey("https://example.com/a?b=2&a=1")).toBe(urlJoinKey("https://example.com/a/?a=1&b=2"));
    expect(urlJoinKey("https://example.com/a?page=2")).not.toBe(k);
    expect(urlJoinKey("https://example.com/A")).not.toBe(k);
  });
});
