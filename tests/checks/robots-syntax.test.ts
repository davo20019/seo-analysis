import { describe, expect, it } from "vitest";

import { extractRobotsLicenses, lintRobotsTxt, looksLikeHtmlDocument } from "../../src/checks/robots-syntax.js";

const codes = (text: string, contentType: string | null = "text/plain") => lintRobotsTxt(text, contentType).map((i) => `${i.code}:${i.severity}`);

describe("lintRobotsTxt", () => {
  it("accepts a clean file, comments, a BOM and known non-Google fields", () => {
    const text = "﻿# comment\nUser-agent: *\nDisallow: /admin/ # trailing\nAllow: /\n\nUser-agent: Yandex\nClean-param: ref /\nHost: example.com\nContent-Signal: search=yes, ai-train=no\nLicense: https://example.com/license.xml\nSitemap: https://example.com/sitemap.xml\n";
    expect(lintRobotsTxt(text)).toEqual([]);
  });

  it("flags unknown fields as low", () => {
    expect(codes("User-agent: *\nDisallow: /x\nFoo: bar\n")).toEqual(["ROBOTS_TXT_INVALID_LINES:low"]);
    expect(lintRobotsTxt("User-agent: *\nFoo: bar\n")[0].message).toContain("line 2 `Foo: bar` has an unknown field `foo`");
  });

  it("is medium when a Disallow is lost: before any User-agent, misspelled, or missing its colon", () => {
    expect(codes("Disallow: /private/\nUser-agent: *\nAllow: /\n")).toEqual(["ROBOTS_TXT_INVALID_LINES:medium"]);
    expect(lintRobotsTxt("Disallow: /private/\nUser-agent: *\n")[0].message).toContain("comes before any User-agent line");
    expect(codes("User-agent: *\nDisalow: /private/\n")).toEqual(["ROBOTS_TXT_INVALID_LINES:low"]); // Google accepts it
    expect(codes("User-agent: *\nDisallo: /private/\n")).toEqual(["ROBOTS_TXT_INVALID_LINES:medium"]);
    expect(codes("User-agent: *\nDisallowe: /private/\n")).toEqual(["ROBOTS_TXT_INVALID_LINES:medium"]);
    expect(codes("User-agent: *\nDisallow /private/\n")).toEqual(["ROBOTS_TXT_INVALID_LINES:medium"]);
  });

  it("says when Google tolerates a misspelling", () => {
    const [issue] = lintRobotsTxt("Useragent: *\nDisallow: /x\n");
    expect(issue.message).toContain("Google accepts this spelling");
    // The misspelled User-agent still opens the group, so the Disallow isn't "before any User-agent".
    expect(issue.message).not.toContain("before any User-agent");
  });

  it("flags noindex lines and notes crawl-delay as info", () => {
    expect(codes("User-agent: *\nNoindex: /tmp/\nCrawl-delay: 10\n")).toEqual([
      "ROBOTS_TXT_NOINDEX_RULE:low",
      "ROBOTS_TXT_CRAWL_DELAY:info",
    ]);
  });

  it("reports an HTML page served as robots.txt and nothing else", () => {
    const page = "<!DOCTYPE html><html><head><title>App</title></head><body>hi</body></html>";
    expect(codes(page, "text/html")).toEqual(["ROBOTS_TXT_NOT_TEXT:medium"]);
    expect(looksLikeHtmlDocument("  <html lang=en><head>")).toBe(true);
    expect(looksLikeHtmlDocument("User-agent: *\n# <html> in a comment\n")).toBe(false);
  });

  it("extracts RSL License lines", () => {
    expect(extractRobotsLicenses("User-agent: *\nLicense: https://example.com/license.xml # rsl\nlicense: https://example.com/license.xml\n")).toEqual([
      "https://example.com/license.xml",
    ]);
    expect(extractRobotsLicenses("User-agent: *\n")).toEqual([]);
  });
});
