import { readFile, writeFile } from "node:fs/promises";

import { analyzeSite } from "../analyzer.js";
import { EXIT_FAILURE, EXIT_OK, UsageError } from "../cli/args.js";
import type { AuditOptions } from "../cli/options.js";
import { createCliProgressReporter } from "../cli/progress.js";
import { evaluateFailOn } from "../diff.js";
import { scanDirectory } from "../directory-scanner.js";
import { parseExtractionRules } from "../extract.js";
import { loadCrawl, persistCrawl, recentCrawlsForUrl } from "../persist.js";
import { formatTextReport } from "../text-report.js";
import type { ExtractionRule, SiteReport } from "../types.js";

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

function resolveGoogleCredentialOptions(
  cliFilePath: string | null,
): { key?: string; keyFile?: string } {
  const inlineJson =
    process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON ?? process.env.GSC_SERVICE_ACCOUNT_KEY ?? null;
  if (inlineJson && inlineJson.trim().length > 0) {
    return { key: inlineJson.trim() };
  }
  const filePath = cliFilePath ?? process.env.GOOGLE_APPLICATION_CREDENTIALS ?? null;
  if (filePath && filePath.trim().length > 0) {
    return { keyFile: filePath.trim() };
  }
  return {};
}

function mapToGscCreds(creds: { key?: string; keyFile?: string }): {
  gscServiceAccountKey?: string;
  gscServiceAccountKeyFile?: string;
} {
  return {
    ...(creds.key !== undefined ? { gscServiceAccountKey: creds.key } : {}),
    ...(creds.keyFile !== undefined ? { gscServiceAccountKeyFile: creds.keyFile } : {}),
  };
}

function mapToGa4Creds(creds: { key?: string; keyFile?: string }): {
  ga4ServiceAccountKey?: string;
  ga4ServiceAccountKeyFile?: string;
} {
  return {
    ...(creds.key !== undefined ? { ga4ServiceAccountKey: creds.key } : {}),
    ...(creds.keyFile !== undefined ? { ga4ServiceAccountKeyFile: creds.keyFile } : {}),
  };
}

async function maybeWriteOutput(outputPath: string | null, contents: string): Promise<void> {
  if (!outputPath) {
    return;
  }

  await writeFile(outputPath, contents, "utf8");
}

export async function runAudit(options: AuditOptions): Promise<number> {
  const keywords = await loadKeywords(options.keywords, options.keywordFile);
  const reports: SiteReport[] = [];

  let extractRules: Record<string, ExtractionRule> | undefined;
  if (options.extractFile !== null) {
    let contents: string;
    try {
      contents = await readFile(options.extractFile, "utf8");
    } catch (err) {
      throw new Error(`Failed to read --extract-file: ${(err as Error).message}`);
    }
    try {
      extractRules = parseExtractionRules(contents);
    } catch (err) {
      throw new UsageError(`Failed to parse --extract-file: ${(err as Error).message}`);
    }
  } else if (options.extract !== null) {
    try {
      extractRules = parseExtractionRules(options.extract);
    } catch (err) {
      throw new UsageError(`Failed to parse --extract: ${(err as Error).message}`);
    }
  }

  if (options.fromDirectory) {
    const report = await scanDirectory(options.fromDirectory, {
      keywords,
      extractTerms: options.extractTerms,
      topTermsCount: options.topTerms,
    });
    reports.push(report);
  } else {
    for (const url of options.urls) {
      const progress = createCliProgressReporter(options);
      try {
        reports.push(await analyzeSite(url, {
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
          ...(options.renderTimeoutMs ? { renderTimeoutMs: options.renderTimeoutMs } : {}),
          retries: options.retries,
          sampleSitemap: options.sampleSitemap,
          seedSitemap: options.seedSitemap,
          timeoutMs: options.timeoutMs,
          ...(options.userAgent ? { userAgent: options.userAgent } : {}),
          ...(progress.onProgress ? { onProgress: progress.onProgress } : {}),
        }));
      } finally {
        progress.finish();
      }
    }
  }

  // Phase 3: persist every report first, then run fail-on checks. Two-pass
  // ordering matters in the multi-URL case: if URL1 regresses, we don't want
  // to skip persisting URL2 just because process.exit fires mid-loop.
  const persistDisabled =
    options.noPersist ||
    process.env.SEO_AUDIT_NO_PERSIST === "1" ||
    process.env.SEO_AUDIT_NO_PERSIST === "true";

  const previousByReport = new Map<SiteReport, string | null>();

  for (const report of reports) {
    let previousPath: string | null = null;
    if (!persistDisabled) {
      try {
        const result = await persistCrawl(report);
        previousPath = result.previousPath;
        if (result.isFirstForHost) {
          console.error(
            `Persisting crawl to ${result.path}. Use --no-persist (or SEO_AUDIT_NO_PERSIST=1) to opt out.`,
          );
        }
      } catch (err) {
        console.error(`Warning: failed to persist crawl: ${(err as Error).message}`);
      }
    } else if (options.failOnSeverity) {
      try {
        const recent = await recentCrawlsForUrl(report.startUrl, 1);
        previousPath = recent[0]?.path ?? null;
      } catch (err) {
        console.error(`Warning: could not read crawl history: ${(err as Error).message}`);
      }
    }
    previousByReport.set(report, previousPath);
  }

  if (options.failOnSeverity) {
    for (const report of reports) {
      const previousPath = previousByReport.get(report) ?? null;
      let previous: SiteReport | null = null;
      if (previousPath) {
        try {
          previous = await loadCrawl(previousPath);
        } catch (err) {
          console.error(`Warning: could not read previous crawl at ${previousPath}: ${(err as Error).message}`);
        }
      }
      const decision = evaluateFailOn(report, previous, options.failOnSeverity);
      if (!previous) {
        console.error(
          `No prior crawl found for ${report.startUrl}; skipping --fail-on regression check.`,
        );
      } else if (decision.shouldFail) {
        console.error(`--fail-on ${options.failOnSeverity}: ${decision.reason}`);
        process.exit(1);
      }
    }
  }

  const output = options.format === "json"
    ? JSON.stringify(reports, null, 2)
    : reports.map(formatTextReport).join("\n\n");

  await maybeWriteOutput(options.outputPath, output);

  if (options.htmlReportPath) {
    const { renderHtmlReport } = await import("../report.js");
    const html = reports.length === 1
      ? renderHtmlReport(reports[0])
      : reports.map(renderHtmlReport).join("\n<hr>\n");
    await writeFile(options.htmlReportPath, html, "utf8");
    console.error(`HTML report written to ${options.htmlReportPath}`);
  }

  if (options.pdfReportPath) {
    if (reports.length !== 1) {
      throw new Error(`--pdf-report requires exactly one URL (got ${reports.length}).`);
    }
    const { renderPdfReport } = await import("../report.js");
    const buf = await renderPdfReport(reports[0]);
    await writeFile(options.pdfReportPath, buf);
    console.error(`PDF report written to ${options.pdfReportPath}`);
  }

  console.log(output);
  return EXIT_OK;
}
