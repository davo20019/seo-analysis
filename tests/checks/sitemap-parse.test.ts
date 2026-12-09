import { describe, it, expect } from "vitest";

import { parseSitemap, parseSitemapIndex, decodeXmlEntities } from "../../src/checks/sitemap-checks.js";

describe("parseSitemap (unified parser)", () => {
  it("decodes XML entities in <loc>", () => {
    const xml = `<urlset><url><loc>https://x.com/a?b=1&amp;c=2&#38;d=&#x33;&apos;</loc></url></urlset>`;
    expect(parseSitemap(xml).entries[0].url).toBe("https://x.com/a?b=1&c=2&d=3'");
  });

  it("handles CDATA, attributes and namespace prefixes on <loc>", () => {
    const xml = `<?xml version="1.0"?>
      <sm:urlset xmlns:sm="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
        <sm:url><image:image><image:loc>https://x.com/img.png</image:loc></image:image><sm:loc>https://x.com/prefixed</sm:loc></sm:url>
        <url><loc type="x"> https://x.com/attr </loc></url>
        <url><loc><![CDATA[https://x.com/cdata?a=1&b=2]]></loc></url>
        <!-- <url><loc>https://x.com/commented</loc></url> -->
      </sm:urlset>`;
    const parsed = parseSitemap(xml);
    expect(parsed.kind).toBe("urlset");
    expect(parsed.entries.map((entry) => entry.url)).toEqual([
      "https://x.com/prefixed",
      "https://x.com/attr",
      "https://x.com/cdata?a=1&b=2",
    ]);
  });

  it("parses sitemap indexes", () => {
    const xml = `<sitemapindex><sitemap><loc>https://x.com/a.xml?x=1&amp;y=2</loc></sitemap></sitemapindex>`;
    const parsed = parseSitemap(xml);
    expect(parsed.kind).toBe("sitemapindex");
    expect(parsed.sitemaps).toEqual(["https://x.com/a.xml?x=1&y=2"]);
    expect(parseSitemapIndex(xml)).toEqual(["https://x.com/a.xml?x=1&y=2"]);
  });

  it("decodeXmlEntities leaves unknown entities alone", () => {
    expect(decodeXmlEntities("a &lt;b&gt; &quot;c&quot; &nbsp; &#169;")).toBe('a <b> "c" &nbsp; ©');
  });
});
