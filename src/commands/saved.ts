// Load reports for drill-down commands (issues, report, MCP tools) without
// recrawling: from a --format json output file, a persisted crawl file, or the
// newest persisted crawl for a URL.

import { readFile } from "node:fs/promises";

import { assessReport, type Assessment } from "../assess/index.js";
import { applyIgnoreRules, type IgnoreRule } from "../cli/ignore.js";
import { latestCrawlForUrl, type CrawlScope } from "../persist.js";
import type { SiteReport } from "../types.js";
import type { SiteResult } from "../output/common.js";

export interface SavedReport {
  report: SiteReport;
  scope: CrawlScope | null;
  /** Where it came from (file path). */
  path: string;
}

const META_KEYS = ["schemaVersion", "tool", "generatedAt", "options", "assessment", "crawlScope", "error"];

function isSiteReportLike(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && "pages" in v && "startUrl" in v && Array.isArray((v as { pages: unknown }).pages);
}

function strip(entry: Record<string, unknown>): { report: SiteReport; scope: CrawlScope | null } {
  const scope = (entry.crawlScope as CrawlScope | undefined) ?? null;
  const copy: Record<string, unknown> = { ...entry };
  for (const k of META_KEYS) delete copy[k];
  return { report: copy as unknown as SiteReport, scope };
}

/** Parse report JSON text (array of entries, single entry, or persisted crawl). */
export function parseSavedReports(text: string, path: string): SavedReport[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^﻿/, ""));
  } catch (err) {
    throw new Error(`${path} is not valid JSON: ${(err as Error).message}`);
  }
  const entries = Array.isArray(parsed) ? parsed : [parsed];
  const reports = entries.filter(isSiteReportLike).map((e) => ({ ...strip(e), path }));
  if (reports.length === 0) throw new Error(`${path} holds no seo-audit site report.`);
  return reports;
}

export async function loadSavedReports(source: { from: string | null; last: string | null }): Promise<SavedReport[]> {
  if (source.from) {
    let text: string;
    try {
      text = await readFile(source.from, "utf8");
    } catch (err) {
      throw new Error(`Could not read ${source.from}: ${(err as Error).message}`);
    }
    return parseSavedReports(text, source.from);
  }
  const url = source.last as string;
  const entry = await latestCrawlForUrl(url);
  if (!entry) {
    throw new Error(`No saved crawl for ${url}. Run \`seo-audit ${url}\` first (crawls are saved unless --no-persist).`);
  }
  return parseSavedReports(await readFile(entry.path, "utf8"), entry.path);
}

export function assessSaved(saved: SavedReport, report: SiteReport = saved.report): Assessment {
  return assessReport(report, {
    maxPages: saved.scope ? saved.scope.maxPages : null,
    render: saved.scope?.render ?? false,
  });
}

/** Saved reports with ignore rules applied (the saved files are not changed). */
export function savedResults(saved: SavedReport[], rules: IgnoreRule[] = []): SiteResult[] {
  return saved.map((s) => {
    const { report, ignored } = applyIgnoreRules(s.report, rules);
    return { url: s.report.startUrl, report, assessment: assessSaved(s, report), ...(ignored ? { ignored } : {}) };
  });
}
