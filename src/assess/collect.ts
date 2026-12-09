import type { Issue, Severity, SiteReport } from "../types.js";
import type { IssueInstance } from "./types.js";

export const SEVERITY_RANK: Record<Severity, number> = { high: 3, medium: 2, low: 1, info: 0 };
export const SEVERITIES_DESC: Severity[] = ["high", "medium", "low", "info"];

function siteKey(i: Issue): string {
  return `${i.code}\u0000${i.message}`;
}

function pick(i: Issue): Pick<IssueInstance, "code" | "severity" | "message" | "recommendation"> {
  return { code: i.code, severity: i.severity, message: i.message, recommendation: i.recommendation };
}

/**
 * Every issue instance in a report: page issues (in crawl order), then
 * infrastructure issues, then agent-readiness issues that are not already
 * listed as infrastructure issues.
 */
export function collectIssueInstances(report: SiteReport): IssueInstance[] {
  const out: IssueInstance[] = [];
  for (const page of report.pages ?? []) {
    for (const issue of page.issues ?? []) {
      out.push({ ...pick(issue), scope: "page", url: page.finalUrl, source: "page" });
    }
  }
  const seen = new Set<string>();
  for (const issue of report.infrastructure?.issues ?? []) {
    seen.add(siteKey(issue));
    out.push({ ...pick(issue), scope: "site", url: null, source: "infrastructure" });
  }
  for (const issue of report.agentReadiness?.issues ?? []) {
    if (seen.has(siteKey(issue))) continue;
    seen.add(siteKey(issue));
    out.push({ ...pick(issue), scope: "site", url: null, source: "agentReadiness" });
  }
  return out;
}

/** Crawled pages that returned HTML successfully. */
export function htmlPageUrls(report: SiteReport): string[] {
  return (report.pages ?? [])
    .filter((p) => p.status >= 200 && p.status < 300 && (p.contentType === null || /html/i.test(p.contentType)))
    .map((p) => p.finalUrl);
}

/** Locale-independent string comparison (stable across machines). */
export function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
