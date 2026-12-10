import { describe, expect, it } from "vitest";

import { analyzeSite } from "../../src/analyzer.js";
import { assessReport } from "../../src/assess/index.js";
import { FAST, html, withSite, type Routes } from "../helpers/site-server.js";

const XML = { "content-type": "application/xml" };
const TEXT = { "content-type": "text/plain" };

function urlset(urls: string[]): string {
  return `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map((url) => `<url><loc>${url}</loc></url>`).join("")}</urlset>`;
}

const page = (body: string, head = "<title>Test page title here ok</title>") => ({ body: html(body, head) });

const routes: Routes = {
  "/robots.txt": {
    headers: TEXT,
    body: "Disallow: /tmp/\nUser-agent: *\nDisallow: /private/\nNoindex: /old/\nCrawl-delay: 5\nLicense: {origin}/license.xml\nSitemap: {origin}/sitemap.xml\nSitemap: {origin}/broken.xml\n",
  },
  "/sitemap.xml": {
    headers: XML,
    body: urlset([
      "{origin}/",
      "{origin}/ok",
      "{origin}/gone",
      "{origin}/moved",
      "{origin}/hidden",
      "{origin}/private/page",
      "https://staging.other-site.test/ok",
    ]),
  },
  "/broken.xml": { headers: XML, body: "<urlset><url><loc>{origin}/ok?a=1&b=2</loc></url></urlset>" },
  "/": page('<a href="/ok">ok</a> <a href="/gone">gone</a> <a href="/moved">moved</a> <a href="/hidden">hidden</a> <a href="/paid">paid</a>'),
  "/ok": page("<p>ok</p>"),
  "/moved": { status: 301, headers: { location: "{origin}/ok" } },
  "/hidden": page("<p>hidden</p>", '<title>Test page title here ok</title><meta name="robots" content="noindex">'),
  "/paid": { status: 402, body: "payment required" },
};

describe("site infrastructure checks (integration)", () => {
  it("reports robots.txt syntax, sitemap validity and bad sitemap URLs from one crawl", async () => {
    await withSite(routes, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 10, concurrency: 2 });
      const site = new Map(report.infrastructure.issues.map((i) => [i.code, i]));

      expect(site.get("ROBOTS_TXT_INVALID_LINES")?.severity).toBe("medium");
      expect(site.get("ROBOTS_TXT_INVALID_LINES")?.message).toContain("line 1 `Disallow: /tmp/` comes before any User-agent line");
      expect(site.get("ROBOTS_TXT_NOINDEX_RULE")?.message).toContain("`Noindex: /old/`");
      expect(site.get("ROBOTS_TXT_CRAWL_DELAY")?.severity).toBe("info");
      expect(report.infrastructure.robotsTxt.licenses).toEqual([`${origin}/license.xml`]);

      expect(site.get("SITEMAP_INVALID")?.message).toContain(`${origin}/broken.xml (line 1: unescaped`);
      expect(site.get("SITEMAP_URL_WRONG_HOST")?.message).toContain("staging.other-site.test");

      expect(site.get("SITEMAP_URL_ERROR")?.message).toContain(`${origin}/gone (404)`);
      expect(site.get("SITEMAP_URL_REDIRECTS")?.message).toContain(`${origin}/moved -> ${origin}/ok`);
      expect(site.get("SITEMAP_URL_NOINDEX")?.message).toContain(`${origin}/hidden`);
      expect(site.get("SITEMAP_URL_BLOCKED")?.message).toContain(`${origin}/private/page`);

      // http-only local site: no TLS check, no www twin; the home page has no favicon.
      expect(site.get("FAVICON_MISSING")?.message).toContain(`${origin}/favicon.ico returns 404`);
      expect(report.infrastructure.siteProbes?.tls).toBeNull();
      expect(report.infrastructure.siteProbes?.hostVariants.map((v) => v.url)).toEqual([`${origin.replace("http:", "https:")}/`]);
      expect(site.has("HOST_HTTP_NOT_REDIRECTED")).toBe(false);

      expect(report.infrastructure.paymentRequired).toEqual([`${origin}/paid`]);
      const protocols = assessReport(report).scorecards.agent.protocols;
      expect(protocols.find((p) => p.id === "rsl")).toMatchObject({ state: "adopted", detail: `License: ${origin}/license.xml` });
      expect(protocols.find((p) => p.id === "pay-per-crawl")).toMatchObject({ state: "adopted" });
    });
  });

  it("makes no extra requests with --no-probes", async () => {
    const requested: string[] = [];
    await withSite((req, res) => {
      requested.push(req.url ?? "");
      res.statusCode = req.url === "/" ? 200 : 404;
      res.setHeader("content-type", "text/html");
      res.end(req.url === "/" ? html("<p>home</p>") : "nope");
    }, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 1, probes: false });
      expect(report.infrastructure.siteProbes).toBeUndefined();
      expect(requested).not.toContain("/favicon.ico");
      expect(report.infrastructure.issues.some((i) => i.code.startsWith("FAVICON_"))).toBe(false);
    });
  });
});
