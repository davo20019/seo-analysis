import { load } from "cheerio";
import { describe, expect, it } from "vitest";

import { checkJsonLdEscaping, checkPlaceholderContent, isPlaceholderPhone } from "../../src/checks/hygiene-checks.js";

describe("checkJsonLdEscaping (SCHEMA_JSONLD_OVERESCAPED)", () => {
  it("flags HTML entities inside JSON-LD string values", () => {
    const [issue] = checkJsonLdEscaping([`{"@type":"Organization","name":"AT&amp;T","description":"Tom&#039;s shop"}`]);
    expect([issue.code, issue.severity]).toEqual(["SCHEMA_JSONLD_OVERESCAPED", "low"]);
    expect(issue.message).toMatch(/^2 JSON-LD value/);
    expect(issue.message).toContain("name:");
  });

  it("flags a double-escaped slash but not a single valid \\/ escape", () => {
    // Source text `https:\/\/a.test` is valid JSON for https://a.test.
    expect(checkJsonLdEscaping([String.raw`{"@type":"WebSite","url":"https:\/\/a.test\/"}`])).toEqual([]);
    // Source text `https:\\/\\/a.test` decodes to a literal backslash.
    const [issue] = checkJsonLdEscaping([String.raw`{"@type":"WebSite","url":"https:\\/\\/a.test\\/"}`]);
    expect(issue.code).toBe("SCHEMA_JSONLD_OVERESCAPED");
    expect(issue.message).toContain("url:");
  });

  it("leaves clean, unicode-escaped and unparseable JSON-LD alone", () => {
    expect(checkJsonLdEscaping([String.raw`{"name":"Café & Bar","url":"https://a.test/?a=1&b=2"}`])).toEqual([]);
    expect(checkJsonLdEscaping(["{not json &amp;"])).toEqual([]);
  });
});

describe("checkPlaceholderContent (CONTENT_PLACEHOLDER_TEXT)", () => {
  const run = (body: string, nodes: Array<{ node: Record<string, unknown> }> = [], title = "Shop", h1s: string[] = []) =>
    checkPlaceholderContent(load(`<html><body>${body}</body></html>`), nodes, title, h1s);

  it("flags lorem ipsum filler in body text", () => {
    const [issue] = run("<p>Lorem ipsum dolor sit amet, consectetur adipiscing elit.</p>");
    expect([issue.code, issue.severity]).toEqual(["CONTENT_PLACEHOLDER_TEXT", "low"]);
    expect(issue.message).toContain("lorem ipsum");
  });

  it("ignores lorem ipsum in code samples and on pages about lorem ipsum", () => {
    expect(run("<pre><code>Lorem ipsum dolor sit amet</code></pre>")).toEqual([]);
    expect(run("<p>Lorem ipsum dolor sit amet</p>", [], "What is Lorem Ipsum?")).toEqual([]);
  });

  it("flags placeholder emails and fictional phones in links, footers and JSON-LD", () => {
    const [issue] = run(
      `<a href="mailto:info@example.com">Email</a><a href="tel:+1-555-0100">Call</a>` +
        `<footer>Reach us at hello@yourdomain.com or (212) 555-0123</footer>`,
      [{ node: { "@type": "Organization", email: "contact@example.org", telephone: "+1-212-555-0199" } }],
    );
    expect(issue.message).toContain("info@example.com (mailto link)");
    expect(issue.message).toMatch(/\+4 more|hello@yourdomain\.com/);
  });

  it("does not flag example.com addresses in prose or code (developer docs) or real-looking numbers", () => {
    expect(run(`<p>Send a request with <code>user@example.com</code> as the login, e.g. jane@example.com.</p>`)).toEqual([]);
    expect(run(`<a href="tel:+18285551234">Call</a><footer>(828) 555-1234 info@acme.com</footer>`)).toEqual([]);
  });

  it("isPlaceholderPhone accepts only the reserved 555-01xx range and obvious dummies", () => {
    expect(isPlaceholderPhone("+1 (828) 555-0142")).toBe(true);
    expect(isPlaceholderPhone("123-456-7890")).toBe(true);
    expect(isPlaceholderPhone("(828) 555-1212")).toBe(false);
    expect(isPlaceholderPhone("+44 20 7946 0018")).toBe(false);
  });
});
