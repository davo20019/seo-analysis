import { writeFile } from "node:fs/promises";

import { EXIT_FAILURE, EXIT_OK } from "../cli/args.js";
import type { LogsOptions } from "../cli/options.js";
import { toolInfo } from "../cli/version.js";
import { severitiesAtOrAbove } from "../diff.js";
import { SCHEMA_VERSION, type OutputContext } from "../output/common.js";
import { renderLogsAgent, renderLogsMarkdown, renderLogsNdjson } from "../output/logs.js";
import { htmlToPdf, renderLogAnalysisReport } from "../report.js";
import { formatLogAnalysisReport, totalBotHits } from "../text-report.js";
import type { LogAnalysisReport } from "../types.js";

export function renderLogsOutput(report: LogAnalysisReport, options: Pick<LogsOptions, "outputFormat">, ctx: OutputContext): string {
  switch (options.outputFormat) {
    case "json":
      return JSON.stringify({ schemaVersion: SCHEMA_VERSION, tool: ctx.tool, generatedAt: ctx.generatedAt, ...report }, null, 2);
    case "agent":
      return renderLogsAgent(report, ctx);
    case "markdown":
      return renderLogsMarkdown(report, ctx);
    case "ndjson":
      return renderLogsNdjson(report, ctx);
    case "text":
      return formatLogAnalysisReport(report);
  }
}

export async function runLogs(options: LogsOptions): Promise<number> {
  for (const d of options.deprecations) process.stderr.write(`Deprecated: ${d}\n`);
  const { analyzeLogs } = await import("../logs/index.js");
  const report = await analyzeLogs(options.path, {
    site: options.site,
    format: options.logFormat,
    verifyBots: options.verifyBots,
    ...(options.verifyConcurrency !== null ? { verifyConcurrency: options.verifyConcurrency } : {}),
    ...(options.since !== null ? { since: options.since } : {}),
    ...(options.until !== null ? { until: options.until } : {}),
    ...(options.noProgress ? {} : { onProgress: () => { /* progress UI deferred */ } }),
  });

  const ctx: OutputContext = {
    tool: toolInfo(),
    generatedAt: new Date().toISOString(),
    options: { site: options.site, logFormat: options.logFormat, verifyBots: options.verifyBots, since: options.since, until: options.until },
  };

  // stdout carries only the report. With --output nothing goes to stdout.
  // --output without --format keeps the historical JSON file.
  const format = options.outputPath !== null && options.outputFormat === "text" ? "json" : options.outputFormat;
  const out = renderLogsOutput(report, { outputFormat: format }, ctx);
  if (options.outputPath !== null) {
    await writeFile(options.outputPath, `${out}\n`, "utf8");
    process.stderr.write(`Report written to ${options.outputPath}\n`);
  } else {
    process.stdout.write(`${out}\n`);
  }

  if (format !== "text" || options.outputPath !== null) {
    process.stderr.write(
      `Log analysis: ${report.timeWindow.durationHours}h, ${totalBotHits(report)} bot hits, ` +
      `${report.orphans.length} orphans, ${report.stalePriorities.length} stale priorities, ` +
      `${report.statusMismatches.length} status mismatches.\n`
    );
  }

  if (options.htmlReportPath !== null || options.pdfReportPath !== null) {
    const html = renderLogAnalysisReport(report);
    if (options.htmlReportPath !== null) {
      await writeFile(options.htmlReportPath, html, "utf8");
      process.stderr.write(`HTML report written to ${options.htmlReportPath}\n`);
    }
    if (options.pdfReportPath !== null) {
      await writeFile(options.pdfReportPath, await htmlToPdf(html));
      process.stderr.write(`PDF report written to ${options.pdfReportPath}\n`);
    }
  }

  if (options.failOnSeverity !== null) {
    const failing = severitiesAtOrAbove(options.failOnSeverity);
    const hits = report.issues.filter((i) => failing.includes(i.severity));
    if (hits.length > 0) {
      process.stderr.write(`--fail-on ${options.failOnSeverity}: ${hits.length} log finding(s) at or above ${options.failOnSeverity}.\n`);
      return EXIT_FAILURE;
    }
  }
  return EXIT_OK;
}
