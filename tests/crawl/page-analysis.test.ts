import { load } from "cheerio";
import { describe, expect, it } from "vitest";

import { analyzeSite } from "../../src/analyzer.js";
import { countWords, extractVisibleText } from "../../src/crawl/text.js";
import type { PageReport } from "../../src/types.js";
import { FAST, html, withSite } from "../helpers/site-server.js";

function codes(page: PageReport | undefined): string[] {
  return page?.issues.map((issue) => issue.code) ?? [];
}

async function analyzeSingle(
  body: string,
  head = "<title>Single test page title</title>",
  headers: Record<string, string> = {},
): Promise<PageReport> {
  let page: PageReport | undefined;
  await withSite({
    "/": { body: html(body, head), headers },
  }, async (origin) => {
    const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 1, seedSitemap: false, includeBodyText: true });
    page = report.pages[0];
  });
  return page as PageReport;
}

describe("extractVisibleText", () => {
  it("drops script/style/noscript/template/svg/iframe and hidden content", () => {
    const $ = load(`<html><head><style>.a{}</style></head><body>
      <script>var x = "script words";</script>
      <noscript>noscript words</noscript>
      <template><p>template words</p></template>
      <svg><title>svg words</title><text>more svg</text></svg>
      <iframe>iframe words</iframe>
      <div hidden>hidden words</div>
      <div style="color: red; display : none">inline hidden</div>
      <div aria-hidden="true">decorative but visible</div>
      <p>Visible</p>
    </body></html>`);
    expect(extractVisibleText($)).toBe("decorative but visible Visible");
  });

  it("separates block elements and <br>", () => {
    const $ = load(`<body><nav><a>About</a><a>Services</a></nav><div>Projects</div><p>one<br>two</p><ul><li>a</li><li>b</li></ul><span>in</span><b>line</b></body>`);
    expect(extractVisibleText($)).toBe("About Services Projects one two a b inline");
  });

  it("counts words on unicode whitespace", () => {
    expect(countWords("a b c\n\td")).toBe(4);
    expect(countWords("   ")).toBe(0);
  });
});

describe("analyzeHtml", () => {
  it("does not count script contents as words (Next.js style payloads)", async () => {
    const payload = Array.from({ length: 3000 }, (_, i) => `token${i}`).join(" ");
    const page = await analyzeSingle(`<main><h1>Contact</h1><p>Write to us any time.</p></main><script id="__NEXT_DATA__" type="application/json">{"words":"${payload}"}</script>`);
    expect(page.checks.wordCount).toBe(6);
    expect(codes(page)).toContain("LOW_WORD_COUNT");
  });

  it("matches meta robots and description case-insensitively and honors googlebot noindex", async () => {
    const upper = await analyzeSingle("<p>x</p>", `<title>Case test page title</title><meta name="ROBOTS" content="NOINDEX"><meta name="Description" content="A description long enough to be counted as a description for the page ok.">`);
    expect(codes(upper)).toContain("ROBOTS_NOINDEX");
    expect(upper.checks.metaDescription).toMatch(/^A description/);
    expect(codes(upper)).not.toContain("META_DESCRIPTION_MISSING");

    const googlebot = await analyzeSingle("<p>x</p>", `<title>Googlebot test page title</title><meta name="googlebot" content="noindex, nofollow">`);
    expect(codes(googlebot)).toContain("ROBOTS_NOINDEX");

    const none = await analyzeSingle("<p>x</p>", `<title>None directive page title</title><meta name="robots" content="none">`);
    expect(codes(none)).toContain("ROBOTS_NOINDEX");
  });

  it("does not count <svg><title> as a second title", async () => {
    const page = await analyzeSingle(`<svg><title>Icon</title></svg><p>x</p>`, "<title>Only one real title here</title>");
    expect(page.checks.title).toBe("Only one real title here");
    expect(codes(page)).not.toContain("TITLE_MULTIPLE");
  });

  it("treats alt=\"\" as decorative, not missing", async () => {
    const page = await analyzeSingle(`<img src="/a.png" alt=""><img src="/b.png"><img src="/c.png" alt="A cat">`);
    expect(page.checks.imagesTotal).toBe(3);
    expect(page.checks.imagesMissingAlt).toBe(1);
  });

  it("flags image-only links whose image has empty alt", async () => {
    const page = await analyzeSingle(`<a href="https://example.com/"><img src="/logo.png" alt=""></a>`);
    expect(codes(page)).toContain("IMAGE_LINK_EMPTY_ALT");
  });

  it("resolves relative links against <base href>", async () => {
    let page: PageReport | undefined;
    await withSite({
      "/": { body: html(`<a href="page">Relative page</a>`, `<title>Base href test page title</title><base href="/docs/">`) },
    }, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 1, seedSitemap: false });
      page = report.pages[0];
      expect(page.discoveredLinks).toEqual([`${origin}/docs/page`]);
    });
  });
});

describe("noindex accounting", () => {
  it("treats X-Robots-Tag noindex as non-indexable and counts it", async () => {
    await withSite({
      "/": { body: html('<a href="/hidden">Hidden page</a>') },
      "/hidden": { body: html('<a href="/">Home page</a>'), headers: { "x-robots-tag": "noindex" } },
      "/sitemap.xml": { headers: { "content-type": "application/xml" }, body: "<urlset><url><loc>{origin}/</loc></url></urlset>" },
    }, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 2, concurrency: 1 });
      const hidden = report.pages.find((page) => page.finalUrl === `${origin}/hidden`);
      expect(codes(hidden)).toContain("HEADER_X_ROBOTS_NOINDEX");
      // Non-indexable pages are not "missing from the sitemap".
      expect(codes(hidden)).not.toContain("SITEMAP_URL_MISSING");
      expect(report.summary.pagesWithNoindex).toBe(1);
    });
  });
});

describe("bodyText output", () => {
  it("drops bodyText from the report by default but keeps wordCount and keyword matches", async () => {
    await withSite({
      "/": { body: html("<p>Widgets are great widgets.</p>") },
    }, async (origin) => {
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 1, seedSitemap: false, keywords: ["widgets"], contentDedup: true });
      expect(report.pages[0].checks.bodyText).toBeNull();
      expect(report.pages[0].checks.wordCount).toBe(4);
      expect(report.pages[0].keywordMatches?.[0].locations.body).toBe(2);
    });
  });

  it("keeps bodyText when includeBodyText is set", async () => {
    const page = await analyzeSingle("<p>Widgets are great.</p>");
    expect(page.checks.bodyText).toBe("Widgets are great.");
  });
});
