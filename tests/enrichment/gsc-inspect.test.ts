import { afterEach, describe, expect, it, vi } from "vitest";

import { analyzeSite } from "../../src/analyzer.js";
import { assessReport } from "../../src/assess/index.js";
import { GoogleServiceAccountAuth } from "../../src/enrichment/google-auth.js";
import {
  inspectUrls,
  inspectionIssues,
  parseInspectionResult,
  runGscInspection,
  selectInspectionUrls,
  urlInProperty,
} from "../../src/enrichment/gsc-inspect.js";
import { renderAgent } from "../../src/output/agent.js";
import { renderJson, renderMarkdown, type OutputContext } from "../../src/output/index.js";
import type { GscInspectionReport, GscUrlInspection, PageReport } from "../../src/types.js";
import { cannedReport, ORIGIN, testCatalog } from "../fixtures/canned-report.js";
import { reportSchemaValidator } from "../helpers/schema.js";
import { FAST, html, withSite } from "../helpers/site-server.js";

const NOW = new Date("2026-12-09T12:00:00Z");
const O = "https://example.com";

function page(path: string, opts: Partial<PageReport> & { canonical?: string | null; clicks?: number } = {}): PageReport {
  const url = `${O}${path}`;
  const { canonical, clicks, ...rest } = opts;
  return {
    url,
    finalUrl: url,
    status: 200,
    contentType: "text/html; charset=utf-8",
    redirectChain: [],
    checks: {
      title: null,
      titleLength: 0,
      metaDescription: null,
      metaDescriptionLength: 0,
      canonical: canonical === undefined ? url : canonical,
      htmlLang: null,
      expectedLocale: null,
      hreflang: [],
      robotsMeta: null,
      h1s: [],
      wordCount: 0,
      imagesTotal: 0,
      imagesMissingAlt: 0,
      internalLinks: 0,
      incomingInternalLinks: 0,
      internalLinksWithoutAnchorText: 0,
      internalLinksWithNonDescriptiveAnchorText: 0,
      externalLinks: 0,
      inSitemap: false,
      openGraph: { title: null, description: null, image: null },
      schemaTypes: [],
      bodyText: null,
    },
    issues: [],
    discoveredLinks: [],
    ...(clicks !== undefined ? { metrics: { gsc: { clicks, impressions: clicks * 10, ctr: 0.1, position: 5 } } } : {}),
    ...rest,
  };
}

/** An inspection result for `url`; indexed, crawled recently on mobile unless overridden. */
function inspection(url: string, index: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): GscUrlInspection {
  return parseInspectionResult(url, {
    inspectionResult: {
      inspectionResultLink: `https://search.google.com/search-console/inspect?resource_id=x&id=${encodeURIComponent(url)}`,
      indexStatusResult: {
        verdict: "PASS",
        coverageState: "Submitted and indexed",
        robotsTxtState: "ALLOWED",
        indexingState: "INDEXING_ALLOWED",
        lastCrawlTime: "2026-12-01T08:00:00Z",
        pageFetchState: "SUCCESSFUL",
        googleCanonical: url,
        userCanonical: url,
        crawledAs: "MOBILE",
        sitemap: [`${O}/sitemap.xml`],
        referringUrls: [`${O}/`],
        ...index,
      },
      ...extra,
    },
  });
}

const codes = (p: PageReport, r: GscUrlInspection) => inspectionIssues(p, r, NOW).map((i) => i.code);

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("urlInProperty", () => {
  it("matches domain properties by host and URL-prefix properties by prefix", () => {
    expect(urlInProperty("https://www.example.com/a", "sc-domain:example.com")).toBe(true);
    expect(urlInProperty("https://example.org/a", "sc-domain:example.com")).toBe(false);
    expect(urlInProperty("https://example.com/blog/x", "https://example.com/blog/")).toBe(true);
    expect(urlInProperty("https://example.com/shop/x", "https://example.com/blog/")).toBe(false);
    expect(urlInProperty("http://example.com/", "https://example.com/")).toBe(false);
  });
});

describe("selectInspectionUrls", () => {
  const pages = [
    page("/"),
    page("/about"),
    page("/blog/a"),
    page("/blog/b", { clicks: 5 }),
    page("/blog/c"),
    page("/shop/x", { clicks: 50 }),
    page("/shop/y"),
    page("/docs/one"),
    page("/gone", { status: 404 }),
    page("/feed.xml", { contentType: "application/xml" }),
  ];

  it("orders start page, GSC clicks, one per template (biggest first), then the rest; caps at N", () => {
    expect(selectInspectionUrls(pages, `${O}/`, 100, "sc-domain:example.com").map((u) => u.slice(O.length))).toEqual([
      "/", // start page
      "/shop/x", // 50 clicks
      "/blog/b", // 5 clicks
      // /blog/* and /shop/* are covered; then /* (/about) and /docs/* (one page each, report order)
      "/about",
      "/docs/one",
      // the rest in report order
      "/blog/a",
      "/blog/c",
      "/shop/y",
    ]);
    expect(selectInspectionUrls(pages, `${O}/`, 3).map((u) => u.slice(O.length))).toEqual(["/", "/shop/x", "/blog/b"]);
  });

  it("picks one page per template when there is no GSC data, biggest template first", () => {
    const plain = pages.map((p) => ({ ...p, metrics: undefined }));
    expect(selectInspectionUrls(plain, `${O}/`, 3).map((u) => u.slice(O.length))).toEqual(["/", "/blog/a", "/shop/x"]);
  });

  it("skips URLs outside the property, non-200 and non-HTML pages", () => {
    const urls = selectInspectionUrls(pages, `${O}/`, 100, `${O}/blog/`);
    expect(urls.map((u) => u.slice(O.length))).toEqual(["/blog/b", "/blog/a", "/blog/c"]);
    expect(selectInspectionUrls(pages, `${O}/`, 100).some((u) => u.endsWith("/gone") || u.endsWith(".xml"))).toBe(false);
  });
});

describe("parseInspectionResult", () => {
  it("reads every field and tolerates a missing indexStatusResult", () => {
    const r = inspection(`${O}/a`);
    expect(r).toMatchObject({ verdict: "PASS", coverageState: "Submitted and indexed", crawledAs: "MOBILE", sitemaps: [`${O}/sitemap.xml`] });
    expect(r.inspectionResultLink).toMatch(/^https:\/\/search\.google\.com\//);
    expect(r.richResults).toBeNull();
    const empty = parseInspectionResult(`${O}/a`, {});
    expect(empty).toMatchObject({ verdict: null, coverageState: null, lastCrawlTime: null, sitemaps: [], richResults: null });
  });
});

describe("inspectionIssues", () => {
  it("raises nothing for an indexed, recently crawled, self-canonical mobile page", () => {
    expect(codes(page("/a"), inspection(`${O}/a`))).toEqual([]);
  });

  it("GSC_NOT_INDEXED quotes coverage, fetch state and last crawl when the crawl found the page indexable", () => {
    const p = page("/a");
    const r = inspection(`${O}/a`, { verdict: "NEUTRAL", coverageState: "Crawled - currently not indexed" });
    const issues = inspectionIssues(p, r, NOW);
    expect(issues.map((i) => i.code)).toEqual(["GSC_NOT_INDEXED"]);
    expect(issues[0].severity).toBe("high");
    expect(issues[0].message).toContain('coverage "Crawled - currently not indexed"');
    expect(issues[0].message).toContain("fetch SUCCESSFUL");
    expect(issues[0].message).toContain("last crawl 2026-12-01");
    expect(issues[0].recommendation).toMatch(/distinct/);
    expect(r.crawlExplains).toBeUndefined();
  });

  it("mentions an indexing block Google saw that the crawl did not", () => {
    const r = inspection(`${O}/a`, { verdict: "NEUTRAL", coverageState: "Excluded by 'noindex' tag", indexingState: "BLOCKED_BY_META_TAG" });
    expect(inspectionIssues(page("/a"), r, NOW)[0].message).toContain("indexing BLOCKED_BY_META_TAG");
  });

  it("does not raise GSC_NOT_INDEXED when the crawl already explains it", () => {
    const noindex = page("/a", { issues: [{ code: "ROBOTS_NOINDEX", severity: "high", message: "noindex", recommendation: "x" }] });
    const r1 = inspection(`${O}/a`, { verdict: "NEUTRAL", coverageState: "Excluded by 'noindex' tag", indexingState: "BLOCKED_BY_META_TAG" });
    expect(codes(noindex, r1)).toEqual([]);
    expect(r1.crawlExplains).toBe("noindex");

    const robots = page("/a", { issues: [{ code: "ROBOTS_DISALLOWS_URL", severity: "high", message: "blocked", recommendation: "x" }] });
    const r2 = inspection(`${O}/a`, { verdict: "NEUTRAL", coverageState: "Blocked by robots.txt", robotsTxtState: "DISALLOWED", pageFetchState: "BLOCKED_ROBOTS_TXT", lastCrawlTime: undefined });
    expect(codes(robots, r2)).toEqual([]);
    expect(r2.crawlExplains).toMatch(/robots\.txt/);

    const alternate = page("/a", { canonical: `${O}/b` });
    const r3 = inspection(`${O}/a`, { verdict: "NEUTRAL", coverageState: "Alternate page with proper canonical tag", googleCanonical: `${O}/b`, userCanonical: `${O}/b` });
    expect(codes(alternate, r3)).toEqual([]);
    expect(r3.crawlExplains).toMatch(/canonical points to/);

    const missing = page("/a", { status: 404 });
    const r4 = inspection(`${O}/a`, { verdict: "FAIL", coverageState: "Not found (404)", pageFetchState: "NOT_FOUND" });
    expect(codes(missing, r4)).toEqual([]);
    expect(r4.crawlExplains).toBe("HTTP 404");
  });

  it("GSC_CANONICAL_MISMATCH names Google's choice and the declared canonical", () => {
    const r = inspection(`${O}/a`, { verdict: "NEUTRAL", coverageState: "Duplicate, Google chose different canonical than user", googleCanonical: `${O}/b` });
    const issues = inspectionIssues(page("/a"), r, NOW);
    expect(issues.map((i) => i.code)).toEqual(["GSC_CANONICAL_MISMATCH"]);
    expect(issues[0].message).toContain(`Google chose ${O}/b as canonical; the page declares ${O}/a`);
    expect(issues[0].message).toContain("Duplicate, Google chose different canonical than user");
  });

  it("GSC_CANONICAL_MISMATCH compares with the crawled canonical when Google reports no user canonical", () => {
    const declared = inspection(`${O}/a`, { googleCanonical: `${O}/c`, userCanonical: undefined });
    expect(inspectionIssues(page("/a", { canonical: "/b" }), declared, NOW)[0].message).toContain(`the page declares ${O}/b`);
    const none = inspection(`${O}/a`, { googleCanonical: `${O}/c`, userCanonical: undefined });
    expect(inspectionIssues(page("/a", { canonical: null }), none, NOW)[0].message).toContain("declares none");
    const agrees = inspection(`${O}/a`, { userCanonical: undefined });
    expect(codes(page("/a", { canonical: null }), agrees)).toEqual([]);
  });

  it("GSC_FETCH_FAILED reports what Googlebot met when the crawl got a 200", () => {
    const r = inspection(`${O}/a`, { verdict: "NEUTRAL", coverageState: "Blocked due to access forbidden (403)", pageFetchState: "ACCESS_FORBIDDEN" });
    const issues = inspectionIssues(page("/a"), r, NOW);
    expect(issues.map((i) => i.code)).toEqual(["GSC_FETCH_FAILED"]);
    expect(issues[0].message).toContain("ACCESS_FORBIDDEN (Googlebot got 403 Forbidden)");
    expect(issues[0].message).toContain("got HTTP 200");
    expect(issues[0].recommendation).toMatch(/WAF/);

    const soft = inspection(`${O}/a`, { verdict: "NEUTRAL", coverageState: "Soft 404", pageFetchState: "SOFT_404" });
    expect(inspectionIssues(page("/a"), soft, NOW)[0].message).toContain("soft 404");
    expect(codes(page("/a"), inspection(`${O}/a`, { pageFetchState: "PAGE_FETCH_STATE_UNSPECIFIED" }))).toEqual([]);
  });

  it("GSC_RICH_RESULT_ERROR and _WARNING list type, item and messages, one instance each per page", () => {
    const r = inspection(`${O}/a`, {}, {
      richResultsResult: {
        verdict: "FAIL",
        detectedItems: [
          {
            richResultType: "Product snippets",
            items: [
              { name: "Widget", issues: [{ issueMessage: "Missing field \"offers\"", severity: "ERROR" }, { issueMessage: "Missing field \"review\"", severity: "WARNING" }] },
              { name: "Gadget", issues: [{ issueMessage: "Invalid price", severity: "ERROR" }] },
            ],
          },
          { richResultType: "Breadcrumbs", items: [{ name: "Unnamed item", issues: [] }] },
        ],
      },
    });
    const issues = inspectionIssues(page("/a"), r, NOW);
    expect(issues.map((i) => i.code)).toEqual(["GSC_RICH_RESULT_ERROR", "GSC_RICH_RESULT_WARNING"]);
    expect(issues[0].severity).toBe("medium");
    expect(issues[0].message).toContain('Product snippets "Widget": Missing field "offers"');
    expect(issues[0].message).toContain('Product snippets "Gadget": Invalid price');
    expect(issues[0].message).not.toContain("review");
    expect(issues[1].severity).toBe("low");
    expect(issues[1].message).toContain('Product snippets "Widget": Missing field "review"');
  });

  it("GSC_NOT_CRAWLED_RECENTLY for a last crawl over 90 days before now, or never", () => {
    const old = inspectionIssues(page("/a"), inspection(`${O}/a`, { lastCrawlTime: "2026-08-01T00:00:00Z" }), NOW);
    expect(old.map((i) => i.code)).toEqual(["GSC_NOT_CRAWLED_RECENTLY"]);
    expect(old[0].message).toContain("2026-08-01, 130 days before this audit");
    expect(codes(page("/a"), inspection(`${O}/a`, { lastCrawlTime: "2026-09-15T00:00:00Z" }))).toEqual([]);
    const never = inspection(`${O}/a`, { verdict: "NEUTRAL", coverageState: "URL is unknown to Google", lastCrawlTime: undefined, pageFetchState: undefined, googleCanonical: undefined, crawledAs: undefined });
    const neverIssues = inspectionIssues(page("/a"), never, NOW);
    expect(neverIssues.map((i) => i.code)).toEqual(["GSC_NOT_INDEXED", "GSC_NOT_CRAWLED_RECENTLY"]);
    expect(neverIssues[0].recommendation).toMatch(/has not seen this URL/);
    expect(neverIssues[1].message).toContain("never crawled");
  });

  it("GSC_CRAWLED_AS_DESKTOP (info) when Google used the desktop crawler", () => {
    const issues = inspectionIssues(page("/a"), inspection(`${O}/a`, { crawledAs: "DESKTOP" }), NOW);
    expect(issues.map((i) => [i.code, i.severity])).toEqual([["GSC_CRAWLED_AS_DESKTOP", "info"]]);
  });
});

describe("inspectUrls", () => {
  it("posts the documented body, keeps URL order, and records per-URL errors", async () => {
    const bodies: Array<Record<string, string>> = [];
    const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe("https://searchconsole.googleapis.com/v1/urlInspection/index:inspect");
      expect((init?.headers as Record<string, string>).authorization).toBe("Bearer tok");
      const body = JSON.parse(String(init?.body)) as Record<string, string>;
      bodies.push(body);
      if (body.inspectionUrl.endsWith("/bad")) return jsonResponse(400, { error: { message: "Invalid URL" } });
      return jsonResponse(200, { inspectionResult: { indexStatusResult: { verdict: "PASS" } } });
    });
    const urls = [`${O}/`, `${O}/bad`, `${O}/c`];
    const result = await inspectUrls({ urls, property: "sc-domain:example.com", accessToken: "tok", fetcher: fetcher as typeof fetch });
    expect(bodies.find((b) => b.inspectionUrl === `${O}/`)).toEqual({ inspectionUrl: `${O}/`, siteUrl: "sc-domain:example.com", languageCode: "en-US" });
    expect(result.inspected.map((r) => r.url)).toEqual([`${O}/`, `${O}/c`]);
    expect(result.notInspected).toEqual([{ url: `${O}/bad`, reason: "HTTP 400: Invalid URL" }]);
    expect(result.quotaExhausted).toBe(false);
  });

  it("stops sending requests after HTTP 429 and lists the rest as not inspected", async () => {
    let calls = 0;
    const fetcher = vi.fn(async () => {
      calls += 1;
      return calls === 3 ? jsonResponse(429, { error: { message: "Quota exceeded" } }) : jsonResponse(200, { inspectionResult: { indexStatusResult: { verdict: "PASS" } } });
    });
    const urls = Array.from({ length: 20 }, (_, i) => `${O}/p${i}`);
    const result = await inspectUrls({ urls, property: "sc-domain:example.com", accessToken: "tok", fetcher: fetcher as unknown as typeof fetch, concurrency: 1 });
    expect(calls).toBe(3);
    expect(result.quotaExhausted).toBe(true);
    expect(result.inspected.map((r) => r.url)).toEqual([`${O}/p0`, `${O}/p1`]);
    expect(result.notInspected[0]).toEqual({ url: `${O}/p2`, reason: "quota exhausted (HTTP 429): Quota exceeded" });
    expect(result.notInspected).toHaveLength(18);
    expect(result.notInspected[1].reason).toBe("not sent: quota exhausted");
  });

  it("with concurrency, never starts new requests once a 429 arrived", async () => {
    let calls = 0;
    const fetcher = vi.fn(async () => {
      calls += 1;
      return jsonResponse(429, {});
    });
    const urls = Array.from({ length: 50 }, (_, i) => `${O}/p${i}`);
    const result = await inspectUrls({ urls, property: "sc-domain:example.com", accessToken: "tok", fetcher: fetcher as unknown as typeof fetch, concurrency: 4 });
    expect(calls).toBeLessThanOrEqual(4);
    expect(result.inspected).toEqual([]);
    expect(result.notInspected).toHaveLength(50);
  });

  it("treats 403 as no access to the property and stops", async () => {
    const fetcher = vi.fn(async () => jsonResponse(403, { error: { message: "User does not have sufficient permission for site" } }));
    const urls = Array.from({ length: 10 }, (_, i) => `${O}/p${i}`);
    const result = await inspectUrls({ urls, property: "sc-domain:example.com", accessToken: "tok", fetcher: fetcher as unknown as typeof fetch, concurrency: 1 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(result.fatalError).toMatch(/HTTP 403.*sufficient permission/);
    expect(result.notInspected).toHaveLength(10);
  });
});

describe("runGscInspection", () => {
  const auth = { getAccessToken: vi.fn(async () => "tok") };

  it("records an error and inspects nothing without credentials", async () => {
    const report = await runGscInspection({ startUrl: `${O}/`, pages: [page("/")], maxPages: 20, auth: null, now: NOW });
    expect(report.error).toMatch(/no service-account credentials/);
    expect(report.inspected).toEqual([]);
  });

  it("resolves the property like --gsc, inspects, and attaches findings to pages", async () => {
    const pages = [page("/"), page("/a")];
    const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith("/sites")) {
        return jsonResponse(200, { siteEntry: [{ siteUrl: "sc-domain:example.com", permissionLevel: "siteOwner" }] });
      }
      const body = JSON.parse(String(init?.body)) as { inspectionUrl: string; siteUrl: string };
      expect(body.siteUrl).toBe("sc-domain:example.com");
      return body.inspectionUrl.endsWith("/a")
        ? jsonResponse(200, { inspectionResult: { indexStatusResult: { verdict: "NEUTRAL", coverageState: "Discovered - currently not indexed" } } })
        : jsonResponse(200, { inspectionResult: { indexStatusResult: { verdict: "PASS", coverageState: "Submitted and indexed", lastCrawlTime: "2026-12-01T00:00:00Z", googleCanonical: `${O}/`, crawledAs: "MOBILE", pageFetchState: "SUCCESSFUL" } } });
    });
    const report = await runGscInspection({ startUrl: `${O}/`, pages, maxPages: 20, auth, fetcher: fetcher as unknown as typeof fetch, now: NOW });
    expect(auth.getAccessToken).toHaveBeenCalledWith(["https://www.googleapis.com/auth/webmasters.readonly"]);
    expect(report).toMatchObject({ property: "sc-domain:example.com", maxPages: 20, quotaExhausted: false, error: null, notInspected: [] });
    expect(report.inspected.map((r) => r.url)).toEqual([`${O}/`, `${O}/a`]);
    expect(pages[0].issues).toEqual([]);
    expect(pages[1].issues.map((i) => i.code)).toEqual(["GSC_NOT_INDEXED", "GSC_NOT_CRAWLED_RECENTLY"]);
  });

  it("records an error when no property matches or the property refuses access", async () => {
    const noProperty = vi.fn(async () => jsonResponse(200, { siteEntry: [{ siteUrl: "sc-domain:other.com", permissionLevel: "siteOwner" }] }));
    const r1 = await runGscInspection({ startUrl: `${O}/`, pages: [page("/")], maxPages: 5, auth, fetcher: noProperty as unknown as typeof fetch, now: NOW });
    expect(r1.error).toMatch(/no accessible Search Console property matched https:\/\/example\.com/);

    const refused = vi.fn(async () => jsonResponse(403, { error: { message: "no permission" } }));
    const r2 = await runGscInspection({ startUrl: `${O}/`, pages: [page("/")], maxPages: 5, property: "sc-domain:example.com", auth, fetcher: refused as unknown as typeof fetch, now: NOW });
    expect(r2.error).toMatch(/GSC URL Inspection failed: .*HTTP 403/);
    expect(r2.property).toBe("sc-domain:example.com");

    const badToken = { getAccessToken: async () => { throw new Error("Google token exchange failed (400): invalid_grant"); } };
    const r3 = await runGscInspection({ startUrl: `${O}/`, pages: [page("/")], maxPages: 5, auth: badToken, now: NOW });
    expect(r3.error).toMatch(/invalid_grant/);
  });
});

describe("analyzeSite with gscInspect", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("completes the audit and records the error when credentials are missing", async () => {
    await withSite({ "/": { body: html("<p>x</p>") } }, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 1, seedSitemap: false, probes: false, gscInspect: true });
      expect(report.pages).toHaveLength(1);
      expect(report.gscInspection?.error).toMatch(/no service-account credentials/);
      expect(report.gscInspection?.inspected).toEqual([]);
      const a = assessReport(report);
      expect(a.blindSpots.join(" ")).toMatch(/index status could not be checked/);
    });
  });

  it("inspects crawled pages under the given property and adds GSC findings", async () => {
    vi.spyOn(GoogleServiceAccountAuth.prototype, "getAccessToken").mockResolvedValue("tok");
    const realFetch = globalThis.fetch;
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
      if (!String(url).startsWith("https://searchconsole.googleapis.com/")) return realFetch(url, init);
      const body = JSON.parse(String(init?.body)) as { inspectionUrl: string };
      seen.push(body.inspectionUrl);
      return jsonResponse(200, { inspectionResult: { indexStatusResult: { verdict: "NEUTRAL", coverageState: "Crawled - currently not indexed", pageFetchState: "SUCCESSFUL", lastCrawlTime: new Date().toISOString(), crawledAs: "MOBILE" } } });
    });
    await withSite({ "/": { body: html("<p>x</p>") } }, async (origin) => {
      const report = await analyzeSite(`${origin}/`, {
        ...FAST,
        maxPages: 1,
        seedSitemap: false,
        probes: false,
        gscInspect: true,
        gscInspectPageCount: 5,
        gscProperty: `${origin}/`,
        gscServiceAccountKey: JSON.stringify({ client_email: "a@b.test", private_key: "x" }),
      });
      expect(seen).toEqual([`${origin}/`]);
      expect(report.gscInspection).toMatchObject({ property: `${origin}/`, maxPages: 5, error: null, quotaExhausted: false });
      expect(report.pages[0].issues.map((i) => i.code)).toContain("GSC_NOT_INDEXED");
      expect(assessReport(report).findings.some((f) => f.code === "GSC_NOT_INDEXED")).toBe(true);
    });
  });

  it("rejects an out-of-range page count", async () => {
    await expect(analyzeSite("https://example.com/", { gscInspect: true, gscInspectPageCount: 2001 })).rejects.toThrow(/gscInspectPageCount/);
  });
});

describe("rendering", () => {
  const ctx: OutputContext = { tool: { name: "@davo20019/seo-audit", version: "0.0.0-test" }, generatedAt: "2026-12-09T12:00:00.000Z", options: {} };

  function withInspection(): ReturnType<typeof cannedReport> {
    const report = cannedReport();
    const inspected = [
      inspection(`${ORIGIN}/`),
      inspection(`${ORIGIN}/about`, { verdict: "NEUTRAL", coverageState: "Duplicate, Google chose different canonical than user", googleCanonical: `${ORIGIN}/`, crawledAs: "DESKTOP" }, {
        richResultsResult: { verdict: "PASS", detectedItems: [{ richResultType: "Breadcrumbs", items: [{ name: "Unnamed item", issues: [] }] }] },
      }),
    ];
    inspected[1].crawlExplains = "noindex";
    const gscInspection: GscInspectionReport = {
      property: "sc-domain:example.com",
      maxPages: 3,
      inspected,
      notInspected: [{ url: `${ORIGIN}/pricing`, reason: "not sent: quota exhausted" }],
      quotaExhausted: true,
      error: null,
    };
    report.gscInspection = gscInspection;
    return report;
  }

  it("agent format has a GSC_INSPECTION block after LIGHTHOUSE with one GSC_PAGE line per page", () => {
    const report = withInspection();
    const out = renderAgent([{ url: report.startUrl, report, assessment: assessReport(report, { catalog: testCatalog() }) }], ctx);
    const lines = out.split("\n");
    const at = lines.findIndex((l) => l.startsWith("GSC_INSPECTION "));
    expect(lines[at]).toMatch(/^GSC_INSPECTION property=sc-domain:example\.com inspected=2 not_inspected=1 max_pages=3 quota_exhausted=yes/);
    expect(lines[at + 1]).toBe(
      '  GSC_PAGE / verdict=PASS coverage="Submitted and indexed" fetch=SUCCESSFUL google_canonical=/ user_canonical=/ crawled_as=MOBILE last_crawl=2026-12-01T08:00:00Z',
    );
    expect(lines[at + 2]).toBe(
      '  GSC_PAGE /about verdict=NEUTRAL coverage="Duplicate, Google chose different canonical than user" fetch=SUCCESSFUL google_canonical=/ user_canonical=/about crawled_as=DESKTOP last_crawl=2026-12-01T08:00:00Z rich_results=PASS:Breadcrumbs crawl_explains="noindex"',
    );
    expect(lines[at + 3]).toBe('  GSC_NOT_INSPECTED /pricing reason="not sent: quota exhausted"');
    expect(at).toBeGreaterThan(lines.findIndex((l) => l.startsWith("PAGES ")));
    expect(out).not.toMatch(/--gsc-inspect adds it/);
  });

  it("agent format shows the error and a blind spot when inspection did not run", () => {
    const report = cannedReport();
    report.gscInspection = { property: "", maxPages: 20, inspected: [], notInspected: [], quotaExhausted: false, error: "GSC URL Inspection skipped: no service-account credentials." };
    const out = renderAgent([{ url: report.startUrl, report, assessment: assessReport(report, { catalog: testCatalog() }) }], ctx);
    expect(out).toContain('GSC_INSPECTION property=none inspected=0 not_inspected=0 max_pages=20 quota_exhausted=no error="GSC URL Inspection skipped: no service-account credentials."');
    const plain = cannedReport();
    expect(renderAgent([{ url: plain.startUrl, report: plain, assessment: assessReport(plain, { catalog: testCatalog() }) }], ctx)).toContain(
      "CANT_SEE Google's own index status not checked; --gsc-inspect adds it",
    );
  });

  it("markdown has an index status table", () => {
    const report = withInspection();
    const out = renderMarkdown([{ url: report.startUrl, report, assessment: assessReport(report, { catalog: testCatalog() }) }], ctx);
    expect(out).toContain("## Google's index status (URL Inspection)");
    expect(out).toContain("| Page | Verdict | Coverage | Last crawl | Google canonical | Crawled as |");
    expect(out).toContain("| <https://example.com/> | PASS | Submitted and indexed | 2026-12-01 | same | MOBILE |");
    expect(out).toContain("| <https://example.com/about> | NEUTRAL | Duplicate, Google chose different canonical than user (crawl: noindex) | 2026-12-01 | <https://example.com/> | DESKTOP |");
    expect(out).toContain("(daily quota exhausted)");
    expect(out).toContain("- <https://example.com/pricing>: not sent: quota exhausted");
  });

  it("JSON output with gscInspection validates against the schema", () => {
    const report = withInspection();
    const validate = reportSchemaValidator();
    const out = JSON.parse(renderJson([{ url: report.startUrl, report, assessment: assessReport(report, { catalog: testCatalog() }) }], ctx));
    expect(validate(out)).toBeNull();
    const bad = structuredClone(out);
    bad[0].gscInspection.quotaExhausted = "yes";
    expect(validate(bad)).toMatch(/quotaExhausted/);
  });
});
