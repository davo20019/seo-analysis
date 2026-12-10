import { buildKeywordSummary, extractTermFrequencies } from "./keywords.js";
import { buildErrorReport as buildLighthouseErrorReport, runLighthouseAudits } from "./lighthouse.js";
import { applyLighthouseIssues } from "./lighthouse-findings.js";
import { applyDeviceParityIssues, checkDeviceParity } from "./crawl/device-parity.js";
import { checkUrlAgainstRobots, isAllowed, type RobotsGroup } from "./checks/robots-checks.js";
import {
  buildAgentReadinessReport,
  probeLinkHeader,
  probeMarkdownNegotiation,
  probeWebBotAuth,
  probeWellKnownEndpoints,
  type ProbeFetcher,
} from "./checks/agent-readiness-checks.js";
import { buildContentDedupReport } from "./checks/content-dedup.js";
import { buildLinkGraphReport } from "./checks/link-graph.js";
import { parseExtractionRules, summarizeExtractions } from "./extract.js";
import { applyEnrichment } from "./enrichment/index.js";
import { GscEnrichmentSource } from "./enrichment/gsc.js";
import { DEFAULT_GSC_INSPECT_PAGES, MAX_GSC_INSPECT_PAGES, runGscInspection } from "./enrichment/gsc-inspect.js";
import { Ga4EnrichmentSource } from "./enrichment/ga4.js";
import { GoogleServiceAccountAuth, type ServiceAccountSource } from "./enrichment/google-auth.js";
import { queryCrux, checkCruxMetrics } from "./crux.js";
import { buildSiteHeaders, fetchTextWithRetry, probeFetch, type FetchOptions } from "./crawl/http.js";
import { inspectInfrastructure, sampleSitemapSeeds } from "./crawl/infrastructure.js";
import { defaultSiteProbeDeps, runSiteProbes } from "./crawl/site-probes.js";
import { checkSitemapListedUrls, checkSitemapUrlHosts } from "./checks/sitemap-validity.js";
import { analyzePage, type AnalyzeHtmlOptions } from "./crawl/page-analysis.js";
import { getPageFacts } from "./crawl/page-facts.js";
import { budgetedFetcher, collectSiteFindings, ORIGIN_PROBE_BUDGET, runOriginProbes } from "./crawl/site-v09.js";
import { sortIssues, sortPages } from "./crawl/ordering.js";
import {
  applyCanonicalTargetQualityIssues,
  applyClickDepthIssues,
  applyInternalNofollowIssues,
  applyRobotsNoindexConflicts,
  applyTemporaryRedirectIssues,
  computeClickDepths,
  describeCanonicalTarget,
  probeUncrawledLinkTargets,
  uncrawledLinkTargets,
  type CanonicalTargetInfo,
} from "./crawl/site-indexability.js";
import { checkPageResources, httpResourceProber } from "./checks/resource-checks.js";
import {
  applyHreflangTargetChecks,
  applyHtmlLangValidity,
  applySitemapHreflang,
  MAX_HREFLANG_TARGET_FETCHES,
  summarizeFetchedTarget,
  uncrawledHreflangTargets,
  type HreflangTargetInfo,
} from "./checks/hreflang-targets.js";
import { applyCrawlTrapIssues } from "./checks/crawl-traps.js";
import { checkResponseTimes, summarizeResponseTimes } from "./checks/response-times.js";
import { applySearchTrafficPageIssues, checkUncrawledTrafficUrls } from "./checks/search-data-checks.js";
import { checkLlmsTxtLinks, extractLlmsTxtLinks, type KnownPage } from "./checks/agent-llms.js";
import { extractArdLinks, parseAgentmap, parseLinkHeader, probeEdgeBlocks, probeSoft404, safeFetch } from "./checks/agent-probes.js";
import { ardLocations, checkArd } from "./checks/agent-ard.js";
import {
  applyCanonicalTargetIssues,
  applyDuplicateIssues,
  applyHreflangCrossChecks,
  applyInternalLinkIssues,
  applyKeywordMatches,
  applySitemapAndLinkArchitectureIssues,
  buildDuplicateGroups,
  buildSummary,
  pickLighthouseUrls,
  lighthouseTemplateKey,
  type RedirectSource,
  uncrawledCanonicalTargets,
} from "./crawl/site-checks.js";
import {
  DEFAULT_CONCURRENCY,
  DEFAULT_LIGHTHOUSE_PAGE_COUNT,
  DEFAULT_MAX_PAGES,
  DEFAULT_RETRIES,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_USER_AGENT,
  robotsEvaluationAgent,
  userAgentForDevice,
  MAX_QUEUE_FACTOR,
  compilePatterns,
  makeIssue,
  matchesPathFilters,
  DEFAULT_HARD_MAX_PAGES,
  hasNoindex,
  hostVariants,
  normalizeUrl,
  pushIssue,
  stripHash,
  type PathFilters,
} from "./crawl/util.js";
import type {
  AnalyzeProgressEvent,
  AnalyzeOptions,
  InfrastructureReport,
  LighthouseReport,
  OffsiteRedirect,
  OriginProbeReport,
  PageReport,
  SiteReport
} from "./types.js";

/** Same-site canonical targets the crawl didn't reach that are fetched to check they are live. */
const MAX_CANONICAL_TARGET_FETCHES = 20;

export { extractHeaderMap } from "./crawl/http.js";
export type { FetchResult } from "./crawl/http.js";

async function runAgentReadiness(args: {
  startUrl: string;
  pages: PageReport[];
  infrastructure: InfrastructureReport;
  robotsText: string | null;
  robotsGroups?: RobotsGroup[];
  llmsText: string | null;
  fetchOptions: FetchOptions;
  /** Default origin probes, when they ran; reused instead of probing again. */
  originProbes?: OriginProbeReport;
  homepageHeaders?: Record<string, string>;
  /** Leading HTML of the start page (for `<link rel="ard">`). */
  homepageHtml?: string;
  /** False with `--no-probes`: no extra requests; only robots.txt and crawled pages are evaluated. */
  probes: boolean;
  /** Opt-in: requests sent with AI crawler user-agent strings (AGENT_EDGE_BLOCKS_AI_UA). */
  probeAiUserAgents: boolean;
}): Promise<import("./types.js").AgentReadinessReport> {
  const origin = new URL(args.startUrl).origin;
  const llmsFullTxtUrl = `${origin}/llms-full.txt`;
  const inner: ProbeFetcher = (url, init) => probeFetch(url, init ?? {}, args.fetchOptions);
  const reuse = args.originProbes;
  // Agent-readiness requests share the per-origin probe budget with the default origin probes.
  const fetcher = budgetedFetcher(
    args.probes ? inner : () => Promise.reject(new Error("probes disabled")),
    args.probes ? Math.max(0, ORIGIN_PROBE_BUDGET - (reuse?.requests ?? 0)) : 0,
  );

  const [
    llmsFullResult,
    wellKnownProbes,
    webBotAuthAdvertised,
    markdownNegotiation,
    linkHeader
  ] = await Promise.all([
    safeFetch(fetcher, llmsFullTxtUrl, { method: "GET" }),
    !args.probes
      ? Promise.resolve([])
      : reuse
        ? Promise.resolve(reuse.wellKnown)
        : probeSoft404(origin, fetcher).then((baseline) => probeWellKnownEndpoints(origin, fetcher, baseline)),
    probeWebBotAuth(origin, fetcher),
    reuse?.markdownNegotiation
      ? Promise.resolve(reuse.markdownNegotiation)
      : probeMarkdownNegotiation(args.startUrl, fetcher),
    args.homepageHeaders
      ? Promise.resolve(linkHeaderFrom(args.homepageHeaders))
      : probeLinkHeader(args.startUrl, fetcher)
  ]);

  // Async checks that need the network: ARD manifests, llms.txt links (within the remaining budget).
  const extraIssues = [];
  if (args.probes) {
    extraIssues.push(...await checkArd({
      origin,
      wellKnown: wellKnownProbes.find((p) => p.name === "ard"),
      locations: ardLocations({
        baseUrl: args.startUrl,
        agentmap: parseAgentmap(args.robotsText ?? ""),
        linkTags: args.homepageHtml ? extractArdLinks(args.homepageHtml) : [],
        linkHeader: args.homepageHeaders?.link ? parseLinkHeader(args.homepageHeaders.link) : [],
      }),
      fetcher,
    }));
  }
  if (args.llmsText) {
    // Links to pages the crawl already fetched are judged from the crawl, so the
    // probe budget goes to the links it didn't fetch.
    const known = new Map<string, KnownPage>();
    for (const p of args.pages) {
      const noindex = p.issues.some((i) => i.code === "HEADER_X_ROBOTS_NOINDEX")
        ? "header"
        : p.issues.some((i) => i.code === "ROBOTS_NOINDEX") ? "meta" : null;
      const entry: KnownPage = { status: p.status, finalUrl: p.finalUrl, contentType: p.contentType, noindex };
      if (!known.has(p.url)) known.set(p.url, entry);
      if (!known.has(p.finalUrl)) known.set(p.finalUrl, entry);
    }
    extraIssues.push(...await checkLlmsTxtLinks(extractLlmsTxtLinks(args.llmsText, origin), fetcher, 20, known));
  }
  // Opt-in only: requests that identify as AI crawlers (spoofed user agents).
  let aiUserAgentProbe: import("./types.js").AgentReadinessReport["aiUserAgentProbe"];
  if (args.probes && args.probeAiUserAgents) {
    const allowedSearchTokens = ["OAI-SearchBot", "Claude-SearchBot", "PerplexityBot", "ChatGPT-User"].filter((token) =>
      isAllowed(args.robotsGroups ?? [], token, "/"));
    const articleUrl = args.pages.find((p) => p.finalUrl !== args.pages[0]?.finalUrl && p.status === 200)?.finalUrl;
    const urls = [args.startUrl, ...(articleUrl ? [articleUrl] : [])];
    const paymentRequired: string[] = [];
    extraIssues.push(...await probeEdgeBlocks(urls, inner, allowedSearchTokens, paymentRequired));
    aiUserAgentProbe = { userAgents: allowedSearchTokens, urls, ...(paymentRequired.length > 0 ? { paymentRequired } : {}) };
  }
  const headerValues = (name: string) => args.homepageHeaders?.[name] ? [args.homepageHeaders[name]] : undefined;

  const llmsFullTxtPresent =
    !!llmsFullResult && llmsFullResult.status >= 200 && llmsFullResult.status < 300;

  const report = buildAgentReadinessReport({
    startUrl: args.startUrl,
    pages: args.pages,
    robotsTxtPresent: args.infrastructure.robotsTxt.present,
    robotsText: args.robotsText ?? "",
    robotsRules: args.infrastructure.robotsTxt.rules ?? {},
    sitemapPresent: args.infrastructure.sitemap.present,
    llmsTxtPresent: args.infrastructure.llmsTxt.present,
    llmsText: args.llmsText,
    llmsFullTxtPresent,
    markdownNegotiationSupported: markdownNegotiation.supported,
    // When default probes ran, AGENT_MARKDOWN_NEGOTIATION_FLAWED is already a site issue.
    ...(reuse?.markdownNegotiation ? {} : { markdownNegotiation }),
    contentSignalHeader: headerValues("content-signal"),
    contentUsageHeader: headerValues("content-usage"),
    extraIssues,
    linkHeaderPresent: linkHeader.present,
    linkHeaderRels: linkHeader.rels,
    webBotAuthAdvertised,
    wellKnownProbes
  });
  return aiUserAgentProbe ? { ...report, aiUserAgentProbe } : report;
}

function linkHeaderFrom(headers: Record<string, string>): { present: boolean; rels: string[] } {
  const value = headers.link ?? "";
  if (!value) return { present: false, rels: [] };
  const rels = new Set<string>();
  for (const link of parseLinkHeader(value)) for (const rel of link.rels) rels.add(rel);
  return { present: true, rels: [...rels] };
}

async function runGscEnrichment(args: {
  startUrl: string;
  pages: PageReport[];
  property?: string;
  days?: number;
  maxRows?: number;
  serviceAccount: ServiceAccountSource | null;
  /** Receives every GSC row (canonicalized URL -> metrics), crawled or not. */
  onData?: (metrics: Map<string, import("./types.js").GscPageMetrics>) => void;
}): Promise<import("./types.js").GscEnrichmentReport> {
  if (!args.serviceAccount) {
    return {
      property: args.property ?? "",
      startDate: "",
      endDate: "",
      totalRows: 0,
      matchedPages: 0,
      unmatchedRows: 0,
      error:
        "GSC enrichment skipped: no service-account credentials. Set GOOGLE_APPLICATION_CREDENTIALS, GOOGLE_APPLICATION_CREDENTIALS_JSON, or pass --gsc-service-account-key-file. Run `seo-audit --gsc-setup` for an interactive walkthrough.",
    };
  }

  const gscSource = new GscEnrichmentSource({
    property: args.property,
    days: args.days,
    ...(args.maxRows !== undefined ? { maxRows: args.maxRows } : {}),
    auth: new GoogleServiceAccountAuth(args.serviceAccount),
  });

  const origin = new URL(args.startUrl).origin;
  try {
    const data = await gscSource.fetch(origin, args.startUrl);
    args.onData?.(data);
    const { matched } = applyEnrichment(args.pages, gscSource, data);
    const result = gscSource.lastResult;
    return {
      property: result?.property ?? "",
      startDate: result?.startDate ?? "",
      endDate: result?.endDate ?? "",
      totalRows: result?.totalRows ?? 0,
      matchedPages: matched,
      unmatchedRows: Math.max(0, (result?.totalRows ?? 0) - matched),
      error: null,
      truncated: result?.truncated ?? false,
    };
  } catch (err) {
    return {
      property: args.property ?? "",
      startDate: "",
      endDate: "",
      totalRows: 0,
      matchedPages: 0,
      unmatchedRows: 0,
      error: `GSC enrichment failed: ${(err as Error).message}`,
    };
  }
}

async function runGa4Enrichment(args: {
  startUrl: string;
  pages: PageReport[];
  property?: string;
  days?: number;
  serviceAccount: ServiceAccountSource | null;
  /** Receives every GA4 row (canonicalized URL -> metrics), crawled or not. */
  onData?: (metrics: Map<string, import("./types.js").Ga4PageMetrics>) => void;
}): Promise<import("./types.js").Ga4EnrichmentReport> {
  if (!args.serviceAccount) {
    return {
      property: args.property ?? "",
      startDate: "",
      endDate: "",
      totalRows: 0,
      matchedPages: 0,
      unmatchedRows: 0,
      error:
        "GA4 enrichment skipped: no service-account credentials. " +
        "Set GOOGLE_APPLICATION_CREDENTIALS, GOOGLE_APPLICATION_CREDENTIALS_JSON, " +
        "or pass --ga4-service-account-key-file. " +
        "Reuses the same service account created by `seo-audit --gsc-setup`; " +
        "grant it Viewer on your GA4 property under Admin → Property Access Management.",
    };
  }

  const source = new Ga4EnrichmentSource({
    property: args.property,
    days: args.days,
    auth: new GoogleServiceAccountAuth(args.serviceAccount),
    aiReferrals: true,
  });

  const origin = new URL(args.startUrl).origin;
  try {
    const data = await source.fetch(origin, args.startUrl);
    args.onData?.(data);
    const { matched } = applyEnrichment(args.pages, source, data);
    const r = source.lastResult;
    return {
      property: r?.property ?? "",
      startDate: r?.startDate ?? "",
      endDate: r?.endDate ?? "",
      totalRows: r?.totalRows ?? 0,
      matchedPages: matched,
      unmatchedRows: Math.max(0, (r?.totalRows ?? 0) - matched),
      error: null,
      ...(r?.aiReferrals ? { aiReferrals: r.aiReferrals } : {}),
    };
  } catch (err) {
    return {
      property: args.property ?? "",
      startDate: "",
      endDate: "",
      totalRows: 0,
      matchedPages: 0,
      unmatchedRows: 0,
      error: `GA4 enrichment failed: ${(err as Error).message}`,
    };
  }
}

export function buildPriorityIssues(
  pages: PageReport[],
  limit = 10,
): import("./types.js").PrioritySummaryEntry[] {
  const entries: import("./types.js").PrioritySummaryEntry[] = [];
  for (const page of pages) {
    const m = page.metrics;
    if (!m) continue;

    let rankedBy: "gsc" | "ga4" | null = null;
    let rankValue = 0;
    if (m.gsc && m.gsc.impressions > 0) {
      rankedBy = "gsc";
      rankValue = m.gsc.impressions;
    } else if (m.ga4 && m.ga4.sessions > 0) {
      rankedBy = "ga4";
      rankValue = m.ga4.sessions;
    }
    if (!rankedBy) continue;

    for (const issue of page.issues) {
      if (issue.severity !== "high" && issue.severity !== "medium") continue;
      entries.push({
        code: issue.code,
        severity: issue.severity,
        url: page.finalUrl,
        rankedBy,
        rankValue,
        metrics: m,
        impressions: m.gsc?.impressions ?? 0,
        clicks: m.gsc?.clicks ?? 0,
        position: m.gsc?.position ?? 0,
      });
    }
  }
  entries.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === "high" ? -1 : 1;
    return b.rankValue - a.rankValue;
  });
  return entries.slice(0, limit);
}

export async function analyzeSite(
  startUrl: string,
  rawOptions: AnalyzeOptions = {}
): Promise<SiteReport> {
  let renderBrowser: import("playwright").Browser | null = null;
  try {
  const fullSitemap = rawOptions.fullSitemap ?? false;
  const sampleSitemap = rawOptions.sampleSitemap ?? false;
  const maxPages = fullSitemap ? Number.POSITIVE_INFINITY : rawOptions.maxPages ?? DEFAULT_MAX_PAGES;
  const concurrency = rawOptions.concurrency ?? DEFAULT_CONCURRENCY;
  const seedSitemap = fullSitemap || sampleSitemap ? true : rawOptions.seedSitemap ?? true;
  const fetchOptions: FetchOptions = {
    retries: rawOptions.retries ?? DEFAULT_RETRIES,
    timeoutMs: rawOptions.render
      ? rawOptions.renderTimeoutMs ?? rawOptions.timeoutMs ?? DEFAULT_TIMEOUT_MS
      : rawOptions.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    userAgent: rawOptions.userAgent ?? userAgentForDevice(rawOptions.device ?? "mobile"),
    ...(rawOptions.maxBodyBytes !== undefined ? { maxBodyBytes: rawOptions.maxBodyBytes } : {})
  };
  const siteHeaders = buildSiteHeaders(stripHash(startUrl), rawOptions.requestHeaders);
  if (siteHeaders) fetchOptions.siteHeaders = siteHeaders;

  const keywords = rawOptions.keywords ?? [];
  const extractTermsEnabled = rawOptions.extractTerms ?? false;
  const topTermsCount = rawOptions.topTermsCount ?? 20;
  const extractionRules = parseExtractionRules(rawOptions.extract);
  const extractionRulesEntries = Object.entries(extractionRules);
  const hasExtractions = extractionRulesEntries.length > 0;
  const extractionFailedRules = new Set<string>();
  const pageOptions: AnalyzeHtmlOptions = { experimental: rawOptions.experimental ?? false };
  const runProbes = rawOptions.probes !== false;
  // Agent readiness (robots.txt AI policy, llms.txt depth, well-known probes) is on by default.
  const runAgentReadinessChecks = rawOptions.agentReadiness !== false;

  if (rawOptions.render) {
    const { launchRenderBrowser } = await import("./render.js");
    renderBrowser = await launchRenderBrowser();
  }

  if (fullSitemap && sampleSitemap) {
    throw new Error("fullSitemap and sampleSitemap cannot both be enabled.");
  }

  if (!fullSitemap && (!Number.isFinite(maxPages) || maxPages < 1)) {
    throw new Error("maxPages must be a positive integer.");
  }

  if (!Number.isFinite(concurrency) || concurrency < 1) {
    throw new Error("concurrency must be a positive integer.");
  }

  if (!Number.isFinite(fetchOptions.retries) || fetchOptions.retries < 0) {
    throw new Error("retries must be zero or a positive integer.");
  }

  if (rawOptions.lighthousePageCount !== undefined) {
    if (!Number.isFinite(rawOptions.lighthousePageCount) || rawOptions.lighthousePageCount < 1) {
      throw new Error("lighthousePageCount must be a positive integer.");
    }
  }

  if (rawOptions.gscInspectPageCount !== undefined) {
    const n = rawOptions.gscInspectPageCount;
    if (!Number.isInteger(n) || n < 1 || n > MAX_GSC_INSPECT_PAGES) {
      throw new Error(`gscInspectPageCount must be an integer from 1 to ${MAX_GSC_INSPECT_PAGES}.`);
    }
  }

  const filters: PathFilters = {
    exclude: compilePatterns(rawOptions.excludePathPatterns, "exclude-path"),
    include: compilePatterns(rawOptions.includePathPatterns, "include-path")
  };
  const startPageUrl = stripHash(startUrl);
  const hardMaxPages = rawOptions.hardMaxPages ?? DEFAULT_HARD_MAX_PAGES;
  if (!Number.isFinite(hardMaxPages) || hardMaxPages < 1) {
    throw new Error("hardMaxPages must be a positive integer.");
  }
  // --full-sitemap has no user page limit; the hard cap stops crawl traps.
  const pageLimit = fullSitemap ? hardMaxPages : maxPages;
  const maxQueueSize =
    fullSitemap
      ? hardMaxPages * MAX_QUEUE_FACTOR
      : sampleSitemap
        ? Number.POSITIVE_INFINITY
        : Math.max(maxPages * MAX_QUEUE_FACTOR, maxPages + concurrency);
  // Scope: the start host and its www twin (plus wherever the start URL itself
  // redirects, added by analyzePage via trustFinalHost). Redirects of other
  // pages never widen it.
  const allowedHosts = new Set<string>(hostVariants(new URL(startPageUrl).hostname));
  // Dedup keys (trailing-slash-insensitive) for URLs taken from the queue.
  const visitedKeys = new Set<string>();
  const queuedKeys = new Set<string>();
  const keptByFinalUrl = new Map<string, PageReport>();
  const redirectSources: RedirectSource[] = [];
  const queue: string[] = [];
  const pages: PageReport[] = [];
  const discoveryOrder = new Map<PageReport, number>();
  let nextDiscoveryIndex = 0;
  let droppedByQueueLimit = false;
  const progressMaxPages = Number.isFinite(maxPages) ? maxPages : null;
  const emitProgress = (
    event: Omit<AnalyzeProgressEvent, "crawledPages" | "maxPages" | "queuedUrls" | "activePages"> & {
      activePages?: number;
    }
  ): void => {
    if (!rawOptions.onProgress) {
      return;
    }

    rawOptions.onProgress({
      ...event,
      crawledPages: pages.length,
      maxPages: progressMaxPages,
      queuedUrls: queue.length,
      activePages: event.activePages ?? 0
    });
  };

  const enqueueUrl = (url: string): void => {
    if (!matchesPathFilters(url, filters)) {
      return;
    }

    const key = normalizeUrl(url);

    if (visitedKeys.has(key) || queuedKeys.has(key)) {
      return;
    }

    if (queue.length >= maxQueueSize) {
      droppedByQueueLimit = true;
      return;
    }

    queuedKeys.add(key);
    queue.push(url);
  };

  const infrastructurePromise = inspectInfrastructure(
    startPageUrl,
    fetchOptions,
    true,
    fullSitemap || sampleSitemap ? Number.POSITIVE_INFINITY : maxQueueSize,
    { agentReadiness: runAgentReadinessChecks }
  );
  emitProgress({ phase: "crawl-start", url: startPageUrl });
  emitProgress({ phase: "page-start", url: startPageUrl, activePages: 1 });
  const startPage = await analyzePage(
    startPageUrl,
    allowedHosts,
    fetchOptions,
    [],
    renderBrowser,
    extractionRules,
    extractionFailedRules,
    { trustFinalHost: true },
    pageOptions
  );
  visitedKeys.add(normalizeUrl(startPageUrl));
  visitedKeys.add(normalizeUrl(startPage.finalUrl));

  keptByFinalUrl.set(startPage.finalUrl, startPage);
  pages.push(startPage);
  discoveryOrder.set(startPage, nextDiscoveryIndex++);
  applyKeywordMatches(startPage, keywords);
  emitProgress({
    phase: "page-complete",
    url: startPage.url,
    finalUrl: startPage.finalUrl,
    status: startPage.status
  });

  // Default origin probes run alongside the crawl (at most 25 requests).
  const originProbesPromise = runProbes
    ? runOriginProbes(
        startPage.finalUrl,
        getPageFacts(startPage)?.platformSample?.html ?? null,
        fetchOptions
      ).catch(() => null)
    : Promise.resolve(null);

  const infrastructureResult = await infrastructurePromise;

  if (rawOptions.crux) {
    if (!rawOptions.cruxApiKey) {
      pushIssue(
        infrastructureResult.report.issues,
        makeIssue(
          "CRUX_API_KEY_MISSING",
          "medium",
          "--crux was passed but CRUX_API_KEY env var is not set — skipping field-data audit.",
          "Set CRUX_API_KEY in your environment to a valid Google API key with CrUX access.",
        ),
      );
    } else {
      try {
        const origin = new URL(startPageUrl).origin;
        const metrics = await queryCrux(origin, rawOptions.cruxApiKey);
        for (const issue of checkCruxMetrics(metrics)) {
          pushIssue(infrastructureResult.report.issues, issue);
        }
      } catch (err) {
        pushIssue(
          infrastructureResult.report.issues,
          makeIssue(
            "CRUX_QUERY_FAILED",
            "low",
            `CrUX API query failed: ${(err as Error).message}`,
            "Verify the CRUX_API_KEY env var is valid and that the origin has CrUX field data.",
          ),
        );
      }
    }
  }

  const robotsRules = infrastructureResult.robotsGroups;
  const robotsOrigins = [...new Set([new URL(startPageUrl).origin, new URL(startPage.finalUrl).origin])];

  // Host canonicalization, TLS and favicon probes run alongside the crawl (a handful of requests).
  const siteProbesPromise = runProbes
    ? runSiteProbes(
        {
          startUrl: startPageUrl,
          startPage: {
            finalUrl: startPage.finalUrl,
            status: startPage.status,
            html: getPageFacts(startPage)?.platformSample?.html ?? null,
            canonical: startPage.checks.canonical,
          },
          robotsGroups: robotsRules,
          robotsOrigins,
        },
        defaultSiteProbeDeps(fetchOptions)
      ).catch(() => null)
    : Promise.resolve(null);

  // The start page is fetched before robots.txt resolves; check it now.
  if (startPage.status >= 200 && startPage.status < 400) {
    for (const issue of checkUrlAgainstRobots(startPage.finalUrl, robotsEvaluationAgent(rawOptions.userAgent), robotsRules)) {
      pushIssue(startPage.issues, issue);
    }
  }

  const isInScope = (url: string): boolean => {
    try {
      return allowedHosts.has(new URL(url).hostname);
    } catch {
      return false;
    }
  };
  const sitemapSeeds = infrastructureResult.crawlSeeds.filter(isInScope);

  const onlyUrls = rawOptions.onlyUrls;
  if (onlyUrls) {
    for (const url of onlyUrls) enqueueUrl(url);
  } else if (sampleSitemap) {
    const remainingPageBudget = Math.max(0, pageLimit - pages.length);
    const sampledUrls = sampleSitemapSeeds(
      sitemapSeeds,
      remainingPageBudget + Math.max(concurrency, Math.ceil(remainingPageBudget * 0.25)),
      filters,
      new Set([normalizeUrl(startPageUrl), normalizeUrl(startPage.finalUrl)])
    );

    for (const sampledUrl of sampledUrls) {
      enqueueUrl(sampledUrl);
    }

    if (sampledUrls.length === 0) {
      for (const link of startPage.discoveredLinks) {
        enqueueUrl(link);
      }
    }
  } else {
    for (const link of startPage.discoveredLinks) {
      enqueueUrl(link);
    }

    if (seedSitemap) {
      for (const sitemapSeed of sitemapSeeds) {
        enqueueUrl(sitemapSeed);
      }
    }
  }

  // Bounded worker pool: a slow page only occupies its own slot.
  const inFlight = new Set<Promise<void>>();

  // When the page budget can't cover the queue, spread it across URL templates
  // (sections) instead of draining one big section first, so a capped crawl
  // still sees every kind of page.
  const takenPerTemplate = new Map<string, number>();
  const pickIndex = (): number => {
    const remaining = pageLimit - pages.length - inFlight.size;
    if (!Number.isFinite(pageLimit) || queue.length <= remaining || onlyUrls) return 0;
    let best = 0;
    let bestCount = Number.POSITIVE_INFINITY;
    for (let i = 0; i < queue.length; i += 1) {
      const n = takenPerTemplate.get(lighthouseTemplateKey(queue[i])) ?? 0;
      if (n < bestCount) {
        best = i;
        bestCount = n;
        if (n === 0) break;
      }
    }
    return best;
  };

  const takeNextUrl = (): string | null => {
    while (queue.length > 0) {
      const nextUrl = queue.splice(pickIndex(), 1)[0] as string;
      const key = normalizeUrl(nextUrl);
      queuedKeys.delete(key);

      if (visitedKeys.has(key)) {
        continue;
      }

      visitedKeys.add(key);
      const template = lighthouseTemplateKey(nextUrl);
      takenPerTemplate.set(template, (takenPerTemplate.get(template) ?? 0) + 1);
      return nextUrl;
    }

    return null;
  };

  const offsiteByUrl = new Map<string, Omit<OffsiteRedirect, "sourcePages" | "inSitemap">>();

  const handlePage = (page: PageReport, order: number): void => {
    const offsite = getPageFacts(page)?.offsite;
    if (offsite) {
      // An internal URL that redirects off-site is a link outcome, not a
      // crawled page: no page checks, no slot in the page budget.
      if (!offsiteByUrl.has(page.url)) {
        offsiteByUrl.set(page.url, { url: page.url, ...offsite });
      }
      emitProgress({
        phase: "page-complete",
        url: page.url,
        finalUrl: page.finalUrl,
        status: page.status,
        activePages: inFlight.size - 1
      });
      return;
    }

    visitedKeys.add(normalizeUrl(page.finalUrl));

    const kept = keptByFinalUrl.get(page.finalUrl);
    if (kept) {
      // Two requested URLs reached the same final page. Keep the direct fetch
      // (no redirects), else the smaller URL, so the result doesn't depend on
      // which request finished first; remember the other as a redirect source.
      const preferNew =
        kept !== startPage &&
        kept.redirectChain.length > 0 &&
        (page.redirectChain.length === 0 || page.url < kept.url);
      const loser = preferNew ? kept : page;
      if (preferNew) {
        pages[pages.indexOf(kept)] = page;
        keptByFinalUrl.set(page.finalUrl, page);
        discoveryOrder.set(page, Math.min(order, discoveryOrder.get(kept) ?? order));
        discoveryOrder.delete(kept);
        applyKeywordMatches(page, keywords);
      }
      if (loser.redirectChain.length > 0) {
        redirectSources.push({ url: loser.url, finalUrl: loser.finalUrl, redirectChain: loser.redirectChain });
      }
      emitProgress({
        phase: "page-complete",
        url: page.url,
        finalUrl: page.finalUrl,
        status: page.status,
        activePages: inFlight.size - 1
      });
      return;
    }

    keptByFinalUrl.set(page.finalUrl, page);
    pages.push(page);
    discoveryOrder.set(page, order);
    applyKeywordMatches(page, keywords);
    emitProgress({
      phase: "page-complete",
      url: page.url,
      finalUrl: page.finalUrl,
      status: page.status,
      activePages: inFlight.size - 1
    });

    if (sampleSitemap || onlyUrls) {
      return;
    }

    // Links are queued even at the page limit so a capped crawl is detectable.
    for (const link of page.discoveredLinks) {
      enqueueUrl(link);
    }
  };

  while (true) {
    while (inFlight.size < concurrency && pages.length + inFlight.size < pageLimit) {
      const url = takeNextUrl();

      if (url === null) {
        break;
      }

      const order = nextDiscoveryIndex++;
      emitProgress({ phase: "page-start", url, activePages: inFlight.size + 1 });
      const task: Promise<void> = analyzePage(
        url,
        allowedHosts,
        fetchOptions,
        robotsRules,
        renderBrowser,
        extractionRules,
        extractionFailedRules,
        {},
        pageOptions
      ).then((page) => {
        handlePage(page, order);
        inFlight.delete(task);
      });
      inFlight.add(task);
    }

    if (inFlight.size === 0) {
      break;
    }

    await Promise.race(inFlight);
  }

  // Deterministic output: start page first, then by URL, regardless of completion order.
  sortPages(pages, startPage);
  void discoveryOrder;

  const crawlStoppedEarly = (queue.length > 0 || droppedByQueueLimit) && pages.length >= pageLimit;

  if (fullSitemap && crawlStoppedEarly) {
    pushIssue(
      infrastructureResult.report.issues,
      makeIssue(
        "CRAWL_CAP_REACHED",
        "low",
        `The crawl stopped at the safety cap of ${hardMaxPages} pages with URLs still queued.`,
        "Raise hardMaxPages if the site really has more pages, or exclude crawl traps (calendars, faceted filters) with --exclude-path."
      )
    );
  }

  emitProgress({ phase: "crawl-complete" });

  const duplicateTitles = buildDuplicateGroups(pages, (page) => page.checks.title);
  const duplicateMetaDescriptions = buildDuplicateGroups(
    pages,
    (page) => page.checks.metaDescription
  );

  applyDuplicateIssues(
    pages,
    duplicateTitles,
    "TITLE_DUPLICATE_SITEWIDE",
    "medium",
    "title tag",
    "Give each page a distinct title that reflects its specific intent and target keyword."
  );
  applyDuplicateIssues(
    pages,
    duplicateMetaDescriptions,
    "META_DESCRIPTION_DUPLICATE_SITEWIDE",
    "low",
    "meta description",
    "Rewrite duplicated descriptions so each page has a unique search snippet."
  );
  // Same-site canonical targets the crawl didn't reach (bounded, a few at a time).
  const canonicalStatuses = new Map<string, number>();
  const canonicalFetches = new Map<string, CanonicalTargetInfo>();
  const canonicalTargets = uncrawledCanonicalTargets(pages, isInScope).slice(0, MAX_CANONICAL_TARGET_FETCHES);
  for (let index = 0; index < canonicalTargets.length; index += 4) {
    const wave = canonicalTargets.slice(index, index + 4);
    const results = await Promise.allSettled(wave.map((url) => fetchTextWithRetry(url, fetchOptions)));
    results.forEach((result, offset) => {
      canonicalStatuses.set(wave[offset], result.status === "fulfilled" ? result.value.status : 0);
      if (result.status === "fulfilled") canonicalFetches.set(wave[offset], describeCanonicalTarget(result.value));
    });
  }
  applyCanonicalTargetIssues(pages, canonicalStatuses);
  redirectSources.sort((left, right) => left.url.localeCompare(right.url));
  const robotsAgent = robotsEvaluationAgent(rawOptions.userAgent);
  const robotsOrigin = new URL(startPage.finalUrl).origin;
  applyCanonicalTargetQualityIssues(pages, {
    fetched: canonicalFetches,
    redirectSources,
    robotsGroups: robotsRules,
    robotsAgent,
    robotsOrigin,
  });
  // Internal link targets the crawl never fetched: a bounded status check of its own
  // (UNCRAWLED_LINK_TARGET_BUDGET targets, HEAD then GET), skipped with --no-probes.
  let uncrawledLinkStatuses = new Map<string, number>();
  if (runProbes && !onlyUrls) {
    const linkTargets = uncrawledLinkTargets(pages, {
      redirectSources,
      isEligible: (url) =>
        isInScope(url) &&
        matchesPathFilters(url, filters) &&
        !offsiteByUrl.has(url) &&
        (new URL(url).origin !== robotsOrigin || isAllowed(robotsRules, robotsAgent, url)),
    });
    uncrawledLinkStatuses = await probeUncrawledLinkTargets(
      linkTargets,
      async (url, method) => (await probeFetch(url, { method }, fetchOptions)).status,
    );
  }
  applyInternalLinkIssues(pages, redirectSources, uncrawledLinkStatuses);
  applySitemapHreflang(pages, infrastructureResult.sitemapHreflang);
  applyHreflangCrossChecks(pages);
  // Uncrawled same-site hreflang targets (bounded, a few at a time; none with --no-probes).
  const hreflangTargets = new Map<string, HreflangTargetInfo>();
  if (runProbes) {
    const targets = uncrawledHreflangTargets(pages, isInScope).slice(0, MAX_HREFLANG_TARGET_FETCHES);
    for (let index = 0; index < targets.length; index += 4) {
      const wave = targets.slice(index, index + 4);
      const results = await Promise.allSettled(wave.map((url) => fetchTextWithRetry(url, { ...fetchOptions, retries: Math.min(1, fetchOptions.retries) }, { htmlOnly: true })));
      results.forEach((result, offset) => {
        hreflangTargets.set(
          wave[offset],
          result.status === "fulfilled"
            ? summarizeFetchedTarget(result.value)
            : { status: 0, finalUrl: wave[offset], noindex: false, canonical: null },
        );
      });
    }
  }
  applyHreflangTargetChecks(pages, hreflangTargets);
  applyHtmlLangValidity(pages);
  const linkGraphCoverageLimited = sampleSitemap || crawlStoppedEarly;
  applySitemapAndLinkArchitectureIssues(
    pages,
    startPageUrl,
    infrastructureResult.sitemapPageUrls,
    infrastructureResult.report.sitemap.coverageLimited,
    linkGraphCoverageLimited
  );
  applyRobotsNoindexConflicts(pages);
  applyInternalNofollowIssues(pages, {
    redirectSources,
    robotsGroups: robotsRules,
    robotsAgent,
    robotsOrigin,
    startUrl: startPageUrl,
    linkGraphCoverageLimited: linkGraphCoverageLimited || Boolean(onlyUrls),
  });
  applyTemporaryRedirectIssues(pages, redirectSources);
  computeClickDepths(pages, startPage, redirectSources);
  // Depth is exact only when every linked page was crawled through links from the start page.
  const depthIsExact =
    !sampleSitemap && !onlyUrls && !droppedByQueueLimit && queue.length === 0 &&
    filters.include.length === 0 && filters.exclude.length === 0;
  if (depthIsExact) applyClickDepthIssues(pages);
  for (const issue of [
    ...checkSitemapListedUrls({
      pages,
      sitemapUrls: infrastructureResult.sitemapPageUrls,
      redirectSources,
      robotsGroups: robotsRules,
      robotsOrigins,
      robotsBlocksAll: infrastructureResult.report.robotsTxt.blocksAllCrawlers,
      hasNoindex,
    }),
    ...checkSitemapUrlHosts(
      infrastructureResult.sitemapPageUrls,
      [new URL(startPageUrl).hostname, new URL(startPage.finalUrl).hostname],
      new URL(startPage.finalUrl).protocol
    ),
  ]) {
    pushIssue(infrastructureResult.report.issues, issue);
  }
  const crawlTrapIssues = applyCrawlTrapIssues(pages);

  // Internal CSS/JS/images: robots.txt for all, status for a bounded sample (no requests with --no-probes).
  const resources = await checkPageResources({
    pages,
    resourcesOf: (page) => getPageFacts(page)?.resources,
    robotsGroups: robotsRules,
    robotsHosts: new Set([new URL(startPageUrl).hostname, new URL(startPage.finalUrl).hostname]),
    prober: runProbes ? httpResourceProber({ userAgent: fetchOptions.userAgent, timeoutMs: fetchOptions.timeoutMs, siteHeaders: fetchOptions.siteHeaders }) : null,
  });
  const responseTimes = summarizeResponseTimes(pages);

  let lighthouse: LighthouseReport[] = [];
  if (rawOptions.lighthouse) {
    emitProgress({ phase: "analysis-start", stage: "lighthouse" });
    const lighthouseUrls = pickLighthouseUrls(pages, rawOptions.lighthousePageCount ?? DEFAULT_LIGHTHOUSE_PAGE_COUNT);
    // Lighthouse would send request headers to every host the page loads, so it does not run with them.
    lighthouse = siteHeaders
      ? lighthouseUrls.map((url) => buildLighthouseErrorReport(url, "Lighthouse did not run: request headers (--header / --basic-auth) are set, and Lighthouse would send them to every host the page loads."))
      : await runLighthouseAudits(lighthouseUrls);
    applyLighthouseIssues(pages, lighthouse);
    emitProgress({ phase: "analysis-complete", stage: "lighthouse" });
  }

  // Mobile/desktop parity on the start page and the two biggest templates.
  let deviceParity: import("./crawl/device-parity.js").DeviceParityReport | undefined;
  if (runProbes) {
    emitProgress({ phase: "analysis-start", stage: "device-parity" });
    const parityUrls = pickLighthouseUrls(pages, 3);
    const results = await checkDeviceParity(parityUrls, async (url, userAgent) => {
      try {
        const r = await fetchTextWithRetry(url, { ...fetchOptions, userAgent });
        return { status: r.status, finalUrl: r.finalUrl, text: r.text, headers: r.headers };
      } catch {
        return null;
      }
    });
    applyDeviceParityIssues(pages, results);
    deviceParity = {
      crawledAs: rawOptions.userAgent ? "custom" : rawOptions.device ?? "mobile",
      pages: results,
    };
    emitProgress({ phase: "analysis-complete", stage: "device-parity" });
  }

  const keywordSummary = keywords.length > 0 ? buildKeywordSummary(keywords, pages) : undefined;
  const topTerms = extractTermsEnabled ? extractTermFrequencies(pages, topTermsCount) : undefined;

  const homepageHeaders = getPageFacts(startPage)?.platformSample?.headers;
  const linkGraph = rawOptions.linkGraph !== false
    ? buildLinkGraphReport(pages)
    : undefined;
  const originProbes = await originProbesPromise;

  let agentReadiness;
  if (runAgentReadinessChecks) {
    emitProgress({ phase: "analysis-start", stage: "agent-readiness" });
    agentReadiness = await runAgentReadiness({
      startUrl: startPageUrl,
      pages,
      infrastructure: infrastructureResult.report,
      robotsText: infrastructureResult.robotsText,
      robotsGroups: infrastructureResult.robotsGroups,
      llmsText: infrastructureResult.llmsText,
      fetchOptions,
      ...(originProbes ? { originProbes: originProbes.report } : {}),
      homepageHeaders: homepageHeaders,
      homepageHtml: getPageFacts(startPage)?.platformSample?.html,
      probes: runProbes,
      probeAiUserAgents: rawOptions.probeAiUserAgents === true
    });
    emitProgress({ phase: "analysis-complete", stage: "agent-readiness" });
  }

  // Offsite redirects: who links to each one, and whether the sitemap lists it.
  const sitemapKeys = new Set(infrastructureResult.sitemapPageUrls.map(normalizeUrl));
  const offsiteRedirects: OffsiteRedirect[] = [...offsiteByUrl.values()]
    .map((entry) => {
      const key = normalizeUrl(entry.url);
      return {
        ...entry,
        inSitemap: sitemapKeys.has(key),
        sourcePages: pages
          .filter((p) => p.discoveredLinks.some((link) => normalizeUrl(link) === key))
          .map((p) => p.finalUrl)
          .sort(),
      };
    })
    .sort((a, b) => a.url.localeCompare(b.url));

  if (originProbes) {
    infrastructureResult.report.originProbes = originProbes.report;
    for (const issue of originProbes.issues) pushIssue(infrastructureResult.report.issues, issue);
  }
  const siteProbes = await siteProbesPromise;
  if (siteProbes) {
    infrastructureResult.report.siteProbes = siteProbes.report;
    for (const issue of siteProbes.issues) pushIssue(infrastructureResult.report.issues, issue);
  }
  // HTTP 402 Payment Required (pay-per-crawl) seen by the crawl or the opt-in AI user-agent probe.
  const paymentRequired = [
    ...pages.filter((page) => page.status === 402).map((page) => page.url),
    ...(agentReadiness?.aiUserAgentProbe?.paymentRequired ?? []),
  ];
  if (paymentRequired.length > 0) infrastructureResult.report.paymentRequired = [...new Set(paymentRequired)].sort();

  // Needs PageRank, so it runs after the link graph.
  const siteFindings = collectSiteFindings({
    startUrl: startPageUrl,
    pages,
    robotsText: infrastructureResult.robotsText,
    robotsGroups: infrastructureResult.robotsGroups,
    robotsBlocksAll: infrastructureResult.report.robotsTxt.blocksAllCrawlers,
    offsiteRedirects,
    markdownNegotiation: originProbes?.report.markdownNegotiation ?? null,
    experimental: rawOptions.experimental ?? false,
  });
  for (const issue of siteFindings.issues) pushIssue(infrastructureResult.report.issues, issue);
  for (const issue of crawlTrapIssues) pushIssue(infrastructureResult.report.issues, issue);
  for (const issue of checkResponseTimes(responseTimes)) pushIssue(infrastructureResult.report.issues, issue);

  const contentDedup = rawOptions.contentDedup !== false
    ? buildContentDedupReport(pages)
    : undefined;

  const extractionSummary = hasExtractions
    ? summarizeExtractions(pages, extractionRules)
    : undefined;

  let gsc;
  let gscRows: Map<string, import("./types.js").GscPageMetrics> | undefined;
  let ga4Rows: Map<string, import("./types.js").Ga4PageMetrics> | undefined;
  if (rawOptions.gsc) {
    emitProgress({ phase: "analysis-start", stage: "gsc" });
    const serviceAccount: ServiceAccountSource | null = rawOptions.gscServiceAccountKey
      ? { json: rawOptions.gscServiceAccountKey }
      : rawOptions.gscServiceAccountKeyFile
        ? { filePath: rawOptions.gscServiceAccountKeyFile }
        : null;
    gsc = await runGscEnrichment({
      startUrl: startPageUrl,
      pages,
      property: rawOptions.gscProperty,
      days: rawOptions.gscDays,
      ...(rawOptions.gscMaxRows !== undefined ? { maxRows: rawOptions.gscMaxRows } : {}),
      serviceAccount,
      onData: (m) => { gscRows = m; }
    });
    emitProgress({ phase: "analysis-complete", stage: "gsc" });
  }

  let ga4;
  if (rawOptions.ga4) {
    emitProgress({ phase: "analysis-start", stage: "ga4" });
    const serviceAccount: ServiceAccountSource | null = rawOptions.ga4ServiceAccountKey
      ? { json: rawOptions.ga4ServiceAccountKey }
      : rawOptions.ga4ServiceAccountKeyFile
        ? { filePath: rawOptions.ga4ServiceAccountKeyFile }
        : null;
    ga4 = await runGa4Enrichment({
      startUrl: startPageUrl,
      pages,
      property: rawOptions.ga4Property,
      days: rawOptions.ga4Days,
      serviceAccount,
      onData: (m) => { ga4Rows = m; }
    });
    emitProgress({ phase: "analysis-complete", stage: "ga4" });
  }

  // Search data against the crawl: traffic on broken/noindex pages, and URLs with traffic the crawl missed.
  let searchData: import("./types.js").SearchDataReport | undefined;
  if (gscRows || ga4Rows) {
    const searchInput = {
      pages,
      ...(gscRows ? { gsc: gscRows } : {}),
      ...(ga4Rows ? { ga4: ga4Rows } : {}),
      redirectSources,
      isCandidate: (url: string) => isInScope(url) && matchesPathFilters(url, filters),
      crawlComplete: !crawlStoppedEarly && !droppedByQueueLimit && !sampleSitemap && !onlyUrls,
      fetcher: runProbes
        ? async (url: string) => {
            try {
              return await fetchTextWithRetry(url, { ...fetchOptions, retries: Math.min(1, fetchOptions.retries) }, { htmlOnly: true });
            } catch {
              return null;
            }
          }
        : null,
    };
    applySearchTrafficPageIssues(searchInput);
    const uncrawled = await checkUncrawledTrafficUrls(searchInput);
    for (const issue of uncrawled.issues) pushIssue(infrastructureResult.report.issues, issue);
    searchData = uncrawled.report;
  }

  // After --gsc, so pages with clicks are inspected first and the property is reused.
  let gscInspection;
  if (rawOptions.gscInspect) {
    emitProgress({ phase: "analysis-start", stage: "gsc-inspect" });
    const serviceAccount: ServiceAccountSource | null = rawOptions.gscServiceAccountKey
      ? { json: rawOptions.gscServiceAccountKey }
      : rawOptions.gscServiceAccountKeyFile
        ? { filePath: rawOptions.gscServiceAccountKeyFile }
        : null;
    const knownProperty = rawOptions.gscProperty ?? (gsc && !gsc.error && gsc.property ? gsc.property : undefined);
    gscInspection = await runGscInspection({
      startUrl: startPageUrl,
      pages,
      maxPages: rawOptions.gscInspectPageCount ?? DEFAULT_GSC_INSPECT_PAGES,
      ...(knownProperty ? { property: knownProperty } : {}),
      auth: serviceAccount ? new GoogleServiceAccountAuth(serviceAccount) : null,
      now: new Date(),
    });
    emitProgress({ phase: "analysis-complete", stage: "gsc-inspect" });
  }

  const summary = buildSummary(
    pages,
    infrastructureResult.report,
    duplicateTitles,
    duplicateMetaDescriptions
  );
  const gscOk = gsc && !gsc.error;
  const ga4Ok = ga4 && !ga4.error;
  if (gscOk || ga4Ok) {
    summary.priorityIssues = buildPriorityIssues(pages);
  }

  // bodyText dominates JSON size; every in-analyzer consumer (keywords, term
  // extraction, content dedup) has run by now.
  if (!rawOptions.includeBodyText) {
    for (const page of pages) {
      page.checks.bodyText = null;
    }
  }

  sortIssues(infrastructureResult.report.issues);
  for (const page of pages) sortIssues(page.issues);

  return {
    startUrl: startPageUrl,
    infrastructure: infrastructureResult.report,
    summary,
    pages,
    platform: siteFindings.platform,
    aiPolicy: siteFindings.aiPolicy,
    offsiteRedirects,
    ...(responseTimes ? { responseTimes } : {}),
    resources,
    ...(searchData ? { searchData } : {}),
    lighthouse,
    ...(deviceParity ? { deviceParity } : {}),
    keywordSummary,
    topTerms,
    ...(agentReadiness ? { agentReadiness } : {}),
    ...(gsc ? { gsc } : {}),
    ...(gscInspection ? { gscInspection } : {}),
    ...(ga4 ? { ga4 } : {}),
    ...(contentDedup ? { contentDedup } : {}),
    ...(linkGraph ? { linkGraph } : {}),
    ...(extractionSummary ? { extractionSummary } : {})
  };
  } finally {
    if (renderBrowser) {
      await renderBrowser.close();
    }
  }
}
