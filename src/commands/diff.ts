import { readFile, writeFile } from "node:fs/promises";

import { EXIT_FAILURE, EXIT_OK } from "../cli/args.js";
import type { DiffOptions } from "../cli/options.js";
import { diffSiteReports, renderDiffJson, renderDiffText } from "../diff.js";
import { loadCrawl, recentCrawlsForUrl } from "../persist.js";
import type { SiteReport } from "../types.js";

export async function runDiff(options: DiffOptions): Promise<number> {
  let oldReport: SiteReport;
  let newReport: SiteReport;

  if (options.autoUrl) {
    const recent = await recentCrawlsForUrl(options.autoUrl, 2);
    if (recent.length < 2) {
      throw new Error(
        `Need at least 2 persisted crawls for ${options.autoUrl} (have ${recent.length}). ` +
        `Run \`seo-audit ${options.autoUrl}\` first, or pass explicit paths: ` +
        `\`seo-audit diff <old.json> <new.json>\`.`,
      );
    }
    oldReport = await loadCrawl(recent[1].path);
    newReport = await loadCrawl(recent[0].path);
    process.stderr.write(`Comparing ${recent[1].timestamp} → ${recent[0].timestamp}\n`);
  } else {
    const [oldRaw, newRaw] = await Promise.all([
      readFile(options.oldPath as string, "utf8"),
      readFile(options.newPath as string, "utf8"),
    ]);
    const oldParsed = JSON.parse(oldRaw);
    const newParsed = JSON.parse(newRaw);
    oldReport = Array.isArray(oldParsed) ? oldParsed[0] : oldParsed;
    newReport = Array.isArray(newParsed) ? newParsed[0] : newParsed;
  }

  const diff = diffSiteReports(oldReport, newReport);
  const out = options.format === "json" ? renderDiffJson(diff) : renderDiffText(diff);
  if (options.outputPath) {
    await writeFile(options.outputPath, out, "utf8");
  } else {
    process.stdout.write(`${out}\n`);
  }
  if (options.failOnSeverity) {
    const delta = diff.severityDelta[options.failOnSeverity];
    if (delta > 0) {
      process.stderr.write(`fail-on: ${options.failOnSeverity} severity increased by ${delta}\n`);
      return EXIT_FAILURE;
    }
  }
  return EXIT_OK;
}
