import type { Issue, PageReport, Severity } from "../types.js";

/** Severity rank for ordering: high first, info last. */
export const SEVERITY_RANK: Record<Severity, number> = { high: 0, medium: 1, low: 2, info: 3 };

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Sorts issues in place by (severity rank, code, message). Stable across runs. */
export function sortIssues<T extends Issue & { url?: string | null }>(issues: T[]): T[] {
  return issues.sort((a, b) =>
    (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9)
    || compareStrings(a.code, b.code)
    || compareStrings(a.url ?? "", b.url ?? "")
    || compareStrings(a.message, b.message));
}

/** Sorts pages in place: the start page first, then by URL. */
export function sortPages(pages: PageReport[], startPage?: PageReport): PageReport[] {
  return pages.sort((a, b) => {
    if (a === startPage) return -1;
    if (b === startPage) return 1;
    return compareStrings(a.url, b.url) || compareStrings(a.finalUrl, b.finalUrl);
  });
}
