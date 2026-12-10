import { describe, expect, it } from "vitest";

import { assessReport } from "../src/assess/index.js";
import { analyzeSite } from "../src/analyzer.js";
import { renderJson, type OutputContext, type SiteResult } from "../src/output/index.js";
import { cannedReport, cleanReport, testCatalog } from "./fixtures/canned-report.js";
import { reportSchemaValidator } from "./helpers/schema.js";
import { FAST, html, withSite } from "./helpers/site-server.js";

const ctx: OutputContext = {
  tool: { name: "@davo20019/seo-audit", version: "0.0.0-test" },
  generatedAt: "2026-12-08T12:00:00.000Z",
  options: {},
};
const validate = reportSchemaValidator();

function entry(report = cannedReport(), catalog = testCatalog()): SiteResult {
  return { url: report.startUrl, report, assessment: assessReport(report, { catalog }) };
}

describe("schema/report.schema.json", () => {
  it("validates canned outputs, clean outputs, uncataloged outputs and error entries", () => {
    const outputs: SiteResult[][] = [
      [entry()],
      [entry(cleanReport())],
      [entry(cannedReport(), () => undefined)],
      [entry(), { url: "https://down.example", error: "ECONNREFUSED" }],
    ];
    for (const r of outputs) expect(validate(JSON.parse(renderJson(r, ctx)))).toBeNull();
  });

  it("covers platform, offsite redirects, robots directives and info severity", () => {
    const r = cannedReport();
    r.offsiteRedirects = [
      { url: "https://example.com/go/practice", finalUrl: "https://app.example.net/practice", status: 200, firstHopStatus: 302, inSitemap: false, sourcePages: ["https://example.com/"] },
    ];
    r.pages[0].checks.robotsDirectives = [{ agent: "*", source: "meta", directives: { "max-snippet": "20", noarchive: true } }];
    r.pages[0].checks.htmlBytes = 1234;
    r.pages[0].checks.mainWordCount = 321;
    r.infrastructure.issues.push({ code: "URL_REDIRECTS_OFFSITE", severity: "info", message: "1 internal URL redirects off-site.", recommendation: "Fine if intended." });
    const out = JSON.parse(renderJson([entry(r)], ctx));
    expect(validate(out)).toBeNull();
    const bad = structuredClone(out);
    bad[0].offsiteRedirects[0].inSitemap = "no";
    expect(validate(bad)).toMatch(/inSitemap/);
    const badDir = structuredClone(out);
    badDir[0].pages[0].checks.robotsDirectives[0].source = "link";
    expect(validate(badDir)).toMatch(/source/);
  });

  it("covers response times, resources, search data and GA4 AI referrals", () => {
    const r = cannedReport();
    r.pages[0].timing = { ttfbMs: 120, totalMs: 180 };
    r.responseTimes = { pagesMeasured: 1, ttfbMedianMs: 120, ttfbP90Ms: 120, htmlBytesMedian: 900, slowestPages: [{ url: "https://example.com/", ttfbMs: 120, htmlBytes: 900 }], heaviestPages: [{ url: "https://example.com/", htmlBytes: 900 }] };
    r.resources = { distinctResources: 3, checked: 3, budget: 40, broken: [{ url: "https://example.com/a.css", kind: "css", status: 404, pages: 2 }], blockedByRobots: [], oversized: [] };
    r.searchData = { crawlComplete: false, fetched: 1, uncrawledWithTraffic: [{ url: "https://example.com/old", clicks: 3, impressions: 40, sessions: 0, status: 404, finalUrl: "https://example.com/old" }] };
    r.ga4 = { property: "properties/1", startDate: "", endDate: "", totalRows: 1, matchedPages: 1, unmatchedRows: 0, error: null, aiReferrals: { sessions: 4, bySource: { chatgpt: 4 }, topPages: [{ url: "https://example.com/", sessions: 4 }], error: null } };
    const out = JSON.parse(renderJson([entry(r)], ctx));
    expect(validate(out)).toBeNull();
    const bad = structuredClone(out);
    bad[0].resources.broken[0].kind = "font";
    expect(validate(bad)).toMatch(/kind/);
  });

  it("rejects malformed output", () => {
    const [bad] = JSON.parse(renderJson([entry()], ctx));
    bad.pages[0].issues[0].severity = "critical";
    expect(validate([bad])).toMatch(/severity/);
    const [noMeta] = JSON.parse(renderJson([entry()], ctx));
    delete noMeta.schemaVersion;
    expect(validate([noMeta])).not.toBeNull();
  });

  it("validates the output of a real crawl of a local site", async () => {
    await withSite(
      {
        "/": { body: html(`<h1>Home</h1><a href="/a">About the team</a>`) },
        "/a": { body: html(`<h1>A</h1><a href="/">Home</a>`, "<title>About page</title>") },
      },
      async (origin) => {
        const report = await analyzeSite(origin, { ...FAST, maxPages: 5, seedSitemap: false });
        const out = JSON.parse(renderJson([{ url: origin, report, assessment: assessReport(report) }], ctx));
        expect(validate(out)).toBeNull();
        // v0.9 fields are present on a default crawl and covered by the schema.
        expect(out[0].aiPolicy).toBeDefined();
        expect(out[0].infrastructure.originProbes).toBeDefined();
        expect(out[0].offsiteRedirects).toEqual([]);
        expect(out[0].agentReadiness).toBeDefined();
        expect(out[0].pages[0].checks).toHaveProperty("htmlBytes");
        expect(out[0].pages[0].checks).toHaveProperty("mainWordCount");
        expect(out[0].assessment.renderOnly.length).toBeGreaterThan(0);
        const bad = structuredClone(out);
        bad[0].aiPolicy.bots[0].status = "maybe";
        expect(validate(bad)).toMatch(/status/);
        const badProbe = structuredClone(out);
        badProbe[0].infrastructure.originProbes.requests = "many";
        expect(validate(badProbe)).toMatch(/requests/);
      },
    );
  });
});
