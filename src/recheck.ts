// Re-check after fixes: re-audit only some pages of a saved crawl and say,
// per page, which issues are fixed, which remain and which are new. Saves the
// agent a full re-crawl after every edit.

import { ISSUE_CATALOG } from "./issues/catalog.js";
import type { PageReport, SiteReport } from "./types.js";

/**
 * Codes a partial re-crawl cannot confirm as fixed: they compare pages with
 * each other, depend on link targets or the sitemap, or come from external
 * data (Search Console, Lighthouse, CrUX, logs) that a re-check does not fetch.
 */
const CROSS_PAGE_CODES = new Set([
  "TITLE_DUPLICATE_SITEWIDE",
  "META_DESCRIPTION_DUPLICATE_SITEWIDE",
  "CONTENT_NEAR_DUPLICATE",
  "ORPHAN_CANDIDATE",
  "INTERNAL_LINK_BROKEN",
  "INTERNAL_LINK_REDIRECT_CHAIN",
  "CANONICAL_TARGET_BROKEN",
  "CANONICAL_TARGET_REDIRECTS",
  "CANONICAL_TARGET_NOINDEX",
  "CANONICAL_CHAIN",
  "INTERNAL_LINK_NOFOLLOW",
  "INTERNAL_LINK_NOFOLLOW_ONLY",
  "CLICK_DEPTH_HIGH",
  "REDIRECT_TEMPORARY",
  "HREFLANG_RETURN_MISSING",
  "HREFLANG_DUPLICATE",
  "SITEMAP_URL_MISSING",
  "SITEMAP_CANONICAL_MISMATCH",
  "SITEMAP_LASTMOD_STALE",
  "SITEMAP_LASTMOD_UNRELIABLE",
  "SOFT_404_SITEWIDE",
  "MOBILE_DESKTOP_MISMATCH",
]);
/**
 * Prefixes of codes that need external data, or extra requests a recheck doesn't
 * make (it runs with probes off): resources, hreflang targets, sitemap URLs.
 */
const EXTERNAL_PREFIXES = ["GSC_", "LH_", "CRUX_", "LOG_", "GA4_", "SEARCH_TRAFFIC_", "SITEMAP_", "RESOURCE_", "HREFLANG_TARGET_"];
const PROBE_ONLY_CODES = new Set(["IMAGE_BROKEN", "IMAGE_BLOCKED_BY_ROBOTS", "PAGINATION_CANONICAL_TO_FIRST", "CRAWL_PARAMETER_VARIANTS", "SITE_RESPONSE_SLOW"]);

const SITE_SCOPE = new Set([...ISSUE_CATALOG.values()].filter((d) => d.scope === "site").map((d) => d.code));

/** Whether re-auditing the page alone can confirm this code is fixed. */
export function recheckable(code: string): boolean {
  return !CROSS_PAGE_CODES.has(code) && !PROBE_ONLY_CODES.has(code) && !SITE_SCOPE.has(code) && !EXTERNAL_PREFIXES.some((p) => code.startsWith(p));
}

export interface RecheckPage {
  url: string;
  status: { before: number; after: number };
  fixed: string[];
  remaining: string[];
  added: string[];
  /** Saved issues this re-check can't confirm (need a full crawl or the original data source). */
  unverified: string[];
}

export interface RecheckResult {
  site: string;
  savedAt: string | null;
  pages: RecheckPage[];
  /** Requested URLs that were not in the saved crawl (audited, but nothing to compare). */
  notInSavedCrawl: string[];
  totals: { fixed: number; remaining: number; added: number; unverified: number };
}

const key = (u: string) => u.replace(/#.*$/, "").replace(/\/+$/, "").toLowerCase();

function findPage(report: SiteReport, url: string): PageReport | undefined {
  const k = key(url);
  return report.pages.find((p) => key(p.url) === k || key(p.finalUrl) === k);
}

const codesOf = (page: PageReport) => [...new Set(page.issues.map((i) => i.code))].sort();

/** URLs to re-check: explicit ones, else pages carrying the given codes, else every page with a page-level issue. */
export function pickRecheckUrls(saved: SiteReport, opts: { urls?: string[]; codes?: string[]; max: number }): string[] {
  if (opts.urls && opts.urls.length > 0) return [...new Set(opts.urls)].slice(0, opts.max);
  const wanted = opts.codes && opts.codes.length > 0 ? new Set(opts.codes) : null;
  return saved.pages
    .filter((p) => p.issues.some((i) => (wanted ? wanted.has(i.code) : recheckable(i.code))))
    .map((p) => p.finalUrl)
    .filter((u, i, all) => all.indexOf(u) === i)
    .slice(0, opts.max);
}

export function compareRecheck(saved: SiteReport, fresh: SiteReport, urls: string[], savedAt: string | null = null): RecheckResult {
  const pages: RecheckPage[] = [];
  const notInSavedCrawl: string[] = [];
  for (const url of urls) {
    const after = findPage(fresh, url);
    if (!after) continue;
    const before = findPage(saved, url);
    if (!before) {
      notInSavedCrawl.push(url);
      continue;
    }
    const b = codesOf(before);
    const a = codesOf(after).filter(recheckable);
    pages.push({
      url: after.finalUrl,
      status: { before: before.status, after: after.status },
      fixed: b.filter((c) => recheckable(c) && !a.includes(c)),
      remaining: b.filter((c) => a.includes(c)),
      added: a.filter((c) => !b.includes(c)),
      unverified: b.filter((c) => !recheckable(c)),
    });
  }
  const sum = (f: (p: RecheckPage) => number) => pages.reduce((n, p) => n + f(p), 0);
  return {
    site: saved.startUrl,
    savedAt,
    pages,
    notInSavedCrawl,
    totals: {
      fixed: sum((p) => p.fixed.length),
      remaining: sum((p) => p.remaining.length),
      added: sum((p) => p.added.length),
      unverified: sum((p) => p.unverified.length),
    },
  };
}

/** `--format agent` rendering: one RECHECK line, then one line per page. */
export function renderRecheckAgent(r: RecheckResult): string {
  const t = r.totals;
  const out = [
    `RECHECK site=${r.site} saved=${r.savedAt ?? "unknown"} pages=${r.pages.length} fixed=${t.fixed} remaining=${t.remaining} new=${t.added} unverified=${t.unverified}`,
    "# fixed/remaining/new compare page-level codes with the saved crawl. unverified = cross-page, sitemap or external-data codes; run a full audit to confirm them.",
  ];
  for (const p of r.pages) {
    const parts = [`  PAGE ${p.url}`];
    if (p.status.before !== p.status.after) parts.push(`status=${p.status.before}->${p.status.after}`);
    if (p.fixed.length) parts.push(`fixed=${p.fixed.join(",")}`);
    if (p.remaining.length) parts.push(`remaining=${p.remaining.join(",")}`);
    if (p.added.length) parts.push(`new=${p.added.join(",")}`);
    if (p.unverified.length) parts.push(`unverified=${p.unverified.join(",")}`);
    out.push(parts.join(" "));
  }
  for (const u of r.notInSavedCrawl) out.push(`  NOT_IN_SAVED_CRAWL ${u}`);
  return out.join("\n") + "\n";
}

export function renderRecheckText(r: RecheckResult): string {
  const t = r.totals;
  const lines = [
    `Re-check of ${r.pages.length} page(s) on ${r.site} against the crawl saved ${r.savedAt ?? "earlier"}:`,
    `  ${t.fixed} fixed, ${t.remaining} still present, ${t.added} new, ${t.unverified} need a full audit to confirm.`,
    "",
  ];
  for (const p of r.pages) {
    lines.push(p.url + (p.status.before !== p.status.after ? ` (HTTP ${p.status.before} -> ${p.status.after})` : ""));
    if (p.fixed.length) lines.push(`  fixed:     ${p.fixed.join(", ")}`);
    if (p.remaining.length) lines.push(`  remaining: ${p.remaining.join(", ")}`);
    if (p.added.length) lines.push(`  new:       ${p.added.join(", ")}`);
    if (p.unverified.length) lines.push(`  unverified (full audit needed): ${p.unverified.join(", ")}`);
    if (!p.fixed.length && !p.remaining.length && !p.added.length && !p.unverified.length) lines.push("  no issues before or after");
  }
  for (const u of r.notInSavedCrawl) lines.push(`${u}: not in the saved crawl, nothing to compare`);
  return lines.join("\n") + "\n";
}
