import { describe, expect, it } from "vitest";

import { analyzeSite } from "../src/analyzer.js";
import type { SiteReport } from "../src/types.js";
import { FAST, html, withSite, type Routes } from "./helpers/site-server.js";

const siteCodes = (report: SiteReport) => report.infrastructure.issues.map((i) => i.code);
const TEXT = { "content-type": "text/plain" };

describe("v0.9 site-level wiring", () => {
  it("reports a catch-all origin as SOFT_404_SITEWIDE and marks fake well-known files invalid", async () => {
    await withSite((req, res) => {
      res.setHeader("content-type", "text/html");
      res.end(html("<p>Everything is a page</p>"));
    }, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 1, seedSitemap: false });
      expect(siteCodes(report)).toContain("SOFT_404_SITEWIDE");
      expect(report.infrastructure.originProbes?.soft404?.soft404).toBe(true);
      expect(report.infrastructure.originProbes?.wellKnown.every((p) => !p.present)).toBe(true);
      expect(report.infrastructure.originProbes!.requests).toBeLessThanOrEqual(25);
    });
  });

  it("skips origin probes with probes: false", async () => {
    let probed = false;
    await withSite((req, res) => {
      if (req.url?.includes("seo-audit-404") || req.url?.startsWith("/.well-known")) probed = true;
      res.setHeader("content-type", "text/html");
      res.end(html("<p>x</p>"));
    }, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 1, seedSitemap: false, probes: false });
      expect(report.infrastructure.originProbes).toBeUndefined();
      expect(siteCodes(report)).not.toContain("SOFT_404_SITEWIDE");
      expect(probed).toBe(false);
    });
  });

  it("runs agent readiness by default without AI user agents and within the probe budget", async () => {
    const userAgents: string[] = [];
    let requests = 0;
    await withSite((req, res) => {
      requests += 1;
      userAgents.push(String(req.headers["user-agent"] ?? ""));
      res.statusCode = req.url === "/" ? 200 : 404;
      res.setHeader("content-type", "text/html");
      res.end(html("<p>x</p>"));
    }, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 1, seedSitemap: false });
      expect(report.agentReadiness).toBeDefined();
      expect(report.agentReadiness?.aiUserAgentProbe).toBeUndefined();
      expect(userAgents.some((ua) => /OAI-SearchBot|Claude-SearchBot|PerplexityBot|ChatGPT-User/i.test(ua))).toBe(false);
      // Start page + robots.txt, sitemap.xml, llms.txt (+ retries) + at most 25 probe requests.
      expect(requests).toBeLessThanOrEqual(25 + 8);
    });
  });

  it("sends AI user agents only with probeAiUserAgents and records that it did", async () => {
    const userAgents: string[] = [];
    await withSite((req, res) => {
      userAgents.push(String(req.headers["user-agent"] ?? ""));
      const ua = String(req.headers["user-agent"] ?? "");
      res.statusCode = req.url === "/" ? (/OAI-SearchBot/.test(ua) ? 403 : 200) : 404;
      res.setHeader("content-type", "text/html");
      res.end(html("<p>x</p>"));
    }, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 1, seedSitemap: false, probeAiUserAgents: true });
      expect(userAgents.some((ua) => /OAI-SearchBot/.test(ua))).toBe(true);
      expect(report.agentReadiness?.aiUserAgentProbe?.userAgents).toContain("OAI-SearchBot");
      expect(report.agentReadiness?.issues.map((i) => i.code)).toContain("AGENT_EDGE_BLOCKS_AI_UA");
    });
  });

  it("makes no agent-readiness requests with probes: false", async () => {
    const paths: string[] = [];
    await withSite((req, res) => {
      paths.push(req.url ?? "");
      res.statusCode = req.url === "/" ? 200 : 404;
      res.setHeader("content-type", "text/html");
      res.end(html("<p>x</p>"));
    }, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 1, seedSitemap: false, probes: false });
      expect(report.agentReadiness?.capabilities.probes).toEqual([]);
      expect(paths.filter((p) => p.startsWith("/.well-known") || p === "/llms-full.txt")).toEqual([]);
    });
  });

  it("flags AI search crawlers blocked in robots.txt and fills the AI policy panel", async () => {
    await withSite({
      "/robots.txt": { headers: TEXT, body: "User-agent: *\nAllow: /\nContent-Signal: search=yes, ai-train=no\n\nUser-agent: OAI-SearchBot\nDisallow: /\n\nSitemap: {origin}/sitemap.xml\n" },
      "/": { body: html("<p>home</p>", `<title>Home page title for the test</title><meta name="robots" content="noarchive">`) },
    }, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 1, seedSitemap: false, probes: false });
      expect(siteCodes(report)).toContain("AI_SEARCH_CRAWLERS_BLOCKED");
      expect(siteCodes(report)).toContain("AI_PREFERENCE_CONFLICT");
      expect(siteCodes(report)).toContain("BING_LEGACY_AI_DIRECTIVE");
      expect(report.aiPolicy?.bingLegacy).toEqual({ noarchive: 1 });
      expect(report.aiPolicy?.contentSignals.aiTrain).toBe("no");
      expect(report.aiPolicy?.bots.find((b) => b.userAgent === "OAI-SearchBot")?.status).toBe("blocked");
    });
  });

  it("is quiet on a clean site", async () => {
    const nav = `<nav><a href="/about">About</a> <a href="/contact">Contact</a> <a href="/privacy">Privacy</a></nav>`;
    const routes: Routes = {
      "/robots.txt": { headers: TEXT, body: "User-agent: *\nAllow: /\nSitemap: {origin}/sitemap.xml\n" },
      "/": { body: html(`${nav}<main><h1>Home</h1></main><script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","name":"X","url":"{origin}/","sameAs":["https://example.com/x"]}</script>`) },
      "/about": { body: html(`${nav}<main><h1>About</h1></main>`) },
      "/contact": { body: html(`${nav}<main><h1>Contact</h1></main>`) },
      "/privacy": { body: html(`${nav}<main><h1>Privacy</h1></main>`) },
      "/terms": { body: html(`${nav}<main><h1>Terms</h1></main>`) },
    };
    await withSite(routes, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 6, seedSitemap: false });
      const v09 = ["SOFT_404_SITEWIDE", "AGENT_WELLKNOWN_INVALID", "AI_SEARCH_CRAWLERS_BLOCKED", "AI_PREFERENCE_CONFLICT",
        "BING_LEGACY_AI_DIRECTIVE", "SITE_TRUST_PAGES_MISSING", "ENTITY_ORG_SAMEAS_MISSING", "SCHEMA_PRODUCT_POLICY_MISSING",
        "URL_REDIRECTS_OFFSITE", "ROBOTS_TXT_SERVER_ERROR", "SITEMAP_LASTMOD_UNRELIABLE",
        "AGENT_MARKDOWN_NEGOTIATION_FLAWED", "HEADER_SECURITY_BASELINE_MISSING"];
      expect(siteCodes(report).filter((c) => v09.includes(c))).toEqual([]);
    });
  });

  it("flags missing trust pages and Organization sameAs", async () => {
    const links = Array.from({ length: 5 }, (_, i) => `<a href="/p${i}">Page ${i}</a>`).join(" ");
    const routes: Routes = {
      "/": { body: html(`${links}<script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","name":"X"}</script>`) },
    };
    for (let i = 0; i < 5; i++) routes[`/p${i}`] = { body: html(`<p>page ${i}</p>`) };
    await withSite(routes, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 6, seedSitemap: false, probes: false });
      expect(siteCodes(report)).toContain("SITE_TRUST_PAGES_MISSING");
      expect(siteCodes(report)).toContain("ENTITY_ORG_SAMEAS_MISSING");
    });
  });

  it("gates experimental checks behind experimental: true", async () => {
    const routes: Routes = { "/": { body: html(`<form><input type="email" name="email" aria-label="Email"><button type="submit">Send</button></form>`) } };
    await withSite(routes, async (origin) => {
      const plain = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 1, seedSitemap: false, probes: false });
      expect(siteCodes(plain)).not.toContain("HEADER_SECURITY_BASELINE_MISSING");
      expect(plain.pages[0].issues.map((i) => i.code)).not.toContain("A11Y_AUTOCOMPLETE_MISSING");
      const exp = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 1, seedSitemap: false, probes: false, experimental: true });
      expect(exp.pages[0].issues.map((i) => i.code)).toContain("A11Y_AUTOCOMPLETE_MISSING");
    });
  });

  it("detects the platform from crawled pages", async () => {
    await withSite({
      "/": { body: html("<p>x</p>", `<title>Home page title for the test</title><meta name="generator" content="WordPress 6.7"><link rel="stylesheet" href="/wp-content/themes/x/style.css">`) },
    }, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 1, seedSitemap: false, probes: false });
      expect(report.platform?.id).toBe("wordpress");
    });
  });
});

describe("determinism", () => {
  it("produces identical pages and issues across runs with concurrency", async () => {
    const links = Array.from({ length: 12 }, (_, i) => `<a href="/p${i}">Page ${i}</a>`).join(" ");
    const routes: Routes = { "/": { body: html(links) } };
    for (let i = 0; i < 12; i++) {
      routes[`/p${i}`] = (_req, res) => {
        setTimeout(() => {
          res.setHeader("content-type", "text/html");
          res.end(html(`<p>page ${i}</p><img src="/i${i}.jpg"><a href="/p${(i + 1) % 12}">next</a>`));
        }, (i * 7) % 25);
      };
    }
    await withSite(routes, async (origin) => {
      const run = async () => {
        const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 20, concurrency: 4, seedSitemap: false });
        return JSON.stringify({
          pages: report.pages.map((p) => [p.url, p.issues.map((i) => `${i.severity}:${i.code}:${i.message}`)]),
          site: report.infrastructure.issues.map((i) => `${i.severity}:${i.code}:${i.message}`),
        }).replaceAll(origin, "ORIGIN");
      };
      const first = await run();
      const second = await run();
      expect(second).toBe(first);
      const parsed = JSON.parse(first) as { pages: Array<[string, string[]]> };
      const urls = parsed.pages.map(([u]) => u);
      expect(urls.slice(1)).toEqual([...urls.slice(1)].sort());
      const rank = { high: 0, medium: 1, low: 2, info: 3 } as Record<string, number>;
      for (const [, issues] of parsed.pages) {
        const keys = issues.map((s) => s.split(":"));
        const sorted = [...keys].sort((a, b) => rank[a[0]] - rank[b[0]] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
        expect(keys.map((k) => k[1])).toEqual(sorted.map((k) => k[1]));
      }
    });
  });
});
