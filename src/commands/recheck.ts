import { stat, writeFile } from "node:fs/promises";

import { analyzeSite } from "../analyzer.js";
import { EXIT_OK } from "../cli/args.js";
import { applyIgnoreRules, ignoredLine, loadIgnoreRules, type IgnoreRule, type IgnoreSummary } from "../cli/ignore.js";
import type { RecheckOptions } from "../cli/options.js";
import { compareRecheck, pickRecheckUrls, renderRecheckAgent, renderRecheckText, type RecheckResult } from "../recheck.js";
import type { AnalyzeOptions, SiteReport } from "../types.js";
import { loadSavedReports } from "./saved.js";

export interface RecheckDeps {
  analyze?: (url: string, options: AnalyzeOptions) => Promise<SiteReport>;
}

/** Recheck result plus what ignore rules left out (saved crawl's count). */
export type RecheckOutcome = RecheckResult & { ignored?: IgnoreSummary };

/** Re-audit a few pages of the newest saved crawl and compare. Nothing is persisted. */
export async function recheckSaved(
  saved: { report: SiteReport; render: boolean; savedAt?: string | null },
  opts: {
    urls: string[];
    codes: string[];
    maxPages: number;
    userAgent?: string | null;
    requestHeaders?: Record<string, string> | null;
    rules?: IgnoreRule[];
  },
  deps: RecheckDeps = {},
): Promise<RecheckOutcome> {
  const rules = opts.rules ?? [];
  const before = applyIgnoreRules(saved.report, rules);
  const withIgnored = (r: RecheckResult): RecheckOutcome => (before.ignored ? { ...r, ignored: before.ignored } : r);
  const urls = pickRecheckUrls(before.report, { urls: opts.urls, codes: opts.codes, max: opts.maxPages });
  if (urls.length === 0) {
    return withIgnored(compareRecheck(before.report, before.report, [], saved.savedAt ?? null));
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
    ...(opts.requestHeaders ? { requestHeaders: opts.requestHeaders } : {}),
  });
  const after = applyIgnoreRules(fresh, rules);
  return withIgnored(compareRecheck(before.report, after.report, urls, saved.savedAt ?? null));
}

/** Agent/text rendering with the IGNORED line first when rules were in effect. */
export function renderRecheck(result: RecheckOutcome, format: "agent" | "text" | "json"): string {
  if (format === "json") return JSON.stringify(result, null, 2) + "\n";
  const body = format === "agent" ? renderRecheckAgent(result) : renderRecheckText(result);
  return result.ignored ? `${ignoredLine(result.ignored, format === "agent" ? "IGNORED" : "Ignored:")}\n${body}` : body;
}

export async function runRecheck(options: RecheckOptions, deps: RecheckDeps = {}): Promise<number> {
  const [saved] = await loadSavedReports(options);
  const rules = await loadIgnoreRules(options);
  const result = await recheckSaved(
    {
      report: saved.report,
      render: saved.scope?.render ?? false,
      savedAt: await stat(saved.path).then((st) => st.mtime.toISOString(), () => null),
    },
    {
      urls: options.urls,
      codes: options.codes,
      maxPages: options.maxPages,
      userAgent: options.userAgent,
      requestHeaders: options.requestHeaders,
      rules,
    },
    deps,
  );
  const text = renderRecheck(result, options.format === "json" ? "json" : options.format === "agent" ? "agent" : "text");
  if (options.outputPath) await writeFile(options.outputPath, text);
  else process.stdout.write(text);
  return EXIT_OK;
}
