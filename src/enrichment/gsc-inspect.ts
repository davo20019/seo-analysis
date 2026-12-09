// Google Search Console URL Inspection (`--gsc-inspect`): Google's own index
// status for the most important crawled pages, turned into GSC_* findings on
// those pages. Uses the same service account and property as `--gsc`.
//
// API: POST https://searchconsole.googleapis.com/v1/urlInspection/index:inspect
// https://developers.google.com/webmaster-tools/v1/urlInspection.index/inspect
// Quota is about 2,000 requests a day and 600 a minute per property, so the
// page count is capped, requests run a few at a time, and an HTTP 429 stops
// all further requests (the rest are listed as not inspected).
//
// Google's enum values (fetch states, verdicts) are compared in lower case so
// that this file does not contain code-shaped string literals that the catalog
// test would mistake for issue codes.

import type { GscInspectionReport, GscRichResultItem, GscUrlInspection, Issue, PageReport } from "../types.js";
import { canonicalPointsElsewhere, lighthouseTemplateKey } from "../crawl/site-checks.js";
import { hasNoindex, isHtmlContentType, pageHasIssue, pushIssue } from "../crawl/util.js";
import type { GoogleAccessTokenProvider } from "./google-auth.js";
import { GSC_API_BASE, GSC_SCOPE, resolveProperty } from "./gsc.js";

export const DEFAULT_GSC_INSPECT_PAGES = 20;
export const MAX_GSC_INSPECT_PAGES = 2000;
export const GSC_INSPECT_CONCURRENCY = 4;
/** A last crawl older than this many days raises GSC_NOT_CRAWLED_RECENTLY. */
export const GSC_STALE_CRAWL_DAYS = 90;

const INSPECT_URL = `${GSC_API_BASE}/urlInspection/index:inspect`;
const SOURCE = "Google URL Inspection";
const DAY_MS = 24 * 60 * 60 * 1000;

function lc(value: string | null | undefined): string {
  return (value ?? "").toLowerCase();
}

function sameUrl(a: string, b: string): boolean {
  try {
    return new URL(a).href === new URL(b).href;
  } catch {
    return a === b;
  }
}

/** True when `url` belongs to the Search Console property (domain or URL-prefix). */
export function urlInProperty(url: string, property: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (property.startsWith("sc-domain:")) {
    const domain = property.slice("sc-domain:".length).toLowerCase();
    const host = parsed.hostname.toLowerCase();
    return host === domain || host.endsWith(`.${domain}`);
  }
  const prefix = property.endsWith("/") ? property : `${property}/`;
  return parsed.href.startsWith(prefix) || `${parsed.href}/` === prefix;
}

/**
 * Pages to inspect, at most `maxPages`, in this order: the start page; pages
 * with GSC clicks (`--gsc`), most clicks first; one page per URL template,
 * biggest templates first; then the remaining pages in report order. Only HTML
 * pages that answered 200 and belong to the property are considered.
 */
export function selectInspectionUrls(
  pages: PageReport[],
  startUrl: string,
  maxPages: number,
  property?: string,
): string[] {
  const eligible = pages.filter(
    (p) =>
      p.status === 200 &&
      isHtmlContentType(p.contentType) &&
      (property === undefined || urlInProperty(p.finalUrl, property)),
  );
  const cap = Math.max(0, Math.floor(maxPages));
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (url: string) => {
    if (out.length < cap && !seen.has(url)) {
      seen.add(url);
      out.push(url);
    }
  };

  const start =
    eligible.find((p) => p.url === startUrl || p.finalUrl === startUrl) ??
    (pages[0] && eligible.includes(pages[0]) ? pages[0] : undefined);
  if (start) add(start.finalUrl);

  const byClicks = eligible
    .map((page, order) => ({ page, order, clicks: page.metrics?.gsc?.clicks ?? 0 }))
    .filter((x) => x.clicks > 0)
    .sort((a, b) => b.clicks - a.clicks || a.order - b.order);
  for (const x of byClicks) add(x.page.finalUrl);

  const groups = new Map<string, { first: string; size: number; order: number }>();
  for (const page of eligible) {
    const key = lighthouseTemplateKey(page.finalUrl);
    const group = groups.get(key);
    if (group) group.size += 1;
    else groups.set(key, { first: page.finalUrl, size: 1, order: groups.size });
  }
  const covered = new Set(out.map((u) => lighthouseTemplateKey(u)));
  const ranked = [...groups.entries()].sort((a, b) => b[1].size - a[1].size || a[1].order - b[1].order);
  for (const [key, group] of ranked) {
    if (covered.has(key)) continue;
    covered.add(key);
    add(group.first);
  }

  for (const page of eligible) add(page.finalUrl);
  return out;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function strList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

function obj(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** Maps an `index:inspect` response body to a GscUrlInspection. Tolerates missing fields. */
export function parseInspectionResult(url: string, body: unknown): GscUrlInspection {
  const result = obj(obj(body).inspectionResult);
  const index = obj(result.indexStatusResult);
  const rich = result.richResultsResult === undefined ? null : obj(result.richResultsResult);
  const items: GscRichResultItem[] = [];
  if (rich) {
    for (const detected of Array.isArray(rich.detectedItems) ? rich.detectedItems : []) {
      const d = obj(detected);
      const type = str(d.richResultType) ?? "Unknown type";
      for (const item of Array.isArray(d.items) ? d.items : []) {
        const i = obj(item);
        const issues = (Array.isArray(i.issues) ? i.issues : [])
          .map((x) => obj(x))
          .filter((x) => str(x.issueMessage))
          .map((x) => ({
            message: str(x.issueMessage) as string,
            severity: lc(str(x.severity)) === "error" ? ("error" as const) : ("warning" as const),
          }));
        items.push({ type, name: str(i.name) ?? "Unnamed item", issues });
      }
    }
  }
  return {
    url,
    verdict: str(index.verdict),
    coverageState: str(index.coverageState),
    robotsTxtState: str(index.robotsTxtState),
    indexingState: str(index.indexingState),
    lastCrawlTime: str(index.lastCrawlTime),
    pageFetchState: str(index.pageFetchState),
    googleCanonical: str(index.googleCanonical),
    userCanonical: str(index.userCanonical),
    crawledAs: str(index.crawledAs),
    sitemaps: strList(index.sitemap),
    referringUrls: strList(index.referringUrls),
    richResults: rich ? { verdict: str(rich.verdict), items } : null,
    inspectionResultLink: str(result.inspectionResultLink),
  };
}

export interface InspectUrlsResult {
  inspected: GscUrlInspection[];
  notInspected: Array<{ url: string; reason: string }>;
  quotaExhausted: boolean;
  /** Set when Google refused the property itself (401/403); no further requests were sent. */
  fatalError: string | null;
}

async function errorText(response: Response): Promise<string> {
  const text = await response.text().catch(() => "");
  try {
    const message = (JSON.parse(text) as { error?: { message?: string } }).error?.message;
    if (message) return message;
  } catch {
    // not JSON
  }
  return text.replace(/\s+/g, " ").trim().slice(0, 300);
}

/**
 * Inspects `urls` a few at a time. HTTP 429 (quota) and 401/403 (no access to
 * the property) stop every further request; other failures are recorded per
 * URL. Nothing is retried. Results keep the order of `urls`.
 */
export async function inspectUrls(opts: {
  urls: string[];
  property: string;
  accessToken: string;
  fetcher?: typeof fetch;
  concurrency?: number;
  languageCode?: string;
}): Promise<InspectUrlsResult> {
  const fetcher = opts.fetcher ?? fetch;
  const concurrency = Math.max(1, opts.concurrency ?? GSC_INSPECT_CONCURRENCY);
  const results: Array<GscUrlInspection | { reason: string } | undefined> = new Array(opts.urls.length);
  let next = 0;
  let quotaExhausted = false;
  let fatalError: string | null = null;

  const worker = async () => {
    while (!quotaExhausted && fatalError === null && next < opts.urls.length) {
      const index = next++;
      const url = opts.urls[index];
      try {
        const response = await fetcher(INSPECT_URL, {
          method: "POST",
          headers: { authorization: `Bearer ${opts.accessToken}`, "content-type": "application/json" },
          body: JSON.stringify({ inspectionUrl: url, siteUrl: opts.property, languageCode: opts.languageCode ?? "en-US" }),
        });
        if (response.ok) {
          results[index] = parseInspectionResult(url, await response.json());
        } else if (response.status === 429) {
          quotaExhausted = true;
          results[index] = { reason: `quota exhausted (HTTP 429): ${await errorText(response)}` };
        } else if (response.status === 401 || response.status === 403) {
          fatalError ??= `URL Inspection refused for property ${opts.property} (HTTP ${response.status}): ${await errorText(response)}`;
          results[index] = { reason: `HTTP ${response.status}` };
        } else {
          results[index] = { reason: `HTTP ${response.status}: ${await errorText(response)}` };
        }
      } catch (err) {
        results[index] = { reason: `request failed: ${(err as Error).message}` };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, opts.urls.length) }, worker));

  const out: InspectUrlsResult = { inspected: [], notInspected: [], quotaExhausted, fatalError };
  opts.urls.forEach((url, i) => {
    const r = results[i];
    if (r === undefined) {
      out.notInspected.push({ url, reason: quotaExhausted ? "not sent: quota exhausted" : "not sent: inspection stopped" });
    } else if ("reason" in r) {
      out.notInspected.push({ url, reason: r.reason });
    } else {
      out.inspected.push(r);
    }
  });
  return out;
}

/**
 * Why the crawl already accounts for Google not indexing the page, or null
 * when the crawl found it indexable (200, no noindex, robots.txt allows it,
 * no canonical pointing elsewhere).
 */
export function crawlExplanation(page: PageReport): string | null {
  if (page.status !== 200) return `HTTP ${page.status}`;
  if (hasNoindex(page)) return "noindex";
  if (pageHasIssue(page, "ROBOTS_DISALLOWS_URL")) return "robots.txt disallows it";
  if (canonicalPointsElsewhere(page)) return `canonical points to ${page.checks.canonical}`;
  return null;
}

const FETCH_FAILURES: Record<string, { what: string; fix: string }> = {
  soft_404: {
    what: "Google judged the page a soft 404 (it looks like an error or empty page)",
    fix: "Make the page return its real content to Googlebot, or a 404/410 status if it is gone.",
  },
  blocked_robots_txt: {
    what: "robots.txt blocked Googlebot",
    fix: "Allow Googlebot in robots.txt for this path if the page should be indexed.",
  },
  not_found: { what: "Googlebot got 404 Not Found", fix: "Find why Googlebot gets a 404 (CDN, geo or bot rules, a deleted cached copy) and serve the page." },
  access_denied: { what: "Googlebot got 401 Unauthorized", fix: "Remove the authentication requirement for Googlebot on public pages." },
  access_forbidden: { what: "Googlebot got 403 Forbidden", fix: "Check CDN, WAF and bot-manager rules for Googlebot; verify Googlebot by reverse DNS instead of blocking it." },
  blocked_4xx: { what: "Googlebot got a 4xx error", fix: "Check CDN, WAF and bot-manager rules and server logs for Googlebot requests to this URL." },
  server_error: { what: "Googlebot got a 5xx server error", fix: "Check server logs for Googlebot requests to this URL and fix the errors or capacity limits." },
  redirect_error: { what: "Googlebot hit a redirect error (loop, too many hops, or a bad target)", fix: "Make the URL answer 200, or redirect once to a final URL that answers 200." },
  internal_crawl_error: { what: "Google had an internal crawl error", fix: "Usually temporary; re-test with Live Test in Search Console's URL Inspection." },
  invalid_url: { what: "Google considers the URL invalid", fix: "Fix the URL format (encoding, characters) in links and the sitemap." },
};

function fetchFailed(state: string | null): boolean {
  const s = lc(state);
  return s !== "" && s !== "successful" && s !== "page_fetch_state_unspecified";
}

function notIndexed(verdict: string | null): boolean {
  const v = lc(verdict);
  return v !== "" && v !== "pass" && v !== "verdict_unspecified";
}

function day(time: string | null): string {
  return time ? time.slice(0, 10) : "never";
}

function resolvedCanonical(page: PageReport): string | null {
  const canonical = page.checks.canonical;
  if (!canonical) return null;
  try {
    return new URL(canonical, page.finalUrl).href;
  } catch {
    return canonical;
  }
}

function notIndexedFix(coverage: string | null): string {
  const c = lc(coverage);
  if (c.includes("crawled - currently not indexed")) {
    return "Google crawled the page and chose not to index it: make the content more useful and distinct from similar pages, link to it from important pages, then request indexing.";
  }
  if (c.includes("discovered - currently not indexed")) {
    return "Google knows the URL but has not crawled it: link to it from important pages, keep it in the sitemap, and check server response times.";
  }
  if (c.includes("unknown to google")) {
    return "Google has not seen this URL: link to it from crawled pages and list it in the sitemap, then request indexing.";
  }
  return "Open the URL Inspection report in Search Console (inspectionResultLink in the JSON report), fix what it shows, then request indexing.";
}

function richMessage(items: GscRichResultItem[], severity: "error" | "warning"): string | null {
  const parts: string[] = [];
  for (const item of items) {
    const messages = item.issues.filter((i) => i.severity === severity).map((i) => i.message);
    if (messages.length > 0) parts.push(`${item.type} "${item.name}": ${messages.join("; ")}`);
  }
  return parts.length > 0 ? parts.join(". ") : null;
}

/**
 * GSC_* findings for one inspected page. Sets `inspection.crawlExplains` when
 * Google reports the page as not indexed and the crawl already explains why.
 */
export function inspectionIssues(page: PageReport, r: GscUrlInspection, now: Date): Issue[] {
  const out: Issue[] = [];
  const coverage = r.coverageState ? `"${r.coverageState}"` : "unknown";

  let fetchIssue = false;
  const state = lc(r.pageFetchState);
  const crawlSawBlock = page.status !== 200 || (state === "blocked_robots_txt" && pageHasIssue(page, "ROBOTS_DISALLOWS_URL"));
  if (fetchFailed(r.pageFetchState) && !crawlSawBlock) {
    fetchIssue = true;
    const known = FETCH_FAILURES[state];
    out.push({
      code: "GSC_FETCH_FAILED",
      severity: "high",
      message:
        `${SOURCE}: Googlebot's last fetch failed with ${r.pageFetchState}${known ? ` (${known.what})` : ""}; coverage ${coverage}, last crawl ${day(r.lastCrawlTime)}.` +
        ` This audit's crawl got HTTP ${page.status}, so the failure is what Googlebot sees, not what other clients see.`,
      recommendation: known?.fix ?? "Re-test with Live Test in Search Console's URL Inspection and fix what it reports.",
    });
  }

  let canonicalIssue = false;
  if (r.googleCanonical) {
    const pageCanonical = resolvedCanonical(page);
    const declared = r.userCanonical ?? pageCanonical;
    if (!sameUrl(r.googleCanonical, declared ?? page.finalUrl)) {
      canonicalIssue = true;
      const crawlSaw =
        r.userCanonical && pageCanonical && !sameUrl(r.userCanonical, pageCanonical) ? ` (this crawl saw ${pageCanonical})` : "";
      out.push({
        code: "GSC_CANONICAL_MISMATCH",
        severity: "medium",
        message: declared
          ? `${SOURCE}: Google chose ${r.googleCanonical} as canonical; the page declares ${declared}${crawlSaw}. Coverage ${coverage}.`
          : `${SOURCE}: Google chose ${r.googleCanonical} as canonical; the page declares none, so Google treats it as a duplicate of that URL. Coverage ${coverage}.`,
        recommendation: declared
          ? "Make internal links, the sitemap and redirects point to the declared canonical, or declare Google's choice if it is the better URL."
          : "Add a rel=canonical: to this URL if it should rank on its own (and make its content distinct), or to Google's choice if it is a duplicate.",
      });
    }
  }

  const explained = notIndexed(r.verdict) ? crawlExplanation(page) : null;
  if (explained) r.crawlExplains = explained;
  if (notIndexed(r.verdict) && !explained && !fetchIssue && !canonicalIssue) {
    const extra: string[] = [];
    if (r.indexingState && lc(r.indexingState) !== "indexing_allowed") extra.push(`indexing ${r.indexingState}`);
    if (r.robotsTxtState && lc(r.robotsTxtState) !== "allowed") extra.push(`robots.txt ${r.robotsTxtState}`);
    out.push({
      code: "GSC_NOT_INDEXED",
      severity: "high",
      message:
        `${SOURCE}: not indexed. Verdict ${r.verdict}, coverage ${coverage}, fetch ${r.pageFetchState ?? "unknown"}, last crawl ${day(r.lastCrawlTime)}` +
        `${extra.length > 0 ? `, ${extra.join(", ")}` : ""}. The crawl found the page indexable (HTTP 200, no noindex, robots.txt allows it, no canonical elsewhere).`,
      recommendation: notIndexedFix(r.coverageState),
    });
  }

  const hasIndexStatus = r.verdict !== null || r.coverageState !== null;
  if (hasIndexStatus && !explained) {
    if (r.lastCrawlTime === null) {
      out.push({
        code: "GSC_NOT_CRAWLED_RECENTLY",
        severity: "low",
        message: `${SOURCE}: Google has never crawled this page (coverage ${coverage}).`,
        recommendation: "Link to the page from important pages and list it in the sitemap.",
      });
    } else {
      const crawled = Date.parse(r.lastCrawlTime);
      const ageDays = Math.floor((now.getTime() - crawled) / DAY_MS);
      if (Number.isFinite(crawled) && ageDays > GSC_STALE_CRAWL_DAYS) {
        out.push({
          code: "GSC_NOT_CRAWLED_RECENTLY",
          severity: "low",
          message: `${SOURCE}: Google last crawled this page on ${day(r.lastCrawlTime)}, ${ageDays} days before this audit (more than ${GSC_STALE_CRAWL_DAYS}).`,
          recommendation: "Link to the page from frequently crawled pages and keep an accurate lastmod in the sitemap.",
        });
      }
    }
  }

  if (lc(r.crawledAs) === "desktop") {
    out.push({
      code: "GSC_CRAWLED_AS_DESKTOP",
      severity: "info",
      message: `${SOURCE}: Google last crawled this page with its desktop crawler (crawled as ${r.crawledAs}); Google indexes with the mobile crawler.`,
      recommendation: "Make sure Googlebot Smartphone gets the same content, links and structured data as desktop.",
    });
  }

  const items = r.richResults?.items ?? [];
  const errors = richMessage(items, "error");
  if (errors) {
    out.push({
      code: "GSC_RICH_RESULT_ERROR",
      severity: "medium",
      message: `${SOURCE}: rich result errors. ${errors}.`,
      recommendation: "Fix the properties named in the errors, check with the Rich Results Test, then request a recrawl.",
    });
  }
  const warnings = richMessage(items, "warning");
  if (warnings) {
    out.push({
      code: "GSC_RICH_RESULT_WARNING",
      severity: "low",
      message: `${SOURCE}: rich result warnings. ${warnings}.`,
      recommendation: "Add the recommended properties named in the warnings where the data exists on the page.",
    });
  }
  return out;
}

/** Adds each inspection's findings to the crawled page it describes. */
export function applyInspectionIssues(pages: PageReport[], inspected: GscUrlInspection[], now: Date): void {
  for (const r of inspected) {
    const page = pages.find((p) => p.finalUrl === r.url);
    if (!page) continue;
    for (const issue of inspectionIssues(page, r, now)) pushIssue(page.issues, issue);
  }
}

export const GSC_INSPECT_NO_CREDENTIALS =
  "GSC URL Inspection skipped: no service-account credentials. Set GOOGLE_APPLICATION_CREDENTIALS, GOOGLE_APPLICATION_CREDENTIALS_JSON, or pass --gsc-service-account-key-file. Run `seo-audit --gsc-setup` for an interactive walkthrough.";

/**
 * Runs URL Inspection for the crawl and adds the findings to `pages`. Never
 * throws: missing credentials, no matching property, or an API refusal are
 * recorded in `error`, and the audit carries on.
 */
export async function runGscInspection(opts: {
  startUrl: string;
  pages: PageReport[];
  maxPages: number;
  /** Property to use (`--gsc-property`, or the one `--gsc` resolved). Auto-detected when absent. */
  property?: string;
  auth: GoogleAccessTokenProvider | null;
  fetcher?: typeof fetch;
  /** Reference time for GSC_NOT_CRAWLED_RECENTLY. */
  now: Date;
  concurrency?: number;
}): Promise<GscInspectionReport> {
  const maxPages = Math.min(MAX_GSC_INSPECT_PAGES, Math.max(1, Math.floor(opts.maxPages)));
  const report: GscInspectionReport = {
    property: opts.property ?? "",
    maxPages,
    inspected: [],
    notInspected: [],
    quotaExhausted: false,
    error: null,
  };
  if (!opts.auth) return { ...report, error: GSC_INSPECT_NO_CREDENTIALS };

  const fetcher = opts.fetcher ?? fetch;
  try {
    const accessToken = await opts.auth.getAccessToken([GSC_SCOPE]);
    const origin = new URL(opts.startUrl).origin;
    const property = opts.property ?? (await resolveProperty(origin, accessToken, fetcher));
    if (!property) {
      return {
        ...report,
        error: `GSC URL Inspection skipped: no accessible Search Console property matched ${origin}. Pass --gsc-property or grant the service account access in Search Console.`,
      };
    }
    report.property = property;
    const urls = selectInspectionUrls(opts.pages, opts.startUrl, maxPages, property);
    const result = await inspectUrls({
      urls,
      property,
      accessToken,
      fetcher,
      ...(opts.concurrency !== undefined ? { concurrency: opts.concurrency } : {}),
    });
    report.inspected = result.inspected;
    report.notInspected = result.notInspected;
    report.quotaExhausted = result.quotaExhausted;
    if (result.fatalError) report.error = `GSC URL Inspection failed: ${result.fatalError}`;
    applyInspectionIssues(opts.pages, result.inspected, opts.now);
    return report;
  } catch (err) {
    return { ...report, error: `GSC URL Inspection failed: ${(err as Error).message}` };
  }
}
