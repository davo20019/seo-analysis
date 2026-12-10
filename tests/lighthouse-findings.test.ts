import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseLighthouseReport } from "../src/lighthouse.js";
import { applyLighthouseIssues, lighthouseIssues } from "../src/lighthouse-findings.js";
import { lighthouseTemplateKey, pickLighthouseUrls } from "../src/crawl/site-checks.js";
import { getIssueDefinition } from "../src/issues/catalog.js";
import type { LighthouseReport, PageReport } from "../src/types.js";

// A trimmed, anonymized Lighthouse 12.8 report (mobile).
const RAW = readFileSync(new URL("./fixtures/lighthouse/report-12.8.json", import.meta.url), "utf8");

describe("parseLighthouseReport", () => {
  const r = parseLighthouseReport("https://example.com/", RAW);

  it("keeps scores, metrics, version and form factor", () => {
    expect(r.scores.performance).toBe(71);
    expect(r.metrics.largestContentfulPaintMs).toBeGreaterThan(4000);
    expect(r.lighthouseVersion).toBe("12.8.2");
    expect(r.formFactor).toBe("mobile");
  });

  it("keeps every failing audit with savings, items and docs", () => {
    const ids = (r.audits ?? []).map((a) => a.id);
    expect(ids).toEqual(expect.arrayContaining(["render-blocking-resources", "unused-javascript", "uses-long-cache-ttl", "third-party-cookies", "link-text"]));
    const rbr = r.audits!.find((a) => a.id === "render-blocking-resources")!;
    expect(rbr.category).toBe("performance");
    expect(rbr.savings.lcpMs).toBe(500);
    expect(rbr.items[0]).toMatch(/^https:\/\/fonts\.googleapis\.com\/.* \(1 KiB, saves \d+ ms\)$/);
    expect(rbr.docsUrl).toMatch(/^https:\/\/developer\.chrome\.com\//);
    expect(rbr.displayValue).not.toMatch(/ /);
  });

  it("skips passing audits, metric audits and the hidden insight duplicates", () => {
    const ids = (r.audits ?? []).map((a) => a.id);
    expect(ids).not.toContain("largest-contentful-paint");
    expect(ids).not.toContain("largest-contentful-paint-element");
    expect(ids.some((id) => id.endsWith("-insight"))).toBe(false);
    expect(ids).not.toContain("document-title");
  });

  it("finds the LCP element and its phases", () => {
    expect(r.lcpElement?.selector).toMatch(/p\.text-lg$/);
    expect(r.lcpElement?.phases?.["Render Delay"]).toBeGreaterThan(5000);
  });
});

describe("lighthouseIssues", () => {
  const r = parseLighthouseReport("https://example.com/", RAW);
  const issues = lighthouseIssues(r);
  const codes = issues.map((i) => i.code);

  it("maps known performance audits to their own codes and the rest to category codes", () => {
    expect(codes).toEqual(expect.arrayContaining([
      "LH_LAB_LCP_SLOW",
      "LH_RENDER_BLOCKING_RESOURCES",
      "LH_UNUSED_JAVASCRIPT",
      "LH_CACHE_TTL_SHORT",
      "LH_BEST_PRACTICES_AUDIT_FAILED",
      "LH_SEO_AUDIT_FAILED",
    ]));
  });

  it("uses only cataloged codes", () => {
    for (const code of codes) expect(getIssueDefinition(code), code).toBeDefined();
  });

  it("puts the LCP element and phases in the LCP message", () => {
    const lcp = issues.find((i) => i.code === "LH_LAB_LCP_SLOW")!;
    expect(lcp.severity).toBe("medium");
    expect(lcp.message).toMatch(/LCP element: .*p\.text-lg/);
    expect(lcp.message).toMatch(/Render Delay \d+ ms/);
  });

  it("names the audit and links its docs for fallback codes", () => {
    const seo = issues.find((i) => i.code === "LH_SEO_AUDIT_FAILED")!;
    expect(seo.message).toMatch(/\[seo\/link-text\]/);
    expect(seo.message).toMatch(/Docs: https:\/\//);
  });

  it("rates performance audits by estimated savings", () => {
    const base: LighthouseReport = {
      requestedUrl: "https://example.com/",
      finalUrl: "https://example.com/",
      fetchTime: null,
      scores: { performance: 50, accessibility: 90, bestPractices: 90, seo: 90 },
      metrics: { firstContentfulPaintMs: 1000, largestContentfulPaintMs: 2000, totalBlockingTimeMs: 100, cumulativeLayoutShift: 0.3, speedIndexMs: 1000, interactiveMs: 1000 },
      error: null,
      audits: [
        { id: "unused-javascript", category: "performance", title: "Reduce unused JavaScript", score: 0, displayValue: null, weight: 0, savings: { lcpMs: 1500 }, items: [], itemCount: 0, docsUrl: null },
        { id: "font-display", category: "performance", title: "Font display", score: 0.5, displayValue: null, weight: 0, savings: { fcpMs: 50 }, items: [], itemCount: 0, docsUrl: null },
        { id: "color-contrast", category: "accessibility", title: "Low contrast", score: 0, displayValue: null, weight: 7, savings: {}, items: ["p.muted"], itemCount: 1, docsUrl: null },
      ],
      layoutShifts: [{ selector: "div.banner", snippet: null, label: null, score: 0.29 }],
    };
    const out = lighthouseIssues(base);
    expect(out.find((i) => i.code === "LH_UNUSED_JAVASCRIPT")?.severity).toBe("medium");
    expect(out.find((i) => i.code === "LH_FONT_DISPLAY")?.severity).toBe("low");
    expect(out.find((i) => i.code === "LH_A11Y_AUDIT_FAILED")?.severity).toBe("medium");
    const cls = out.find((i) => i.code === "LH_LAB_CLS_HIGH")!;
    expect(cls.severity).toBe("medium");
    expect(cls.message).toMatch(/div\.banner \(0\.29\)/);
    expect(out.some((i) => i.code === "LH_LAB_LCP_SLOW")).toBe(false);
  });

  it("adds nothing for a failed run and attaches issues to the measured page", () => {
    expect(lighthouseIssues({ ...r, error: "Chrome not found" })).toEqual([]);
    const page = { url: "https://example.com/", finalUrl: "https://example.com/", issues: [] } as unknown as PageReport;
    applyLighthouseIssues([page], [r]);
    expect(page.issues.length).toBe(issues.length);
  });
});

describe("pickLighthouseUrls", () => {
  const page = (path: string, status = 200): PageReport =>
    ({ url: `https://example.com${path}`, finalUrl: `https://example.com${path}`, status, contentType: "text/html" }) as unknown as PageReport;

  it("groups URLs by template", () => {
    expect(lighthouseTemplateKey("https://example.com/")).toBe("/");
    expect(lighthouseTemplateKey("https://example.com/about")).toBe("/*");
    expect(lighthouseTemplateKey("https://example.com/blog/a-post/")).toBe("/blog/*");
    expect(lighthouseTemplateKey("https://example.com/en/sounds/b")).toBe("/en/sounds/*");
  });

  it("takes the start page, then one page from each template, biggest first", () => {
    const pages = [
      page("/"),
      page("/about"),
      page("/blog/a"),
      page("/products/x"),
      page("/blog/b"),
      page("/products/y"),
      page("/products/z"),
      page("/broken", 404),
    ];
    expect(pickLighthouseUrls(pages, 3)).toEqual(["https://example.com/", "https://example.com/products/x", "https://example.com/blog/a"]);
    expect(pickLighthouseUrls(pages, 1)).toEqual(["https://example.com/"]);
    // More slots than templates: the rest are filled with further pages in crawl order.
    expect(pickLighthouseUrls(pages, 10)).toHaveLength(7);
  });
});

describe("lighthouse false-positive guards", () => {
  const base = (over: Partial<LighthouseReport>): LighthouseReport =>
    ({
      requestedUrl: "https://example.com/",
      finalUrl: "https://example.com/",
      error: null,
      metrics: { largestContentfulPaintMs: null, firstContentfulPaintMs: null, totalBlockingTimeMs: null, cumulativeLayoutShift: null },
      audits: [],
      ...over,
    }) as unknown as LighthouseReport;
  const audit = (over: Record<string, unknown>) => ({
    id: "unused-javascript", category: "performance", title: "Reduce unused JavaScript", score: 0.5, displayValue: null,
    weight: 0, savings: {}, items: [], itemCount: 0, docsUrl: null, ...over,
  });

  it("makes a zero-savings opportunity info, not a scored finding", () => {
    const [i] = lighthouseIssues(base({ audits: [audit({}) as never] }));
    expect(i.severity).toBe("info");
    expect(i.message).toMatch(/no measurable savings/);
  });

  it("explains a robots.txt failure caused only by Content-Signal", () => {
    const [i] = lighthouseIssues(base({ audits: [audit({ id: "robots-txt", category: "seo", title: "robots.txt is not valid", items: ["line 12: Unknown directive Content-Signal: search=yes"] }) as never] }));
    expect(i.severity).toBe("info");
    expect(i.message).toMatch(/Content-Signal/);
  });

  it("drops the static lazy-LCP guess when Lighthouse measured a text LCP element", () => {
    const page = { url: "https://example.com/", finalUrl: "https://example.com/", issues: [{ code: "PERF_LCP_IMAGE_LAZY", severity: "medium", message: "", recommendation: "" }] } as unknown as PageReport;
    applyLighthouseIssues([page], [base({ lcpElement: { selector: "main > p.lead", snippet: "<p class=\"lead\">", label: "Intro" } as never })]);
    expect(page.issues.map((i) => i.code)).not.toContain("PERF_LCP_IMAGE_LAZY");
  });
});
