import { describe, expect, it } from "vitest";

import { parseRobotsTxt } from "../../src/checks/robots-checks.js";
import {
  checkSitemapFiles,
  checkSitemapListedUrls,
  checkSitemapUrlHosts,
  sitemapFormatProblem,
  xmlWellFormednessError,
  type SitemapFileStat,
} from "../../src/checks/sitemap-validity.js";
import type { PageReport } from "../../src/types.js";

const O = "https://example.com";

describe("xmlWellFormednessError", () => {
  it("accepts well-formed sitemaps with declarations, namespaces, comments, CDATA and entities", () => {
    const xml = `﻿<?xml version="1.0" encoding="UTF-8"?>
<!-- generated -->
<?xml-stylesheet type="text/xsl" href="/sitemap.xsl"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
  <url><loc>${O}/a?x=1&amp;y=2</loc><lastmod>2026-01-01</lastmod></url>
  <url><loc><![CDATA[${O}/b?x=1&y=2]]></loc><image:image><image:loc>${O}/i.png</image:loc></image:image></url>
  <url><loc>${O}/caf&#233;</loc></url>
  <url><loc>${O}/empty</loc><priority/></url>
</urlset>
`;
    expect(xmlWellFormednessError(xml)).toBeNull();
  });

  it("finds unescaped ampersands, bad nesting, unclosed elements and junk after the root", () => {
    expect(xmlWellFormednessError(`<urlset>\n<url><loc>${O}/a?x=1&y=2</loc></url></urlset>`)).toBe("line 2: unescaped `&` (write `&amp;`)");
    expect(xmlWellFormednessError(`<urlset><url><loc>${O}/a</url></loc></urlset>`)).toBe("line 1: </url> closes <loc>");
    expect(xmlWellFormednessError(`<urlset><url><loc>${O}/a</loc></url>`)).toBe("unclosed element <urlset> at the end of the file");
    expect(xmlWellFormednessError(`<urlset></urlset><urlset></urlset>`)).toBe("line 1: more than one root element");
    expect(xmlWellFormednessError(`<urlset></urlset>\ntrailing`)).toBe("line 2: text outside the root element");
    expect(xmlWellFormednessError(`<urlset><loc>a < b</loc></urlset>`)).toBe("line 1: malformed tag or unescaped `<`");
    expect(xmlWellFormednessError(`<urlset><loc>&nbsp;</loc></urlset>`)).toBe("line 1: unescaped `&` (write `&amp;`)");
  });
});

describe("sitemapFormatProblem", () => {
  it("flags HTML at a declared sitemap URL but not plain-text or feed sitemaps", () => {
    expect(sitemapFormatProblem("<!doctype html><html><body>app</body></html>", "unknown", false)).toBe("is an HTML page, not an XML sitemap");
    expect(sitemapFormatProblem(`${O}/a\n${O}/b\n`, "unknown", false)).toBeNull();
    expect(sitemapFormatProblem(`<?xml version="1.0"?><rss version="2.0"><channel></channel></rss>`, "unknown", false)).toBeNull();
    expect(sitemapFormatProblem(`<urlset><url><loc>${O}/a&b</loc></url></urlset>`, "urlset", false)).toContain("unescaped");
    // A cut-off file is reported as too large, not as a parse error.
    expect(sitemapFormatProblem(`<urlset><url><loc>${O}/a</loc>`, "urlset", true)).toBeNull();
  });
});

describe("checkSitemapFiles", () => {
  const file = (over: Partial<SitemapFileStat>): SitemapFileStat => ({
    url: `${O}/sitemap.xml`, declared: true, kind: "urlset", bytes: 1000, truncated: false, entryCount: 10, problem: null, ...over,
  });

  it("reports invalid declared files and ignores an undeclared /sitemap.xml guess that isn't a sitemap", () => {
    expect(checkSitemapFiles([file({})])).toEqual([]);
    const [issue] = checkSitemapFiles([file({ problem: "line 3: unescaped `&` (write `&amp;`)" })]);
    expect(issue.code).toBe("SITEMAP_INVALID");
    expect(issue.message).toContain(`${O}/sitemap.xml (line 3`);
    expect(checkSitemapFiles([file({ declared: false, kind: "unknown", problem: "is an HTML page, not an XML sitemap" })])).toEqual([]);
    expect(checkSitemapFiles([file({ declared: true, kind: "unknown", problem: "is an HTML page, not an XML sitemap" })])[0].code).toBe("SITEMAP_INVALID");
  });

  it("reports files over 50,000 URLs or 50 MB", () => {
    expect(checkSitemapFiles([file({ entryCount: 50_000 })])).toEqual([]);
    const [issue] = checkSitemapFiles([file({ entryCount: 50_001 }), file({ url: `${O}/big.xml`, truncated: true })]);
    expect(issue.code).toBe("SITEMAP_TOO_LARGE");
    expect(issue.message).toContain("50,001 URLs");
    expect(issue.message).toContain(`${O}/big.xml (over 50 MB uncompressed)`);
  });
});

describe("checkSitemapUrlHosts", () => {
  it("allows the site host, its www twin and subdomains", () => {
    expect(checkSitemapUrlHosts([`${O}/a`, "https://www.example.com/b", "https://shop.example.com/c"], ["example.com"], "https:")).toEqual([]);
  });

  it("flags foreign hosts and http URLs on an https site", () => {
    const [issue] = checkSitemapUrlHosts([`${O}/a`, "https://staging.example.net/b", "http://example.com/c"], ["example.com", "www.example.com"], "https:");
    expect(issue.code).toBe("SITEMAP_URL_WRONG_HOST");
    expect(issue.message).toContain("1 on another host (staging.example.net");
    expect(issue.message).toContain("1 use http:// on an https site");
  });

  it("doesn't treat a parent domain as foreign or flag http on an http site", () => {
    expect(checkSitemapUrlHosts(["https://example.com/a"], ["blog.example.com"], "https:")[0].code).toBe("SITEMAP_URL_WRONG_HOST");
    expect(checkSitemapUrlHosts(["http://example.com/a"], ["example.com"], "http:")).toEqual([]);
  });
});

function page(url: string, over: Partial<PageReport> = {}): PageReport {
  return {
    url,
    finalUrl: url,
    status: 200,
    contentType: "text/html",
    redirectChain: [],
    issues: [],
    discoveredLinks: [],
    checks: {} as PageReport["checks"],
    ...over,
  } as PageReport;
}

describe("checkSitemapListedUrls", () => {
  const noindex = new Set([`${O}/hidden`]);
  const base = {
    robotsGroups: [],
    robotsOrigins: [O],
    hasNoindex: (p: PageReport) => noindex.has(p.finalUrl),
  };

  it("judges crawled sitemap URLs by exact match and notes partial coverage", () => {
    const issues = checkSitemapListedUrls({
      ...base,
      sitemapUrls: [`${O}/`, `${O}/gone`, `${O}/old`, `${O}/hidden`, `${O}/slash`, `${O}/never-crawled`],
      pages: [
        page(`${O}/`),
        page(`${O}/gone`, { status: 404 }),
        page(`${O}/old`, { finalUrl: `${O}/new`, redirectChain: [{ fromUrl: `${O}/old`, toUrl: `${O}/new`, status: 301 }] }),
        page(`${O}/hidden`),
        // The sitemap lists /slash; a link to /slash/ redirecting elsewhere must not count.
        page(`${O}/slash/`, { finalUrl: `${O}/other`, redirectChain: [{ fromUrl: `${O}/slash/`, toUrl: `${O}/other`, status: 301 }] }),
      ],
    });
    expect(issues.map((i) => `${i.code}:${i.severity}`)).toEqual([
      "SITEMAP_URL_ERROR:medium",
      "SITEMAP_URL_REDIRECTS:low",
      "SITEMAP_URL_NOINDEX:medium",
    ]);
    expect(issues[0].message).toBe(`1 sitemap URL(s) return an error status: ${O}/gone (404) (4 of 6 sitemap URLs were crawled; the rest weren't checked).`);
    expect(issues[1].message).toContain(`${O}/old -> ${O}/new`);
    expect(issues[2].message).toContain(`${O}/hidden`);
  });

  it("counts redirect sources and skips failed or rate-limited fetches", () => {
    const issues = checkSitemapListedUrls({
      ...base,
      sitemapUrls: [`${O}/a`, `${O}/b`, `${O}/c`],
      pages: [page(`${O}/b`, { status: 0 }), page(`${O}/c`, { status: 429 })],
      redirectSources: [{ url: `${O}/a`, finalUrl: `${O}/a/` }],
    });
    expect(issues.map((i) => i.code)).toEqual(["SITEMAP_URL_REDIRECTS"]);
  });

  it("flags sitemap URLs robots.txt blocks for Googlebot, on the robots origin only", () => {
    const { groups } = parseRobotsTxt("User-agent: *\nDisallow: /private/\nUser-agent: Googlebot\nDisallow: /drafts/\n");
    const issues = checkSitemapListedUrls({
      ...base,
      robotsGroups: groups,
      sitemapUrls: [`${O}/ok`, `${O}/drafts/x`, `${O}/private/y`, "https://cdn.example.com/drafts/z"],
      pages: [],
    });
    expect(issues).toHaveLength(1);
    expect(issues[0].code).toBe("SITEMAP_URL_BLOCKED");
    // Googlebot obeys its own group only, so /private/ is allowed for it.
    expect(issues[0].message).toBe(`robots.txt disallows 1 of 3 sitemap URL(s) for Googlebot: ${O}/drafts/x.`);
    expect(checkSitemapListedUrls({ ...base, robotsGroups: groups, robotsBlocksAll: true, sitemapUrls: [`${O}/drafts/x`], pages: [] })).toEqual([]);
  });
});
