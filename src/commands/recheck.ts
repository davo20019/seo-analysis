import { stat, writeFile } from "node:fs/promises";

import { analyzeSite } from "../analyzer.js";
import { EXIT_OK } from "../cli/args.js";
import type { RecheckOptions } from "../cli/options.js";
import { compareRecheck, pickRecheckUrls, renderRecheckAgent, renderRecheckText, type RecheckResult } from "../recheck.js";
import type { AnalyzeOptions, SiteReport } from "../types.js";
import { loadSavedReports } from "./saved.js";

export interface RecheckDeps {
  analyze?: (url: string, options: AnalyzeOptions) => Promise<SiteReport>;
}

/** Re-audit a few pages of the newest saved crawl and compare. Nothing is persisted. */
export async function recheckSaved(
  saved: { report: SiteReport; render: boolean; savedAt?: string | null },
  opts: { urls: string[]; codes: string[]; maxPages: number; userAgent?: string | null },
  deps: RecheckDeps = {},
): Promise<RecheckResult> {
  const urls = pickRecheckUrls(saved.report, { urls: opts.urls, codes: opts.codes, max: opts.maxPages });
  if (urls.length === 0) {
    return compareRecheck(saved.report, saved.report, [], saved.savedAt ?? null);
  }
  const analyze = deps.analyze ?? analyzeSite;
  const device = saved.report.deviceParity?.crawledAs === "desktop" ? "desktop" : "mobile";
  const fresh = await analyze(saved.report.startUrl, {
    onlyUrls: urls,
    maxPages: urls.length + 1,
    seedSitemap: false,
    probes: false,
    contentDedup: false,
    linkGraph: false,
    render: saved.render,
    device,
    ...(opts.userAgent ? { userAgent: opts.userAgent } : {}),
  });
  return compareRecheck(saved.report, fresh, urls, saved.savedAt ?? null);
}

export async function runRecheck(options: RecheckOptions, deps: RecheckDeps = {}): Promise<number> {
  const [saved] = await loadSavedReports(options);
  const result = await recheckSaved(
    {
      report: saved.report,
      render: saved.scope?.render ?? false,
      savedAt: await stat(saved.path).then((st) => st.mtime.toISOString(), () => null),
    },
    { urls: options.urls, codes: options.codes, maxPages: options.maxPages, userAgent: options.userAgent },
    deps,
  );
  const text =
    options.format === "json"
      ? JSON.stringify(result, null, 2) + "\n"
      : options.format === "agent"
        ? renderRecheckAgent(result)
        : renderRecheckText(result);
  if (options.outputPath) await writeFile(options.outputPath, text);
  else process.stdout.write(text);
  return EXIT_OK;
}
