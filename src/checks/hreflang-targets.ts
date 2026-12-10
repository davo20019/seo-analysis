// hreflang target quality and html lang validity (post-crawl).
//
// HREFLANG_TARGET_BROKEN / _NOINDEX / _NOT_CANONICAL: every member of an
// hreflang set must be a live, indexable, canonical URL
// (https://developers.google.com/search/docs/specialty/international/localized-versions).
// Targets are judged from the crawl; a few uncrawled same-site targets can be
// fetched (bounded) and summarized with `summarizeFetchedTarget`.
// HREFLANG_TARGET_LOCALE_MISMATCH (hreflang value vs the target's language)
// and HREFLANG_TARGET_REDIRECTS already exist in crawl/site-checks.ts.
//
// HTML_LANG_INVALID: the lang attribute is not a well-formed BCP 47 tag
// (Intl.getCanonicalLocales rejects it, e.g. en_US) or its primary language
// subtag is not a known ISO 639 code (e.g. "english", "xx").

import { load } from "cheerio";

import type { PageReport } from "../types.js";
import { canonicalPointsElsewhere } from "../crawl/site-checks.js";
import { buildPageLookup, hasNoindex, makeIssue, normalizeUrl, pushIssue, summarizeValues } from "../crawl/util.js";
import { isNoindexFor, parseRobotsDirectives } from "./robots-directives.js";

/** Uncrawled same-site hreflang targets fetched after the crawl (skipped with --no-probes). */
export const MAX_HREFLANG_TARGET_FETCHES = 10;

export interface HreflangTargetInfo {
  /** Final status; 0 when the fetch failed. */
  status: number;
  finalUrl: string;
  noindex: boolean;
  /** Absolute canonical URL, or null when none was declared. */
  canonical: string | null;
}

const LANGUAGE_NAMES = new Intl.DisplayNames(["en"], { type: "language", fallback: "none" });

/** True when `value` is a well-formed BCP 47 tag with a known primary language. */
export function isValidLangTag(value: string): boolean {
  const tag = value.trim();
  if (!tag) return false;
  let canonical: string;
  try {
    [canonical] = Intl.getCanonicalLocales(tag);
  } catch {
    return false;
  }
  const primary = (canonical ?? "").split("-")[0].toLowerCase();
  // Registered 4-8 letter primary subtags are not used in practice; "english" is a common mistake.
  if (!/^[a-z]{2,3}$/.test(primary)) return false;
  if (primary === "und" || primary === "mul" || primary === "zxx") return true;
  try {
    return LANGUAGE_NAMES.of(primary) !== undefined;
  } catch {
    return false;
  }
}

export function applyHtmlLangValidity(pages: PageReport[]): void {
  for (const page of pages) {
    const lang = page.checks.htmlLang;
    if (!lang || isValidLangTag(lang)) continue;
    pushIssue(
      page.issues,
      makeIssue(
        "HTML_LANG_INVALID",
        "low",
        `The html lang attribute "${lang}" is not a valid BCP 47 language tag.`,
        "Use a tag like en, en-US or pt-BR (hyphen, ISO 639 language code).",
      ),
    );
  }
}

/** Equal apart from a trailing slash (normalizeUrl); invalid URLs compare as strings. */
function sameUrl(a: string, b: string): boolean {
  try {
    return normalizeUrl(a) === normalizeUrl(b);
  } catch {
    return a === b;
  }
}

function infoFromPage(page: PageReport): HreflangTargetInfo {
  const failed = page.issues.some((i) => i.code === "FETCH_FAILED");
  return {
    status: failed ? 0 : page.status,
    finalUrl: page.finalUrl,
    noindex: hasNoindex(page),
    canonical: canonicalPointsElsewhere(page) ? page.checks.canonical : null,
  };
}

/** Summarizes a fetched (uncrawled) hreflang target from its response. */
export function summarizeFetchedTarget(
  response: { status: number; finalUrl: string; text: string; headers: Record<string, string>; contentType: string | null },
): HreflangTargetInfo {
  const info: HreflangTargetInfo = { status: response.status, finalUrl: response.finalUrl, noindex: false, canonical: null };
  const xRobots = response.headers["x-robots-tag"] ? [response.headers["x-robots-tag"]] : [];
  const isHtml = /html/i.test(response.contentType ?? "");
  const $ = load(isHtml ? response.text : "");
  const groups = parseRobotsDirectives($, xRobots);
  info.noindex = isNoindexFor(groups, "*") || isNoindexFor(groups, "googlebot");
  const rawCanonical = isHtml ? $('link[rel="canonical" i]').first().attr("href")?.trim() : undefined;
  if (rawCanonical) {
    try {
      const canonical = new URL(rawCanonical, response.finalUrl);
      canonical.hash = "";
      if (canonical.toString() !== response.finalUrl) info.canonical = canonical.toString();
    } catch {
      // invalid canonical: CANONICAL_INVALID territory, not hreflang
    }
  }
  return info;
}

/** Same-site hreflang targets of crawled pages that the crawl did not reach. */
export function uncrawledHreflangTargets(pages: PageReport[], isInScope: (url: string) => boolean): string[] {
  const lookup = buildPageLookup(pages);
  const targets = new Set<string>();
  for (const page of pages) {
    for (const alt of page.checks.hreflang) {
      if (alt.url !== page.finalUrl && isInScope(alt.url) && !lookup(alt.url)) targets.add(alt.url);
    }
  }
  return [...targets].sort();
}

/**
 * Flags hreflang entries whose target is broken, noindex or canonicalized
 * elsewhere. `fetched` holds uncrawled targets that were fetched separately.
 */
export function applyHreflangTargetChecks(pages: PageReport[], fetched: Map<string, HreflangTargetInfo> = new Map()): void {
  const lookup = buildPageLookup(pages);
  for (const page of pages) {
    if (page.checks.hreflang.length === 0) continue;
    const broken = new Set<string>();
    const noindex = new Set<string>();
    const nonCanonical = new Set<string>();
    for (const alt of page.checks.hreflang) {
      const crawled = lookup(alt.url);
      if (crawled === page) continue;
      const info = crawled ? infoFromPage(crawled) : fetched.get(alt.url);
      if (!info) continue;
      if (info.status === 0 || info.status >= 400) {
        broken.add(`${alt.lang}: ${alt.url} (${info.status === 0 ? "fetch failed" : `HTTP ${info.status}`})`);
        continue;
      }
      if (info.noindex) {
        noindex.add(`${alt.lang}: ${alt.url}`);
        continue;
      }
      if (info.canonical && !sameUrl(info.canonical, alt.url) && !sameUrl(info.canonical, info.finalUrl)) nonCanonical.add(`${alt.lang}: ${alt.url} -> canonical ${info.canonical}`);
    }
    if (broken.size > 0) {
      pushIssue(page.issues, makeIssue(
        "HREFLANG_TARGET_BROKEN",
        "medium",
        `${broken.size} hreflang target(s) return errors: ${summarizeValues(broken)}.`,
        "Point each hreflang entry at the live URL of that language version, or remove it.",
      ));
    }
    if (noindex.size > 0) {
      pushIssue(page.issues, makeIssue(
        "HREFLANG_TARGET_NOINDEX",
        "medium",
        `${noindex.size} hreflang target(s) are noindex: ${summarizeValues(noindex)}.`,
        "Make the alternate indexable or remove it from the hreflang set.",
      ));
    }
    if (nonCanonical.size > 0) {
      pushIssue(page.issues, makeIssue(
        "HREFLANG_TARGET_NOT_CANONICAL",
        "medium",
        `${nonCanonical.size} hreflang target(s) declare a different canonical: ${summarizeValues(nonCanonical)}.`,
        "List the canonical URL of each language version in hreflang.",
      ));
    }
  }
}

/**
 * Google accepts hreflang in HTML, HTTP headers or the sitemap. When the
 * sitemap declares alternates for a page, HREFLANG_MISSING (no HTML hreflang)
 * is dropped; when they include the page itself, HREFLANG_SELF_MISSING is too.
 */
export function applySitemapHreflang(
  pages: PageReport[],
  sitemapHreflang: Map<string, Array<{ lang: string; url: string }>>,
): void {
  if (sitemapHreflang.size === 0) return;
  const byKey = new Map<string, Array<{ lang: string; url: string }>>();
  for (const [url, alternates] of sitemapHreflang) {
    try {
      byKey.set(normalizeUrl(url), alternates);
    } catch {
      // unparseable sitemap URL
    }
  }
  for (const page of pages) {
    if (!page.issues.some((i) => i.code === "HREFLANG_MISSING" || i.code === "HREFLANG_SELF_MISSING")) continue;
    let alternates: Array<{ lang: string; url: string }> | undefined;
    try {
      alternates = byKey.get(normalizeUrl(page.finalUrl));
    } catch {
      continue;
    }
    if (!alternates || alternates.length === 0) continue;
    const hasSelf = alternates.some((alt) => sameUrl(alt.url, page.finalUrl));
    page.issues = page.issues.filter(
      (i) => i.code !== "HREFLANG_MISSING" && !(hasSelf && i.code === "HREFLANG_SELF_MISSING"),
    );
  }
}
