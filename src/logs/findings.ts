import type {
  Issue,
  OrphanFinding,
  SiteReport,
  StaleFinding,
  StatusMismatchFinding,
} from "../types.js";
import type { AggResult, UrlAgg } from "./aggregate.js";
import { isPageLikeUrl, urlJoinKey, urlJoinKeyWithoutQuery } from "./url-key.js";

const ORPHAN_CAP = 200;
const MISMATCH_CAP = 200;
const STALE_DAYS = 30;
const STALE_TOP_N = 100;

interface KeyedAgg {
  url: string;
  agg: UrlAgg;
  pageHits: number;
}

function pageHitsOf(u: UrlAgg): number {
  if (u.pageHits !== undefined) return u.pageHits;
  let n = 0;
  for (const [code, count] of u.statusCounts) if (code >= 200 && code < 300) n += count;
  return n;
}

function mergeUrlAgg(a: UrlAgg, b: UrlAgg): UrlAgg {
  const statusCounts = new Map(a.statusCounts);
  for (const [code, count] of b.statusCounts) statusCounts.set(code, (statusCounts.get(code) ?? 0) + count);
  const firstA = a.firstSeenMs ?? Date.parse(a.firstSeen);
  const firstB = b.firstSeenMs ?? Date.parse(b.firstSeen);
  const lastA = a.lastSeenMs ?? Date.parse(a.lastSeen);
  const lastB = b.lastSeenMs ?? Date.parse(b.lastSeen);
  return {
    url: a.url,
    hits: a.hits + b.hits,
    pageHits: pageHitsOf(a) + pageHitsOf(b),
    bots: new Set([...a.bots, ...b.bots]),
    statusCounts,
    firstSeen: firstB < firstA ? b.firstSeen : a.firstSeen,
    lastSeen: lastB > lastA ? b.lastSeen : a.lastSeen,
    firstSeenMs: Math.min(firstA, firstB),
    lastSeenMs: Math.max(lastA, lastB),
  };
}

/**
 * Re-key aggregated URLs on the normalized join key, merging variants
 * (trailing slash, tracking params, www) and preferring the plainest URL for display.
 */
function indexAggByKey(agg: AggResult): Map<string, KeyedAgg> {
  const out = new Map<string, KeyedAgg>();
  for (const [mapKey, u] of agg.urls) {
    const display = u.url ?? mapKey;
    const key = urlJoinKey(display);
    const prev = out.get(key);
    if (prev === undefined) {
      out.set(key, { url: display, agg: u, pageHits: pageHitsOf(u) });
      continue;
    }
    const merged = mergeUrlAgg(prev.agg, u);
    const preferNew = display.length < prev.url.length;
    out.set(key, { url: preferNew ? display : prev.url, agg: merged, pageHits: pageHitsOf(merged) });
  }
  return out;
}

function crawlKeys(crawl: SiteReport): Set<string> {
  const keys = new Set<string>();
  for (const p of crawl.pages) {
    keys.add(urlJoinKey(p.url));
    if (p.finalUrl && p.finalUrl !== p.url) keys.add(urlJoinKey(p.finalUrl));
  }
  return keys;
}

export function findOrphans(
  agg: AggResult,
  crawl: SiteReport,
  dnsAvailable: boolean
): { findings: OrphanFinding[]; issues: Issue[] } {
  const crawled = crawlKeys(crawl);
  const findings: OrphanFinding[] = [];
  for (const [key, k] of indexAggByKey(agg)) {
    // Only 2xx GET/HEAD hits on HTML-ish URLs can be orphan *pages*.
    if (k.pageHits === 0) continue;
    if (!isPageLikeUrl(k.url)) continue;
    if (crawled.has(key)) continue;
    if (crawled.has(urlJoinKeyWithoutQuery(k.url))) continue;
    findings.push({
      url: k.url,
      hits: k.pageHits,
      bots: [...k.agg.bots].sort(),
      firstSeen: k.agg.firstSeen,
      lastSeen: k.agg.lastSeen
    });
  }
  findings.sort((a, b) => b.hits - a.hits);
  const capped = findings.slice(0, ORPHAN_CAP);
  const issues: Issue[] = capped.map((f) => ({
    code: "LOG_ORPHAN_PAGE",
    severity: "low",
    url: f.url,
    message: `Bots visited ${f.url} (${f.hits} hits) but it isn't in the crawl's link graph.`,
    recommendation: "Add an internal link to this page or remove it from indexable surfaces."
  }));
  void dnsAvailable;
  return { findings: capped, issues };
}

export function findStalePriorities(
  agg: AggResult,
  crawl: SiteReport,
  windowEnd: string
): { findings: StaleFinding[]; issues: Issue[] } {
  const ranked = crawl.pages
    .filter((p): p is typeof p & { linkGraph: { pageRank: number } } =>
      p.linkGraph !== undefined && typeof p.linkGraph.pageRank === "number")
    .sort((a, b) => b.linkGraph.pageRank - a.linkGraph.pageRank)
    .slice(0, STALE_TOP_N);

  const endMs = Date.parse(windowEnd);
  const byKey = indexAggByKey(agg);
  const findings: StaleFinding[] = [];
  for (const p of ranked) {
    const u = byKey.get(urlJoinKey(p.url))?.agg ?? byKey.get(urlJoinKey(p.finalUrl))?.agg;
    if (u === undefined) {
      findings.push({
        url: p.url,
        pageRank: p.linkGraph.pageRank,
        daysSinceLastCrawl: null,
        hitsInWindow: 0
      });
      continue;
    }
    const lastMs = u.lastSeenMs ?? Date.parse(u.lastSeen);
    const days = Math.round((endMs - lastMs) / 86_400_000);
    if (days > STALE_DAYS) {
      findings.push({
        url: p.url,
        pageRank: p.linkGraph.pageRank,
        daysSinceLastCrawl: days,
        hitsInWindow: u.hits
      });
    }
  }
  const issues: Issue[] = findings.map((f) => ({
    code: "LOG_STALE_PRIORITY_PAGE",
    severity: "low",
    url: f.url,
    message:
      f.daysSinceLastCrawl === null
        ? `High-PageRank page ${f.url} not crawled by bots in this log window.`
        : `High-PageRank page ${f.url} last crawled ${f.daysSinceLastCrawl} days ago.`,
    recommendation: "Check robots.txt, sitemap inclusion, internal links, and noindex directives for this URL."
  }));
  return { findings, issues };
}

export function findStatusMismatches(
  agg: AggResult,
  crawl: SiteReport
): { findings: StatusMismatchFinding[]; issues: Issue[] } {
  const crawlByKey = new Map<string, number>();
  for (const p of crawl.pages) {
    crawlByKey.set(urlJoinKey(p.url), p.status);
    if (p.finalUrl && p.finalUrl !== p.url && !crawlByKey.has(urlJoinKey(p.finalUrl))) {
      crawlByKey.set(urlJoinKey(p.finalUrl), p.status);
    }
  }
  const findings: StatusMismatchFinding[] = [];
  for (const [key, k] of indexAggByKey(agg)) {
    const url = k.url;
    const u = k.agg;
    const crawlStatus = crawlByKey.get(key);
    if (crawlStatus !== 200) continue;
    const errorStatuses = new Map<number, number>();
    for (const [code, count] of u.statusCounts) {
      if (code >= 400) errorStatuses.set(code, count);
    }
    if (errorStatuses.size === 0) continue;
    const worstStatus = [...errorStatuses.keys()].sort((a, b) => b - a)[0];
    findings.push({
      url,
      crawlStatus: 200,
      logStatuses: Object.fromEntries(u.statusCounts),
      worstStatus,
      hits: errorStatuses.get(worstStatus)!
    });
  }
  findings.sort((a, b) => b.hits - a.hits);
  const capped = findings.slice(0, MISMATCH_CAP);
  const issues: Issue[] = capped.map((f) => ({
    code: "LOG_STATUS_MISMATCH",
    severity: "low",
    url: f.url,
    message: `Crawl says ${f.url} returns 200, but bots saw ${f.worstStatus} (${f.hits} times) in this window.`,
    recommendation: "Investigate the timing of the failures; possible CDN cache flush, transient outage, or rate-limiting."
  }));
  return { findings: capped, issues };
}
