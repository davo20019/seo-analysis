import { describe, it, expect } from "vitest";
import {
  checkContentEncoding,
  checkLinkCanonicalHeader,
  checkVaryAcceptEncoding,
  checkXRobotsTag,
  checkXRobotsTagValues,
  parseLinkHeader,
  parseXRobotsTag,
} from "../../src/checks/header-checks.js";

describe("checkXRobotsTag", () => {
  it("flags noindex in X-Robots-Tag", () => {
    const issues = checkXRobotsTag({ "x-robots-tag": "noindex" });
    expect(issues).toHaveLength(1);
    expect(issues[0].code).toBe("HEADER_X_ROBOTS_NOINDEX");
    expect(issues[0].severity).toBe("high");
  });

  it("flags nofollow in X-Robots-Tag", () => {
    const issues = checkXRobotsTag({ "x-robots-tag": "nofollow" });
    expect(issues).toHaveLength(1);
    expect(issues[0].code).toBe("HEADER_X_ROBOTS_NOFOLLOW");
  });

  it("parses comma-separated directives", () => {
    const issues = checkXRobotsTag({ "x-robots-tag": "noindex, nofollow" });
    expect(issues.map((i) => i.code).sort()).toEqual([
      "HEADER_X_ROBOTS_NOFOLLOW",
      "HEADER_X_ROBOTS_NOINDEX",
    ]);
  });

  it("flags googlebot-scoped noindex as HEADER_X_ROBOTS_NOINDEX", () => {
    const issues = checkXRobotsTag({ "x-robots-tag": "googlebot: noindex" });
    expect(issues.map((i) => i.code)).toEqual(["HEADER_X_ROBOTS_NOINDEX"]);
    expect(issues[0].severity).toBe("high");
  });

  it("treats `none` as noindex + nofollow", () => {
    const codes = checkXRobotsTag({ "x-robots-tag": "none" }).map((i) => i.code).sort();
    expect(codes).toEqual(["HEADER_X_ROBOTS_NOFOLLOW", "HEADER_X_ROBOTS_NOINDEX"]);
  });

  it("is case-insensitive for UA and directives", () => {
    const codes = checkXRobotsTag({ "x-robots-tag": "GoogleBot: NoIndex" }).map((i) => i.code);
    expect(codes).toEqual(["HEADER_X_ROBOTS_NOINDEX"]);
  });

  it("scopes directives after a UA prefix to that UA (other bot → low info code)", () => {
    const issues = checkXRobotsTag({ "x-robots-tag": "otherbot: noindex, nofollow" });
    const codes = issues.map((i) => i.code);
    expect(codes).toContain("HEADER_X_ROBOTS_NOINDEX_OTHER_BOT");
    expect(codes).not.toContain("HEADER_X_ROBOTS_NOINDEX");
    expect(codes).not.toContain("HEADER_X_ROBOTS_NOFOLLOW");
    expect(issues.find((i) => i.code === "HEADER_X_ROBOTS_NOINDEX_OTHER_BOT")!.severity).toBe("low");
    expect(issues.find((i) => i.code === "HEADER_X_ROBOTS_NOINDEX_OTHER_BOT")!.message).toContain("otherbot");
  });

  it("handles multiple header values (array) with independent scopes", () => {
    const issues = checkXRobotsTagValues(["otherbot: noindex", "nofollow"]);
    const codes = issues.map((i) => i.code).sort();
    expect(codes).toEqual(["HEADER_X_ROBOTS_NOFOLLOW", "HEADER_X_ROBOTS_NOINDEX_OTHER_BOT"]);
  });

  it("does not treat max-snippet / unavailable_after as user-agent prefixes", () => {
    const parsed = parseXRobotsTag("max-snippet: 20, unavailable_after: 2020-09-21");
    expect(parsed).toEqual([
      { userAgent: null, name: "max-snippet", value: "20" },
      { userAgent: null, name: "unavailable_after", value: "2020-09-21" },
    ]);
  });

  it("keeps commas inside an RFC 850 unavailable_after date", () => {
    const parsed = parseXRobotsTag("unavailable_after: Friday, 25-Jun-10 15:00:00 PST, noindex");
    expect(parsed[0]).toEqual({ userAgent: null, name: "unavailable_after", value: "Friday, 25-Jun-10 15:00:00 PST" });
    expect(parsed[1]).toEqual({ userAgent: null, name: "noindex", value: null });
  });

  it("flags unavailable_after in the past as high", () => {
    const issues = checkXRobotsTag({ "x-robots-tag": "unavailable_after: 2020-09-21" }, new Date("2026-01-01"));
    expect(issues.map((i) => i.code)).toEqual(["HEADER_X_ROBOTS_UNAVAILABLE_AFTER_PAST"]);
    expect(issues[0].severity).toBe("high");
  });

  it("notes a future unavailable_after as low", () => {
    const issues = checkXRobotsTag({ "x-robots-tag": "unavailable_after: 2030-01-01" }, new Date("2026-01-01"));
    expect(issues.map((i) => i.code)).toEqual(["HEADER_X_ROBOTS_UNAVAILABLE_AFTER"]);
    expect(issues[0].severity).toBe("low");
  });

  it("flags an unparseable unavailable_after date", () => {
    const issues = checkXRobotsTag({ "x-robots-tag": "unavailable_after: someday" });
    expect(issues.map((i) => i.code)).toEqual(["HEADER_X_ROBOTS_UNAVAILABLE_AFTER_INVALID"]);
  });

  it("flags nosnippet as SNIPPET_RESTRICTED (medium)", () => {
    const issues = checkXRobotsTag({ "x-robots-tag": "nosnippet" });
    expect(issues.map((i) => i.code)).toEqual(["SNIPPET_RESTRICTED"]);
    expect(issues[0].severity).toBe("medium");
    expect(issues[0].message).toMatch(/AI Overviews/);
  });

  it("flags max-snippet:0 as SNIPPET_RESTRICTED and positive limits as SNIPPET_LIMITED", () => {
    expect(checkXRobotsTag({ "x-robots-tag": "max-snippet:0" }).map((i) => i.code)).toEqual(["SNIPPET_RESTRICTED"]);
    const limited = checkXRobotsTag({ "x-robots-tag": "max-snippet:50" });
    expect(limited.map((i) => i.code)).toEqual(["SNIPPET_LIMITED"]);
    expect(limited[0].severity).toBe("low");
    expect(checkXRobotsTag({ "x-robots-tag": "max-snippet:-1" })).toEqual([]);
  });

  it("ignores snippet restrictions aimed at other bots", () => {
    expect(checkXRobotsTag({ "x-robots-tag": "bingbot: nosnippet" })).toEqual([]);
  });

  it("flags max-image-preview:none as low", () => {
    const issues = checkXRobotsTag({ "x-robots-tag": "max-image-preview:none" });
    expect(issues.map((i) => i.code)).toEqual(["HEADER_X_ROBOTS_IMAGE_PREVIEW_NONE"]);
    expect(issues[0].severity).toBe("low");
    expect(checkXRobotsTag({ "x-robots-tag": "max-image-preview:large" })).toEqual([]);
  });

  it("reports noai / noimageai as non-standard (low)", () => {
    const issues = checkXRobotsTag({ "x-robots-tag": "noai, noimageai" });
    expect(issues.map((i) => i.code)).toEqual(["HEADER_X_ROBOTS_NONSTANDARD_AI"]);
    expect(issues[0].severity).toBe("low");
  });

  it("returns nothing for `all` or index,follow", () => {
    expect(checkXRobotsTag({ "x-robots-tag": "all" })).toEqual([]);
    expect(checkXRobotsTag({ "x-robots-tag": "index, follow" })).toEqual([]);
  });

  it("returns no issues when header is absent", () => {
    expect(checkXRobotsTag({})).toEqual([]);
  });
});

import { checkResponseHeaders } from "../../src/checks/header-checks.js";

describe("parseLinkHeader", () => {
  it("parses a single link with rel", () => {
    const links = parseLinkHeader('<https://example.com/canonical>; rel="canonical"');
    expect(links).toHaveLength(1);
    expect(links[0].url).toBe("https://example.com/canonical");
    expect(links[0].rel).toEqual(["canonical"]);
  });

  it("parses multiple comma-separated links", () => {
    const links = parseLinkHeader(
      '<https://example.com/a>; rel="canonical", <https://example.com/b>; rel="alternate"; hreflang="es"',
    );
    expect(links).toHaveLength(2);
    expect(links[0].rel).toEqual(["canonical"]);
    expect(links[1].rel).toEqual(["alternate"]);
    expect(links[1].params.hreflang).toBe("es");
  });

  it("returns an empty array for an empty header", () => {
    expect(parseLinkHeader(undefined)).toEqual([]);
    expect(parseLinkHeader("")).toEqual([]);
  });
});

describe("checkLinkCanonicalHeader", () => {
  it("flags a Link canonical that disagrees with the HTML canonical", () => {
    const issues = checkLinkCanonicalHeader(
      { link: '<https://example.com/header-canonical>; rel="canonical"' },
      "https://example.com/html-canonical",
      "https://example.com/page",
    );
    expect(issues.map((i) => i.code)).toContain("HEADER_LINK_CANONICAL_HTML_MISMATCH");
  });

  it("does not flag when both canonicals agree", () => {
    const issues = checkLinkCanonicalHeader(
      { link: '<https://example.com/canon>; rel="canonical"' },
      "https://example.com/canon",
      "https://example.com/page",
    );
    expect(issues).toEqual([]);
  });

  it("flags when multiple canonical Link values are advertised", () => {
    const issues = checkLinkCanonicalHeader(
      {
        link:
          '<https://example.com/a>; rel="canonical", <https://example.com/b>; rel="canonical"',
      },
      null,
      "https://example.com/page",
    );
    expect(issues.map((i) => i.code)).toContain("HEADER_LINK_CANONICAL_MULTIPLE");
  });

  it("returns no issues when no Link header is present", () => {
    expect(
      checkLinkCanonicalHeader({}, "https://example.com/canon", "https://example.com/page"),
    ).toEqual([]);
  });
});

describe("checkContentEncoding", () => {
  it("flags HTML responses without compression", () => {
    const issues = checkContentEncoding({}, "text/html; charset=utf-8");
    expect(issues.map((i) => i.code)).toContain("HEADER_CONTENT_ENCODING_MISSING");
  });

  it("does not flag HTML responses with gzip", () => {
    const issues = checkContentEncoding({ "content-encoding": "gzip" }, "text/html");
    expect(issues).toEqual([]);
  });

  it("does not flag non-HTML responses", () => {
    expect(checkContentEncoding({}, "application/json")).toEqual([]);
    expect(checkContentEncoding({}, null)).toEqual([]);
  });

  it("treats `identity` as missing compression", () => {
    const issues = checkContentEncoding({ "content-encoding": "identity" }, "text/html");
    expect(issues.map((i) => i.code)).toContain("HEADER_CONTENT_ENCODING_MISSING");
  });
});

describe("checkVaryAcceptEncoding", () => {
  it("flags compressed responses without Vary: Accept-Encoding", () => {
    const issues = checkVaryAcceptEncoding({ "content-encoding": "br" });
    expect(issues.map((i) => i.code)).toContain("HEADER_VARY_ACCEPT_ENCODING_MISSING");
  });

  it("does not flag when Vary includes Accept-Encoding", () => {
    expect(
      checkVaryAcceptEncoding({ "content-encoding": "gzip", vary: "Accept-Encoding" }),
    ).toEqual([]);
  });

  it("does not flag when Vary is `*`", () => {
    expect(checkVaryAcceptEncoding({ "content-encoding": "br", vary: "*" })).toEqual([]);
  });

  it("does not flag uncompressed responses", () => {
    expect(checkVaryAcceptEncoding({})).toEqual([]);
  });
});

describe("checkResponseHeaders", () => {
  it("flags missing HSTS on HTTPS", () => {
    const issues = checkResponseHeaders("https://example.com/", { "content-type": "text/html" });
    const codes = issues.map((i) => i.code);
    expect(codes).toContain("HEADER_HSTS_MISSING");
  });

  it("does not flag HSTS on HTTP", () => {
    const issues = checkResponseHeaders("http://example.com/", { "content-type": "text/html" });
    expect(issues.map((i) => i.code)).not.toContain("HEADER_HSTS_MISSING");
  });

  it("flags missing content-type", () => {
    const issues = checkResponseHeaders("https://example.com/", { "strict-transport-security": "max-age=31536000" });
    expect(issues.map((i) => i.code)).toContain("HEADER_CONTENT_TYPE_MISSING");
  });

  it("flags no-cache for HTML but allows aggressive caching", () => {
    const issues = checkResponseHeaders("https://example.com/", {
      "content-type": "text/html",
      "cache-control": "no-store, no-cache, must-revalidate, max-age=0",
      "strict-transport-security": "max-age=31536000",
    });
    expect(issues.map((i) => i.code)).toContain("HEADER_CACHE_CONTROL_AGGRESSIVE_NOCACHE");
  });

  it("flags max-age=0 as HEADER_HSTS_DISABLED (medium)", () => {
    const issues = checkResponseHeaders("https://example.com/", {
      "content-type": "text/html",
      "strict-transport-security": "max-age=0",
    });
    const hsts = issues.filter((i) => i.code.startsWith("HEADER_HSTS"));
    expect(hsts.map((i) => i.code)).toEqual(["HEADER_HSTS_DISABLED"]);
    expect(hsts[0].severity).toBe("medium");
  });

  it("flags max-age under 180 days as low", () => {
    const issues = checkResponseHeaders("https://example.com/", {
      "content-type": "text/html",
      "strict-transport-security": "max-age=86400; includeSubDomains",
    });
    const hsts = issues.filter((i) => i.code.startsWith("HEADER_HSTS"));
    expect(hsts.map((i) => i.code)).toEqual(["HEADER_HSTS_SHORT_MAX_AGE"]);
    expect(hsts[0].severity).toBe("low");
  });

  it("accepts exactly 180 days and quoted / case-varied max-age", () => {
    const issues = checkResponseHeaders("https://example.com/", {
      "content-type": "text/html",
      "strict-transport-security": 'Max-Age="15552000"',
    });
    expect(issues.filter((i) => i.code.startsWith("HEADER_HSTS"))).toEqual([]);
  });

  it("flags an HSTS header without max-age as invalid", () => {
    const issues = checkResponseHeaders("https://example.com/", {
      "content-type": "text/html",
      "strict-transport-security": "includeSubDomains",
    });
    expect(issues.map((i) => i.code)).toContain("HEADER_HSTS_INVALID");
  });

  it("flags preload without preload-list requirements", () => {
    const issues = checkResponseHeaders("https://example.com/", {
      "content-type": "text/html",
      "strict-transport-security": "max-age=15552000; preload",
    });
    expect(issues.map((i) => i.code)).toContain("HEADER_HSTS_PRELOAD_INELIGIBLE");
    const ok = checkResponseHeaders("https://example.com/", {
      "content-type": "text/html",
      "strict-transport-security": "max-age=63072000; includeSubDomains; preload",
    });
    expect(ok.filter((i) => i.code.startsWith("HEADER_HSTS"))).toEqual([]);
  });

  it("returns empty when all headers are healthy", () => {
    const issues = checkResponseHeaders("https://example.com/", {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=3600",
      "strict-transport-security": "max-age=31536000; includeSubDomains",
    });
    expect(issues).toEqual([]);
  });
});
