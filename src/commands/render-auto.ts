// `--render auto`: after a static crawl, find pages that look client-rendered
// (almost no visible text plus SPA markers in the raw HTML) and decide whether
// to re-crawl with a headless browser.

import { detectClientRendered } from "../assess/index.js";
import { probeFetch, type SiteHeaders } from "../crawl/http.js";
import { userAgentForDevice } from "../crawl/util.js";
import type { SiteReport } from "../types.js";

const THIN_WORDS = 50;
const MAX_PROBES = 10;
const MAX_BYTES = 2_000_000;

/** SPA markers in raw HTML. Returns the names of the markers found. */
export function spaMarkers(html: string): string[] {
  const found: string[] = [];
  const emptyRoot = /<div[^>]+id=["'](root|app|__next|__nuxt|svelte|main)["'][^>]*>\s*<\/div>/i;
  if (emptyRoot.test(html)) found.push("empty app root element");
  if (/<script[^>]+id=["']__NEXT_DATA__["']/i.test(html)) found.push("__NEXT_DATA__");
  if (/window\.__NUXT__|id=["']__NUXT_DATA__["']/i.test(html)) found.push("__NUXT__");
  if (/<app-root[^>]*>\s*<\/app-root>/i.test(html)) found.push("empty <app-root>");
  if (/<noscript>[^<]*(enable|requires?)\s+javascript/i.test(html)) found.push("noscript JavaScript notice");
  return found;
}

export type HtmlFetcher = (url: string) => Promise<string | null>;

export const defaultHtmlFetcher = (userAgent: string | null, timeoutMs: number, siteHeaders?: SiteHeaders): HtmlFetcher => async (url) => {
  try {
    if (siteHeaders) {
      // probeFetch follows redirects by hand so the headers stay on the site's origins.
      const res = await probeFetch(
        url,
        { headers: { accept: "text/html" } },
        { retries: 0, timeoutMs, userAgent: userAgent ?? userAgentForDevice("mobile"), maxBodyBytes: MAX_BYTES, siteHeaders },
      );
      return res.status >= 200 && res.status < 300 ? res.text : null;
    }
    const res = await fetch(url, {
      headers: { accept: "text/html", ...(userAgent ? { "user-agent": userAgent } : {}) },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "follow",
    });
    if (!res.ok) return null;
    const text = await res.text();
    return text.slice(0, MAX_BYTES);
  } catch {
    return null;
  }
};

/** Thin HTML pages whose raw HTML carries SPA markers (at most 10 fetched). */
export async function findSpaMarkerUrls(report: SiteReport, fetchHtml: HtmlFetcher): Promise<string[]> {
  const thin = report.pages
    .filter((p) => p.status >= 200 && p.status < 300 && (p.contentType === null || /html/i.test(p.contentType)))
    .filter((p) => (p.checks?.wordCount ?? 0) < THIN_WORDS)
    .slice(0, MAX_PROBES);
  const out: string[] = [];
  for (const p of thin) {
    const html = await fetchHtml(p.finalUrl);
    if (html && spaMarkers(html).length > 0) out.push(p.finalUrl);
  }
  return out.sort();
}

export interface RenderAutoDecision {
  candidates: string[];
  /** Re-crawl the whole site with rendering. */
  rerender: boolean;
  reason: string;
}

/**
 * Re-render when most HTML pages (or the start page) look client-rendered;
 * otherwise keep the static crawl and list the pages so the report can
 * suggest --render.
 */
export function decideRenderAuto(report: SiteReport, spaMarkerUrls: string[]): RenderAutoDecision {
  const candidates = detectClientRendered(report, spaMarkerUrls);
  const html = report.pages.filter((p) => p.status >= 200 && p.status < 300 && (p.contentType === null || /html/i.test(p.contentType)));
  const start = html.find((p) => p.url === report.startUrl || p.finalUrl === report.startUrl) ?? html[0];
  if (candidates.length === 0) return { candidates, rerender: false, reason: "no page looks client-rendered" };
  const share = candidates.length / Math.max(1, html.length);
  if (share >= 0.5 || (start && candidates.includes(start.finalUrl))) {
    return { candidates, rerender: true, reason: `${candidates.length} of ${html.length} HTML page(s) look client-rendered` };
  }
  return { candidates, rerender: false, reason: `${candidates.length} of ${html.length} HTML page(s) look client-rendered; re-run with --render to check them` };
}
