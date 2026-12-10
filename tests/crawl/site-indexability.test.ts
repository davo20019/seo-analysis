import { describe, expect, it } from "vitest";

import { analyzeSite } from "../../src/analyzer.js";
import { setPageFacts, emptyFacts } from "../../src/crawl/page-facts.js";
import {
  applyClickDepthIssues,
  applyInternalNofollowIssues,
  applyTemporaryRedirectIssues,
  computeClickDepths,
  isSuspectTemporaryHop,
  probeUncrawledLinkTargets,
  uncrawledLinkTargets,
} from "../../src/crawl/site-indexability.js";
import { createEmptyChecks } from "../../src/crawl/util.js";
import type { PageReport } from "../../src/types.js";
import { FAST, html, withSite } from "../helpers/site-server.js";

const O = "https://example.com";

function page(path: string, links: string[] = [], extra: Partial<PageReport> = {}): PageReport {
  return {
    url: `${O}${path}`,
    finalUrl: `${O}${path}`,
    status: 200,
    contentType: "text/html",
    redirectChain: [],
    checks: createEmptyChecks(),
    issues: [],
    discoveredLinks: links.map((l) => `${O}${l}`),
    ...extra,
  };
}

const codes = (p: PageReport | undefined): string[] => p?.issues.map((i) => i.code) ?? [];

describe("computeClickDepths", () => {
  it("stores the shortest link path from the start page", () => {
    const pages = [
      page("/", ["/a", "/b"]),
      page("/a", ["/c"]),
      page("/b", ["/c", "/d"]),
      page("/c", ["/d"]),
      page("/d", ["/e"]),
      page("/e", ["/f"]),
      page("/f", []),
      page("/island", []),
    ];
    computeClickDepths(pages, pages[0]);
    expect(pages.map((p) => p.depth)).toEqual([0, 1, 1, 2, 2, 3, 4, undefined]);
    pages.push(page("/g", []));
    pages[6].discoveredLinks.push(`${O}/g`);
    computeClickDepths(pages, pages[0]);
    applyClickDepthIssues(pages);
    expect(pages[8].depth).toBe(5);
    expect(codes(pages[8])).toEqual(["CLICK_DEPTH_HIGH"]);
    expect(codes(pages[6])).toEqual([]);
  });

  it("follows links to redirecting URLs", () => {
    const target = page("/new", [], { url: `${O}/old`, redirectChain: [{ fromUrl: `${O}/old`, toUrl: `${O}/new`, status: 301 }] });
    const pages = [page("/", ["/old"]), target];
    computeClickDepths(pages, pages[0]);
    expect(target.depth).toBe(1);
  });
});

describe("isSuspectTemporaryHop", () => {
  const hop = (from: string, to: string, status = 302) => ({ fromUrl: `${O}${from}`, toUrl: `${O}${to}`, status });

  it("flags same-site path moves with 302/307", () => {
    expect(isSuspectTemporaryHop(hop("/old-guide", "/guide"))).toBe(true);
    expect(isSuspectTemporaryHop(hop("/old-guide", "/guide", 307))).toBe(true);
    expect(isSuspectTemporaryHop({ fromUrl: "http://example.com/a", toUrl: "https://example.com/a", status: 302 })).toBe(true);
    expect(isSuspectTemporaryHop({ fromUrl: "https://example.com/a", toUrl: "https://www.example.com/a", status: 302 })).toBe(true);
  });

  it("skips permanent, login, locale, query-only, homepage and trailing-slash redirects", () => {
    expect(isSuspectTemporaryHop(hop("/old", "/new", 301))).toBe(false);
    expect(isSuspectTemporaryHop(hop("/account/orders", "/login?next=/account/orders"))).toBe(false);
    expect(isSuspectTemporaryHop(hop("/pricing", "/es/pricing"))).toBe(false);
    expect(isSuspectTemporaryHop(hop("/pricing", "/pricing?lang=es"))).toBe(false);
    expect(isSuspectTemporaryHop(hop("/search", "/search?sid=1"))).toBe(false);
    expect(isSuspectTemporaryHop(hop("/", "/home"))).toBe(false);
    expect(isSuspectTemporaryHop(hop("/docs", "/docs/"))).toBe(false);
    expect(isSuspectTemporaryHop({ fromUrl: `${O}/a`, toUrl: "https://other.com/a", status: 302 })).toBe(false);
  });

  it("reports the redirect on the destination page", () => {
    const dest = page("/guide", [], { url: `${O}/old-guide`, redirectChain: [{ fromUrl: `${O}/old-guide`, toUrl: `${O}/guide`, status: 302 }] });
    const pages = [page("/", ["/old-guide"]), dest];
    applyTemporaryRedirectIssues(pages, []);
    expect(codes(dest)).toEqual(["REDIRECT_TEMPORARY"]);
    expect(dest.issues[0].message).toContain("/old-guide (302) -> https://example.com/guide");
  });
});

describe("applyInternalNofollowIssues", () => {
  const context = {
    redirectSources: [],
    robotsGroups: [{ userAgents: ["*"], rules: [{ type: "disallow" as const, path: "/login" }] }],
    robotsAgent: "Googlebot",
    robotsOrigin: O,
    startUrl: `${O}/`,
    linkGraphCoverageLimited: false,
  };

  it("skips nofollow links to blocked or non-indexable targets", () => {
    const home = page("/", ["/a", "/login", "/private"]);
    setPageFacts(home, { ...emptyFacts(), nofollowLinks: [`${O}/a`, `${O}/login`, `${O}/private`], relNofollowLinks: [`${O}/a`, `${O}/login`, `${O}/private`] });
    const a = page("/a");
    const priv = page("/private", [], { issues: [{ code: "ROBOTS_NOINDEX", severity: "high", message: "", recommendation: "" }] });
    const pages = [home, a, priv];
    applyInternalNofollowIssues(pages, context);
    expect(codes(home)).toEqual(["INTERNAL_LINK_NOFOLLOW"]);
    expect(home.issues[0].message).toContain("1 internal link(s)");
    expect(codes(a)).toEqual(["INTERNAL_LINK_NOFOLLOW_ONLY"]);
  });

  it("does not report nofollow-only inlinks when another page follows, or on capped crawls", () => {
    const home = page("/", ["/a", "/b"]);
    setPageFacts(home, { ...emptyFacts(), nofollowLinks: [`${O}/a`], relNofollowLinks: [`${O}/a`] });
    const b = page("/b", ["/a"]);
    const a = page("/a");
    applyInternalNofollowIssues([home, b, a], context);
    expect(codes(a)).toEqual([]);

    const home2 = page("/", ["/a"]);
    setPageFacts(home2, { ...emptyFacts(), nofollowLinks: [`${O}/a`], relNofollowLinks: [] });
    const a2 = page("/a");
    applyInternalNofollowIssues([home2, a2], { ...context, linkGraphCoverageLimited: true });
    expect(codes(a2)).toEqual([]);
    applyInternalNofollowIssues([home2, a2], context);
    expect(codes(a2)).toEqual(["INTERNAL_LINK_NOFOLLOW_ONLY"]);
  });
});

describe("uncrawled internal link targets", () => {
  it("picks uncrawled, eligible targets, most-linked first", () => {
    const pages = [page("/", ["/a", "/x", "/y", "/blocked"]), page("/a", ["/y", "/"])];
    const targets = uncrawledLinkTargets(pages, { isEligible: (url) => !url.endsWith("/blocked") });
    expect(targets).toEqual([`${O}/y`, `${O}/x`]);
    expect(uncrawledLinkTargets(pages, { isEligible: () => true, limit: 1 })).toEqual([`${O}/y`]);
  });

  it("falls back to GET when HEAD fails or errors", async () => {
    const calls: string[] = [];
    const statuses = await probeUncrawledLinkTargets([`${O}/head-405`, `${O}/gone`, `${O}/ok`, `${O}/down`], async (url, method) => {
      calls.push(`${method} ${url.slice(O.length)}`);
      if (url.endsWith("/head-405")) return method === "HEAD" ? 405 : 200;
      if (url.endsWith("/gone")) return 404;
      if (url.endsWith("/down")) throw new Error("reset");
      return 200;
    });
    expect([...statuses.entries()]).toEqual([[`${O}/head-405`, 200], [`${O}/gone`, 404], [`${O}/ok`, 200], [`${O}/down`, 0]]);
    expect(calls.filter((c) => c.startsWith("GET"))).toEqual(["GET /head-405", "GET /gone", "GET /down"]);
  });

  it("reports broken uncrawled targets on the linking page, skipping robots-blocked ones and --no-probes", async () => {
    let blockedRequests = 0;
    await withSite((req, res) => {
      const path = req.url ?? "/";
      if (path === "/blocked") blockedRequests += 1;
      if (path === "/robots.txt") {
        res.setHeader("content-type", "text/plain");
        res.end("User-agent: *\nDisallow: /blocked\n");
        return;
      }
      if (path === "/") {
        res.setHeader("content-type", "text/html");
        res.end(html('<a href="/gone">Gone</a> <a href="/head-405">Head</a> <a href="/blocked">Blocked</a> <a href="/fine">Fine</a>'));
        return;
      }
      if (path === "/head-405" || path === "/fine") {
        res.statusCode = req.method === "HEAD" && path === "/head-405" ? 405 : 200;
        res.setHeader("content-type", "text/html");
        res.end(req.method === "HEAD" ? undefined : html("<p>ok</p>"));
        return;
      }
      res.statusCode = 404;
      res.end("not found");
    }, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 1, seedSitemap: false });
      const broken = report.pages[0].issues.find((i) => i.code === "INTERNAL_LINK_BROKEN");
      expect(broken?.message).toContain(`${origin}/gone (HTTP 404)`);
      expect(broken?.message).toContain("1 internal link(s)");
      expect(blockedRequests).toBe(0);

      const quiet = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 1, seedSitemap: false, probes: false });
      expect(codes(quiet.pages[0])).not.toContain("INTERNAL_LINK_BROKEN");
    });
  });
});

describe("indexability checks in a crawl", () => {
  const head = (extra: string) => `<title>A page title that is long enough</title>${extra}`;
  const routes = {
    "/robots.txt": { headers: { "content-type": "text/plain" }, body: "User-agent: *\nDisallow: /blocked\nDisallow: /private-canon\n" },
    "/": {
      body: html(
        ['/d1', '/dup', '/canon-noidx', '/noidx-target', '/chain-src', '/chain-mid', '/loop-a', '/loop-b', '/canon-blocked', '/blocked', '/old-guide', '/refresh', '/head-broken']
          .map((p) => `<a href="${p}">Link ${p}</a>`).join(" ") + ' <a rel="nofollow" href="/quiet">Quiet</a>',
      ),
    },
    "/d1": { body: html('<a href="/d2">Next</a>') },
    "/d2": { body: html('<a href="/d3">Next</a>') },
    "/d3": { body: html('<a href="/d4">Next</a>') },
    "/d4": { body: html('<a href="/d5">Next</a>') },
    "/d5": { body: html('<a href="/">Home page</a>') },
    "/quiet": { body: html('<a href="/">Home page</a>') },
    "/dup": { body: html("<p>x</p>", head('<link rel="canonical" href="{origin}/moved">')) },
    "/moved": { status: 301, headers: { location: "/final" } },
    "/final": { body: html("<p>final</p>") },
    "/canon-noidx": { body: html("<p>x</p>", head('<link rel="canonical" href="{origin}/noidx-target">')) },
    "/noidx-target": { body: html("<p>x</p>", head('<meta name="robots" content="noindex">')) },
    "/chain-src": { body: html("<p>x</p>", head('<link rel="canonical" href="{origin}/chain-mid">')) },
    "/chain-mid": { body: html("<p>x</p>", head('<link rel="canonical" href="{origin}/chain-end">')) },
    "/loop-a": { body: html("<p>x</p>", head('<link rel="canonical" href="{origin}/loop-b">')) },
    "/loop-b": { body: html("<p>x</p>", head('<link rel="canonical" href="{origin}/loop-a">')) },
    "/canon-blocked": { body: html("<p>x</p>", head('<link rel="canonical" href="{origin}/private-canon">')) },
    "/private-canon": { body: html("<p>x</p>") },
    "/blocked": { body: html("<p>x</p>", head('<meta name="robots" content="noindex">')) },
    "/old-guide": { status: 302, headers: { location: "/guide" } },
    "/guide": { body: html('<a href="/">Home page</a>') },
    "/refresh": { body: html("<p>x</p>", head('<meta http-equiv="refresh" content="0; url=/guide">')) },
    "/head-broken": {
      body: '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>A page title that is long enough</title><iframe src="/x"></iframe><meta name="robots" content="noindex"></head><body><p>x</p></body></html>',
    },
  };

  it("reports canonical target quality, conflicts, nofollow, depth, redirects and head placement", async () => {
    await withSite(routes, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 60, concurrency: 2, seedSitemap: false });
      const at = (path: string) => report.pages.find((p) => p.finalUrl === `${origin}${path}`);

      expect(codes(at("/dup"))).toContain("CANONICAL_TARGET_REDIRECTS");
      expect(at("/dup")?.issues.find((i) => i.code === "CANONICAL_TARGET_REDIRECTS")?.message).toContain(`${origin}/final`);
      expect(codes(at("/canon-noidx"))).toContain("CANONICAL_TARGET_NOINDEX");
      expect(codes(at("/chain-src"))).toContain("CANONICAL_CHAIN");
      expect(at("/loop-a")?.issues.find((i) => i.code === "CANONICAL_CHAIN")?.message).toContain("loop");
      expect(codes(at("/canon-blocked"))).toContain("CANONICAL_TARGET_DISALLOWED");
      expect(codes(at("/blocked"))).toContain("NOINDEX_BLOCKED_BY_ROBOTS");
      expect(codes(at("/noidx-target"))).not.toContain("NOINDEX_BLOCKED_BY_ROBOTS");
      expect(codes(at("/"))).toContain("INTERNAL_LINK_NOFOLLOW");
      expect(codes(at("/quiet"))).toContain("INTERNAL_LINK_NOFOLLOW_ONLY");
      expect(at("/d5")?.depth).toBe(5);
      expect(codes(at("/d5"))).toContain("CLICK_DEPTH_HIGH");
      expect(codes(at("/d4"))).not.toContain("CLICK_DEPTH_HIGH");
      expect(at("/")?.depth).toBe(0);
      expect(codes(at("/guide"))).toContain("REDIRECT_TEMPORARY");
      expect(codes(at("/refresh"))).toContain("META_REFRESH_REDIRECT");
      const broken = at("/head-broken")?.issues.find((i) => i.code === "SEO_TAGS_OUTSIDE_HEAD");
      expect(broken?.severity).toBe("high");
      expect(broken?.message).toContain("<iframe>");

      // Nothing new fires on the plain pages.
      const newCodes = ["SEO_TAGS_OUTSIDE_HEAD", "HTML_DOCTYPE_MISSING", "HTML_CHARSET_LATE", "LINK_FRAGMENT_MISSING", "CANONICAL_MULTIPLE"];
      for (const path of ["/d1", "/d2", "/guide", "/final"]) {
        expect(codes(at(path)).filter((c) => newCodes.includes(c))).toEqual([]);
      }
    });
  });

  it("does not report click depth when the crawl is capped", async () => {
    await withSite(routes, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 6, concurrency: 1, seedSitemap: false });
      expect(report.pages.flatMap((p) => codes(p))).not.toContain("CLICK_DEPTH_HIGH");
      expect(report.pages.flatMap((p) => codes(p))).not.toContain("INTERNAL_LINK_NOFOLLOW_ONLY");
    });
  });
});
