import { matchKeywordsOnPage } from "../keywords.js";
import type { PageTextContent } from "../keywords.js";
import type { DuplicateGroup, InfrastructureReport, PageReport, RedirectHop, Severity, SiteSummary } from "../types.js";
import {
  buildPageLookup,
  hasNoindex,
  getPrimaryLangTag,
  isHtmlContentType,
  isIndexableHtmlPage,
  isTrailingSlashRedirect,
  makeIssue,
  normalizeUrl,
  pageHasAnyIssue,
  pageHasIssue,
  pushIssue,
  summarizeValues,
  truncate,
} from "./util.js";

export function normalizeDuplicateValue(value: string): string {
  return value.replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * True when the page declares a canonical that is a different URL. Such a page
 * hands its signals to the canonical, so it is not a duplicate or an orphan of
 * its own.
 */
export function canonicalPointsElsewhere(page: PageReport): boolean {
  const canonical = page.checks.canonical;
  if (canonical === null || canonical === page.finalUrl) return false;
  try {
    return new URL(canonical, page.finalUrl).toString() !== page.finalUrl;
  } catch {
    return true;
  }
}

/**
 * Groups pages by a normalized value (title, description). Only indexable,
 * self-canonical pages count: a noindex page or a parameter variant that
 * canonicalizes to its parent is meant to repeat the parent's title.
 */
export function buildDuplicateGroups(
  pages: PageReport[],
  pickValue: (page: PageReport) => string | null
): DuplicateGroup[] {
  const groups = new Map<string, { urls: string[]; value: string }>();

  for (const page of pages) {
    if (!isIndexableHtmlPage(page) || canonicalPointsElsewhere(page)) {
      continue;
    }

    const value = pickValue(page);

    if (!value) {
      continue;
    }

    const normalizedValue = normalizeDuplicateValue(value);
    const existing = groups.get(normalizedValue);

    if (existing) {
      existing.urls.push(page.finalUrl);
      continue;
    }

    groups.set(normalizedValue, {
      value,
      urls: [page.finalUrl]
    });
  }

  return [...groups.values()]
    .filter((group) => group.urls.length > 1)
    .map((group) => ({
      value: group.value,
      count: group.urls.length,
      urls: [...group.urls].sort((left, right) => left.localeCompare(right))
    }))
    .sort((left, right) => {
      if (right.count !== left.count) {
        return right.count - left.count;
      }

      return left.value.localeCompare(right.value);
    });
}

export function applyDuplicateIssues(
  pages: PageReport[],
  groups: DuplicateGroup[],
  code: string,
  severity: Severity,
  pickLabel: string,
  recommendation: string
): void {
  const pagesByUrl = new Map(pages.map((page) => [page.finalUrl, page]));

  for (const group of groups) {
    for (const url of group.urls) {
      const page = pagesByUrl.get(url);

      if (!page) {
        continue;
      }

      pushIssue(
        page.issues,
        makeIssue(
          code,
          severity,
          `The ${pickLabel} is duplicated across ${group.count} crawled pages.`,
          recommendation
        )
      );
    }
  }
}

/** A requested URL that redirected to a page already crawled under its final URL. */
export interface RedirectSource {
  url: string;
  finalUrl: string;
  redirectChain: RedirectHop[];
}

/** Uncrawled link-target statuses that count as broken: not-found and server errors, not auth, bot blocks or throttling. */
export function isBrokenProbeStatus(status: number): boolean {
  return status >= 400 && ![401, 403, 429].includes(status);
}

/**
 * `uncrawledStatuses`: statuses of internal link targets the crawl did not
 * fetch, checked separately (see probeUncrawledLinkTargets). Broken ones are
 * reported with their status.
 */
export function applyInternalLinkIssues(
  pages: PageReport[],
  redirectSources: RedirectSource[] = [],
  uncrawledStatuses: Map<string, number> = new Map(),
): void {
  const lookupPage = buildPageLookup(pages);
  // Exact requested URL -> its redirect, from kept pages and from redirects whose
  // final page was crawled under another URL first.
  const redirects = new Map<string, RedirectSource>();
  for (const page of pages) {
    if (page.redirectChain.length > 0 && !redirects.has(page.url)) redirects.set(page.url, page);
  }
  for (const source of redirectSources) {
    if (!redirects.has(source.url)) redirects.set(source.url, source);
  }

  for (const page of pages) {
    const brokenTargets = new Set<string>();
    const redirectTargets = new Set<string>();
    const redirectChainTargets = new Set<string>();

    for (const targetUrl of page.discoveredLinks) {
      const redirect = redirects.get(targetUrl);
      const targetPage = redirect ? lookupPage(redirect.finalUrl) : lookupPage(targetUrl);

      if (!targetPage) {
        const status = uncrawledStatuses.get(targetUrl);
        if (status !== undefined && isBrokenProbeStatus(status)) brokenTargets.add(`${truncate(targetUrl, 90)} (HTTP ${status})`);
        continue;
      }

      if (targetPage.issues.some((issue) => issue.code === "HTTP_ERROR" || issue.code === "FETCH_FAILED")) {
        brokenTargets.add(targetUrl);
        continue;
      }

      if (redirect && redirect.finalUrl !== targetUrl && !isTrailingSlashRedirect(redirect.redirectChain)) {
        const label = `${targetUrl} -> ${redirect.finalUrl}`;

        if (redirect.redirectChain.length > 1) {
          redirectChainTargets.add(label);
        } else {
          redirectTargets.add(label);
        }
      }
    }

    if (brokenTargets.size > 0) {
      pushIssue(
        page.issues,
        makeIssue(
          "INTERNAL_LINK_BROKEN",
          "medium",
          `${brokenTargets.size} internal link(s) point to broken pages: ${summarizeValues(brokenTargets, 3, 110)}.`,
          "Update internal links so they point to live URLs that return a successful HTML response."
        )
      );
    }

    if (redirectTargets.size > 0) {
      pushIssue(
        page.issues,
        makeIssue(
          "INTERNAL_LINK_REDIRECTS",
          "low",
          `${redirectTargets.size} internal link(s) redirect before the final page: ${summarizeValues(redirectTargets)}.`,
          "Update internal links to point directly to the final destination URL."
        )
      );
    }

    if (redirectChainTargets.size > 0) {
      pushIssue(
        page.issues,
        makeIssue(
          "INTERNAL_LINK_REDIRECT_CHAIN",
          "medium",
          `${redirectChainTargets.size} internal link(s) go through redirect chains: ${summarizeValues(redirectChainTargets)}.`,
          "Replace redirect-chain links with the final destination URL to reduce crawl waste."
        )
      );
    }
  }
}

/** Same-site canonical targets of the crawled pages that were not crawled themselves. */
export function uncrawledCanonicalTargets(pages: PageReport[], isInScope: (url: string) => boolean): string[] {
  const lookupPage = buildPageLookup(pages);
  const targets = new Set<string>();
  for (const page of pages) {
    if (!isIndexableHtmlPage(page) || !canonicalPointsElsewhere(page)) continue;
    const target = resolveCanonical(page);
    if (target && isInScope(target) && !lookupPage(target)) targets.add(target);
  }
  return [...targets].sort((left, right) => left.localeCompare(right));
}

function resolveCanonical(page: PageReport): string | null {
  try {
    const url = new URL(page.checks.canonical ?? "", page.finalUrl);
    url.hash = "";
    return /^https?:$/.test(url.protocol) ? url.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Flags pages whose same-site canonical returns an error. Statuses come from
 * the crawled pages, then from `fetchedStatuses` for targets fetched separately
 * (0 = the fetch failed).
 */
export function applyCanonicalTargetIssues(pages: PageReport[], fetchedStatuses: Map<string, number>): void {
  const lookupPage = buildPageLookup(pages);
  for (const page of pages) {
    if (!isIndexableHtmlPage(page) || !canonicalPointsElsewhere(page)) continue;
    const target = resolveCanonical(page);
    if (!target) continue;
    const crawled = lookupPage(target);
    const status = crawled ? crawled.status : fetchedStatuses.get(target);
    if (status === undefined || (status > 0 && status < 400)) continue;
    pushIssue(
      page.issues,
      makeIssue(
        "CANONICAL_TARGET_BROKEN",
        "high",
        status === 0
          ? `The canonical URL ${target} could not be fetched.`
          : `The canonical URL ${target} returns HTTP ${status}.`,
        "Point the canonical at a live URL, usually the page itself."
      )
    );
  }
}

export function applyHreflangCrossChecks(pages: PageReport[]): void {
  const lookupPage = buildPageLookup(pages);

  for (const page of pages) {
    if (page.checks.hreflang.length === 0) {
      continue;
    }

    const sourceLocale = page.checks.expectedLocale ?? getPrimaryLangTag(page.checks.htmlLang);
    const missingReturnLinks = new Set<string>();
    const targetLocaleMismatches = new Set<string>();
    const targetRedirects = new Set<string>();

    for (const alternate of page.checks.hreflang) {
      if (alternate.lang === "x-default") {
        continue;
      }

      const targetPage = lookupPage(alternate.url);

      if (!targetPage) {
        continue;
      }

      const alternateLocale = getPrimaryLangTag(alternate.lang);
      const targetLocale = targetPage.checks.expectedLocale ?? getPrimaryLangTag(targetPage.checks.htmlLang);

      if (targetPage.url === alternate.url && targetPage.finalUrl !== alternate.url) {
        targetRedirects.add(`${alternate.lang}: ${alternate.url} -> ${targetPage.finalUrl}`);
      }

      if (alternateLocale && targetLocale && alternateLocale !== targetLocale) {
        targetLocaleMismatches.add(`${alternate.lang}: ${targetPage.finalUrl}`);
      }

      if (sourceLocale) {
        const hasReturnLink = targetPage.checks.hreflang.some(
          (candidate) =>
            getPrimaryLangTag(candidate.lang) === sourceLocale && candidate.url === page.finalUrl
        );

        if (!hasReturnLink) {
          missingReturnLinks.add(`${alternate.lang}: ${targetPage.finalUrl}`);
        }
      }
    }

    if (targetRedirects.size > 0) {
      pushIssue(
        page.issues,
        makeIssue(
          "HREFLANG_TARGET_REDIRECTS",
          "low",
          `${targetRedirects.size} hreflang target(s) redirect: ${summarizeValues(targetRedirects)}.`,
          "Point hreflang links directly to the final canonical alternate URLs."
        )
      );
    }

    if (targetLocaleMismatches.size > 0) {
      pushIssue(
        page.issues,
        makeIssue(
          "HREFLANG_TARGET_LOCALE_MISMATCH",
          "medium",
          `${targetLocaleMismatches.size} hreflang target(s) do not match the declared locale: ${summarizeValues(targetLocaleMismatches)}.`,
          "Ensure each hreflang code points to a page rendered in the same locale."
        )
      );
    }

    if (missingReturnLinks.size > 0) {
      pushIssue(
        page.issues,
        makeIssue(
          "HREFLANG_RETURN_MISSING",
          "low",
          `${missingReturnLinks.size} hreflang target(s) are missing return links back to this page: ${summarizeValues(missingReturnLinks)}.`,
          "Add reciprocal hreflang links across localized alternates."
        )
      );
    }
  }
}

export function applySitemapAndLinkArchitectureIssues(
  pages: PageReport[],
  startUrl: string,
  sitemapUrls: string[],
  sitemapCoverageLimited: boolean,
  linkGraphCoverageLimited: boolean
): void {
  const startKey = normalizeUrl(startUrl);
  const lookupPage = buildPageLookup(pages);
  const incomingInternalLinks = new Map<string, number>();
  const knownSitemapUrls = new Set(sitemapUrls.map(normalizeUrl));

  for (const page of pages) {
    for (const targetUrl of page.discoveredLinks) {
      const targetPage = lookupPage(targetUrl);

      if (!targetPage || targetPage.finalUrl === page.finalUrl) {
        continue;
      }

      incomingInternalLinks.set(
        targetPage.finalUrl,
        (incomingInternalLinks.get(targetPage.finalUrl) ?? 0) + 1
      );
    }
  }

  for (const page of pages) {
    const incomingCount = incomingInternalLinks.get(page.finalUrl) ?? 0;
    const inSitemap =
      knownSitemapUrls.has(normalizeUrl(page.url)) || knownSitemapUrls.has(normalizeUrl(page.finalUrl));
    const isStartPage = normalizeUrl(page.finalUrl) === startKey || normalizeUrl(page.url) === startKey;
    const canonicalDiffers =
      page.checks.canonical !== null && page.checks.canonical !== page.finalUrl;
    const selfCanonicalOrMissing =
      page.checks.canonical === null || page.checks.canonical === page.finalUrl;

    page.checks.incomingInternalLinks = incomingCount;
    page.checks.inSitemap = inSitemap;

    if (inSitemap && canonicalDiffers) {
      pushIssue(
        page.issues,
        makeIssue(
          "SITEMAP_CANONICAL_MISMATCH",
          "medium",
          "The page is in the sitemap but canonicals to a different URL.",
          "Keep only canonical URLs in the sitemap so search engines are not sent conflicting signals."
        )
      );
    }

    if (
      knownSitemapUrls.size > 0 &&
      !sitemapCoverageLimited &&
      isIndexableHtmlPage(page) &&
      selfCanonicalOrMissing &&
      !inSitemap
    ) {
      pushIssue(
        page.issues,
        makeIssue(
          "SITEMAP_URL_MISSING",
          "low",
          "The page looks indexable but is not present in the discovered sitemap URLs.",
          "Add the page to the sitemap if it should be crawled and indexed consistently."
        )
      );
    }

    if (
      linkGraphCoverageLimited ||
      isStartPage ||
      !isIndexableHtmlPage(page) ||
      canonicalPointsElsewhere(page)
    ) {
      continue;
    }

    if (incomingCount === 0) {
      pushIssue(
        page.issues,
        makeIssue(
          "ORPHAN_CANDIDATE",
          inSitemap ? "medium" : "low",
          inSitemap
            ? "The page appears in the sitemap but has no incoming internal links from the crawled pages."
            : "The page has no incoming internal links from the crawled pages.",
          "Add contextual internal links so the page can be discovered and reinforced through the site architecture."
        )
      );
      continue;
    }

    if (incomingCount === 1) {
      pushIssue(
        page.issues,
        makeIssue(
          "INTERNAL_LINK_INCOMING_FEW",
          "low",
          "The page has only one incoming internal link from the crawled pages.",
          "Add more relevant internal links to strengthen discovery and topical context."
        )
      );
    }
  }
}

export function buildSummary(
  pages: PageReport[],
  infrastructure: InfrastructureReport,
  duplicateTitles: DuplicateGroup[],
  duplicateMetaDescriptions: DuplicateGroup[]
): SiteSummary {
  const issueCounts = new Map<string, number>();
  const issueTotals: Record<Severity, number> = {
    high: 0,
    medium: 0,
    low: 0,
    info: 0
  };
  const allIssues = [...infrastructure.issues, ...pages.flatMap((page) => page.issues)];

  for (const issue of allIssues) {
    issueTotals[issue.severity] += 1;
    issueCounts.set(issue.code, (issueCounts.get(issue.code) ?? 0) + 1);
  }

  return {
    crawledPages: pages.length,
    issueTotals,
    pagesWithNoindex: pages.filter(hasNoindex).length,
    pagesMissingTitle: pages.filter((page) => pageHasIssue(page, "TITLE_MISSING")).length,
    pagesMissingDescription: pages.filter((page) =>
      pageHasIssue(page, "META_DESCRIPTION_MISSING")
    ).length,
    internalLinksChecked: pages.reduce((total, page) => total + page.discoveredLinks.length, 0),
    pagesWithBrokenInternalLinks: pages.filter((page) =>
      pageHasIssue(page, "INTERNAL_LINK_BROKEN")
    ).length,
    pagesWithRedirectingInternalLinks: pages.filter((page) =>
      pageHasAnyIssue(page, ["INTERNAL_LINK_REDIRECTS", "INTERNAL_LINK_REDIRECT_CHAIN"])
    ).length,
    pagesWithAnchorTextIssues: pages.filter((page) =>
      pageHasAnyIssue(page, ["INTERNAL_LINK_ANCHOR_EMPTY", "INTERNAL_LINK_ANCHOR_GENERIC"])
    ).length,
    pagesWithFewIncomingInternalLinks: pages.filter((page) =>
      pageHasIssue(page, "INTERNAL_LINK_INCOMING_FEW")
    ).length,
    orphanCandidatePages: pages.filter((page) => pageHasIssue(page, "ORPHAN_CANDIDATE")).length,
    pagesMissingFromSitemap: pages.filter((page) => pageHasIssue(page, "SITEMAP_URL_MISSING"))
      .length,
    pagesWithHreflangIssues: pages.filter((page) =>
      page.issues.some((issue) => issue.code.startsWith("HREFLANG_"))
    ).length,
    topIssues: [...issueCounts.entries()]
      .sort((left, right) => {
        if (right[1] !== left[1]) {
          return right[1] - left[1];
        }

        return left[0].localeCompare(right[0]);
      })
      .slice(0, 5)
      .map(([code, count]) => ({ code, count })),
    duplicateTitles,
    duplicateMetaDescriptions
  };
}

/**
 * Template signature of a URL path: "/" for the homepage, otherwise the path
 * with its last segment replaced ("/blog/a-post" → "/blog/*", "/en/sounds/b" →
 * "/en/sounds/*", "/about" → "/*").
 */
export function lighthouseTemplateKey(url: string): string {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return url;
  }
  const segments = path.split("/").filter(Boolean);
  if (segments.length === 0) return "/";
  return `/${[...segments.slice(0, -1), "*"].join("/")}`;
}

/**
 * Pages to run Lighthouse on: the start page first, then one page from each URL
 * template, biggest templates first, so a few runs cover the layouts most pages use.
 */
export function pickLighthouseUrls(pages: PageReport[], maxPages: number): string[] {
  const eligible = pages.filter(
    (page) => page.status >= 200 && page.status < 400 && isHtmlContentType(page.contentType),
  );
  const groups = new Map<string, { first: string; size: number; order: number }>();
  for (const page of eligible) {
    const key = lighthouseTemplateKey(page.finalUrl);
    const group = groups.get(key);
    if (group) group.size += 1;
    else groups.set(key, { first: page.finalUrl, size: 1, order: groups.size });
  }
  const urls: string[] = [];
  const start = eligible[0]?.finalUrl;
  if (start) urls.push(start);
  const ranked = [...groups.values()].sort((a, b) => b.size - a.size || a.order - b.order);
  for (const group of ranked) {
    if (urls.length >= maxPages) break;
    if (!urls.includes(group.first)) urls.push(group.first);
  }
  // Fewer templates than slots (e.g. every page sits at the root): fill the rest
  // with further pages in crawl order, so the budget isn't left unused.
  for (const page of eligible) {
    if (urls.length >= maxPages) break;
    if (!urls.includes(page.finalUrl)) urls.push(page.finalUrl);
  }
  return urls.slice(0, maxPages);
}

export function applyKeywordMatches(page: PageReport, keywords: string[]): void {
  if (keywords.length === 0) {
    return;
  }

  const content: PageTextContent = {
    title: page.checks.title ?? "",
    metaDescription: page.checks.metaDescription ?? "",
    h1Text: page.checks.h1s.join(" "),
    bodyText: page.checks.bodyText ?? "",
  };

  page.keywordMatches = matchKeywordsOnPage(keywords, content);
}
