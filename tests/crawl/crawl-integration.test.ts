import { describe, expect, it } from "vitest";

import { analyzeSite } from "../../src/analyzer.js";
import { FAST, html, withSite } from "../helpers/site-server.js";

function codes(page: { issues: { code: string }[] } | undefined): string[] {
  return page?.issues.map((issue) => issue.code) ?? [];
}

describe("trailing-slash redirects", () => {
  it("follows /about -> /about/ without a loop or broken-link report", async () => {
    await withSite({
      "/": { body: html('<a href="/about">About us</a>') },
      "/about": { status: 301, headers: { location: "/about/" } },
      "/about/": { body: html('<a href="/">Home page</a>') },
    }, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 5, concurrency: 1 });
      const about = report.pages.find((page) => page.finalUrl === `${origin}/about/`);
      expect(about).toBeDefined();
      expect(about?.status).toBe(200);
      expect(codes(about)).not.toContain("FETCH_FAILED");
      expect(about?.redirectChain).toHaveLength(1);
      const home = report.pages.find((page) => page.finalUrl === `${origin}/`);
      expect(codes(home)).not.toContain("INTERNAL_LINK_BROKEN");
      // A slash-only hop is not worth a finding on either side.
      expect(codes(home)).not.toContain("INTERNAL_LINK_REDIRECTS");
      expect(codes(about)).not.toContain("URL_REDIRECTED");
    });
  });

  it("requests linked URLs exactly as written (no slash stripping)", async () => {
    const requested: string[] = [];
    await withSite((req, res) => {
      requested.push(req.url ?? "");
      res.setHeader("content-type", "text/html");
      if (req.url === "/") {
        res.end(html('<a href="/blog/">Blog</a>'));
      } else if (req.url === "/blog/") {
        res.end(html("<p>blog</p>"));
      } else {
        res.statusCode = 404;
        res.end("nope");
      }
    }, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 3, concurrency: 1, seedSitemap: false });
      expect(requested).toContain("/blog/");
      expect(requested).not.toContain("/blog");
      const blog = report.pages.find((page) => page.finalUrl === `${origin}/blog/`);
      expect(blog?.redirectChain).toEqual([]);
    });
  });
});

describe("host scope", () => {
  it("does not crawl other hosts reached through redirects", async () => {
    await withSite((req, res, origin) => {
      // 127.0.0.1 is the start host; localhost is a different host on the same server.
      const host = req.headers.host ?? "";
      res.setHeader("content-type", "text/html");
      if (host.startsWith("127.0.0.1") && req.url === "/") {
        res.end(html('<a href="/out">Out</a>'));
        return;
      }
      if (host.startsWith("127.0.0.1") && req.url === "/out") {
        res.statusCode = 301;
        res.setHeader("location", origin.replace("127.0.0.1", "localhost") + "/offsite");
        res.end();
        return;
      }
      if (host.startsWith("localhost") && req.url === "/offsite") {
        res.end(html('<a href="/secret-offsite-page">Next</a>'));
        return;
      }
      if (req.url === "/secret-offsite-page") {
        res.end(html("<p>should not be crawled</p>"));
        return;
      }
      res.statusCode = 404;
      res.end("nope");
    }, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 10, concurrency: 1 });
      const urls = report.pages.map((page) => page.finalUrl);
      expect(urls.some((url) => url.includes("secret-offsite-page"))).toBe(false);
      // An off-site redirect is a link outcome, not a crawled page.
      expect(report.pages.find((page) => page.url === `${origin}/out`)).toBeUndefined();
      expect(report.offsiteRedirects).toEqual([{
        url: `${origin}/out`,
        finalUrl: `${origin.replace("127.0.0.1", "localhost")}/offsite`,
        status: 200,
        firstHopStatus: 301,
        inSitemap: false,
        sourcePages: [`${origin}/`],
      }]);
      const site = report.infrastructure.issues.filter((i) => i.code === "URL_REDIRECTS_OFFSITE");
      expect(site).toHaveLength(1);
      expect(site[0].severity).toBe("info");
      expect(site[0].message).toContain(`${origin}/out`);
    });
  });

  it("spreads a capped crawl across URL templates", async () => {
    const sounds = Array.from({ length: 12 }, (_, i) => `<a href="/sounds/s${i}">S${i}</a>`).join(" ");
    await withSite((req, res) => {
      res.setHeader("content-type", "text/html");
      if (req.url === "/") {
        res.end(html(`${sounds} <a href="/blog/post">Post</a> <a href="/about">About</a>`));
        return;
      }
      res.end(html(`<p>${req.url}</p>`));
    }, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 4, concurrency: 1, seedSitemap: false });
      const paths = report.pages.map((p) => new URL(p.url).pathname);
      expect(paths).toContain("/blog/post");
      expect(paths).toContain("/about");
    });
  });

  it("does not spend the page budget on off-site redirects", async () => {
    const links = Array.from({ length: 5 }, (_, i) => `<a href="/go/${i}">Go ${i}</a>`).join(" ");
    await withSite((req, res, origin) => {
      const host = req.headers.host ?? "";
      res.setHeader("content-type", "text/html");
      if (host.startsWith("localhost")) {
        res.end(html("<p>elsewhere</p>"));
        return;
      }
      if (req.url === "/") {
        res.end(html(`${links} <a href="/a">A</a> <a href="/b">B</a>`));
        return;
      }
      if (req.url?.startsWith("/go/")) {
        res.statusCode = 302;
        res.setHeader("location", origin.replace("127.0.0.1", "localhost") + "/landing");
        res.end();
        return;
      }
      if (req.url === "/a" || req.url === "/b") {
        res.end(html(`<p>${req.url}</p>`));
        return;
      }
      res.statusCode = 404;
      res.end("nope");
    }, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 3, concurrency: 1, seedSitemap: false });
      expect(report.pages.map((p) => new URL(p.url).pathname)).toEqual(["/", "/a", "/b"]);
      // A capped crawl spreads its budget across URL templates, so it stops once
      // /a and /b are done; the off-site hops it did take were not counted as pages.
      expect(report.offsiteRedirects.length).toBeGreaterThan(0);
    });
  });

  it("rates a temporary off-site redirect of a sitemap URL as low", async () => {
    await withSite((req, res, origin) => {
      const host = req.headers.host ?? "";
      if (host.startsWith("localhost")) {
        res.setHeader("content-type", "text/html");
        res.end(html("<p>elsewhere</p>"));
        return;
      }
      if (req.url === "/sitemap.xml") {
        res.setHeader("content-type", "application/xml");
        res.end(`<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${origin}/promo</loc></url></urlset>`);
        return;
      }
      if (req.url === "/promo") {
        res.statusCode = 302;
        res.setHeader("location", origin.replace("127.0.0.1", "localhost") + "/deal");
        res.end();
        return;
      }
      res.setHeader("content-type", "text/html");
      res.end(html("<p>home</p>"));
    }, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 5, concurrency: 1 });
      const issue = report.infrastructure.issues.find((i) => i.code === "URL_REDIRECTS_OFFSITE");
      expect(issue?.severity).toBe("low");
      expect(report.offsiteRedirects?.[0]).toMatchObject({ inSitemap: true, firstHopStatus: 302 });
    });
  });
});

describe("worker pool", () => {
  it("keeps other workers busy while one page is slow", async () => {
    const links = Array.from({ length: 6 }, (_, i) => `<a href="/p${i}">Page ${i}</a>`).join(" ");
    await withSite((req, res) => {
      res.setHeader("content-type", "text/html");
      if (req.url === "/") {
        res.end(html(links));
        return;
      }
      if (req.url === "/p0") {
        setTimeout(() => res.end(html("<p>slow</p>")), 800);
        return;
      }
      if (req.url?.startsWith("/p")) {
        // Fast pages link onward so a batch-wide wait would serialize them.
        const n = Number(req.url.slice(2));
        res.end(html(`<a href="/q${n}">Next ${n}</a>`));
        return;
      }
      if (req.url?.startsWith("/q")) {
        setTimeout(() => res.end(html("<p>q</p>")), 100);
        return;
      }
      res.statusCode = 404;
      res.end("nope");
    }, async (origin) => {
      const started = Date.now();
      // probes off: this measures the crawl pool, not the mobile/desktop comparison afterwards.
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 12, concurrency: 3, seedSitemap: false, probes: false });
      const elapsed = Date.now() - started;
      expect(report.pages).toHaveLength(12);
      // Batch mode: ~800ms for batch 1, then 3 more batches of q pages (~100ms each) -> >1100ms.
      expect(elapsed).toBeLessThan(1100);
      // Output order is deterministic: discovery order, start page first.
      expect(report.pages[0].finalUrl).toBe(`${origin}/`);
      expect(report.pages[1].finalUrl).toBe(`${origin}/p0`);
    });
  });

  it("never exceeds maxPages", async () => {
    const links = Array.from({ length: 30 }, (_, i) => `<a href="/p${i}">Page ${i}</a>`).join(" ");
    await withSite((req, res) => {
      res.setHeader("content-type", "text/html");
      res.end(html(req.url === "/" ? links : "<p>x</p>"));
    }, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 7, concurrency: 4, seedSitemap: false });
      expect(report.pages).toHaveLength(7);
    });
  });
});

describe("non-HTML responses", () => {
  it("reports NON_HTML_CONTENT without reading the body", async () => {
    await withSite((req, res) => {
      if (req.url === "/") {
        res.setHeader("content-type", "text/html");
        res.end(html('<a href="/download">Download the thing</a>'));
        return;
      }
      if (req.url === "/download") {
        res.writeHead(200, { "content-type": "application/octet-stream" });
        res.write(Buffer.alloc(1024));
        return; // never ends
      }
      res.statusCode = 404;
      res.end();
    }, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, timeoutMs: 1500, maxPages: 3, seedSitemap: false });
      const download = report.pages.find((page) => page.url === `${origin}/download`);
      expect(codes(download)).toContain("NON_HTML_CONTENT");
    });
  });

  it("skips common binary extensions", async () => {
    const requested: string[] = [];
    await withSite((req, res) => {
      requested.push(req.url ?? "");
      res.setHeader("content-type", "text/html");
      res.end(html('<a href="/a.docx">doc</a><a href="/b.tar.gz">gz</a><a href="/c.mov">mov</a><a href="/d.xlsx">x</a>'));
    }, async (origin) => {
      await analyzeSite(`${origin}/`, { ...FAST, maxPages: 5, seedSitemap: false });
      expect(requested.filter((url) => /\.(docx|gz|mov|xlsx)$/.test(url))).toEqual([]);
    });
  });
});

describe("coverage limits", () => {
  it("marks the link graph coverage-limited when maxPages stops the crawl", async () => {
    const links = Array.from({ length: 10 }, (_, i) => `<a href="/p${i}">Page ${i}</a>`).join(" ");
    await withSite((req, res) => {
      res.setHeader("content-type", "text/html");
      res.end(html(req.url === "/" ? links : '<a href="/">Home page</a>'));
    }, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 3, concurrency: 1, seedSitemap: false });
      for (const page of report.pages) {
        expect(codes(page)).not.toContain("ORPHAN_CANDIDATE");
        expect(codes(page)).not.toContain("INTERNAL_LINK_INCOMING_FEW");
      }
    });
  });

  it("caps --full-sitemap crawls at hardMaxPages and reports it", async () => {
    await withSite((req, res) => {
      res.setHeader("content-type", "text/html");
      const n = Number((req.url ?? "/").replace(/\D/g, "") || 0);
      // Infinite calendar trap.
      res.end(html(`<a href="/day/${n + 1}">Next day</a>`));
    }, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, fullSitemap: true, hardMaxPages: 5, concurrency: 2 });
      expect(report.pages).toHaveLength(5);
      expect(report.infrastructure.issues.map((issue) => issue.code)).toContain("CRAWL_CAP_REACHED");
    });
  });
});
