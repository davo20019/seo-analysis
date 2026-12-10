import { load } from "cheerio";

import {
  checkAiPreferenceConflict,
  checkAiSearchCrawlersBlocked,
  checkMergedAiGroups,
  evaluateAiBotPolicy,
  hasUsageAiTrainingGroup,
  parseContentSignals,
  parseContentUsage,
} from "../checks/agent-policy.js";
import {
  checkMarkdownNegotiation,
  checkSoft404Sitewide,
  checkWellKnownValidity,
  probeMarkdownNegotiation,
  probeSoft404,
  probeWellKnownEndpoints,
  type ProbeFetcher,
} from "../checks/agent-probes.js";
import { bingAiPreferences, bingLegacyDirectives, buildBingLegacyIssue, genericAiPreferenceDirectives } from "../checks/robots-directives.js";
import type { RobotsGroup } from "../checks/robots-checks.js";
import { buildSecurityBaselineIssue } from "../checks/security-checks.js";
import {
  buildOffsiteRedirectIssue,
  checkOrgSameAs,
  checkProductPolicy,
  checkTrustPages,
} from "../checks/site-checks-v09.js";
import { detectPlatform, type PlatformSample } from "../platform/detect.js";
import type {
  AiPolicySummary,
  DetectedPlatform,
  Issue,
  MarkdownNegotiationResult,
  OffsiteRedirect,
  OriginProbeReport,
  PageReport,
} from "../types.js";
import { probeFetch, type FetchOptions } from "./http.js";
import { getPageFacts, type TrustPageKind } from "./page-facts.js";
import { isHtmlContentType } from "./util.js";

/** At most this many extra requests per origin for default probes (spec section 2). */
export const ORIGIN_PROBE_BUDGET = 25;

/** Wraps a fetcher so it rejects once `budget` requests have been made. */
export function budgetedFetcher(inner: ProbeFetcher, budget: number): ProbeFetcher & { used: () => number } {
  let used = 0;
  const fetcher = (async (url, init) => {
    if (used >= budget) throw new Error("probe budget exhausted");
    used += 1;
    return inner(url, init);
  }) as ProbeFetcher & { used: () => number };
  fetcher.used = () => used;
  return fetcher;
}

/**
 * Default origin probes: soft-404 baseline, well-known discovery endpoints
 * (validated against the baseline) and markdown negotiation. Sequential where
 * order matters; at most ORIGIN_PROBE_BUDGET requests.
 */
export async function runOriginProbes(
  startUrl: string,
  homepageHtml: string | null,
  fetchOptions: FetchOptions,
  innerFetcher?: ProbeFetcher,
): Promise<{ report: OriginProbeReport; issues: Issue[] }> {
  const origin = new URL(startUrl).origin;
  const fetcher = budgetedFetcher(
    innerFetcher ?? ((url, init) => probeFetch(url, init ?? {}, fetchOptions)),
    ORIGIN_PROBE_BUDGET,
  );
  const soft404 = await probeSoft404(origin, fetcher);
  const wellKnown = await probeWellKnownEndpoints(origin, fetcher, soft404);
  const alternateHrefs = homepageHtml ? markdownAlternates(homepageHtml, startUrl) : [];
  const markdownNegotiation = await probeMarkdownNegotiation(startUrl, fetcher, { alternateHrefs });

  const issues = [
    ...checkSoft404Sitewide(soft404),
    ...checkWellKnownValidity(wellKnown),
    ...checkMarkdownNegotiation(markdownNegotiation),
  ];
  return {
    report: {
      soft404: soft404
        ? { url: soft404.url, status: soft404.status, finalUrl: soft404.finalUrl, soft404: soft404.soft404 }
        : null,
      wellKnown,
      markdownNegotiation,
      requests: fetcher.used(),
      budget: ORIGIN_PROBE_BUDGET,
    },
    issues,
  };
}

function markdownAlternates(html: string, baseUrl: string): string[] {
  const $ = load(html);
  const out: string[] = [];
  $('link[rel~="alternate" i][type="text/markdown" i][href]').each((_, el) => {
    try {
      out.push(new URL($(el).attr("href") as string, baseUrl).toString());
    } catch {
      // ignore malformed hrefs
    }
  });
  return out.slice(0, 2);
}

export interface SiteFindingsArgs {
  startUrl: string;
  /** Crawled pages in report order; the first is the start page. */
  pages: PageReport[];
  robotsText: string | null;
  robotsGroups: RobotsGroup[];
  robotsBlocksAll: boolean;
  offsiteRedirects: OffsiteRedirect[];
  /** Start page requested with Accept: text/markdown (default origin probes), when it ran. */
  markdownNegotiation?: MarkdownNegotiationResult | null;
  experimental: boolean;
  now?: Date;
}

function isHtml200(page: PageReport): boolean {
  return page.status >= 200 && page.status < 300 && isHtmlContentType(page.contentType);
}

function pathOf(url: string): string {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search}`;
  } catch {
    return "/";
  }
}

const SNIPPET_OPT_OUT = (directives: Record<string, string | true>): boolean =>
  directives.nosnippet === true || (typeof directives["max-snippet"] === "string" && Number(directives["max-snippet"]) >= 0 && Number(directives["max-snippet"]) < 50);

/** Cross-page v0.9 checks plus the AI policy panel and platform detection. */
export function collectSiteFindings(args: SiteFindingsArgs): {
  issues: Issue[];
  aiPolicy: AiPolicySummary;
  platform: DetectedPlatform | null;
} {
  const now = args.now ?? new Date();
  const issues: Issue[] = [];
  const htmlPages = args.pages.filter(isHtml200);
  const startPage = args.pages[0];
  const startFacts = startPage ? getPageFacts(startPage) : undefined;

  // AI_SEARCH_CRAWLERS_BLOCKED: `/` plus the 10 highest-PageRank crawled URLs.
  const origin = new URL(args.startUrl).origin;
  const ranked = htmlPages
    .filter((p) => {
      try {
        return new URL(p.finalUrl).origin === origin;
      } catch {
        return false;
      }
    })
    .map((p, index) => ({ p, index }))
    .sort((a, b) => (b.p.linkGraph?.pageRank ?? 0) - (a.p.linkGraph?.pageRank ?? 0) || a.index - b.index)
    .slice(0, 10)
    .map(({ p }) => pathOf(p.finalUrl));
  const searchBlocked = checkAiSearchCrawlersBlocked(args.robotsGroups, ["/", ...ranked], { robotsBlocksAll: args.robotsBlocksAll });
  issues.push(...searchBlocked);
  issues.push(...checkMergedAiGroups(args.robotsGroups));

  // AI_PREFERENCE_CONFLICT: Content-Signal / Content-Usage from robots.txt and homepage headers.
  const homeHeaders = startFacts?.platformSample?.headers ?? {};
  const signalHeader = homeHeaders["content-signal"] ? [homeHeaders["content-signal"]] : undefined;
  const usageHeader = homeHeaders["content-usage"] ? [homeHeaders["content-usage"]] : undefined;
  const contentSignals = parseContentSignals(args.robotsText ?? "", signalHeader);
  const contentUsage = parseContentUsage(args.robotsText ?? "", usageHeader);
  issues.push(...checkAiPreferenceConflict({
    signals: contentSignals,
    usage: contentUsage,
    aiSearchBlocked: searchBlocked.length > 0,
    groups: args.robotsGroups,
    markdownContentSignal: args.markdownNegotiation?.supported ? args.markdownNegotiation.contentSignal : null,
  }));

  // Page directive aggregates: Bing legacy directives, snippet opt-outs, Bing AI preferences.
  const legacy = new Map<string, string[]>();
  const snippetOptOutPages: string[] = [];
  const bingAiTraining: Record<string, number> = {};
  const bingAiGrounding: Record<string, number> = {};
  let genericAiPrefPages = 0;
  for (const page of htmlPages) {
    const groups = page.checks.robotsDirectives ?? [];
    if (groups.length === 0) continue;
    const legacyHere = bingLegacyDirectives(groups);
    for (const directive of legacyHere) {
      legacy.set(directive, [...(legacy.get(directive) ?? []), page.finalUrl]);
    }
    if (legacyHere.length > 0 && genericAiPreferenceDirectives(groups).length > 0) genericAiPrefPages += 1;
    if (groups.some((g) => (g.agent === "*" || g.agent === "googlebot") && SNIPPET_OPT_OUT(g.directives))) {
      snippetOptOutPages.push(page.finalUrl);
    }
    const prefs = bingAiPreferences(groups);
    if (prefs.aiTraining) bingAiTraining[prefs.aiTraining] = (bingAiTraining[prefs.aiTraining] ?? 0) + 1;
    if (prefs.aiGrounding) bingAiGrounding[prefs.aiGrounding] = (bingAiGrounding[prefs.aiGrounding] ?? 0) + 1;
  }
  const bingIssue = buildBingLegacyIssue(legacy, now, genericAiPrefPages);
  if (bingIssue) issues.push(bingIssue);

  // SITE_TRUST_PAGES_MISSING
  const trust = new Set<TrustPageKind>();
  let productPages = 0;
  let offersWithPolicy = 0;
  const missingHeaders = new Map<string, string[]>();
  for (const page of htmlPages) {
    const facts = getPageFacts(page);
    if (!facts) continue;
    for (const kind of facts.trustLinks) trust.add(kind);
    if (facts.productOffers > 0) productPages += 1;
    offersWithPolicy += facts.offersWithPolicy;
    if (facts.missingSecurityHeaders.length > 0) missingHeaders.set(page.finalUrl, facts.missingSecurityHeaders);
  }
  issues.push(...checkTrustPages(htmlPages.length, trust));

  // ENTITY_ORG_SAMEAS_MISSING / SCHEMA_PRODUCT_POLICY_MISSING use the homepage entity.
  const homeEntity = startPage && isHtml200(startPage) ? startFacts?.entity ?? null : null;
  issues.push(...checkOrgSameAs(homeEntity));
  issues.push(...checkProductPolicy({ productPages, offersWithPolicy, orgHasPolicy: homeEntity?.hasMerchantPolicy ?? false }));

  if (args.experimental) {
    const securityIssue = buildSecurityBaselineIssue(missingHeaders, htmlPages.length);
    if (securityIssue) issues.push(securityIssue);
  }

  issues.push(...buildOffsiteRedirectIssue(args.offsiteRedirects));

  // Platform: first five HTML pages' headers and leading HTML.
  const samples: PlatformSample[] = [];
  for (const page of htmlPages) {
    const sample = getPageFacts(page)?.platformSample;
    if (sample && samples.length < 5) samples.push(sample);
  }
  const platform = detectPlatform(samples);
  for (const page of args.pages) {
    const facts = getPageFacts(page);
    if (facts) delete facts.platformSample;
  }

  const bots = evaluateAiBotPolicy(args.robotsGroups, origin, ranked.map((p) => `${origin}${p}`));
  const aiPolicy: AiPolicySummary = {
    snippetOptOutPages,
    bingAiTraining,
    bingAiGrounding,
    bingLegacy: Object.fromEntries([...legacy.entries()].map(([d, urls]) => [d, urls.length])),
    usageAiTrainingGroup: hasUsageAiTrainingGroup(args.robotsGroups),
    contentSignals,
    contentUsage,
    bots,
  };

  return { issues, aiPolicy, platform };
}
