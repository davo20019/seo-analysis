import { describe, expect, it } from "vitest";

import { analyzeSite } from "../../src/analyzer.js";
import type { PageReport, SiteReport } from "../../src/types.js";
import { FAST, html, withSite } from "../helpers/site-server.js";

const HEAD = (extra = "") => `<title>Integration test page title</title><link rel="stylesheet" href="/style.css">${extra}`;

function routes(requests: string[]) {
  const pages: Record<string, { status?: number; headers?: Record<string, string>; body: string }> = {
    "/robots.txt": { headers: { "content-type": "text/plain" }, body: "User-agent: *\nDisallow: /private-js/\n" },
    "/sitemap.xml": {
      headers: { "content-type": "application/xml" },
      body: `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
        <url><loc>{origin}/es/</loc>
          <xhtml:link rel="alternate" hreflang="es" href="{origin}/es/"/>
          <xhtml:link rel="alternate" hreflang="en" href="{origin}/"/>
        </url></urlset>`,
    },
    "/style.css": { headers: { "content-type": "text/css" }, body: "body{}" },
    "/": {
      body: html(
        `<h1>Home</h1>
         <a href="/es/">Español</a> <a href="/?s=lamp">Search lamps</a> <a href="/blog/page/2/">Older posts</a>
         <img src="/gone.png" alt="x">
         <footer>Write to <a href="mailto:info@example.com">info@example.com</a></footer>`,
        HEAD(`<link rel="stylesheet" href="/missing.css"><script src="/private-js/app.js"></script>
          <link rel="alternate" hreflang="en" href="/"><link rel="alternate" hreflang="es" href="/es/">
          <link rel="alternate" hreflang="fr" href="/fr/"><link rel="alternate" hreflang="de" href="/de/">
          <link rel="alternate" hreflang="x-default" href="/">
          <script type="application/ld+json">{"@type":"Organization","name":"Smith &amp; Sons","url":"{origin}/"}</script>`),
      ),
    },
    "/es/": {
      body: `<!doctype html><html lang="es_ES"><head>${HEAD('<link rel="canonical" href="/es/">')}</head><body><h1>Inicio</h1><a href="/">Home</a></body></html>`,
    },
    "/fr/": { body: html("<h1>Accueil</h1>", HEAD('<meta name="robots" content="noindex">')) },
    "/?s=lamp": { body: html('<h1>Results</h1><a href="/">Home</a>', HEAD()) },
    "/blog/page/2/": { body: html('<h1>Blog page 2</h1><a href="/">Home</a>', HEAD('<link rel="canonical" href="/blog/">')) },
  };
  return (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse, origin: string) => {
    requests.push(`${req.method} ${req.url}`);
    const route = pages[req.url ?? "/"];
    if (!route) {
      res.statusCode = 404;
      res.setHeader("content-type", "text/html");
      res.end("<h1>Not found</h1>");
      return;
    }
    res.statusCode = route.status ?? 200;
    res.setHeader("content-type", route.headers?.["content-type"] ?? "text/html; charset=utf-8");
    res.end(route.body.replace(/\{origin\}/g, origin));
  };
}

const codesOf = (report: SiteReport, path: string): string[] => {
  const page = report.pages.find((p: PageReport) => new URL(p.finalUrl).pathname + new URL(p.finalUrl).search === path);
  return page ? page.issues.map((i) => i.code) : [];
};

describe("resources, hreflang targets, timing, crawl traps and hygiene (integration)", () => {
  it("reports them from a crawl with probes", async () => {
    const requests: string[] = [];
    await withSite(routes(requests), async (origin) => {
      const report = await analyzeSite(origin, { ...FAST, maxPages: 10 });
      const home = codesOf(report, "/");
      expect(home).toEqual(expect.arrayContaining([
        "RESOURCE_BROKEN",
        "RESOURCE_BLOCKED_BY_ROBOTS",
        "IMAGE_BROKEN",
        "HREFLANG_TARGET_BROKEN",
        "HREFLANG_TARGET_NOINDEX",
        "SCHEMA_JSONLD_OVERESCAPED",
        "CONTENT_PLACEHOLDER_TEXT",
      ]));
      const homeIssues = report.pages.find((p) => p.finalUrl === `${origin}/`)!.issues;
      expect(homeIssues.find((i) => i.code === "RESOURCE_BROKEN")!.message).toContain("/missing.css (CSS, 404)");
      expect(homeIssues.find((i) => i.code === "HREFLANG_TARGET_BROKEN")!.message).toContain(`de: ${origin}/de/`);
      // Blocked scripts are never requested.
      expect(requests).not.toContain("HEAD /private-js/app.js");
      expect(requests).not.toContain("GET /private-js/app.js");

      const es = codesOf(report, "/es/");
      expect(es).toContain("HTML_LANG_INVALID");
      // The sitemap declares /es/ with a self-reference, so no HREFLANG_MISSING / _SELF_MISSING.
      expect(es).not.toContain("HREFLANG_MISSING");
      expect(es).not.toContain("HREFLANG_SELF_MISSING");

      expect(codesOf(report, "/?s=lamp")).toContain("SEARCH_RESULTS_INDEXABLE");
      expect(codesOf(report, "/blog/page/2/")).toContain("PAGINATION_CANONICAL_TO_FIRST");

      expect(report.resources).toMatchObject({ budget: 40, blockedByRobots: [{ url: `${origin}/private-js/app.js`, kind: "js", pages: 1 }] });
      expect(report.resources!.broken.map((b) => [b.url, b.status]).sort()).toEqual([
        [`${origin}/gone.png`, 404],
        [`${origin}/missing.css`, 404],
      ]);
      expect(report.responseTimes?.pagesMeasured).toBeGreaterThanOrEqual(4);
      expect(report.pages[0].timing?.ttfbMs).toBeTypeOf("number");
      expect(report.searchData).toBeUndefined();
    });
  });

  it("with --no-probes checks robots.txt but sends no resource or hreflang-target requests", async () => {
    const requests: string[] = [];
    await withSite(routes(requests), async (origin) => {
      const report = await analyzeSite(origin, { ...FAST, maxPages: 10, probes: false });
      const home = codesOf(report, "/");
      expect(home).toContain("RESOURCE_BLOCKED_BY_ROBOTS");
      expect(home).not.toContain("RESOURCE_BROKEN");
      expect(home).not.toContain("HREFLANG_TARGET_BROKEN");
      // /fr/ and /de/ are only hreflang targets (not linked), so without probes they are not judged.
      expect(home).not.toContain("HREFLANG_TARGET_NOINDEX");
      expect(report.resources).toMatchObject({ checked: 0, budget: 0 });
      expect(requests.filter((r) => /missing\.css|gone\.png|\/de\/|\/fr\//.test(r))).toEqual([]);
    });
  });
});
