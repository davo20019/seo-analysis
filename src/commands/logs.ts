import { writeFile } from "node:fs/promises";

import { EXIT_FAILURE, EXIT_OK } from "../cli/args.js";
import type { LogsOptions } from "../cli/options.js";
import { severitiesAtOrAbove } from "../diff.js";
import { htmlToPdf, renderLogAnalysisReport } from "../report.js";
import { formatLogAnalysisReport, totalBotHits } from "../text-report.js";

export async function runLogs(options: LogsOptions): Promise<number> {
  const { analyzeLogs } = await import("../logs/index.js");
  const report = await analyzeLogs(options.path, {
    site: options.site,
    format: options.format,
    verifyBots: options.verifyBots,
    ...(options.since !== null ? { since: options.since } : {}),
    ...(options.until !== null ? { until: options.until } : {}),
    ...(options.noProgress ? {} : { onProgress: () => { /* progress UI deferred */ } }),
  });

  // stdout carries only the report. --output always writes JSON; when it is
  // given nothing goes to stdout.
  if (options.outputPath !== null) {
    await writeFile(options.outputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    process.stderr.write(`Report written to ${options.outputPath}\n`);
  } else if (options.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(`${formatLogAnalysisReport(report)}\n`);
  }

  if (options.json || options.outputPath !== null) {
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
