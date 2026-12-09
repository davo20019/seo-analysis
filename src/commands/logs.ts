import { writeFile } from "node:fs/promises";

import { EXIT_FAILURE, EXIT_OK } from "../cli/args.js";
import type { LogsOptions } from "../cli/options.js";
import { formatLogAnalysisReport, totalBotHits } from "../text-report.js";

export async function runLogs(options: LogsOptions): Promise<number> {
  const { path, site, format, verifyBots, noProgress, failOnSeverity } = options;
  const since = options.since ?? undefined;
  const until = options.until ?? undefined;
  const asJson = options.json;
  const outputPath = options.outputPath;
  const htmlReportPath = options.htmlReportPath;
  const pdfReportPath = options.pdfReportPath;

  const { analyzeLogs } = await import("../logs/index.js");
  const report = await analyzeLogs(path, {
    site,
    format,
    verifyBots,
    ...(since !== undefined ? { since } : {}),
    ...(until !== undefined ? { until } : {}),
    ...(noProgress ? {} : { onProgress: () => { /* progress UI deferred */ } }),
  });

  const json = JSON.stringify(report, null, 2);
  const text = formatLogAnalysisReport(report);

  if (asJson) {
    if (outputPath !== null) {
      await writeFile(outputPath, json, "utf8");
    } else {
      process.stdout.write(json);
      process.stdout.write("\n");
    }
    process.stderr.write(
      `Log analysis: ${report.timeWindow.durationHours}h, ${totalBotHits(report)} bot hits, ` +
      `${report.orphans.length} orphans, ${report.stalePriorities.length} stale priorities, ` +
      `${report.statusMismatches.length} status mismatches.\n`
    );
  } else {
    process.stdout.write(text);
    process.stdout.write("\n");
    if (outputPath !== null) await writeFile(outputPath, json, "utf8");
  }

  if (htmlReportPath !== null) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const reportMod = await import("../report.js") as any;
    const html: string = reportMod.renderLogAnalysisReport(report);
    await writeFile(htmlReportPath, html, "utf8");
  }
  if (pdfReportPath !== null) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const reportMod = await import("../report.js") as any;
    const html: string = reportMod.renderLogAnalysisReport(report);
    await reportMod.renderPdfReport(html, pdfReportPath);
  }

  if (failOnSeverity !== null) {
    const failingSeverities =
      failOnSeverity === "high" ? ["high"] :
      failOnSeverity === "medium" ? ["high", "medium"] :
      ["high", "medium", "low"];
    const triggered = report.issues.some((i) => failingSeverities.includes(i.severity));
    if (triggered) return EXIT_FAILURE;
  }
  return EXIT_OK;
}
