import { describe, expect, it } from "vitest";

import {
  buildOffsiteRedirectIssue,
  checkOrgSameAs,
  checkProductPolicy,
  checkSitemapLastmodReliability,
  checkTrustPages,
} from "../../src/checks/site-checks-v09.js";

const now = new Date("2026-12-08T12:00:00Z");

describe("checkSitemapLastmodReliability (SITEMAP_LASTMOD_UNRELIABLE)", () => {
  it("flags invalid formats, missing timezones and future dates with counts and examples", () => {
    const [issue] = checkSitemapLastmodReliability([
      { url: "https://a.test/1", lastmod: "12/01/2026" },
      { url: "https://a.test/2", lastmod: "2026-11-01T10:00:00" },
      { url: "https://a.test/3", lastmod: "2027-05-01" },
      { url: "https://a.test/4", lastmod: "2026-11-01" },
    ], now);
    expect([issue.code, issue.severity]).toEqual(["SITEMAP_LASTMOD_UNRELIABLE", "medium"]);
    expect(issue.message).toMatch(/1 .*W3C/);
    expect(issue.message).toMatch(/timezone/);
    expect(issue.message).toMatch(/future/);
    expect(issue.message).toMatch(/a\.test\/1/);
  });
  it("flags 95% identical lastmod values only with 50+ URLs", () => {
    const same = (n: number) => Array.from({ length: n }, (_, i) => ({ url: `https://a.test/${i}`, lastmod: "2026-12-01T00:00:00Z" }));
    expect(checkSitemapLastmodReliability(same(60), now)[0].message).toMatch(/same lastmod/);
    expect(checkSitemapLastmodReliability(same(40), now)).toEqual([]);
  });
  it("is silent for valid, varied values and missing lastmod", () => {
    expect(checkSitemapLastmodReliability([
      { url: "https://a.test/1", lastmod: "2026-11-01" },
      { url: "https://a.test/2", lastmod: "2026-11-02T10:00:00+01:00" },
      { url: "https://a.test/3", lastmod: "2026-11-03T10:00:00.123Z" },
      { url: "https://a.test/4", lastmod: "2026-12" },
      { url: "https://a.test/5" },
    ], now)).toEqual([]);
  });
});

describe("checkTrustPages (SITE_TRUST_PAGES_MISSING)", () => {
  it("reports which trust pages are not linked", () => {
    const [issue] = checkTrustPages(6, new Set(["about"]));
    expect(issue.code).toBe("SITE_TRUST_PAGES_MISSING");
    expect(issue.message).toMatch(/Contact/);
    expect(issue.message).toMatch(/Privacy/);
    expect(issue.message).not.toMatch(/about/i);
  });
  it("needs at least 5 crawled pages, and is silent when all three are linked", () => {
    expect(checkTrustPages(4, new Set())).toEqual([]);
    expect(checkTrustPages(10, new Set(["about", "contact", "privacy"]))).toEqual([]);
  });
});

describe("checkOrgSameAs (ENTITY_ORG_SAMEAS_MISSING)", () => {
  it("flags an Organization node without absolute sameAs URLs", () => {
    expect(checkOrgSameAs({ type: "Organization", sameAs: [], hasMerchantPolicy: false }).map((i) => i.code)).toEqual(["ENTITY_ORG_SAMEAS_MISSING"]);
  });
  it("is silent with sameAs, or when there is no node", () => {
    expect(checkOrgSameAs({ type: "Organization", sameAs: ["https://x.test"], hasMerchantPolicy: false })).toEqual([]);
    expect(checkOrgSameAs(null)).toEqual([]);
  });
});

describe("checkProductPolicy (SCHEMA_PRODUCT_POLICY_MISSING)", () => {
  it("flags 3+ product pages with no offer or org policy", () => {
    expect(checkProductPolicy({ productPages: 3, offersWithPolicy: 0, orgHasPolicy: false }).map((i) => i.code)).toEqual(["SCHEMA_PRODUCT_POLICY_MISSING"]);
  });
  it("is silent below 3 product pages, or with any policy", () => {
    expect(checkProductPolicy({ productPages: 2, offersWithPolicy: 0, orgHasPolicy: false })).toEqual([]);
    expect(checkProductPolicy({ productPages: 5, offersWithPolicy: 1, orgHasPolicy: false })).toEqual([]);
    expect(checkProductPolicy({ productPages: 5, offersWithPolicy: 0, orgHasPolicy: true })).toEqual([]);
  });
});

describe("buildOffsiteRedirectIssue (URL_REDIRECTS_OFFSITE)", () => {
  const r = (over: object) => ({
    url: "https://a.test/go/x", finalUrl: "https://b.test/", status: 200, firstHopStatus: 301, inSitemap: false,
    sourcePages: ["https://a.test/"], ...over,
  });
  it("is one info finding listing each URL, its destination and source pages", () => {
    const [issue] = buildOffsiteRedirectIssue([r({}), r({ url: "https://a.test/go/y", finalUrl: "https://c.test/" })]);
    expect([issue.code, issue.severity]).toEqual(["URL_REDIRECTS_OFFSITE", "info"]);
    expect(issue.message).toMatch(/2 internal URL/);
    expect(issue.message).toMatch(/go\/x → https:\/\/b\.test\//);
    expect(issue.message).toMatch(/linked from https:\/\/a\.test\//);
  });
  it("is low when a sitemap URL redirects off-site with a temporary redirect", () => {
    expect(buildOffsiteRedirectIssue([r({ firstHopStatus: 302, inSitemap: true })])[0].severity).toBe("low");
    expect(buildOffsiteRedirectIssue([r({ firstHopStatus: 301, inSitemap: true })])[0].severity).toBe("info");
  });
  it("is silent with none", () => {
    expect(buildOffsiteRedirectIssue([])).toEqual([]);
  });
});
