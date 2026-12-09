import { describe, expect, it } from "vitest";

import { analyzeSite } from "../../src/analyzer.js";
import { FAST, html, withSite } from "../helpers/site-server.js";

function codes(page: { issues: { code: string }[] } | undefined): string[] {
  return page?.issues.map((issue) => issue.code) ?? [];
}

const LONG_TITLE = "<title>Oak floor lamp with linen shade | Lumen</title>";

describe("canonicalized and noindex pages", () => {
  it("do not count as duplicate titles or orphans", async () => {
    await withSite({
      "/": { body: html('<a href="/lamp/">Oak lamp</a> <a href="/hidden/">Hidden</a>') },
      "/lamp/": { body: html('<a href="/">Home page</a>', LONG_TITLE) },
      "/lamp/?color=natural": {
        body: html('<a href="/">Home page</a>', `${LONG_TITLE}<link rel="canonical" href="{origin}/lamp/">`),
      },
      "/hidden/": {
        body: html('<a href="/">Home page</a>', `${LONG_TITLE}<meta name="robots" content="noindex">`),
      },
      "/sitemap.xml": {
        headers: { "content-type": "application/xml" },
        body: '<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>{origin}/lamp/?color=natural</loc></url></urlset>',
      },
    }, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, fullSitemap: true, concurrency: 1 });
      const lamp = report.pages.find((page) => page.finalUrl === `${origin}/lamp/`);
      const variant = report.pages.find((page) => page.finalUrl === `${origin}/lamp/?color=natural`);
      expect(lamp).toBeDefined();
      expect(variant).toBeDefined();
      expect(codes(lamp)).not.toContain("TITLE_DUPLICATE_SITEWIDE");
      expect(codes(variant)).not.toContain("TITLE_DUPLICATE_SITEWIDE");
      expect(codes(variant)).not.toContain("ORPHAN_CANDIDATE");
      expect(codes(variant)).toContain("SITEMAP_CANONICAL_MISMATCH");
    });
  });

  it("still reports duplicate titles across indexable self-canonical pages", async () => {
    await withSite({
      "/": { body: html('<a href="/a/">A page</a> <a href="/b/">B page</a>') },
      "/a/": { body: html('<a href="/">Home page</a>', LONG_TITLE) },
      "/b/": { body: html('<a href="/">Home page</a>', LONG_TITLE) },
    }, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 5, concurrency: 1, seedSitemap: false });
      for (const path of ["/a/", "/b/"]) {
        const page = report.pages.find((p) => p.finalUrl === `${origin}${path}`);
        expect(codes(page)).toContain("TITLE_DUPLICATE_SITEWIDE");
      }
    });
  });
});

describe("trailing-slash redirects", () => {
  it("are not reported, while other single redirects still are", async () => {
    await withSite({
      "/": { body: html('<a href="/privacy">Privacy</a> <a href="/old-guide/">Old guide</a>') },
      "/privacy": { status: 301, headers: { location: "/privacy/" } },
      "/privacy/": { body: html('<a href="/">Home page</a>') },
      "/old-guide/": { status: 301, headers: { location: "/guide/" } },
      "/guide/": { body: html('<a href="/">Home page</a>') },
    }, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 5, concurrency: 1, seedSitemap: false });
      const home = report.pages.find((page) => page.finalUrl === `${origin}/`);
      const privacy = report.pages.find((page) => page.finalUrl === `${origin}/privacy/`);
      const homeRedirects = home?.issues.find((issue) => issue.code === "INTERNAL_LINK_REDIRECTS");
      expect(homeRedirects?.message).toContain("/old-guide/");
      expect(homeRedirects?.message).not.toContain("/privacy");
      expect(codes(privacy)).not.toContain("URL_REDIRECTED");
    });
  });
});

describe("redirects to pages crawled under their final URL", () => {
  it("still flag the links that use the redirecting URL", async () => {
    await withSite({
      "/": {
        body: html(
          '<a href="/guide/">Guide</a> <a href="/post/">Post</a> <a href="/about/">About</a>',
        ),
      },
      "/guide/": { body: html('<a href="/">Home page</a>') },
      "/post/": { body: html('<a href="/">Home page</a>') },
      // Linked only from /about/, which is crawled after /guide/ and /post/.
      "/about/": { body: html('<a href="/old-guide/">Old guide</a> <a href="/2023/post/">Old post</a> <a href="/gone-redirect/">Gone</a>') },
      "/old-guide/": { status: 301, headers: { location: "/guide/" } },
      "/2023/post/": { status: 301, headers: { location: "/post" } },
      "/post": { status: 301, headers: { location: "/post/" } },
      "/gone/": { status: 410, body: "gone" },
      "/gone-redirect/": { status: 301, headers: { location: "/gone/" } },
    }, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 20, concurrency: 1, seedSitemap: false });
      const about = report.pages.find((page) => page.finalUrl === `${origin}/about/`);
      const message = (code: string) => about?.issues.find((issue) => issue.code === code)?.message ?? "";
      expect(message("INTERNAL_LINK_REDIRECTS")).toContain("/old-guide/");
      expect(message("INTERNAL_LINK_REDIRECT_CHAIN")).toContain("/2023/post/");
      expect(codes(about)).toContain("INTERNAL_LINK_BROKEN");
    });
  });

  it("keep the direct fetch as the page whatever order requests finish in", async () => {
    await withSite({
      "/": { body: html('<a href="/alias/">Alias</a> <a href="/target/">Target</a>') },
      "/alias/": (_req, res) => {
        res.statusCode = 301;
        res.setHeader("location", "/target/");
        res.end();
      },
      "/target/": (_req, res) => {
        // Answer late so the redirected request finishes first.
        setTimeout(() => {
          res.setHeader("content-type", "text/html");
          res.end(html('<a href="/">Home page</a>'));
        }, 150);
      },
    }, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 5, concurrency: 4, seedSitemap: false });
      const target = report.pages.find((page) => page.finalUrl === `${origin}/target/`);
      expect(target?.url).toBe(`${origin}/target/`);
      expect(target?.redirectChain).toEqual([]);
      expect(codes(target)).not.toContain("URL_REDIRECTED");
      const home = report.pages.find((page) => page.finalUrl === `${origin}/`);
      expect(home?.issues.find((issue) => issue.code === "INTERNAL_LINK_REDIRECTS")?.message).toContain("/alias/");
    });
  });
});

describe("canonical targets", () => {
  it("flags a same-site canonical that returns an error, even when not linked", async () => {
    await withSite({
      "/": { body: html('<a href="/es/lampara/">Lámpara</a> <a href="/variant/">Variant</a>') },
      "/es/lampara/": {
        body: html('<a href="/">Inicio</a>', '<title>Lámpara de pie de roble</title><link rel="canonical" href="{origin}/es/lampara-roble/">'),
      },
      "/variant/": {
        body: html('<a href="/">Home page</a>', '<title>Variant page title</title><link rel="canonical" href="{origin}/">'),
      },
    }, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 5, concurrency: 1, seedSitemap: false });
      const lampara = report.pages.find((page) => page.finalUrl === `${origin}/es/lampara/`);
      const variant = report.pages.find((page) => page.finalUrl === `${origin}/variant/`);
      expect(lampara?.issues.find((issue) => issue.code === "CANONICAL_TARGET_BROKEN")?.message).toContain("HTTP 404");
      expect(codes(variant)).not.toContain("CANONICAL_TARGET_BROKEN");
    });
  });
});
