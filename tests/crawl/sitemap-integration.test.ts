import { gzipSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import { analyzeSite } from "../../src/analyzer.js";
import { FAST, html, withSite, type Routes } from "../helpers/site-server.js";

const XML = { "content-type": "application/xml" };

function urlset(urls: string[]): string {
  return `<?xml version="1.0"?><urlset>${urls.map((url) => `<url><loc>${url}</loc></url>`).join("")}</urlset>`;
}

describe("sitemap discovery", () => {
  it("reads gzipped sitemaps and decodes entities", async () => {
    await withSite({
      "/robots.txt": { headers: { "content-type": "text/plain" }, body: "User-agent: *\nAllow: /\nSitemap: {origin}/sitemap-pages.xml.gz\n" },
      "/sitemap-pages.xml.gz": (_req, res, origin) => {
        res.writeHead(200, { "content-type": "application/octet-stream" });
        res.end(gzipSync(urlset([`${origin}/a`, `${origin}/search?x=1&amp;y=2`])));
      },
      "/": { body: html("<p>home</p>") },
      "/a": { body: html("<p>a</p>") },
      "/search?x=1&y=2": { body: html("<p>search</p>") },
    }, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 5, concurrency: 1 });
      const urls = report.pages.map((page) => page.finalUrl);
      expect(urls).toContain(`${origin}/a`);
      expect(urls).toContain(`${origin}/search?x=1&y=2`);
      expect(report.infrastructure.sitemap.knownUrls).toBe(2);
      expect(report.infrastructure.sitemap.urlCount).toBe(2);
    });
  });

  it("counts URLs consistently across nested indexes and robots-declared sitemaps", async () => {
    await withSite({
      "/robots.txt": { headers: { "content-type": "text/plain" }, body: "User-agent: *\nAllow: /\nSitemap: {origin}/extra.xml\n" },
      "/sitemap.xml": { headers: XML, body: `<sitemapindex><sitemap><loc>{origin}/s1.xml</loc></sitemap><sitemap><loc>{origin}/s2.xml</loc></sitemap></sitemapindex>` },
      "/s1.xml": { headers: XML, body: urlset(["{origin}/p1", "{origin}/p2"]) },
      "/s2.xml": { headers: XML, body: urlset(["{origin}/p2", "{origin}/p3"]) },
      "/extra.xml": { headers: XML, body: urlset(["{origin}/p4", "{origin}/p5"]) },
      "/": { body: html("<p>home</p>") },
    }, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 1 });
      expect(report.infrastructure.sitemap.isIndex).toBe(true);
      expect(report.infrastructure.sitemap.urlCount).toBe(5);
      expect(report.infrastructure.sitemap.knownUrls).toBe(5);
      expect(report.infrastructure.sitemap.coverageLimited).toBe(false);
    });
  });

  it("keeps coverageLimited when a nested index exceeds the file cap", async () => {
    const nested = Array.from({ length: 60 }, (_, i) => `<sitemap><loc>{origin}/n${i}.xml</loc></sitemap>`).join("");
    const routes: Routes = {
      "/sitemap.xml": { headers: XML, body: `<sitemapindex>${nested}</sitemapindex>` },
      "/": { body: html("<p>home</p>") },
    };
    for (let i = 0; i < 60; i += 1) {
      routes[`/n${i}.xml`] = { headers: XML, body: urlset([`{origin}/page-${i}`]) };
    }
    await withSite(routes, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 1, sampleSitemap: true });
      expect(report.infrastructure.sitemap.coverageLimited).toBe(true);
    });
  });
});
