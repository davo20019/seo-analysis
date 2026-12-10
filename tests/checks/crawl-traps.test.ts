import { describe, expect, it } from "vitest";

import { applyCrawlTrapIssues, isSearchResultsUrl, paginationInfo } from "../../src/checks/crawl-traps.js";
import { createEmptyChecks } from "../../src/crawl/util.js";
import type { Issue, PageReport } from "../../src/types.js";

function page(url: string, opts: { canonical?: string | null; issues?: Issue[]; status?: number } = {}): PageReport {
  return {
    url,
    finalUrl: url,
    status: opts.status ?? 200,
    contentType: "text/html",
    redirectChain: [],
    checks: { ...createEmptyChecks(), canonical: opts.canonical === undefined ? url : opts.canonical },
    issues: opts.issues ?? [],
    discoveredLinks: [],
  };
}

const codes = (p: PageReport) => p.issues.map((i) => i.code);

describe("isSearchResultsUrl", () => {
  it("recognizes WordPress ?s= and /search paths with a query parameter", () => {
    expect(isSearchResultsUrl("https://a.test/?s=lamp")).toBe(true);
    expect(isSearchResultsUrl("https://a.test/blog/?s=")).toBe(true);
    expect(isSearchResultsUrl("https://a.test/search?q=lamp")).toBe(true);
    expect(isSearchResultsUrl("https://a.test/es/buscar?query=lampara")).toBe(true);
  });
  it("does not treat filters, the search form or other s/q params as search results", () => {
    expect(isSearchResultsUrl("https://a.test/products?q=red")).toBe(false);
    expect(isSearchResultsUrl("https://a.test/search")).toBe(false);
    expect(isSearchResultsUrl("https://a.test/product.php?s=12")).toBe(false);
  });
});

describe("paginationInfo", () => {
  it("finds page 2+ in query and WordPress paths", () => {
    expect(paginationInfo("https://a.test/blog?page=3")).toEqual({ page: 3, firstPage: "https://a.test/blog" });
    expect(paginationInfo("https://a.test/blog/page/2/")).toEqual({ page: 2, firstPage: "https://a.test/blog/" });
    expect(paginationInfo("https://a.test/blog?page=1")).toBeNull();
    expect(paginationInfo("https://a.test/pages/2")).toBeNull();
  });
});

describe("applyCrawlTrapIssues", () => {
  it("flags indexable search pages but not noindex or canonicalized ones", () => {
    const open = page("https://a.test/?s=lamp");
    const noindex = page("https://a.test/?s=desk", { issues: [{ code: "ROBOTS_NOINDEX", severity: "high", message: "", recommendation: "" }] });
    const canon = page("https://a.test/?s=bulb", { canonical: "https://a.test/" });
    applyCrawlTrapIssues([open, noindex, canon]);
    expect(codes(open)).toContain("SEARCH_RESULTS_INDEXABLE");
    expect(codes(noindex)).not.toContain("SEARCH_RESULTS_INDEXABLE");
    expect(codes(canon)).not.toContain("SEARCH_RESULTS_INDEXABLE");
  });

  it("flags page 2 canonicalized to page 1, not self-canonical pagination", () => {
    const bad = page("https://a.test/blog/page/2/", { canonical: "https://a.test/blog/" });
    const badQuery = page("https://a.test/shop?page=2", { canonical: "https://a.test/shop?page=1" });
    const good = page("https://a.test/blog/page/3/");
    applyCrawlTrapIssues([bad, badQuery, good]);
    expect(codes(bad)).toEqual(["PAGINATION_CANONICAL_TO_FIRST"]);
    expect(codes(badQuery)).toEqual(["PAGINATION_CANONICAL_TO_FIRST"]);
    expect(codes(good)).toEqual([]);
  });

  it("reports a path reached with 5+ parameter variants as one site issue", () => {
    const variants = ["red", "blue", "green", "black", "white"].map((c) => page(`https://a.test/lamps?color=${c}&sort=price`));
    const [issue] = applyCrawlTrapIssues([...variants, page("https://a.test/lamps?page=2")]);
    expect([issue.code, issue.severity]).toEqual(["CRAWL_PARAMETER_VARIANTS", "low"]);
    expect(issue.message).toContain("https://a.test/lamps (5 variants; params: color, sort)");
    expect(applyCrawlTrapIssues(variants.slice(0, 4))).toEqual([]);
  });
});
