import { readFile, writeFile } from "node:fs/promises";

import { EXIT_FAILURE, EXIT_OK } from "../cli/args.js";
import type { DiffOptions } from "../cli/options.js";
import { applyIgnoreRules, ignoredLine, loadIgnoreRules } from "../cli/ignore.js";
import { diffSiteReports, evaluateFailOnDiff, renderDiffJson, renderDiffText } from "../diff.js";
import { loadCrawlWithScope, selectDiffPair, type CrawlScope, type PersistedCrawl } from "../persist.js";
import type { SiteReport } from "../types.js";

interface LoadedReport {
  report: SiteReport;
  scope: CrawlScope | null;
}

function isSiteReport(value: unknown): value is PersistedCrawl {
  return typeof value === "object" && value !== null && "pages" in value && "startUrl" in value;
}

async function loadReportFile(path: string): Promise<LoadedReport> {
  const parsed = JSON.parse(await readFile(path, "utf8")) as unknown;
  let candidate: unknown = parsed;
  if (Array.isArray(parsed)) {
    const reports = parsed.filter(isSiteReport);
    if (reports.length === 0) throw new Error(`${path} contains no site reports.`);
    if (parsed.length > 1) {
      process.stderr.write(`Warning: ${path} holds ${parsed.length} entries; comparing the first site report (${reports[0].startUrl}).\n`);
    }
    candidate = reports[0];
  }
  if (!isSiteReport(candidate)) throw new Error(`${path} is not a seo-audit report.`);
  const { crawlScope, ...report } = candidate;
  return { report: report as SiteReport, scope: crawlScope ?? null };
}

export async function runDiff(options: DiffOptions): Promise<number> {
  let older: LoadedReport;
  let newer: LoadedReport;

  if (options.autoUrl) {
    const pair = await selectDiffPair(options.autoUrl);
    if (!pair) {
      throw new Error(
        `Need at least 2 persisted crawls for ${options.autoUrl}. ` +
        `Run \`seo-audit ${options.autoUrl}\` first, or pass explicit paths: ` +
        `\`seo-audit diff <old.json> <new.json>\`.`,
      );
    }
    for (const w of pair.warnings) process.stderr.write(`Warning: ${w}\n`);
    [older, newer] = await Promise.all([loadCrawlWithScope(pair.older.path), loadCrawlWithScope(pair.newer.path)]);
    process.stderr.write(`Comparing ${pair.older.timestamp} → ${pair.newer.timestamp}\n`);
  } else {
    [older, newer] = await Promise.all([
      loadReportFile(options.oldPath as string),
      loadReportFile(options.newPath as string),
    ]);
  }

  const rules = await loadIgnoreRules(options);
  const oldView = applyIgnoreRules(older.report, rules);
  const newView = applyIgnoreRules(newer.report, rules);
  if (newView.ignored || oldView.ignored) {
    process.stderr.write(`${ignoredLine(newView.ignored ?? oldView.ignored!)} (newer crawl; older: ${oldView.ignored?.instances ?? 0})\n`);
  }
  const diff = diffSiteReports(oldView.report, newView.report, { oldScope: older.scope, newScope: newer.scope });
  const out = options.format === "json" ? renderDiffJson(diff) : renderDiffText(diff);
  if (options.outputPath) {
    await writeFile(options.outputPath, `${out}\n`, "utf8");
    process.stderr.write(`Diff written to ${options.outputPath}\n`);
  } else {
    process.stdout.write(`${out}\n`);
  }

  if (options.failOnSeverity) {
    const decision = evaluateFailOnDiff(diff, options.failOnSeverity);
    if (decision.shouldFail) {
      process.stderr.write(`--fail-on ${options.failOnSeverity}: ${decision.reason}\n`);
      return EXIT_FAILURE;
    }
  }
  return EXIT_OK;
}
