import { load } from "cheerio";
import { describe, expect, it } from "vitest";

import {
  checkByline,
  checkContentDate,
  checkDataNosnippet,
  checkHtmlSize,
  checkJsDependentRendered,
  checkJsDependentStatic,
  checkRenderSeoTagsChanged,
  checkSchemaDates,
  checkSoft404Candidate,
  checkStructureFlat,
  isArticleLike,
  seoTagSnapshot,
} from "../../src/checks/content-checks.js";
import { parseJsonLdScripts } from "../../src/checks/schema-checks.js";

const words = (n: number, w = "word") => Array.from({ length: n }, () => w).join(" ");
const MB = 1024 * 1024;

describe("checkHtmlSize (HTML_EXCEEDS_GOOGLEBOT_LIMIT)", () => {
  it("is silent below 1.5 MB", () => {
    expect(checkHtmlSize("<html></html>", 1.4 * MB, false)).toEqual([]);
  });
  it("is low between 1.5 MB and 2 MB", () => {
    const [issue] = checkHtmlSize("<html></html>", 1.8 * MB, false);
    expect([issue.code, issue.severity]).toEqual(["HTML_EXCEEDS_GOOGLEBOT_LIMIT", "low"]);
  });
  it("is high above 2 MB and names head tags that sit past the limit", () => {
    const html = `<html><head><title>x</title></head><body>${"a".repeat(2.1 * MB)}<link rel="canonical" href="/x"><script type="application/ld+json">{}</script></body></html>`;
    const [issue] = checkHtmlSize(html, Buffer.byteLength(html), false);
    expect(issue.severity).toBe("high");
    expect(issue.message).toMatch(/canonical/);
    expect(issue.message).toMatch(/JSON-LD/);
  });
  it("treats a body truncated at the read cap as over the limit", () => {
    expect(checkHtmlSize("<html>", 10 * MB, true)[0].severity).toBe("high");
  });
});

describe("checkSoft404Candidate", () => {
  const base = { status: 200, title: "Page not found | Shop", h1s: [] as string[], mainWordCount: 20, schemaTypes: [] as string[] };
  it("flags a 200 page that says not found", () => {
    expect(checkSoft404Candidate(base).map((i) => i.code)).toEqual(["SOFT_404_CANDIDATE"]);
    expect(checkSoft404Candidate({ ...base, title: "Shop", h1s: ["404"] })).toHaveLength(1);
  });
  it("skips long pages, Article pages and normal titles", () => {
    expect(checkSoft404Candidate({ ...base, mainWordCount: 400 })).toEqual([]);
    expect(checkSoft404Candidate({ ...base, schemaTypes: ["Article"] })).toEqual([]);
    expect(checkSoft404Candidate({ ...base, title: "Pricing" })).toEqual([]);
    expect(checkSoft404Candidate({ ...base, status: 404 })).toEqual([]);
  });
});

describe("CONTENT_JS_DEPENDENT", () => {
  it("static: flags an empty SPA mount node with little text and says to use --render", () => {
    const $ = load(`<html><body><div id="root"></div><script src="/a.js"></script></body></html>`);
    const [issue] = checkJsDependentStatic($, 0);
    expect([issue.code, issue.severity]).toEqual(["CONTENT_JS_DEPENDENT", "medium"]);
    expect(issue.message).toMatch(/--render/);
  });
  it("static: flags 3+ external scripts with no server-rendered text", () => {
    const $ = load(`<html><body><script src="/a.js"></script><script src="/b.js"></script><script src="/c.js"></script></body></html>`);
    expect(checkJsDependentStatic($, 3)).toHaveLength(1);
  });
  it("static: is silent for server-rendered pages", () => {
    const $ = load(`<html><body><div id="root"><p>${words(80)}</p></div><script src="/a.js"></script></body></html>`);
    expect(checkJsDependentStatic($, 80)).toEqual([]);
    expect(checkJsDependentStatic(load(`<html><body><p>Short page</p></body></html>`), 2)).toEqual([]);
  });
  it("rendered: high when raw text is under half the rendered text", () => {
    const [issue] = checkJsDependentRendered({ words: 40, h1: true, internalLinks: 10 }, { words: 400, h1: true, internalLinks: 10 });
    expect([issue.code, issue.severity]).toEqual(["CONTENT_JS_DEPENDENT", "high"]);
    expect(checkJsDependentRendered({ words: 300, h1: false, internalLinks: 10 }, { words: 400, h1: true, internalLinks: 10 })[0].message).toMatch(/H1/);
  });
  it("rendered: silent when content is in the HTML, or the page is short", () => {
    expect(checkJsDependentRendered({ words: 380, h1: true, internalLinks: 10 }, { words: 400, h1: true, internalLinks: 12 })).toEqual([]);
    expect(checkJsDependentRendered({ words: 0, h1: false, internalLinks: 0 }, { words: 100, h1: true, internalLinks: 2 })).toEqual([]);
  });
});

describe("RENDER_SEO_TAGS_CHANGED", () => {
  const snap = (head: string) => seoTagSnapshot(load(`<html lang="en"><head>${head}</head><body></body></html>`), "https://a.test/p");
  it("high when JS changes robots or canonical", () => {
    const [issue] = checkRenderSeoTagsChanged(snap(`<title>T</title><meta name="robots" content="noindex">`), snap(`<title>T</title>`));
    expect([issue.code, issue.severity]).toEqual(["RENDER_SEO_TAGS_CHANGED", "high"]);
    expect(issue.message).toMatch(/robots/);
    expect(checkRenderSeoTagsChanged(snap(`<link rel="canonical" href="/a">`), snap(`<link rel="canonical" href="/b">`))[0].severity).toBe("high");
  });
  it("medium when only the title changes; silent when equal after normalization", () => {
    expect(checkRenderSeoTagsChanged(snap(`<title>A</title>`), snap(`<title>B</title>`))[0].severity).toBe("medium");
    expect(checkRenderSeoTagsChanged(snap(`<title> A  b </title><link rel="canonical" href="https://a.test/p">`), snap(`<title>A b</title><link rel="canonical" href="/p">`))).toEqual([]);
  });
});

describe("checkSchemaDates (SCHEMA_DATE_INCONSISTENT)", () => {
  const now = new Date("2026-12-08T12:00:00Z");
  const run = (ld: object, body = "", head = "") => {
    const $ = load(`<html><head>${head}</head><body>${body}</body></html>`);
    return checkSchemaDates(parseJsonLdScripts([JSON.stringify(ld)]).nodes, $, now);
  };
  const article = (extra: object) => ({ "@context": "https://schema.org", "@type": "BlogPosting", ...extra });
  it("flags dateModified before datePublished", () => {
    expect(run(article({ datePublished: "2026-05-01T00:00:00Z", dateModified: "2026-04-01T00:00:00Z" })).map((i) => i.code)).toEqual(["SCHEMA_DATE_INCONSISTENT"]);
  });
  it("flags future dates and non-ISO dates", () => {
    expect(run(article({ datePublished: "2027-06-01T00:00:00Z" }))).toHaveLength(1);
    expect(run(article({ datePublished: "March 5, 2026" }))).toHaveLength(1);
  });
  it("flags a visible <time> that matches neither schema date", () => {
    const issues = run(article({ datePublished: "2026-05-01T00:00:00Z", dateModified: "2026-05-02T00:00:00Z" }), `<main><time datetime="2025-01-01">Jan 1</time></main>`);
    expect(issues[0].message).toMatch(/2025-01-01/);
  });
  it("is low when the only problem is a missing timezone", () => {
    const [issue] = run(article({ datePublished: "2026-05-01T08:00:00" }));
    expect(issue.severity).toBe("low");
  });
  it("is silent for consistent dates and non-article types", () => {
    expect(run(article({ datePublished: "2026-05-01T00:00:00Z", dateModified: "2026-06-01T00:00:00+02:00" }), `<main><time datetime="2026-05-01">May 1</time><aside><time datetime="2020-01-01">x</time></aside></main>`)).toEqual([]);
    expect(run({ "@type": "Product", datePublished: "nonsense" })).toEqual([]);
    expect(run(article({ datePublished: "2026-05-01" }))).toEqual([]);
  });
});

describe("article-like content checks", () => {
  const ctx = (html: string, url = "https://a.test/blog/my-post", ld: object[] = []) => {
    const $ = load(html);
    return { $, url, nodes: parseJsonLdScripts(ld.map((x) => JSON.stringify(x))).nodes, mainText: $("body").text() };
  };

  it("detects article-like pages from schema, og:type or path", () => {
    expect(isArticleLike(ctx("<html><body></body></html>", "https://a.test/blog/x"))).toBe(true);
    expect(isArticleLike(ctx(`<html><head><meta property="og:type" content="article"></head></html>`, "https://a.test/x"))).toBe(true);
    expect(isArticleLike(ctx("<html></html>", "https://a.test/x", [{ "@type": "NewsArticle" }]))).toBe(true);
    expect(isArticleLike(ctx("<html></html>", "https://a.test/blog/"))).toBe(false);
    expect(isArticleLike(ctx("<html></html>", "https://a.test/pricing"))).toBe(false);
  });

  it("CONTENT_BYLINE_MISSING: flags an article with no author signal", () => {
    expect(checkByline(ctx(`<html><body><article><h1>T</h1><p>text</p></article></body></html>`)).map((i) => i.code)).toEqual(["CONTENT_BYLINE_MISSING"]);
  });
  it("CONTENT_BYLINE_MISSING: accepts schema author, meta author, rel=author, itemprop or byline class", () => {
    expect(checkByline(ctx("<html></html>", undefined, [{ "@type": "BlogPosting", author: { "@type": "Person", name: "A" } }]))).toEqual([]);
    expect(checkByline(ctx(`<html><head><meta name="author" content="A"></head></html>`))).toEqual([]);
    expect(checkByline(ctx(`<html><body><a rel="author" href="/a">A</a></body></html>`))).toEqual([]);
    expect(checkByline(ctx(`<html><body><span itemprop="author">A</span></body></html>`))).toEqual([]);
    expect(checkByline(ctx(`<html><body><div class="post-byline">By A</div></body></html>`))).toEqual([]);
  });
  it("skips archive pages and non-article pages", () => {
    const archive = `<html><body>${"<article>x</article>".repeat(5)}</body></html>`;
    expect(checkByline(ctx(archive))).toEqual([]);
    expect(checkByline(ctx("<html></html>", "https://a.test/blog/page/2"))).toEqual([]);
    expect(checkByline(ctx("<html></html>", "https://a.test/blog/tag/x"))).toEqual([]);
    expect(checkByline(ctx("<html></html>", "https://a.test/pricing"))).toEqual([]);
  });

  it("CONTENT_DATE_MISSING: flags an article with no date anywhere", () => {
    expect(checkContentDate(ctx(`<html><body><p>${words(50)}</p></body></html>`)).map((i) => i.code)).toEqual(["CONTENT_DATE_MISSING"]);
  });
  it("CONTENT_DATE_MISSING: accepts schema dates, <time>, article meta or a visible date near the top", () => {
    expect(checkContentDate(ctx("<html></html>", undefined, [{ "@type": "Article", datePublished: "2026-01-01" }]))).toEqual([]);
    expect(checkContentDate(ctx(`<html><body><time>Jan 2</time></body></html>`))).toEqual([]);
    expect(checkContentDate(ctx(`<html><head><meta property="article:modified_time" content="2026-01-01"></head></html>`))).toEqual([]);
    const c = ctx("<html></html>");
    expect(checkContentDate({ ...c, mainText: `Posted 12 March 2026. ${words(50)}` })).toEqual([]);
    expect(checkContentDate({ ...c, mainText: `Publicado el 5 de marzo de 2026. ${words(50)}` })).toEqual([]);
  });
  it("CONTENT_DATE_MISSING: medium with Article schema, low on og:type/path signals alone", () => {
    const withSchema = checkContentDate(ctx("<html></html>", undefined, [{ "@type": "BlogPosting", headline: "x" }]));
    expect(withSchema.map((i) => i.severity)).toEqual(["medium"]);
    const ogOnly = checkContentDate(ctx(`<html><head><meta property="og:type" content="article"></head></html>`, "https://a.test/en/capsules/01-x"));
    expect(ogOnly.map((i) => i.severity)).toEqual(["low"]);
  });
  it("CONTENT_DATE_MISSING: skips evergreen paths without Article schema", () => {
    expect(checkContentDate(ctx("<html></html>", "https://a.test/docs/blog/setup"))).toEqual([]);
  });
});

describe("checkStructureFlat (CONTENT_STRUCTURE_FLAT)", () => {
  it("flags 800+ words with no subheadings or lists", () => {
    const $ = load(`<html><body><main><h1>T</h1><p>${words(820)}</p></main></body></html>`);
    expect(checkStructureFlat($, 820, "https://a.test/guide").map((i) => i.code)).toEqual(["CONTENT_STRUCTURE_FLAT"]);
  });
  it("is silent with subheadings, lists, short text, legal pages or code-heavy pages", () => {
    expect(checkStructureFlat(load(`<main><h2>a</h2><h2>b</h2><p>${words(820)}</p></main>`), 820, "https://a.test/g")).toEqual([]);
    expect(checkStructureFlat(load(`<main><ul><li>a</li></ul><p>${words(820)}</p></main>`), 820, "https://a.test/g")).toEqual([]);
    expect(checkStructureFlat(load(`<main><p>${words(500)}</p></main>`), 500, "https://a.test/g")).toEqual([]);
    expect(checkStructureFlat(load(`<main><p>${words(820)}</p></main>`), 820, "https://a.test/privacy")).toEqual([]);
    expect(checkStructureFlat(load(`<main><pre>${words(700)}</pre><p>${words(120)}</p></main>`), 820, "https://a.test/g")).toEqual([]);
  });
});

describe("checkDataNosnippet (AI_DATA_NOSNIPPET_BROAD)", () => {
  it("flags data-nosnippet covering most of the main text", () => {
    const $ = load(`<main><div data-nosnippet>${words(150)}</div><p>${words(20)}</p></main>`);
    expect(checkDataNosnippet($, `${words(170)}`).map((i) => i.code)).toEqual(["AI_DATA_NOSNIPPET_BROAD"]);
  });
  it("flags data-nosnippet on unsupported elements", () => {
    const $ = load(`<main><p data-nosnippet>secret</p><p>${words(150)}</p></main>`);
    expect(checkDataNosnippet($, words(151))[0].message).toMatch(/span, div and section/);
  });
  it("is silent for a small span and for short pages", () => {
    expect(checkDataNosnippet(load(`<main><span data-nosnippet>x</span><p>${words(150)}</p></main>`), words(151))).toEqual([]);
    expect(checkDataNosnippet(load(`<main><div data-nosnippet>${words(60)}</div></main>`), words(60))).toEqual([]);
  });
});
