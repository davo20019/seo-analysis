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
import { formatTextReport } from "../text-report.js";
import type { ExtractionRule, SiteReport } from "../types.js";

export interface AuditDeps {
  /** Injected in tests; defaults to the real crawler. */
  analyzeSite?: typeof defaultAnalyzeSite;
}

/** One entry per requested URL: either a report or the error that stopped it. */
type SiteResult = { url: string; report: SiteReport } | { url: string; error: string };

async function loadKeywords(
  cliKeywords: string[],
  keywordFilePath: string | null
): Promise<string[]> {
  const keywords = [...cliKeywords];

  if (keywordFilePath) {
    const content = await readFile(keywordFilePath, "utf8");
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
  if (options.render || options.pdfReportPath) {
    await loadChromium();
  }
}

function scopeOptions(options: AuditOptions): CrawlScopeOptions {
  return {
    includePathPatterns: options.includePathPatterns,
    excludePathPatterns: options.excludePathPatterns,
    maxPages: options.maxPages,
    fullSitemap: options.fullSitemap,
    sampleSitemap: options.sampleSitemap,
    seedSitemap: options.seedSitemap,
    render: options.render,
  };
}

function isPersistDisabled(options: AuditOptions): boolean {
  return (
    options.noPersist ||
    process.env.SEO_AUDIT_NO_PERSIST === "1" ||
    process.env.SEO_AUDIT_NO_PERSIST === "true"
  );
}

function renderOutput(options: AuditOptions, results: SiteResult[]): string {
  if (options.format === "json") {
    const entries = results.map((r) => ("report" in r ? r.report : { startUrl: r.url, error: r.error }));
    return JSON.stringify(entries, null, 2);
  }
  return results
    .map((r) => ("report" in r ? formatTextReport(r.report) : `Site: ${r.url}\nError: ${r.error}`))
    .join("\n\n");
}

export async function runAudit(options: AuditOptions, deps: AuditDeps = {}): Promise<number> {
  const analyzeSite = deps.analyzeSite ?? defaultAnalyzeSite;
  const keywords = await loadKeywords(options.keywords, options.keywordFile);
  const extractRules = await loadExtractRules(options);
  if (!options.fromDirectory) await preflightOptionalDependencies(options);
  const results: SiteResult[] = [];

  if (options.fromDirectory) {
    const report = await scanDirectory(options.fromDirectory, {
      keywords,
      extractTerms: options.extractTerms,
      topTermsCount: options.topTerms,
    });
    results.push({ url: options.fromDirectory, report });
  } else {
    for (const url of options.urls) {
      const progress = createCliProgressReporter(options);
      try {
        const report = await analyzeSite(url, {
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
          ga4: options.ga4,
          ...(options.ga4Property ? { ga4Property: options.ga4Property } : {}),
          ...(options.ga4Days !== null ? { ga4Days: options.ga4Days } : {}),
          ...mapToGa4Creds(resolveGoogleCredentialOptions(options.ga4ServiceAccountKeyFile)),
          contentDedup: !options.noContentDedup,
          linkGraph: !options.noLinkGraph,
          ...(extractRules ? { extract: extractRules } : {}),
          render: options.render,
          ...(options.renderTimeoutMs !== null ? { renderTimeoutMs: options.renderTimeoutMs } : {}),
          retries: options.retries,
          sampleSitemap: options.sampleSitemap,
          seedSitemap: options.seedSitemap,
          timeoutMs: options.timeoutMs,
          ...(options.userAgent ? { userAgent: options.userAgent } : {}),
          ...(progress.onProgress ? { onProgress: progress.onProgress } : {}),
        });
        results.push({ url, report });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        results.push({ url, error: message });
        process.stderr.write(`Error: failed to audit ${url}: ${message}\n`);
        if (options.debug && err instanceof Error && err.stack) process.stderr.write(`${err.stack}\n`);
      } finally {
        progress.finish();
      }
    }
  }

  const reports = results.flatMap((r) => ("report" in r ? [r.report] : []));
  const failedSites = results.length - reports.length;

  // 1. Persist every successful crawl (never for --from-directory scans) and
  //    remember the previous same-scope crawl for the --fail-on gate.
  const scope = scopeOptions(options);
  const previousByReport = new Map<SiteReport, string | null>();
  if (!options.fromDirectory) {
    const persistDisabled = isPersistDisabled(options);
    for (const report of reports) {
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
  const output = renderOutput(options, results);
  if (options.outputPath) {
    await writeFile(options.outputPath, `${output}\n`, "utf8");
    process.stderr.write(`Report written to ${options.outputPath}\n`);
  } else {
    process.stdout.write(`${output}\n`);
  }

  if (options.htmlReportPath && reports.length > 0) {
    const { renderMultiSiteHtmlReport } = await import("../report.js");
    await writeFile(options.htmlReportPath, renderMultiSiteHtmlReport(reports), "utf8");
    process.stderr.write(`HTML report written to ${options.htmlReportPath}\n`);
  }

  if (options.pdfReportPath && reports.length === 1) {
    const { renderPdfReport } = await import("../report.js");
    const buf = await renderPdfReport(reports[0]);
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
