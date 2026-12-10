// Search-data cross-checks (--gsc / --ga4 first-party data against the crawl).
//
// SEARCH_TRAFFIC_PAGE_NOINDEX: a crawled noindex page with GSC clicks or
// impressions (high with clicks, medium with impressions only).
// SEARCH_TRAFFIC_PAGE_BROKEN: a crawled 4xx/5xx page with GSC clicks or
// impressions, or GA4 sessions (high with clicks/sessions).
// SEARCH_TRAFFIC_PAGE_REDIRECTS (info): URLs that redirect to a crawled page
// still get GSC clicks.
// SEARCH_TRAFFIC_UNCRAWLED_BROKEN (site): GSC URLs with clicks that the crawl
// did not reach and that return 4xx/5xx when fetched (bounded sample).
// SEARCH_TRAFFIC_ORPHAN (site): GSC URLs with clicks that a complete
// (uncapped) crawl never reached and that answer 200, indexable and
// self-canonical when fetched. Never raised for a capped crawl: there the
// URLs were most likely just beyond --max-pages.

import type { GscPageMetrics, Ga4PageMetrics, Issue, PageReport, SearchDataReport } from "../types.js";
import { canonicalizeForMatch } from "../enrichment/url-match.js";
import {
  hasNoindex,
  isHtmlContentType,
  isTrailingSlashRedirect,
  makeIssue,
  normalizeUrl,
  pushIssue,
  summarizeValues,
} from "../crawl/util.js";
import { summarizeFetchedTarget } from "./hreflang-targets.js";

/** Uncrawled URLs with search clicks fetched to get their status (skipped with --no-probes). */
export const MAX_SEARCH_DATA_FETCHES = 10;
const LIST_SIZE = 20;

export interface SearchDataFetchResult {
  status: number;
  finalUrl: string;
  text: string;
  headers: Record<string, string>;
  contentType: string | null;
}

export interface SearchDataInput {
  pages: PageReport[];
  gsc?: Map<string, GscPageMetrics>;
  ga4?: Map<string, Ga4PageMetrics>;
  /** Requested URLs that redirected to a crawled page (kept as redirect sources, not pages). */
  redirectSources: Array<{ url: string; finalUrl: string; redirectChain: Array<{ fromUrl: string; toUrl: string; status: number }> }>;
  /** Same-site and inside --include/--exclude filters. */
  isCandidate: (url: string) => boolean;
  /** True when the crawl was not capped (no --max-pages cut, no sampling, no --only-urls). */
  crawlComplete: boolean;
  /** Null with --no-probes. Returns null when the request failed. */
  fetcher: ((url: string) => Promise<SearchDataFetchResult | null>) | null;
  maxFetches?: number;
}

function key(url: string): string | null {
  try {
    return normalizeUrl(canonicalizeForMatch(url));
  } catch {
    return null;
  }
}

/** origin + path, query dropped: a crawled /page counts as reaching /page?ref=x. */
function pathKey(url: string): string | null {
  try {
    const u = new URL(url);
    return normalizeUrl(`${u.origin}${u.pathname}`);
  } catch {
    return null;
  }
}

function isBrokenStatus(status: number): boolean {
  return status >= 400 && ![401, 403, 407, 408, 429].includes(status);
}

function fmtTraffic(m: { clicks?: number; impressions?: number; sessions?: number }): string {
  const parts: string[] = [];
  if (m.clicks) parts.push(`${m.clicks} clicks`);
  if (m.impressions) parts.push(`${m.impressions} impressions`);
  if (m.sessions) parts.push(`${m.sessions} GA4 sessions`);
  return parts.join(", ");
}

/** Per-page findings for crawled pages; returns nothing. */
export function applySearchTrafficPageIssues(input: SearchDataInput): void {
  for (const page of input.pages) {
    const gsc = page.metrics?.gsc;
    const ga4 = page.metrics?.ga4;
    const clicks = gsc?.clicks ?? 0;
    const impressions = gsc?.impressions ?? 0;
    const sessions = ga4?.sessions ?? 0;

    if (isBrokenStatus(page.status) && (clicks > 0 || impressions > 0 || sessions > 0)) {
      pushIssue(page.issues, makeIssue(
        "SEARCH_TRAFFIC_PAGE_BROKEN",
        clicks > 0 || sessions > 0 ? "high" : "medium",
        `This URL returns HTTP ${page.status} but had ${fmtTraffic({ clicks, impressions, sessions })} in the selected period.`,
        "Restore the page or 301-redirect it to the closest equivalent page.",
      ));
    } else if (page.status >= 200 && page.status < 300 && isHtmlContentType(page.contentType) && hasNoindex(page) && (clicks > 0 || impressions > 0)) {
      pushIssue(page.issues, makeIssue(
        "SEARCH_TRAFFIC_PAGE_NOINDEX",
        clicks > 0 ? "high" : "medium",
        `This page is noindex but had ${fmtTraffic({ clicks, impressions })} in Search Console in the selected period.`,
        "Remove noindex if the page should keep its search traffic; if not, redirect it to its replacement.",
      ));
    }
  }

  if (!input.gsc) return;
  // Redirected URLs with clicks, grouped on the crawled page they lead to.
  const byFinal = new Map<string, Set<string>>();
  const sources = [
    ...input.pages.filter((p) => p.redirectChain.length > 0).map((p) => ({ url: p.url, finalUrl: p.finalUrl, redirectChain: p.redirectChain })),
    ...input.redirectSources,
  ];
  for (const source of sources) {
    if (source.url === source.finalUrl || isTrailingSlashRedirect(source.redirectChain)) continue;
    const m = input.gsc.get(canonicalizeForMatch(source.url));
    if (!m || m.clicks <= 0) continue;
    const set = byFinal.get(source.finalUrl) ?? new Set<string>();
    set.add(`${source.url} (${m.clicks} clicks, HTTP ${source.redirectChain[0]?.status ?? "3xx"})`);
    byFinal.set(source.finalUrl, set);
  }
  for (const page of input.pages) {
    const set = byFinal.get(page.finalUrl);
    if (!set) continue;
    pushIssue(page.issues, makeIssue(
      "SEARCH_TRAFFIC_PAGE_REDIRECTS",
      "info",
      `${set.size} URL(s) that redirect here still get search clicks: ${summarizeValues([...set].sort())}.`,
      "Keep the redirects permanent (301/308) and link to this URL directly.",
    ));
  }
}

/** URLs with traffic the crawl did not reach; fetches a bounded sample. Returns site issues and the data block. */
export async function checkUncrawledTrafficUrls(input: SearchDataInput): Promise<{ issues: Issue[]; report: SearchDataReport }> {
  const reached = new Set<string>();
  const reachedPaths = new Set<string>();
  const addReached = (url: string) => {
    const k = key(url);
    if (k) reached.add(k);
    const p = pathKey(url);
    if (p) reachedPaths.add(p);
  };
  for (const page of input.pages) {
    addReached(page.url);
    addReached(page.finalUrl);
  }
  for (const source of input.redirectSources) addReached(source.url);

  const candidates = new Map<string, { url: string; clicks: number; impressions: number; sessions: number }>();
  const consider = (url: string, add: { clicks?: number; impressions?: number; sessions?: number }) => {
    const k = key(url);
    const p = pathKey(url);
    if (!k || !p || reached.has(k) || reachedPaths.has(p) || !input.isCandidate(url)) return;
    const entry = candidates.get(k) ?? { url, clicks: 0, impressions: 0, sessions: 0 };
    // The metric maps hold /path and /path/ under both forms with the same values: take the max, don't add.
    entry.clicks = Math.max(entry.clicks, add.clicks ?? 0);
    entry.impressions = Math.max(entry.impressions, add.impressions ?? 0);
    entry.sessions = Math.max(entry.sessions, add.sessions ?? 0);
    candidates.set(k, entry);
  };
  for (const [url, m] of input.gsc ?? []) if (m.clicks > 0 || m.impressions > 0) consider(url, { clicks: m.clicks, impressions: m.impressions });
  for (const [url, m] of input.ga4 ?? []) if (m.sessions > 0) consider(url, { sessions: m.sessions });

  const ranked = [...candidates.values()].sort(
    (a, b) => b.clicks - a.clicks || b.sessions - a.sessions || b.impressions - a.impressions || (a.url < b.url ? -1 : 1),
  );
  const list: SearchDataReport["uncrawledWithTraffic"] = ranked.slice(0, LIST_SIZE).map((c) => ({ ...c, status: null, finalUrl: null }));

  const issues: Issue[] = [];
  let fetched = 0;
  if (input.fetcher) {
    // Only URLs with search clicks are fetched: GA4 page URLs include typed and junk URLs.
    const toFetch = list.filter((c) => c.clicks > 0).slice(0, input.maxFetches ?? MAX_SEARCH_DATA_FETCHES);
    const broken: string[] = [];
    const orphans: string[] = [];
    for (let i = 0; i < toFetch.length; i += 3) {
      const wave = toFetch.slice(i, i + 3);
      const results = await Promise.all(wave.map((c) => input.fetcher!(c.url)));
      wave.forEach((entry, j) => {
        const r = results[j];
        fetched += 1;
        entry.status = r ? r.status : 0;
        entry.finalUrl = r ? r.finalUrl : null;
        if (!r) return;
        if (isBrokenStatus(r.status)) {
          broken.push(`${entry.url} (HTTP ${r.status}, ${entry.clicks} clicks)`);
          return;
        }
        if (!input.crawlComplete || r.status < 200 || r.status >= 300) return;
        if (key(r.finalUrl) !== key(entry.url)) return; // redirected: not an orphan
        const info = summarizeFetchedTarget(r);
        if (info.noindex || !isHtmlContentType(r.contentType)) return;
        if (info.canonical && key(info.canonical) !== key(entry.url)) return;
        orphans.push(`${entry.url} (${entry.clicks} clicks)`);
      });
    }
    if (broken.length > 0) {
      issues.push(makeIssue(
        "SEARCH_TRAFFIC_UNCRAWLED_BROKEN",
        "high",
        `${broken.length} URL(s) with Search Console clicks return errors: ${summarizeValues(broken, 5)}.`,
        "Restore the pages or 301-redirect each one to its closest equivalent.",
      ));
    }
    if (orphans.length > 0) {
      issues.push(makeIssue(
        "SEARCH_TRAFFIC_ORPHAN",
        "medium",
        `${orphans.length} working page(s) with Search Console clicks were not reached by the crawl (no internal link or sitemap entry found): ${summarizeValues(orphans, 5)}.`,
        "Link to these pages from relevant pages and list them in the sitemap, or redirect them if obsolete.",
      ));
    }
  }
  return { issues, report: { crawlComplete: input.crawlComplete, uncrawledWithTraffic: list, fetched } };
}
