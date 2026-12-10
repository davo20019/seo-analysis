// Response time (TTFB) and HTML weight across the crawl.
//
// Single measurements are noisy (network, concurrency, cold caches), so the
// only finding is site-level and based on the median: SITE_RESPONSE_SLOW when
// at least MIN_PAGES pages were measured and the median TTFB is over 1 s.
// Google lowers crawl capacity when response times grow
// (https://developers.google.com/search/docs/crawling-indexing/large-site-managing-crawl-budget).

import type { Issue, PageReport, ResponseTimeSummary } from "../types.js";
import { isHtmlContentType, makeIssue } from "../crawl/util.js";

export const SLOW_MEDIAN_TTFB_MS = 1000;
const MIN_PAGES = 5;
const LIST_SIZE = 5;

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[index];
}

function median(sorted: number[]): number {
  if (sorted.length === 0) return 0;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

const byUrl = (a: { url: string }, b: { url: string }) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0);

/** Summary of the measured 2xx HTML pages; undefined when none has a timing (e.g. a rendered crawl). */
export function summarizeResponseTimes(pages: PageReport[]): ResponseTimeSummary | undefined {
  const measured = pages.filter(
    (p) => p.timing && p.status >= 200 && p.status < 300 && isHtmlContentType(p.contentType),
  );
  if (measured.length === 0) return undefined;
  const ttfbs = measured.map((p) => p.timing!.ttfbMs).sort((a, b) => a - b);
  const bytes = measured.map((p) => p.checks.htmlBytes).filter((b): b is number => typeof b === "number").sort((a, b) => a - b);
  const slowestPages = measured
    .map((p) => ({ url: p.finalUrl, ttfbMs: p.timing!.ttfbMs, htmlBytes: p.checks.htmlBytes ?? null }))
    .sort((a, b) => b.ttfbMs - a.ttfbMs || byUrl(a, b))
    .slice(0, LIST_SIZE);
  const heaviestPages = measured
    .filter((p) => typeof p.checks.htmlBytes === "number")
    .map((p) => ({ url: p.finalUrl, htmlBytes: p.checks.htmlBytes as number }))
    .sort((a, b) => b.htmlBytes - a.htmlBytes || byUrl(a, b))
    .slice(0, LIST_SIZE);
  return {
    pagesMeasured: measured.length,
    ttfbMedianMs: median(ttfbs),
    ttfbP90Ms: percentile(ttfbs, 0.9),
    htmlBytesMedian: median(bytes),
    slowestPages,
    heaviestPages,
  };
}

export function checkResponseTimes(summary: ResponseTimeSummary | undefined): Issue[] {
  if (!summary || summary.pagesMeasured < MIN_PAGES || summary.ttfbMedianMs <= SLOW_MEDIAN_TTFB_MS) return [];
  const slowest = summary.slowestPages.slice(0, 3).map((p) => `${p.url} (${p.ttfbMs} ms)`).join(", ");
  return [
    makeIssue(
      "SITE_RESPONSE_SLOW",
      "low",
      `The median time to first byte over ${summary.pagesMeasured} crawled HTML pages was ${summary.ttfbMedianMs} ms (p90 ${summary.ttfbP90Ms} ms). Slowest: ${slowest}. Measured once per page from the crawler's network.`,
      "Cache HTML at the server or CDN and look at the slowest templates first.",
    ),
  ];
}
