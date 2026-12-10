// `seo-audit report`: re-render a saved crawl into a deliverable without crawling.

import { writeFile } from "node:fs/promises";

import { EXIT_OK } from "../cli/args.js";
import type { ReportOptions } from "../cli/options.js";
import { toolInfo } from "../cli/version.js";
import { isOk, renderResults, type OutputContext, type SiteResult } from "../output/index.js";
import { ignoredLine, loadIgnoreRules } from "../cli/ignore.js";
import { loadSavedReports, savedResults } from "./saved.js";

export async function renderSavedReport(
  results: SiteResult[],
  format: ReportOptions["format"],
  ctx: OutputContext,
): Promise<string | Buffer> {
  const ok = results.filter(isOk);
  if (format === "html") {
    const { renderMultiSiteHtmlReport } = await import("../report.js");
    return renderMultiSiteHtmlReport(ok.map((r) => r.report), ok.map((r) => r.assessment));
  }
  if (format === "pdf") {
    const { renderPdfReport } = await import("../report.js");
    return renderPdfReport(ok[0].report, ok[0].assessment);
  }
  return renderResults(format, results, ctx);
}

export async function runReport(options: ReportOptions): Promise<number> {
  const saved = await loadSavedReports(options);
  const rules = await loadIgnoreRules(options);
  const results = savedResults(saved, rules);
  for (const r of results) if ("ignored" in r && r.ignored) process.stderr.write(`${ignoredLine(r.ignored)} [${r.url}]\n`);
  const ctx: OutputContext = {
    tool: toolInfo(),
    generatedAt: new Date().toISOString(),
    options: { source: options.from ?? `last:${options.last}`, format: options.format },
  };
  const out = await renderSavedReport(results, options.format, ctx);
  if (options.outputPath) {
    await writeFile(options.outputPath, typeof out === "string" ? `${out}\n` : out);
    process.stderr.write(`Report written to ${options.outputPath}\n`);
  } else {
    process.stdout.write(typeof out === "string" ? `${out}\n` : out);
  }
  process.stderr.write(`Rendered from ${saved.map((s) => s.path).join(", ")} (no crawl).\n`);
  return EXIT_OK;
}
