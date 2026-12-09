import { writeFile } from "node:fs/promises";

import { formatLogAnalysisReport, totalBotHits } from "../text-report.js";

export async function runLogsSubcommand(argv: string[]): Promise<void> {
  let path: string | null = null;
  let site: string | null = null;
  let format: "auto" | "combined" | "json" | "cloudflare" | "fastly" = "auto";
  let verifyBots = true;
  let since: string | undefined;
  let until: string | undefined;
  let asJson = false;
  let outputPath: string | null = null;
  let htmlReportPath: string | null = null;
  let pdfReportPath: string | null = null;
  let noProgress = false;
  let failOnSeverity: "high" | "medium" | "low" | null = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--site") { site = argv[++i] ?? null; continue; }
    if (arg === "--format") {
      const v = argv[++i] ?? "";
      if (!["auto", "combined", "json", "cloudflare", "fastly"].includes(v)) {
        throw new Error("--format must be one of auto|combined|json|cloudflare|fastly");
      }
      format = v as typeof format;
      continue;
    }
    if (arg === "--no-verify-bots") { verifyBots = false; continue; }
    if (arg === "--since") { since = argv[++i]; continue; }
    if (arg === "--until") { until = argv[++i]; continue; }
    if (arg === "--json") { asJson = true; continue; }
    if (arg === "--output") { outputPath = argv[++i] ?? null; continue; }
    if (arg === "--html-report") { htmlReportPath = argv[++i] ?? null; continue; }
    if (arg === "--pdf-report") { pdfReportPath = argv[++i] ?? null; continue; }
    if (arg === "--no-progress") { noProgress = true; continue; }
    if (arg === "--fail-on") {
      const v = argv[++i];
      if (v !== "high" && v !== "medium" && v !== "low") {
        throw new Error("--fail-on must be high|medium|low");
      }
      failOnSeverity = v;
      continue;
    }
    if (!arg.startsWith("--") && path === null) { path = arg; continue; }
    throw new Error(`Unknown logs argument: ${arg}`);
  }
  if (path === null) {
    console.error("Usage: seo-audit logs <path|-> --site <url> [options]");
    process.exit(1);
  }
  if (site === null) {
    console.error("--site is required for `seo-audit logs`.");
    process.exit(1);
  }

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
    if (triggered) process.exit(2);
  }
}
