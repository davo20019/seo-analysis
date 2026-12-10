// Pagination and crawl traps found in the crawl (no extra requests).
//
// SEARCH_RESULTS_INDEXABLE: a crawled internal search result URL (WordPress
// `?s=` on a directory-style path, or a /search-like path with a query
// parameter) that is 2xx HTML, allowed by robots.txt, not noindex and
// self-canonical. Other `?q=` URLs are not treated as search: too many sites
// use q for filters.
// PAGINATION_CANONICAL_TO_FIRST: page 2+ (`?page=N`, `?pg=N`, `?paged=N`,
// `/page/N/`) whose canonical is the first page. Google: "Don't use the first
// page of a paginated sequence as the canonical page."
// https://developers.google.com/search/docs/specialty/ecommerce/pagination-and-incremental-page-loading
// CRAWL_PARAMETER_VARIANTS (site): one path reached with at least 5 distinct
// query strings (pagination and search parameters excluded).

import type { Issue, PageReport } from "../types.js";
import { canonicalPointsElsewhere } from "../crawl/site-checks.js";
import { hasNoindex, isHtmlContentType, makeIssue, normalizeUrl, pageHasIssue, pushIssue } from "../crawl/util.js";

const SEARCH_SEGMENTS = /^(?:search|buscar|busqueda|búsqueda|suche|recherche|ricerca|pesquisa|zoeken|szukaj)$/i;
const SEARCH_PARAMS = ["q", "query", "s", "search", "keyword", "keywords", "term", "searchterm", "search_query", "k"];
const PAGE_PARAMS = ["page", "pg", "paged"];
export const MIN_PARAMETER_VARIANTS = 5;

/** True for internal search result URLs (conservative). */
export function isSearchResultsUrl(rawUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  const params = [...url.searchParams.keys()].map((k) => k.toLowerCase());
  // WordPress: /?s=term, /blog/?s=term
  if (params.includes("s") && url.pathname.endsWith("/")) return true;
  const segments = url.pathname.split("/").filter(Boolean);
  const searchPath = segments.some((s) => SEARCH_SEGMENTS.test(decodeSafe(s)));
  return searchPath && params.some((p) => SEARCH_PARAMS.includes(p));
}

function decodeSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Page number and first-page URL for page 2+ of a paginated sequence; null otherwise. */
export function paginationInfo(rawUrl: string): { page: number; firstPage: string } | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  url.hash = "";
  for (const name of PAGE_PARAMS) {
    const value = url.searchParams.get(name);
    if (value === null || !/^\d+$/.test(value)) continue;
    const page = Number(value);
    if (page < 2) return null;
    url.searchParams.delete(name);
    return { page, firstPage: url.toString() };
  }
  const match = url.pathname.match(/^(.*?\/)page\/(\d+)\/?$/);
  if (match && Number(match[2]) >= 2) {
    url.pathname = match[1];
    return { page: Number(match[2]), firstPage: url.toString() };
  }
  return null;
}

function stripPageParam(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    for (const name of PAGE_PARAMS) if (url.searchParams.get(name) === "1") url.searchParams.delete(name);
    return url.toString();
  } catch {
    return rawUrl;
  }
}

function sameUrl(a: string, b: string): boolean {
  try {
    return normalizeUrl(a) === normalizeUrl(b);
  } catch {
    return a === b;
  }
}

function isCrawlableHtml(page: PageReport): boolean {
  return page.status >= 200 && page.status < 300 && isHtmlContentType(page.contentType) && !pageHasIssue(page, "ROBOTS_DISALLOWS_URL");
}

export function applyCrawlTrapIssues(pages: PageReport[]): Issue[] {
  for (const page of pages) {
    if (!isCrawlableHtml(page) || hasNoindex(page)) continue;
    if (isSearchResultsUrl(page.finalUrl) && !canonicalPointsElsewhere(page)) {
      pushIssue(page.issues, makeIssue(
        "SEARCH_RESULTS_INDEXABLE",
        "low",
        "This internal search result page is crawlable, indexable and self-canonical.",
        "Add noindex to search result pages and stop linking to them, or disallow the search path in robots.txt.",
      ));
    }
    const pagination = paginationInfo(page.finalUrl);
    const canonical = page.checks.canonical;
    if (pagination && canonical && canonicalPointsElsewhere(page) && sameUrl(stripPageParam(canonical), pagination.firstPage)) {
      pushIssue(page.issues, makeIssue(
        "PAGINATION_CANONICAL_TO_FIRST",
        "low",
        `Page ${pagination.page} of a paginated sequence declares page 1 (${canonical}) as its canonical.`,
        "Give each paginated page a self-referencing canonical.",
      ));
    }
  }
  return parameterVariantIssues(pages);
}

function parameterVariantIssues(pages: PageReport[]): Issue[] {
  const byPath = new Map<string, { queries: Set<string>; params: Set<string> }>();
  for (const page of pages) {
    if (!isCrawlableHtml(page) || isSearchResultsUrl(page.finalUrl)) continue;
    let url: URL;
    try {
      url = new URL(page.finalUrl);
    } catch {
      continue;
    }
    for (const name of PAGE_PARAMS) url.searchParams.delete(name);
    url.searchParams.sort();
    const query = url.searchParams.toString();
    if (!query) continue;
    const key = `${url.origin}${url.pathname}`;
    const entry = byPath.get(key) ?? { queries: new Set<string>(), params: new Set<string>() };
    entry.queries.add(query);
    for (const name of url.searchParams.keys()) entry.params.add(name);
    byPath.set(key, entry);
  }
  const heavy = [...byPath.entries()]
    .filter(([, e]) => e.queries.size >= MIN_PARAMETER_VARIANTS)
    .sort((a, b) => b[1].queries.size - a[1].queries.size || (a[0] < b[0] ? -1 : 1));
  if (heavy.length === 0) return [];
  const total = heavy.reduce((sum, [, e]) => sum + e.queries.size, 0);
  const list = heavy
    .slice(0, 3)
    .map(([path, e]) => `${path} (${e.queries.size} variants; params: ${[...e.params].sort().slice(0, 5).join(", ")})`)
    .join("; ");
  return [
    makeIssue(
      "CRAWL_PARAMETER_VARIANTS",
      "low",
      `${total} crawled URLs are query-parameter variants of ${heavy.length} path(s): ${list}${heavy.length > 3 ? `; +${heavy.length - 3} more` : ""}.`,
      "Link to clean URLs, canonicalize parameter variants, and keep filter and sort combinations out of the crawl.",
    ),
  ];
}
