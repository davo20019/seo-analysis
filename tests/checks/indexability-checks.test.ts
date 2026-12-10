import { load } from "cheerio";
import { describe, expect, it } from "vitest";

import {
  analyzeLinks,
  checkCharsetDeclaration,
  checkDoctype,
  checkHeadPlacement,
  checkMetaRefresh,
  checkMultipleCanonicals,
  checkMultipleDescriptions,
  checkOgUrlCanonical,
  checkSchemaOnNoindex,
  parseRefresh,
} from "../../src/checks/indexability-checks.js";

const PAGE = "https://example.com/page/";

function head(rawHtml: string) {
  return checkHeadPlacement(load(rawHtml), rawHtml);
}

describe("checkHeadPlacement", () => {
  it("passes a valid head, including noscript pixels and JSON-LD", () => {
    const raw = `<!doctype html><html><head><meta charset="utf-8"><title>T</title>
      <noscript><img src="https://px.example/p.gif"></noscript>
      <script type="application/ld+json">{}</script><style>a{}</style>
      <meta name="robots" content="noindex"><link rel="canonical" href="/x"></head><body><p>Hi</p></body></html>`;
    expect(head(raw)).toEqual([]);
  });

  it("names the invalid element that closes head early and the tags after it", () => {
    const raw = `<!doctype html><html><head><title>T</title>
<img src="/pixel.gif">
<meta name="robots" content="noindex"><link rel="canonical" href="/x"></head><body><p>Hi</p></body></html>`;
    const [issue] = head(raw);
    expect(issue.code).toBe("SEO_TAGS_OUTSIDE_HEAD");
    expect(issue.severity).toBe("high");
    expect(issue.message).toContain("<img> on line 2");
    expect(issue.message).toContain("robots meta, canonical");
    expect(issue.message).not.toContain("title");
  });

  it("treats stray text in head as the culprit", () => {
    const raw = `<html><head>oops<meta name="description" content="d"></head><body></body></html>`;
    const [issue] = head(raw);
    expect(issue.severity).toBe("medium");
    expect(issue.message).toContain('text "oops"');
  });

  it("reports tags written in body without blaming a head element", () => {
    const raw = `<!doctype html><html><head><title>T</title></head><body><p>x</p><link rel="canonical" href="/x"></body></html>`;
    const [issue] = head(raw);
    expect(issue.severity).toBe("high");
    expect(issue.message).toContain("canonical is in <body>");
    expect(issue.message).not.toContain("ends it early");
  });

  it("ignores body content after an explicit </head> without a <body> tag", () => {
    const raw = `<html><head><title>T</title></head><div>x</div><meta name="description" content="d">`;
    const [issue] = head(raw);
    expect(issue.message).toContain("meta description is in <body>");
    expect(issue.message).not.toContain("<div>");
  });

  it("ignores microdata meta, SVG titles and head-invalid elements with no SEO tags after them", () => {
    const raw = `<html><head><title>T</title><div></div></head><body><span itemprop="offers"><meta itemprop="price" content="1"><meta name="description" itemprop="description" content="x"></span><svg><title>Icon</title></svg></body></html>`;
    expect(head(raw)).toEqual([]);
  });
});

describe("checkMultipleCanonicals / checkMultipleDescriptions", () => {
  it("flags different canonicals only", () => {
    const same = load('<link rel="canonical" href="/a"><link rel="canonical" href="https://example.com/a">');
    expect(checkMultipleCanonicals(same, PAGE)).toEqual([]);
    const diff = load('<link rel="canonical" href="/a"><link rel="Canonical" href="/b">');
    const [issue] = checkMultipleCanonicals(diff, PAGE);
    expect(issue.code).toBe("CANONICAL_MULTIPLE");
    expect(issue.message).toContain("https://example.com/a, https://example.com/b");
  });

  it("flags different descriptions only", () => {
    expect(checkMultipleDescriptions(load('<meta name="description" content="A b"><meta name="description" content="A  b">'))).toEqual([]);
    expect(checkMultipleDescriptions(load('<meta name="description" content="A"><meta name="Description" content="B">'))[0].code)
      .toBe("META_DESCRIPTION_MULTIPLE");
  });
});

describe("checkMetaRefresh", () => {
  it("parses refresh values", () => {
    expect(parseRefresh("0; url=/next")).toEqual({ delay: 0, url: "/next" });
    expect(parseRefresh("5;URL='https://x.com/a'")).toEqual({ delay: 5, url: "https://x.com/a" });
    expect(parseRefresh("30")).toBeNull();
  });

  it("flags instant refresh as low and delayed as medium", () => {
    const instant = checkMetaRefresh(load('<meta http-equiv="refresh" content="0;url=/new/">'), {}, PAGE, PAGE);
    expect(instant[0].severity).toBe("low");
    expect(instant[0].message).toContain("https://example.com/new/");
    const delayed = checkMetaRefresh(load(""), { refresh: "5; url=https://example.com/other" }, PAGE, PAGE);
    expect(delayed[0].severity).toBe("medium");
    expect(delayed[0].message).toContain("Refresh header");
  });

  it("ignores reloads and self refresh", () => {
    expect(checkMetaRefresh(load('<meta http-equiv="refresh" content="300">'), {}, PAGE, PAGE)).toEqual([]);
    expect(checkMetaRefresh(load('<meta http-equiv="refresh" content="60; url=/page/">'), {}, PAGE, PAGE)).toEqual([]);
  });
});

describe("checkDoctype / checkCharsetDeclaration", () => {
  it("accepts a doctype after BOM, comments and an XML declaration", () => {
    expect(checkDoctype("\uFEFF <!-- c --><!DOCTYPE html><html></html>")).toEqual([]);
    expect(checkDoctype('<?xml version="1.0"?>\n<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Strict//EN" "x"><html>')).toEqual([]);
    expect(checkDoctype("<html><head></head></html>")[0].code).toBe("HTML_DOCTYPE_MISSING");
  });

  it("needs a charset in the header, a BOM or a meta in the first 1024 bytes", () => {
    const late = `<!doctype html><html><head><title>${"x".repeat(1100)}</title><meta charset="utf-8">`;
    expect(checkCharsetDeclaration(late, "text/html; charset=utf-8", false)).toEqual([]);
    expect(checkCharsetDeclaration(late, "text/html", true)).toEqual([]);
    expect(checkCharsetDeclaration('<!doctype html><meta http-equiv="Content-Type" content="text/html; charset=utf-8">', "text/html", false)).toEqual([]);
    const [issue] = checkCharsetDeclaration(late, "text/html", false);
    expect(issue.code).toBe("HTML_CHARSET_LATE");
    expect(issue.message).toContain("after the first 1024 bytes");
    expect(checkCharsetDeclaration("<!doctype html><title>x</title>", null, false)[0].message).toContain("declares none");
  });

  it("counts bytes, not characters", () => {
    // 600 two-byte characters push the meta past byte 1024.
    const raw = `<!doctype html><title>${"é".repeat(600)}</title><meta charset="utf-8">`;
    expect(checkCharsetDeclaration(raw, "text/html", false)).toHaveLength(1);
  });
});

describe("checkOgUrlCanonical / checkSchemaOnNoindex", () => {
  it("compares og:url with the canonical, ignoring a trailing slash", () => {
    expect(checkOgUrlCanonical(load('<meta property="og:url" content="https://example.com/page">'), PAGE, PAGE)).toEqual([]);
    expect(checkOgUrlCanonical(load('<meta property="og:url" content="/other/">'), PAGE, PAGE)[0].code).toBe("OG_URL_CANONICAL_MISMATCH");
    expect(checkOgUrlCanonical(load('<meta property="og:url" content="/other/">'), null, PAGE)).toEqual([]);
  });

  it("flags rich-result types on noindex pages only", () => {
    expect(checkSchemaOnNoindex(["Organization", "WebSite"], true)).toEqual([]);
    expect(checkSchemaOnNoindex(["Product"], false)).toEqual([]);
    const [issue] = checkSchemaOnNoindex(["Product", "Organization"], true);
    expect(issue.severity).toBe("info");
    expect(issue.message).toContain("Product");
  });
});

describe("analyzeLinks", () => {
  const hosts = new Set(["example.com", "www.example.com"]);
  const run = (body: string, pageNofollow = false, pageUrl = PAGE) =>
    analyzeLinks(load(body), { pageUrl, baseUrl: pageUrl, allowedHosts: hosts, pageNofollow });
  const codes = (body: string) => run(body).issues.map((i) => i.code);

  it("flags local and file links but not tutorial URLs shown as text", () => {
    expect(codes('<a href="http://localhost:3000/about">About</a>')).toEqual(["LINK_LOCAL_URL"]);
    expect(codes('<a href="file:///C:/site/index.html">Home</a>')).toEqual(["LINK_LOCAL_URL"]);
    expect(codes('<a href="\\\\server\\share\\doc.pdf">Doc</a>')).toEqual(["LINK_LOCAL_URL"]);
    expect(codes('<a href="http://127.0.0.1:8080/">http://127.0.0.1:8080/</a>')).toEqual([]);
    expect(codes('<code><a href="http://localhost:3000/">open the app</a></code>')).toEqual([]);
  });

  it("flags javascript: navigation, not no-op toggles", () => {
    expect(codes(`<a href="javascript:void(0)">Menu</a><a href="javascript:;">X</a><a href="javascript:toggle()">T</a>`)).toEqual([]);
    expect(codes(`<a href="javascript:window.location.href='/products'">P</a>`)).toEqual(["LINK_JAVASCRIPT_HREF"]);
    expect(codes(`<a href="javascript:goTo('products')">P</a>`)).toEqual(["LINK_JAVASCRIPT_HREF"]);
  });

  it("flags same-page fragments with no matching id", () => {
    const ok = '<a href="#pricing">P</a><a href="#top">Top</a><a href="#">x</a><a href="#/route">r</a><a href="#a=1">s</a><a href="#old">o</a><section id="pricing"></section><a name="old"></a>';
    expect(codes(ok)).toEqual([]);
    expect(codes('<a href="#tab2" data-toggle="tab">T</a>')).toEqual([]);
    const [issue] = run('<a href="#faq">FAQ</a><a href="https://example.com/page/#contact">C</a><a href="/other/#gone">O</a>').issues;
    expect(issue.code).toBe("LINK_FRAGMENT_MISSING");
    expect(issue.message).toContain("2 same-page");
  });

  it("flags http internal links on https pages", () => {
    expect(codes('<a href="http://www.example.com/a">A</a>')).toEqual(["INTERNAL_LINK_HTTP"]);
    expect(run('<a href="http://example.com/a">A</a>', false, "http://example.com/").issues).toEqual([]);
    expect(codes('<a href="http://other.com/a">A</a>')).toEqual([]);
  });

  it("tracks nofollow-only internal targets", () => {
    const result = run('<a rel="nofollow" href="/a">A</a><a rel="nofollow" href="/b">B</a><a href="/b">B</a><a rel="nofollow" href="https://other.com/">x</a>');
    expect(result.relNofollowLinks).toEqual(["https://example.com/a"]);
    expect(result.nofollowLinks).toEqual(["https://example.com/a"]);
    const pageLevel = run('<a href="/a">A</a><a href="/b">B</a>', true);
    expect(pageLevel.relNofollowLinks).toEqual([]);
    expect(pageLevel.nofollowLinks).toEqual(["https://example.com/a", "https://example.com/b"]);
  });
});
