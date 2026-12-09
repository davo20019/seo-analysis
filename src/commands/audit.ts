import { readFile, writeFile } from "node:fs/promises";

import { analyzeSite as defaultAnalyzeSite } from "../analyzer.js";
import { EXIT_FAILURE, EXIT_OK, EXIT_RUNTIME, UsageError } from "../cli/args.js";
import { mapToGa4Creds, mapToGscCreds, resolveGoogleCredentialOptions } from "../cli/credentials.js";
import type { AuditOptions } from "../cli/options.js";
import { createCliProgressReporter } from "../cli/progress.js";
import { evaluateFailOn } from "../diff.js";
import { scanDirectory } from "../directory-scanner.js";
import { parseExtractionRules } from "../extract.js";
import { lighthouseUnavailableReason } from "../lighthouse.js";
import { loadChromium, MissingDependencyError } from "../playwright-loader.js";
import {
  loadCrawlWithScope,
  persistCrawl,
  recentCrawlsForScope,
  type CrawlScope,
  type CrawlScopeOptions,
} from "../persist.js";
import { assessReport, type Assessment } from "../assess/index.js";
import { toolInfo } from "../cli/version.js";
import { renderResults, type OutputContext, type SiteResult } from "../output/index.js";
import type { AnalyzeOptions, ExtractionRule, SiteReport } from "../types.js";
import { decideRenderAuto, defaultHtmlFetcher, findSpaMarkerUrls, type HtmlFetcher } from "./render-auto.js";

export interface AuditDeps {
  /** Injected in tests; defaults to the real crawler. */
  analyzeSite?: typeof defaultAnalyzeSite;
  /** Injected in tests; fetches raw HTML for --render auto marker checks. */
  fetchHtml?: HtmlFetcher;
  /** Injected in tests; defaults to the current time. */
  now?: () => Date;
}

async function loadKeywords(
  cliKeywords: string[],
  keywordFilePath: string | null
): Promise<string[]> {
  const keywords = [...cliKeywords];

  if (keywordFilePath) {
    const content = (await readFile(keywordFilePath, "utf8")).replace(/^\uFEFF/, "");
    const fileKeywords = content
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith("#"));
    keywords.push(...fileKeywords);
  }

  return [...new Set(keywords)];
}

async function loadExtractRules(options: AuditOptions): Promise<Record<string, ExtractionRule> | undefined> {
  if (options.extractFile !== null) {
    let contents: string;
    try {
      contents = await readFile(options.extractFile, "utf8");
    } catch (err) {
      throw new Error(`Failed to read --extract-file: ${(err as Error).message}`);
    }
    try {
      return parseExtractionRules(contents);
    } catch (err) {
      throw new UsageError(`Failed to parse --extract-file: ${(err as Error).message}`);
    }
  }
  if (options.extract !== null) {
    try {
      return parseExtractionRules(options.extract);
    } catch (err) {
      throw new UsageError(`Failed to parse --extract: ${(err as Error).message}`);
    }
  }
  return undefined;
}

/**
 * Fail before a long crawl when an optional dependency the flags need is
 * missing (Lighthouse for --lighthouse, Playwright for --render/--pdf-report).
 */
async function preflightOptionalDependencies(options: AuditOptions): Promise<void> {
  if (options.lighthouse) {
    const reason = lighthouseUnavailableReason();
    if (reason) throw new MissingDependencyError(reason);
  }
  if (options.renderMode === "on" || options.pdfReportPath) {
    await loadChromium();
  }
}

/** Options echoed in JSON output. Leaves out local file paths and debug toggles. */
export function auditOptionsEcho(options: AuditOptions): Record<string, unknown> {
  return {
    urls: options.urls,
    maxPages: options.maxPages,
    fullSitemap: options.fullSitemap,
    sampleSitemap: options.sampleSitemap,
    seedSitemap: options.seedSitemap,
    includePathPatterns: options.includePathPatterns,
    excludePathPatterns: options.excludePathPatterns,
    concurrency: options.concurrency,
    retries: options.retries,
    timeoutMs: options.timeoutMs,
    render: options.renderMode,
    lighthouse: options.lighthouse,
    crux: options.crux,
    agentReadiness: options.agentReadiness,
    gsc: options.gsc,
    gscInspect: options.gscInspect,
    ga4: options.ga4,
    contentDedup: !options.noContentDedup,
    linkGraph: !options.noLinkGraph,
    includeBodyText: options.includeBodyText,
    experimental: options.experimental,
    probes: !options.noProbes,
    probeAiUserAgents: options.probeAiUserAgents,
    keywords: options.keywords.length,
    format: options.format,
    failOn: options.failOnSeverity,
  };
}

function scopeOptions(options: AuditOptions, rendered = options.renderMode === "on"): CrawlScopeOptions {
  return {
    includePathPatterns: options.includePathPatterns,
    excludePathPatterns: options.excludePathPatterns,
    maxPages: options.maxPages,
    fullSitemap: options.fullSitemap,
    sampleSitemap: options.sampleSitemap,
    seedSitemap: options.seedSitemap,
    render: rendered,
  };
}

function isPersistDisabled(options: AuditOptions): boolean {
  return (
    options.noPersist ||
    process.env.SEO_AUDIT_NO_PERSIST === "1" ||
    process.env.SEO_AUDIT_NO_PERSIST === "true"
  );
}

function analyzeOptionsFor(
  options: AuditOptions,
  keywords: string[],
  extractRules: Record<string, ExtractionRule> | undefined,
  render: boolean,
  onProgress: AnalyzeOptions["onProgress"] | undefined,
): AnalyzeOptions {
  const base: AnalyzeOptions = {
    ...(options.concurrency !== null ? { concurrency: options.concurrency } : {}),
    excludePathPatterns: options.excludePathPatterns,
    fullSitemap: options.fullSitemap,
    includePathPatterns: options.includePathPatterns,
    keywords,
    extractTerms: options.extractTerms,
    topTermsCount: options.topTerms,
    lighthouse: options.lighthouse,
    lighthousePageCount: options.lighthousePages,
    maxPages: options.maxPages,
    crux: options.crux,
    ...(process.env.CRUX_API_KEY ? { cruxApiKey: process.env.CRUX_API_KEY } : {}),
    agentReadiness: options.agentReadiness,
    gsc: options.gsc,
    ...(options.gscProperty ? { gscProperty: options.gscProperty } : {}),
    ...(options.gscDays !== null ? { gscDays: options.gscDays } : {}),
    ...mapToGscCreds(resolveGoogleCredentialOptions(options.gscServiceAccountKeyFile)),
    ...(options.gscInspect ? { gscInspect: true, gscInspectPageCount: options.gscInspectPages } : {}),
    ga4: options.ga4,
    ...(options.ga4Property ? { ga4Property: options.ga4Property } : {}),
    ...(options.ga4Days !== null ? { ga4Days: options.ga4Days } : {}),
    ...mapToGa4Creds(resolveGoogleCredentialOptions(options.ga4ServiceAccountKeyFile)),
    contentDedup: !options.noContentDedup,
    linkGraph: !options.noLinkGraph,
    ...(extractRules ? { extract: extractRules } : {}),
    render,
    ...(options.renderTimeoutMs !== null ? { renderTimeoutMs: options.renderTimeoutMs } : {}),
    retries: options.retries,
    sampleSitemap: options.sampleSitemap,
    seedSitemap: options.seedSitemap,
    timeoutMs: options.timeoutMs,
    ...(options.userAgent ? { userAgent: options.userAgent } : {}),
    device: options.device,
    ...(onProgress ? { onProgress } : {}),
    ...(options.hardMaxPages !== null ? { hardMaxPages: options.hardMaxPages } : {}),
    ...(options.maxBodyBytes !== null ? { maxBodyBytes: options.maxBodyBytes } : {}),
    ...(options.includeBodyText ? { includeBodyText: true } : {}),
    ...(options.gscMaxRows !== null ? { gscMaxRows: options.gscMaxRows } : {}),
    ...(options.experimental ? { experimental: true } : {}),
    ...(options.noProbes ? { probes: false } : {}),
    ...(options.probeAiUserAgents ? { probeAiUserAgents: true } : {}),
  };
  return base;
}

interface Audited {
  url: string;
  report: SiteReport;
  rendered: boolean;
  spaMarkerUrls: string[];
}

export async function runAudit(options: AuditOptions, deps: AuditDeps = {}): Promise<number> {
  const analyzeSite = deps.analyzeSite ?? defaultAnalyzeSite;
  const keywords = await loadKeywords(options.keywords, options.keywordFile);
  const extractRules = await loadExtractRules(options);
  if (!options.fromDirectory) await preflightOptionalDependencies(options);

  const audited: Audited[] = [];
  const errors: Array<{ url: string; error: string }> = [];
  const order: string[] = [];

  if (options.fromDirectory) {
    const report = await scanDirectory(options.fromDirectory, {
      keywords,
      extractTerms: options.extractTerms,
      topTermsCount: options.topTerms,
      ...(options.includeBodyText ? { includeBodyText: true } : {}),
    });
    audited.push({ url: options.fromDirectory, report, rendered: false, spaMarkerUrls: [] });
    order.push(options.fromDirectory);
  } else {
    for (const url of options.urls) {
      order.push(url);
      const progress = createCliProgressReporter(options);
      try {
        const renderFirst = options.renderMode === "on";
        let report = await analyzeSite(url, analyzeOptionsFor(options, keywords, extractRules, renderFirst, progress.onProgress));
        let rendered = renderFirst;
        let spaMarkerUrls: string[] = [];
        if (options.renderMode === "auto") {
          const fetchHtml = deps.fetchHtml ?? defaultHtmlFetcher(options.userAgent, options.timeoutMs);
          spaMarkerUrls = await findSpaMarkerUrls(report, fetchHtml);
          const decision = decideRenderAuto(report, spaMarkerUrls);
          if (decision.rerender) {
            let chromiumReady = true;
            try {
              await loadChromium();
            } catch (err) {
              chromiumReady = false;
              process.stderr.write(`--render auto: ${decision.reason}, but rendering is unavailable (${(err as Error).message}). Keeping the static crawl.\n`);
            }
            if (chromiumReady) {
              process.stderr.write(`--render auto: ${decision.reason}; re-crawling ${url} with rendering.\n`);
              report = await analyzeSite(url, analyzeOptionsFor(options, keywords, extractRules, true, progress.onProgress));
              rendered = true;
            }
          } else if (decision.candidates.length > 0) {
            process.stderr.write(`--render auto: ${decision.reason}.\n`);
          }
        }
        const inspection = report.gscInspection;
        if (inspection?.error) process.stderr.write(`Warning: ${inspection.error}\n`);
        if (inspection?.quotaExhausted) {
          process.stderr.write(
            `Warning: GSC URL Inspection quota exhausted for ${inspection.property}; ${inspection.notInspected.length} page(s) not inspected. Try again tomorrow or lower --gsc-inspect-pages.\n`,
          );
        }
        if (report.gsc?.truncated) {
          process.stderr.write(`Warning: GSC rows for ${url} hit the row cap; some pages got no GSC data. Raise --gsc-max-rows.\n`);
        }
        audited.push({ url, report, rendered, spaMarkerUrls });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        errors.push({ url, error: message });
        process.stderr.write(`Error: failed to audit ${url}: ${message}\n`);
        if (options.debug && err instanceof Error && err.stack) process.stderr.write(`${err.stack}\n`);
      } finally {
        progress.finish();
      }
    }
  }

  const assessments = new Map<SiteReport, Assessment>();
  for (const a of audited) {
    assessments.set(
      a.report,
      assessReport(a.report, {
        maxPages: options.fullSitemap ? null : options.maxPages,
        render: a.rendered,
        spaMarkerUrls: a.spaMarkerUrls,
      }),
    );
  }
  const results: SiteResult[] = order.map((url) => {
    const ok = audited.find((a) => a.url === url);
    if (ok) return { url, report: ok.report, assessment: assessments.get(ok.report)! };
    return { url, error: errors.find((e) => e.url === url)?.error ?? "unknown error" };
  });
  const renderedByReport = new Map(audited.map((a) => [a.report, a.rendered]));

  const reports = results.flatMap((r) => ("report" in r ? [r.report] : []));
  const failedSites = results.length - reports.length;

  // 1. Persist every successful crawl (never for --from-directory scans) and
  //    remember the previous same-scope crawl for the --fail-on gate.
  const previousByReport = new Map<SiteReport, string | null>();
  const scopeByReport = new Map<SiteReport, CrawlScopeOptions>();
  if (!options.fromDirectory) {
    const persistDisabled = isPersistDisabled(options);
    for (const report of reports) {
      const scope = scopeOptions(options, renderedByReport.get(report) ?? false);
      scopeByReport.set(report, scope);
      let previousPath: string | null = null;
      if (!persistDisabled) {
        try {
          const result = await persistCrawl(report, { scope });
          previousPath = result.previousPath;
          if (result.isFirstForHost) {
            process.stderr.write(
              `Persisting crawl to ${result.path}. Use --no-persist (or SEO_AUDIT_NO_PERSIST=1) to opt out.\n`,
            );
          }
        } catch (err) {
          process.stderr.write(`Warning: failed to persist crawl: ${(err as Error).message}\n`);
        }
      } else if (options.failOnSeverity) {
        try {
          previousPath = (await recentCrawlsForScope(report.startUrl, scope, 1))[0]?.path ?? null;
        } catch (err) {
          process.stderr.write(`Warning: could not read crawl history: ${(err as Error).message}\n`);
        }
      }
      previousByReport.set(report, previousPath);
    }
  }

  // 2. Decide the --fail-on gate, but do not exit yet: every output is
  //    written first so CI keeps the reports of a failing run.
  const gateFailures: string[] = [];
  if (options.failOnSeverity && !options.fromDirectory) {
    for (const report of reports) {
      const previousPath = previousByReport.get(report) ?? null;
      let previous: SiteReport | null = null;
      let previousScope: CrawlScope | null = null;
      if (previousPath) {
        try {
          ({ report: previous, scope: previousScope } = await loadCrawlWithScope(previousPath));
        } catch (err) {
          process.stderr.write(
            `Warning: could not read previous crawl at ${previousPath}: ${(err as Error).message}\n`,
          );
        }
      }
      if (!previous) {
        process.stderr.write(
          `No prior crawl with the same start URL and scope for ${report.startUrl}; skipping --fail-on regression check.\n`,
        );
        continue;
      }
      const decision = evaluateFailOn(report, previous, options.failOnSeverity, { oldScope: previousScope });
      if (decision.shouldFail) gateFailures.push(`${report.startUrl}: ${decision.reason}`);
    }
  }

  // 3. Write outputs.
  const ctx: OutputContext = {
    tool: toolInfo(),
    generatedAt: (deps.now ?? (() => new Date()))().toISOString(),
    options: auditOptionsEcho(options),
  };
  const output = renderResults(options.format, results, ctx);
  if (options.outputPath) {
    await writeFile(options.outputPath, `${output}\n`, "utf8");
    process.stderr.write(`Report written to ${options.outputPath}\n`);
  } else {
    process.stdout.write(`${output}\n`);
  }

  if (options.htmlReportPath && reports.length > 0) {
    const { renderMultiSiteHtmlReport } = await import("../report.js");
    await writeFile(options.htmlReportPath, renderMultiSiteHtmlReport(reports, reports.map((r) => assessments.get(r)!)), "utf8");
    process.stderr.write(`HTML report written to ${options.htmlReportPath}\n`);
  }

  if (options.pdfReportPath && reports.length === 1) {
    const { renderPdfReport } = await import("../report.js");
    const buf = await renderPdfReport(reports[0], assessments.get(reports[0]));
    await writeFile(options.pdfReportPath, buf);
    process.stderr.write(`PDF report written to ${options.pdfReportPath}\n`);
  }

  // 4. Exit status.
  for (const message of gateFailures) {
    process.stderr.write(`--fail-on ${options.failOnSeverity}: ${message}\n`);
  }
  if (failedSites > 0) {
    process.stderr.write(`${failedSites} of ${results.length} site(s) could not be audited.\n`);
    return EXIT_RUNTIME;
  }
  return gateFailures.length > 0 ? EXIT_FAILURE : EXIT_OK;
}
