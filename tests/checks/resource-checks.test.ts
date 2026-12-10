import { load } from "cheerio";
import { describe, expect, it } from "vitest";

import {
  GOOGLEBOT_RESOURCE_LIMIT,
  checkPageResources,
  extractPageResources,
  httpResourceProber,
  resourceAllowedForGoogle,
  type PageResources,
  type ResourceProber,
} from "../../src/checks/resource-checks.js";
import { parseRobotsTxt } from "../../src/checks/robots-checks.js";
import { createEmptyChecks } from "../../src/crawl/util.js";
import type { PageReport } from "../../src/types.js";
import { withSite } from "../helpers/site-server.js";

function page(path: string): PageReport {
  const url = `https://a.test${path}`;
  return { url, finalUrl: url, status: 200, contentType: "text/html", redirectChain: [], checks: createEmptyChecks(), issues: [], discoveredLinks: [] };
}

describe("extractPageResources", () => {
  it("collects internal stylesheets, scripts and img sources only", () => {
    const $ = load(`<html><head>
      <link rel="stylesheet" href="/a.css"><link rel="alternate stylesheet" href="/alt.css">
      <link rel="preload" as="style" href="/p.css"><link rel="stylesheet" href="https://cdn.other.test/x.css">
      <script src="/app.js"></script><script type="module" src="/m.js"></script>
      <script nomodule src="/legacy.js"></script><script type="text/template" src="/t.html"></script>
    </head><body><img src="/i.png"><img src="data:image/png;base64,AA"><img src="//www.a.test/w.png#x"></body></html>`);
    const res = extractPageResources($, "https://a.test/page", new Set(["a.test", "www.a.test"]));
    expect(res).toEqual({
      css: ["https://a.test/a.css"],
      js: ["https://a.test/app.js", "https://a.test/m.js"],
      image: ["https://a.test/i.png", "https://www.a.test/w.png"],
    });
  });
});

describe("resourceAllowedForGoogle", () => {
  const groups = parseRobotsTxt("User-agent: *\nDisallow: /assets/private/\n\nUser-agent: Googlebot\nDisallow: /js/\n").groups;
  it("judges CSS/JS for Googlebot and images for Googlebot-Image, falling back to Googlebot", () => {
    expect(resourceAllowedForGoogle(groups, "js", "https://a.test/js/app.js")).toBe(false);
    // Googlebot's own group applies, so the * rule does not.
    expect(resourceAllowedForGoogle(groups, "css", "https://a.test/assets/private/a.css")).toBe(true);
    expect(resourceAllowedForGoogle(groups, "image", "https://a.test/js/sprite.png")).toBe(false);
    const imageGroup = parseRobotsTxt("User-agent: Googlebot\nDisallow: /js/\n\nUser-agent: Googlebot-Image\nAllow: /\n").groups;
    expect(resourceAllowedForGoogle(imageGroup, "image", "https://a.test/js/sprite.png")).toBe(true);
  });
});

describe("checkPageResources", () => {
  const resources = new Map<PageReport, PageResources>();
  const a = page("/a");
  const b = page("/b");
  resources.set(a, { css: ["https://a.test/ok.css", "https://a.test/gone.css"], js: ["https://a.test/js/app.js", "https://a.test/big.js"], image: ["https://a.test/missing.png", "https://a.test/forbidden.png"] });
  resources.set(b, { css: ["https://a.test/ok.css"], js: [], image: [] });

  it("reports broken, robots-blocked and oversized resources per page within the budget", async () => {
    const requested: string[] = [];
    const prober: ResourceProber = async (url) => {
      requested.push(url);
      if (url.endsWith("gone.css")) return { status: 404, bytes: null };
      if (url.endsWith("missing.png")) return { status: 410, bytes: null };
      if (url.endsWith("forbidden.png")) return { status: 403, bytes: null };
      if (url.endsWith("big.js")) return { status: 200, bytes: GOOGLEBOT_RESOURCE_LIMIT + 1 };
      return { status: 200, bytes: 100 };
    };
    const report = await checkPageResources({
      pages: [a, b],
      resourcesOf: (p) => resources.get(p),
      robotsGroups: parseRobotsTxt("User-agent: *\nDisallow: /js/\n").groups,
      robotsHosts: new Set(["a.test"]),
      prober,
    });
    // Blocked files are not requested; CSS/JS first, most-referenced first.
    expect(requested).not.toContain("https://a.test/js/app.js");
    expect(requested[0]).toBe("https://a.test/ok.css");
    expect(report).toMatchObject({ distinctResources: 6, checked: 5, budget: 40 });
    expect(report.broken.map((r) => [r.url, r.status])).toEqual([
      ["https://a.test/gone.css", 404],
      ["https://a.test/missing.png", 410],
    ]);
    expect(report.blockedByRobots.map((r) => r.url)).toEqual(["https://a.test/js/app.js"]);
    expect(report.oversized.map((r) => r.url)).toEqual(["https://a.test/big.js"]);
    const byCode = Object.fromEntries(a.issues.map((i) => [i.code, i]));
    expect(Object.keys(byCode).sort()).toEqual(["IMAGE_BROKEN", "RESOURCE_BLOCKED_BY_ROBOTS", "RESOURCE_BROKEN", "RESOURCE_EXCEEDS_GOOGLEBOT_LIMIT"]);
    expect(byCode.RESOURCE_BROKEN.message).toContain("/gone.css (CSS, 404)");
    expect(byCode.IMAGE_BROKEN.message).not.toContain("forbidden.png");
    expect(b.issues).toEqual([]);
  });

  it("makes no requests without a prober (--no-probes) and still checks robots.txt", async () => {
    const p = page("/c");
    const report = await checkPageResources({
      pages: [p],
      resourcesOf: () => ({ css: [], js: ["https://a.test/js/x.js"], image: ["https://a.test/img/x.png"] }),
      robotsGroups: parseRobotsTxt("User-agent: *\nDisallow: /js/\nDisallow: /img/\n").groups,
      robotsHosts: new Set(["a.test"]),
      prober: null,
    });
    expect(report.checked).toBe(0);
    expect(report.budget).toBe(0);
    expect(p.issues.map((i) => i.code).sort()).toEqual(["IMAGE_BLOCKED_BY_ROBOTS", "RESOURCE_BLOCKED_BY_ROBOTS"]);
  });

  it("caps status checks at the budget", async () => {
    const many = page("/many");
    let calls = 0;
    const report = await checkPageResources({
      pages: [many],
      resourcesOf: () => ({ css: [], js: [], image: Array.from({ length: 60 }, (_, i) => `https://a.test/i${i}.png`) }),
      robotsGroups: [],
      robotsHosts: new Set(["a.test"]),
      prober: async () => { calls += 1; return { status: 200, bytes: null }; },
      budget: 10,
    });
    expect(calls).toBe(10);
    expect(report.checked).toBe(10);
  });
});

describe("httpResourceProber", () => {
  it("falls back to GET when HEAD fails, reads Content-Length, and stops reading past 2 MB", async () => {
    const big = Buffer.alloc(GOOGLEBOT_RESOURCE_LIMIT + 50_000, 97);
    await withSite(
      (req, res) => {
        if (req.url === "/nohead.css") {
          res.statusCode = req.method === "HEAD" ? 405 : 200;
          res.end(req.method === "HEAD" ? "" : "body{}");
          return;
        }
        if (req.url === "/sized.js") {
          res.setHeader("content-length", "123");
          res.end(req.method === "HEAD" ? undefined : "x".repeat(123));
          return;
        }
        if (req.url === "/chunked.js") {
          if (req.method === "HEAD") { res.end(); return; }
          res.write(big.subarray(0, 1_000_000));
          res.end(big.subarray(1_000_000));
          return;
        }
        res.statusCode = 404;
        res.end("nope");
      },
      async (origin) => {
        const probe = httpResourceProber({ userAgent: "test", timeoutMs: 3000 });
        expect(await probe(`${origin}/nohead.css`, "css")).toEqual({ status: 200, bytes: 6 });
        expect(await probe(`${origin}/sized.js`, "js")).toEqual({ status: 200, bytes: 123 });
        const chunked = await probe(`${origin}/chunked.js`, "js");
        expect(chunked.bytes).toBeGreaterThan(GOOGLEBOT_RESOURCE_LIMIT);
        expect(await probe(`${origin}/missing.png`, "image")).toEqual({ status: 404, bytes: null });
        expect(await probe("http://127.0.0.1:1/x.css", "css")).toEqual({ status: 0, bytes: null });
      },
    );
  });
});
