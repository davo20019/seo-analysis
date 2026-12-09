import { buildKeywordSummary, extractTermFrequencies } from "./keywords.js";
import { runLighthouseAudits } from "./lighthouse.js";
import { checkUrlAgainstRobots } from "./checks/robots-checks.js";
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
import { Ga4EnrichmentSource } from "./enrichment/ga4.js";
import { GoogleServiceAccountAuth, type ServiceAccountSource } from "./enrichment/google-auth.js";
import { queryCrux, checkCruxMetrics } from "./crux.js";
import { probeFetch, type FetchOptions } from "./crawl/http.js";
import { inspectInfrastructure, sampleSitemapSeeds } from "./crawl/infrastructure.js";
import { analyzePage } from "./crawl/page-analysis.js";
import {
  applyDuplicateIssues,
  applyHreflangCrossChecks,
  applyInternalLinkIssues,
  applyKeywordMatches,
  applySitemapAndLinkArchitectureIssues,
  buildDuplicateGroups,
  buildSummary,
  pickLighthouseUrls,
} from "./crawl/site-checks.js";
import {
  DEFAULT_CONCURRENCY,
  DEFAULT_LIGHTHOUSE_PAGE_COUNT,
  DEFAULT_MAX_PAGES,
  DEFAULT_RETRIES,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_USER_AGENT,
  MAX_QUEUE_FACTOR,
  compilePatterns,
  makeIssue,
  matchesPathFilters,
  normalizeUrl,
  pushIssue,
  type PathFilters,
} from "./crawl/util.js";
import type {
  AnalyzeProgressEvent,
  AnalyzeOptions,
  InfrastructureReport,
  LighthouseReport,
  PageReport,
  SiteReport
} from "./types.js";

export { extractHeaderMap } from "./crawl/http.js";
export type { FetchResult } from "./crawl/http.js";

async function runAgentReadiness(args: {
  startUrl: string;
  pages: PageReport[];
  infrastructure: InfrastructureReport;
  robotsText: string | null;
  llmsText: string | null;
  fetchOptions: FetchOptions;
}): Promise<import("./types.js").AgentReadinessReport> {
  const origin = new URL(args.startUrl).origin;
  const llmsFullTxtUrl = `${origin}/llms-full.txt`;
  const fetcher: ProbeFetcher = (url, init) => probeFetch(url, init ?? {}, args.fetchOptions);

  const [
    llmsFullResult,
    wellKnownProbes,
    webBotAuthAdvertised,
    markdownNegotiationSupported,
    linkHeader
  ] = await Promise.all([
    probeFetch(llmsFullTxtUrl, { method: "GET" }, args.fetchOptions).catch(() => null),
    probeWellKnownEndpoints(origin, fetcher),
    probeWebBotAuth(origin, fetcher),
    probeMarkdownNegotiation(args.startUrl, fetcher),
    probeLinkHeader(args.startUrl, fetcher)
  ]);

  const llmsFullTxtPresent =
    !!llmsFullResult && llmsFullResult.status >= 200 && llmsFullResult.status < 300;

  return buildAgentReadinessReport({
    startUrl: args.startUrl,
    pages: args.pages,
    robotsTxtPresent: args.infrastructure.robotsTxt.present,
    robotsText: args.robotsText ?? "",
    robotsRules: args.infrastructure.robotsTxt.rules ?? {},
    sitemapPresent: args.infrastructure.sitemap.present,
    llmsTxtPresent: args.infrastructure.llmsTxt.present,
    llmsText: args.llmsText,
    llmsFullTxtPresent,
    markdownNegotiationSupported,
    linkHeaderPresent: linkHeader.present,
    linkHeaderRels: linkHeader.rels,
    webBotAuthAdvertised,
    wellKnownProbes
  });
}

async function runGscEnrichment(args: {
  startUrl: string;
  pages: PageReport[];
  property?: string;
  days?: number;
  serviceAccount: ServiceAccountSource | null;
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
    auth: new GoogleServiceAccountAuth(args.serviceAccount),
  });

  const origin = new URL(args.startUrl).origin;
  try {
    const data = await gscSource.fetch(origin, args.startUrl);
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
  });

  const origin = new URL(args.startUrl).origin;
  try {
    const data = await source.fetch(origin, args.startUrl);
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
    userAgent: rawOptions.userAgent ?? DEFAULT_USER_AGENT
  };

  const keywords = rawOptions.keywords ?? [];
  const extractTermsEnabled = rawOptions.extractTerms ?? false;
  const topTermsCount = rawOptions.topTermsCount ?? 20;
  const extractionRules = parseExtractionRules(rawOptions.extract);
  const extractionRulesEntries = Object.entries(extractionRules);
  const hasExtractions = extractionRulesEntries.length > 0;
  const extractionFailedRules = new Set<string>();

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

  const filters: PathFilters = {
    exclude: compilePatterns(rawOptions.excludePathPatterns, "exclude-path"),
    include: compilePatterns(rawOptions.includePathPatterns, "include-path")
  };
  const normalizedStartUrl = normalizeUrl(startUrl);
  const maxQueueSize =
    fullSitemap || sampleSitemap
      ? Number.POSITIVE_INFINITY
      : Math.max(maxPages * MAX_QUEUE_FACTOR, maxPages + concurrency);
  const allowedHosts = new Set<string>([new URL(normalizedStartUrl).hostname]);
  const visitedRequestedUrls = new Set<string>();
  const queuedUrls = new Set<string>();
  const seenFinalUrls = new Set<string>();
  const queue: string[] = [];
  const pages: PageReport[] = [];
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
    if (queue.length >= maxQueueSize) {
      return;
    }

    if (!matchesPathFilters(url, filters)) {
      return;
    }

    if (visitedRequestedUrls.has(url) || queuedUrls.has(url)) {
      return;
    }

    queuedUrls.add(url);
    queue.push(url);
  };

  const infrastructurePromise = inspectInfrastructure(
    normalizedStartUrl,
    fetchOptions,
    true,
    fullSitemap || sampleSitemap ? Number.POSITIVE_INFINITY : maxQueueSize
  );
  emitProgress({ phase: "crawl-start", url: normalizedStartUrl });
  emitProgress({ phase: "page-start", url: normalizedStartUrl, activePages: 1 });
  const startPage = await analyzePage(normalizedStartUrl, allowedHosts, fetchOptions, {}, renderBrowser, extractionRules, extractionFailedRules);
  visitedRequestedUrls.add(normalizedStartUrl);
  visitedRequestedUrls.add(startPage.finalUrl);

  try {
    allowedHosts.add(new URL(startPage.finalUrl).hostname);
  } catch {
    // Ignore invalid final URLs in failed fetch reports.
  }

  seenFinalUrls.add(startPage.finalUrl);
  pages.push(startPage);
  applyKeywordMatches(startPage, keywords);
  emitProgress({
    phase: "page-complete",
    url: startPage.url,
    finalUrl: startPage.finalUrl,
    status: startPage.status
  });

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
        const origin = new URL(normalizedStartUrl).origin;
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

  // The start page is fetched before robots.txt resolves; check it now.
  if (startPage.status >= 200 && startPage.status < 400) {
    for (const issue of checkUrlAgainstRobots(startPage.finalUrl, fetchOptions.userAgent, robotsRules)) {
      pushIssue(startPage.issues, issue);
    }
  }

  if (sampleSitemap) {
    const remainingPageBudget = Math.max(0, maxPages - pages.length);
    const sampledUrls = sampleSitemapSeeds(
      infrastructureResult.crawlSeeds,
      remainingPageBudget + Math.max(concurrency, Math.ceil(remainingPageBudget * 0.25)),
      filters,
      new Set([normalizedStartUrl, startPage.finalUrl])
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

    for (const sitemapSeed of infrastructureResult.crawlSeeds) {
      enqueueUrl(sitemapSeed);
    }
  }

  while (queue.length > 0 && pages.length < maxPages) {
    const batchUrls: string[] = [];

    while (
      queue.length > 0 &&
      batchUrls.length < concurrency &&
      pages.length + batchUrls.length < maxPages
    ) {
      const nextUrl = queue.shift();

      if (!nextUrl) {
        continue;
      }

      queuedUrls.delete(nextUrl);

      if (visitedRequestedUrls.has(nextUrl)) {
        continue;
      }

      visitedRequestedUrls.add(nextUrl);
      batchUrls.push(nextUrl);
    }

    if (batchUrls.length === 0) {
      break;
    }

    for (const url of batchUrls) {
      emitProgress({ phase: "page-start", url, activePages: batchUrls.length });
    }

    const batchPages = await Promise.all(
      batchUrls.map((url) => analyzePage(url, allowedHosts, fetchOptions, robotsRules, renderBrowser, extractionRules, extractionFailedRules))
    );

    let activePages = batchPages.length;
    for (const page of batchPages) {
      visitedRequestedUrls.add(page.finalUrl);

      try {
        allowedHosts.add(new URL(page.finalUrl).hostname);
      } catch {
        // Ignore invalid final URLs in failed fetch reports.
      }

      if (seenFinalUrls.has(page.finalUrl)) {
        activePages -= 1;
        emitProgress({
          phase: "page-complete",
          url: page.url,
          finalUrl: page.finalUrl,
          status: page.status,
          activePages
        });
        continue;
      }

      seenFinalUrls.add(page.finalUrl);
      pages.push(page);
      applyKeywordMatches(page, keywords);
      activePages -= 1;
      emitProgress({
        phase: "page-complete",
        url: page.url,
        finalUrl: page.finalUrl,
        status: page.status,
        activePages
      });

      if (pages.length >= maxPages || sampleSitemap) {
        continue;
      }

      for (const link of page.discoveredLinks) {
        enqueueUrl(link);
      }
    }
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
  applyInternalLinkIssues(pages);
  applyHreflangCrossChecks(pages);
  applySitemapAndLinkArchitectureIssues(
    pages,
    normalizedStartUrl,
    infrastructureResult.crawlSeeds,
    infrastructureResult.report.sitemap.coverageLimited,
    sampleSitemap
  );

  let lighthouse: LighthouseReport[] = [];
  if (rawOptions.lighthouse) {
    emitProgress({ phase: "analysis-start", stage: "lighthouse" });
    lighthouse = await runLighthouseAudits(
      pickLighthouseUrls(pages, rawOptions.lighthousePageCount ?? DEFAULT_LIGHTHOUSE_PAGE_COUNT)
    );
    emitProgress({ phase: "analysis-complete", stage: "lighthouse" });
  }

  const keywordSummary = keywords.length > 0 ? buildKeywordSummary(keywords, pages) : undefined;
  const topTerms = extractTermsEnabled ? extractTermFrequencies(pages, topTermsCount) : undefined;

  let agentReadiness;
  if (rawOptions.agentReadiness) {
    emitProgress({ phase: "analysis-start", stage: "agent-readiness" });
    agentReadiness = await runAgentReadiness({
      startUrl: normalizedStartUrl,
      pages,
      infrastructure: infrastructureResult.report,
      robotsText: infrastructureResult.robotsText,
      llmsText: infrastructureResult.llmsText,
      fetchOptions
    });
    emitProgress({ phase: "analysis-complete", stage: "agent-readiness" });
  }

  const linkGraph = rawOptions.linkGraph !== false
    ? buildLinkGraphReport(pages)
    : undefined;

  const contentDedup = rawOptions.contentDedup !== false
    ? buildContentDedupReport(pages)
    : undefined;

  const extractionSummary = hasExtractions
    ? summarizeExtractions(pages, extractionRules)
    : undefined;

  let gsc;
  if (rawOptions.gsc) {
    emitProgress({ phase: "analysis-start", stage: "gsc" });
    const serviceAccount: ServiceAccountSource | null = rawOptions.gscServiceAccountKey
      ? { json: rawOptions.gscServiceAccountKey }
      : rawOptions.gscServiceAccountKeyFile
        ? { filePath: rawOptions.gscServiceAccountKeyFile }
        : null;
    gsc = await runGscEnrichment({
      startUrl: normalizedStartUrl,
      pages,
      property: rawOptions.gscProperty,
      days: rawOptions.gscDays,
      serviceAccount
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
      startUrl: normalizedStartUrl,
      pages,
      property: rawOptions.ga4Property,
      days: rawOptions.ga4Days,
      serviceAccount
    });
    emitProgress({ phase: "analysis-complete", stage: "ga4" });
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

  return {
    startUrl: normalizedStartUrl,
    infrastructure: infrastructureResult.report,
    summary,
    pages,
    lighthouse,
    keywordSummary,
    topTerms,
    ...(agentReadiness ? { agentReadiness } : {}),
    ...(gsc ? { gsc } : {}),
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
