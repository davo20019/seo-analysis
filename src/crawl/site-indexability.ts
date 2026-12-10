// Site-level indexability passes (v0.9.1) that need the whole crawl:
// canonical target quality, robots.txt vs noindex conflicts, internal
// nofollow, click depth and temporary internal redirects.

import { load } from "cheerio";

import { isAllowed, type RobotsGroup } from "../checks/robots-checks.js";
import { isNoindexFor, parseRobotsDirectives } from "../checks/robots-directives.js";
import type { PageReport, RedirectHop } from "../types.js";
import type { FetchResult } from "./http.js";
import { getPageFacts } from "./page-facts.js";
import { canonicalPointsElsewhere, type RedirectSource } from "./site-checks.js";
import {
  LOCALE_SEGMENT_PATTERN,
  buildPageLookup,
  hasNoindex,
  hostVariants,
  isHtmlContentType,
  isIndexableHtmlPage,
  isTrailingSlashRedirect,
  makeIssue,
  pageHasAnyIssue,
  pageHasIssue,
  pushIssue,
  stripHash,
  summarizeValues,
} from "./util.js";

/** Click depth above which an indexable page is reported (no official threshold). */
export const MAX_CLICK_DEPTH = 4;

/** What a separately fetched (uncrawled) canonical target looked like. */
export interface CanonicalTargetInfo {
  status: number;
  finalUrl: string;
  redirectChain: RedirectHop[];
  noindex: boolean;
  canonical: string | null;
}

/** Summarizes a fetched canonical target: redirects, noindex and its own canonical. */
export function describeCanonicalTarget(result: FetchResult): CanonicalTargetInfo {
  const finalUrl = stripHash(result.finalUrl);
  let noindex = false;
  let canonical: string | null = null;
  if (result.status >= 200 && result.status < 300 && isHtmlContentType(result.contentType)) {
    const $ = load(result.text);
    const header = result.headerLists?.["x-robots-tag"] ?? (result.headers["x-robots-tag"] ? [result.headers["x-robots-tag"]] : []);
    const groups = parseRobotsDirectives($, header);
    noindex = isNoindexFor(groups, "*") || isNoindexFor(groups, "googlebot");
    const href = $('link[rel="canonical" i]').first().attr("href")?.trim();
    if (href) {
      try {
        canonical = stripHash(new URL(href, finalUrl).toString());
      } catch {
        canonical = null;
      }
    }
  } else if (result.headers["x-robots-tag"]) {
    noindex = isNoindexFor(parseRobotsDirectives(load(""), [result.headers["x-robots-tag"]]), "*");
  }
  return { status: result.status, finalUrl, redirectChain: result.redirectChain, noindex, canonical };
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

function sameOrigin(left: string, right: string): boolean {
  try {
    return new URL(left).origin === new URL(right).origin;
  } catch {
    return false;
  }
}

function redirectMap(pages: PageReport[], redirectSources: RedirectSource[]): Map<string, RedirectSource> {
  const redirects = new Map<string, RedirectSource>();
  for (const page of pages) {
    if (page.redirectChain.length > 0 && !redirects.has(page.url)) redirects.set(page.url, page);
  }
  for (const source of redirectSources) {
    if (!redirects.has(source.url)) redirects.set(source.url, source);
  }
  return redirects;
}

export interface CanonicalQualityContext {
  /** Uncrawled targets fetched separately, by URL. */
  fetched: Map<string, CanonicalTargetInfo>;
  redirectSources: RedirectSource[];
  robotsGroups: RobotsGroup[];
  robotsAgent: string;
  /** robots.txt rules apply only to this origin's URLs. */
  robotsOrigin: string;
}

/**
 * Canonical targets that redirect, are noindex, canonicalize elsewhere
 * (chain or loop) or are disallowed by robots.txt. Uses crawled pages when the
 * target was crawled under exactly that URL, else the separate fetch.
 */
export function applyCanonicalTargetQualityIssues(pages: PageReport[], context: CanonicalQualityContext): void {
  const lookupPage = buildPageLookup(pages);
  const redirects = redirectMap(pages, context.redirectSources);

  for (const page of pages) {
    if (!isIndexableHtmlPage(page) || !canonicalPointsElsewhere(page)) continue;
    if (pageHasIssue(page, "CANONICAL_TARGET_BROKEN")) continue;
    const target = resolveCanonical(page);
    if (!target) continue;

    if (
      sameOrigin(target, context.robotsOrigin) &&
      context.robotsGroups.length > 0 &&
      !isAllowed(context.robotsGroups, context.robotsAgent, target)
    ) {
      pushIssue(page.issues, makeIssue(
        "CANONICAL_TARGET_DISALLOWED",
        "medium",
        `robots.txt disallows the canonical URL ${target}, so search engines cannot crawl it.`,
        "Allow the canonical URL in robots.txt, or point the canonical at a crawlable URL.",
      ));
    }

    // What the target is: a redirect, a crawled page, or a separate fetch.
    let redirectTo: string | null = null;
    let redirectChain: RedirectHop[] = [];
    let noindex: boolean | null = null;
    let targetCanonical: string | null = null;
    let targetFinal = target;
    const redirect = redirects.get(target);
    const fetched = context.fetched.get(target);
    if (redirect && redirect.finalUrl !== target) {
      redirectTo = redirect.finalUrl;
      redirectChain = redirect.redirectChain;
    } else {
      const crawled = lookupPage(target);
      if (crawled && (crawled.finalUrl === target || crawled.url === target)) {
        if (crawled.finalUrl !== target) {
          redirectTo = crawled.finalUrl;
          redirectChain = crawled.redirectChain;
        } else if (crawled.status >= 200 && crawled.status < 300 && isHtmlContentType(crawled.contentType)) {
          noindex = hasNoindex(crawled);
          targetCanonical = canonicalPointsElsewhere(crawled) ? resolveCanonical(crawled) : null;
          targetFinal = crawled.finalUrl;
        }
      } else if (fetched && fetched.status > 0 && fetched.status < 400) {
        if (fetched.finalUrl !== target) {
          redirectTo = fetched.finalUrl;
          redirectChain = fetched.redirectChain;
        } else {
          noindex = fetched.noindex;
          targetCanonical = fetched.canonical && fetched.canonical !== fetched.finalUrl ? fetched.canonical : null;
          targetFinal = fetched.finalUrl;
        }
      }
    }

    if (redirectTo) {
      const slashOnly = isTrailingSlashRedirect(redirectChain);
      pushIssue(page.issues, makeIssue(
        "CANONICAL_TARGET_REDIRECTS",
        slashOnly ? "low" : "medium",
        `The canonical URL ${target} redirects to ${redirectTo}${redirectChain.length > 1 ? ` (${redirectChain.length} hops)` : ""}.`,
        `Point the canonical at ${redirectTo}.`,
      ));
      continue;
    }

    if (noindex) {
      pushIssue(page.issues, makeIssue(
        "CANONICAL_TARGET_NOINDEX",
        "medium",
        `The canonical URL ${target} carries noindex.`,
        "Point the canonical at an indexable URL, or remove noindex from the target.",
      ));
    }

    if (targetCanonical && targetCanonical !== targetFinal) {
      const loop = targetCanonical === page.finalUrl;
      pushIssue(page.issues, makeIssue(
        "CANONICAL_CHAIN",
        "medium",
        loop
          ? `Canonical loop: this page canonicalizes to ${target}, which canonicalizes back to this page.`
          : `The canonical URL ${target} canonicalizes to ${targetCanonical} itself.`,
        loop
          ? "Decide which URL is preferred, and make it canonicalize to itself."
          : `Point the canonical straight at ${targetCanonical} (if that is the preferred URL).`,
      ));
    }
  }
}

/** noindex on a page robots.txt disallows: crawlers never see the noindex. */
export function applyRobotsNoindexConflicts(pages: PageReport[]): void {
  for (const page of pages) {
    if (!pageHasIssue(page, "ROBOTS_DISALLOWS_URL") || !hasNoindex(page)) continue;
    pushIssue(page.issues, makeIssue(
      "NOINDEX_BLOCKED_BY_ROBOTS",
      "medium",
      "The page carries noindex, but robots.txt disallows it, so search engines never fetch it and never see the noindex. The URL can still be indexed from links.",
      "Allow the URL in robots.txt until it has dropped out of the index, or remove noindex if the block is what you want.",
    ));
  }
}

/** Resolves a link target to the crawled page it reaches (following known redirects). */
function targetResolver(pages: PageReport[], redirectSources: RedirectSource[]): (url: string) => PageReport | undefined {
  const lookupPage = buildPageLookup(pages);
  const redirects = redirectMap(pages, redirectSources);
  return (url) => {
    const redirect = redirects.get(url);
    return lookupPage(redirect ? redirect.finalUrl : url);
  };
}

export interface NofollowContext {
  redirectSources: RedirectSource[];
  robotsGroups: RobotsGroup[];
  robotsAgent: string;
  robotsOrigin: string;
  startUrl: string;
  /** The crawl did not reach every linked page (capped or sampled): no "only nofollow inlinks" verdict. */
  linkGraphCoverageLimited: boolean;
}

/**
 * Internal rel=nofollow links to indexable pages, and indexable pages whose
 * only internal inlinks in the crawl are nofollow.
 */
export function applyInternalNofollowIssues(pages: PageReport[], context: NofollowContext): void {
  const resolve = targetResolver(pages, context.redirectSources);
  const disallowed = (url: string): boolean =>
    sameOrigin(url, context.robotsOrigin) &&
    context.robotsGroups.length > 0 &&
    !isAllowed(context.robotsGroups, context.robotsAgent, url);
  const followedIn = new Map<PageReport, number>();
  const nofollowIn = new Map<PageReport, number>();

  for (const page of pages) {
    const facts = getPageFacts(page);
    const nofollow = new Set(facts?.nofollowLinks ?? []);
    const relNofollow = facts?.relNofollowLinks ?? [];

    // Per page: rel=nofollow links to pages that should be indexed.
    const flagged = relNofollow.filter((url) => {
      if (disallowed(url)) return false;
      const target = resolve(url);
      if (!target) return true;
      return isIndexableHtmlPage(target) && !canonicalPointsElsewhere(target) && target.finalUrl !== page.finalUrl;
    });
    if (flagged.length > 0) {
      pushIssue(page.issues, makeIssue(
        "INTERNAL_LINK_NOFOLLOW",
        "low",
        `${flagged.length} internal link(s) carry rel=nofollow: ${summarizeValues(flagged)}.`,
        "Remove rel=nofollow from internal links to pages you want crawled and indexed.",
      ));
    }

    const seen = new Set<PageReport>();
    for (const url of page.discoveredLinks) {
      const target = resolve(url);
      if (!target || target === page || seen.has(target)) continue;
      seen.add(target);
      const map = nofollow.has(url) ? nofollowIn : followedIn;
      map.set(target, (map.get(target) ?? 0) + 1);
    }
  }

  if (context.linkGraphCoverageLimited) return;
  const start = stripHash(context.startUrl);
  for (const page of pages) {
    if (page.url === start || page.finalUrl === start) continue;
    if (!isIndexableHtmlPage(page) || canonicalPointsElsewhere(page)) continue;
    const nofollowCount = nofollowIn.get(page) ?? 0;
    if (nofollowCount === 0 || (followedIn.get(page) ?? 0) > 0) continue;
    pushIssue(page.issues, makeIssue(
      "INTERNAL_LINK_NOFOLLOW_ONLY",
      "medium",
      `All ${nofollowCount} crawled page(s) that link here use nofollow (rel=nofollow or a robots nofollow on the linking page).`,
      "Add at least one followed internal link to this page.",
    ));
  }
}

/**
 * Shortest link path from the start page through crawled pages (BFS), stored
 * as `page.depth`. Pages no crawled page links to get no depth. With a capped
 * or sampled crawl a shorter path may run through pages that were not crawled,
 * so the value is then an upper bound.
 */
export function computeClickDepths(pages: PageReport[], startPage: PageReport, redirectSources: RedirectSource[] = []): void {
  const resolve = targetResolver(pages, redirectSources);
  for (const page of pages) delete page.depth;
  if (!pages.includes(startPage)) return;
  startPage.depth = 0;
  let frontier = [startPage];
  for (let depth = 1; frontier.length > 0; depth += 1) {
    const next: PageReport[] = [];
    for (const page of frontier) {
      for (const url of page.discoveredLinks) {
        const target = resolve(url);
        if (!target || target.depth !== undefined) continue;
        target.depth = depth;
        next.push(target);
      }
    }
    frontier = next;
  }
}

/** Indexable pages deeper than MAX_CLICK_DEPTH. Only call when the depth is exact (uncapped, unfiltered crawl). */
export function applyClickDepthIssues(pages: PageReport[]): void {
  for (const page of pages) {
    if (page.depth === undefined || page.depth <= MAX_CLICK_DEPTH) continue;
    if (!isIndexableHtmlPage(page) || canonicalPointsElsewhere(page)) continue;
    pushIssue(page.issues, makeIssue(
      "CLICK_DEPTH_HIGH",
      "low",
      `The page is ${page.depth} clicks from the start page (shortest path through internal links; the crawl reached every linked page).`,
      "Link the page from a hub, category or navigation page closer to the start page.",
    ));
  }
}

const AUTH_PATH = /(?:^|[/_.-])(?:log-?in|log-?out|sign-?in|sign-?on|sign-?up|auth|oauth2?|sso|cas|account|my-?account|session|wp-login(?:\.php)?|wp-admin|admin|cart|checkout)(?:[/_.?-]|$)/i;
const LOCALE_QUERY = /(?:^|[?&])(?:lang|locale|hl|lng|language|country|region)=/i;

function firstSegment(pathname: string): string {
  return pathname.split("/").filter(Boolean)[0] ?? "";
}

/**
 * True when a 302/307 hop looks like a move that should be permanent: same
 * site, path changes, and not a login, locale, query-only or trailing-slash
 * redirect (those are legitimately temporary).
 */
export function isSuspectTemporaryHop(hop: RedirectHop): boolean {
  if (hop.status !== 302 && hop.status !== 307) return false;
  let from: URL;
  let to: URL;
  try {
    from = new URL(hop.fromUrl);
    to = new URL(hop.toUrl);
  } catch {
    return false;
  }
  if (!hostVariants(from.hostname).includes(to.hostname.toLowerCase())) return false;
  if (isTrailingSlashRedirect([hop])) return false;
  if (AUTH_PATH.test(from.pathname) || AUTH_PATH.test(to.pathname) || AUTH_PATH.test(to.search)) return false;
  if (LOCALE_QUERY.test(to.search) && !LOCALE_QUERY.test(from.search)) return false;
  const toLocale = firstSegment(to.pathname);
  if (LOCALE_SEGMENT_PATTERN.test(toLocale) && toLocale.toLowerCase() !== firstSegment(from.pathname).toLowerCase()) return false;
  const pathChanged = from.pathname !== to.pathname;
  // Query-only changes (tracking, sessions, filters) and homepage path redirects are usually deliberate.
  if (!pathChanged && from.protocol === to.protocol && from.hostname === to.hostname) return false;
  if (pathChanged && from.pathname === "/") return false;
  return true;
}

/** Internal URLs that reach a crawled page through a suspect 302/307. Reported on the destination page. */
export function applyTemporaryRedirectIssues(pages: PageReport[], redirectSources: RedirectSource[]): void {
  const lookupPage = buildPageLookup(pages);
  const bySource = new Map<string, RedirectSource>();
  for (const page of pages) if (page.redirectChain.length > 0) bySource.set(page.url, page);
  for (const source of redirectSources) if (!bySource.has(source.url)) bySource.set(source.url, source);

  const found = new Map<PageReport, string[]>();
  for (const source of [...bySource.values()].sort((a, b) => a.url.localeCompare(b.url))) {
    const target = lookupPage(source.finalUrl);
    if (!target || target.status < 200 || target.status >= 300 || !isHtmlContentType(target.contentType)) continue;
    if (pageHasAnyIssue(target, ["URL_REDIRECTS_OFFSITE"])) continue;
    const hop = source.redirectChain.find(isSuspectTemporaryHop);
    if (!hop) continue;
    const list = found.get(target) ?? [];
    list.push(`${hop.fromUrl} (${hop.status}) -> ${hop.toUrl}`);
    found.set(target, list);
  }

  for (const [page, hops] of found) {
    pushIssue(page.issues, makeIssue(
      "REDIRECT_TEMPORARY",
      "low",
      `${hops.length} URL(s) found in the crawl reach this page through a temporary redirect: ${summarizeValues(hops, 2)}.`,
      "If the move is permanent, use a 301 or 308 redirect.",
    ));
  }
}

/** Most uncrawled internal link targets checked per crawl (each costs a HEAD, plus a GET when HEAD fails). */
export const UNCRAWLED_LINK_TARGET_BUDGET = 30;
/** Parallel requests while checking them. */
export const UNCRAWLED_LINK_TARGET_CONCURRENCY = 3;

/**
 * Internal link targets found on crawled pages that the crawl never fetched
 * (capped crawl, or links on the last pages), most-linked first, then by URL.
 * `isEligible` drops targets out of scope, excluded by path filters or
 * disallowed by robots.txt.
 */
export function uncrawledLinkTargets(
  pages: PageReport[],
  options: { redirectSources?: RedirectSource[]; isEligible: (url: string) => boolean; limit?: number },
): string[] {
  const resolve = targetResolver(pages, options.redirectSources ?? []);
  const linkedFrom = new Map<string, number>();
  for (const page of pages) {
    for (const url of new Set(page.discoveredLinks)) {
      if (resolve(url)) continue;
      linkedFrom.set(url, (linkedFrom.get(url) ?? 0) + 1);
    }
  }
  return [...linkedFrom.entries()]
    .filter(([url]) => options.isEligible(url))
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, options.limit ?? UNCRAWLED_LINK_TARGET_BUDGET)
    .map(([url]) => url);
}

export type LinkTargetProbe = (url: string, method: "HEAD" | "GET") => Promise<number>;

/**
 * Status of each target: HEAD first, then GET when HEAD fails or is not
 * 2xx/3xx (some servers answer HEAD wrongly). 0 = both requests failed.
 */
export async function probeUncrawledLinkTargets(
  urls: string[],
  probe: LinkTargetProbe,
  concurrency = UNCRAWLED_LINK_TARGET_CONCURRENCY,
): Promise<Map<string, number>> {
  const check = async (url: string): Promise<number> => {
    try {
      const head = await probe(url, "HEAD");
      if (head > 0 && head < 400) return head;
    } catch {
      // fall through to GET
    }
    try {
      return await probe(url, "GET");
    } catch {
      return 0;
    }
  };
  const statuses = new Map<string, number>();
  for (let index = 0; index < urls.length; index += concurrency) {
    const wave = urls.slice(index, index + concurrency);
    const results = await Promise.all(wave.map(check));
    wave.forEach((url, offset) => statuses.set(url, results[offset]));
  }
  return statuses;
}
