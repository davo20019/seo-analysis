import { readFile, writeFile } from "node:fs/promises";

import type { CliOptions } from "../cli/options.js";
import { loadCrawl, recentCrawlsForUrl } from "../persist.js";
import type { SiteReport } from "../types.js";

export async function runDiff(options: CliOptions): Promise<void> {
  const { diffSiteReports, renderDiffText, renderDiffJson } = await import("../diff.js");
  let oldReport: SiteReport;
  let newReport: SiteReport;

  if (options.diffAutoUrl) {
    const recent = await recentCrawlsForUrl(options.diffAutoUrl, 2);
    if (recent.length < 2) {
      throw new Error(
        `Need at least 2 persisted crawls for ${options.diffAutoUrl} (have ${recent.length}). ` +
        `Run \`seo-audit ${options.diffAutoUrl}\` first, or pass explicit paths: ` +
        `\`seo-audit diff <old.json> <new.json>\`.`,
      );
    }
    oldReport = await loadCrawl(recent[1].path);
    newReport = await loadCrawl(recent[0].path);
    console.error(`Comparing ${recent[1].timestamp} → ${recent[0].timestamp}`);
  } else if (options.diffOldPath && options.diffNewPath) {
    const [oldRaw, newRaw] = await Promise.all([
      readFile(options.diffOldPath, "utf8"),
      readFile(options.diffNewPath, "utf8"),
    ]);
    const oldParsed = JSON.parse(oldRaw);
    const newParsed = JSON.parse(newRaw);
    oldReport = Array.isArray(oldParsed) ? oldParsed[0] : oldParsed;
    newReport = Array.isArray(newParsed) ? newParsed[0] : newParsed;
  } else {
    throw new Error("diff requires either <url> or <old.json> <new.json>");
  }

  const diff = diffSiteReports(oldReport, newReport);
  const out = options.json ? renderDiffJson(diff) : renderDiffText(diff);
  if (options.outputPath) {
    await writeFile(options.outputPath, out, "utf8");
  } else {
    console.log(out);
  }
  if (options.failOnSeverity) {
    const delta = diff.severityDelta[options.failOnSeverity];
    if (delta > 0) {
      console.error(`fail-on: ${options.failOnSeverity} severity increased by ${delta}`);
      process.exit(1);
    }
  }
  return;
}
