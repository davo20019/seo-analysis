import type { CrawlScope } from "./persist.js";
import { diffCrawlScopes, normalizeStartUrl } from "./persist.js";
import type { Issue, Severity, SiteReport } from "./types.js";

export interface IssueDelta {
  code: string;
  oldCount: number;
  newCount: number;
}

export interface PageDelta {
  url: string;
  oldStatus: number | null;
  newStatus: number | null;
}

/**
 * One issue identity and how many instances of it appeared / disappeared.
 * Page issues are identified by (page URL, code); site-level infrastructure
 * issues by (code).
 */
export interface IssueInstanceDelta {
  scope: "page" | "site";
  /** Page final URL for page issues; null for site-level issues. */
  url: string | null;
  code: string;
  severity: Severity;
  /** Number of instances that are new (or resolved) for this identity. */
  count: number;
  /** True when the page was not crawled in the old report (page issues only). */
  onAddedPage?: boolean;
  /** True when the page was not crawled in the new report (page issues only). */
  onRemovedPage?: boolean;
}

export interface SeverityChange {
  new: number;
  resolved: number;
  persisting: number;
}

export interface DiffCoverage {
  oldPagesCrawled: number;
  newPagesCrawled: number;
  /** True when the reports record different start URLs or crawl scope options. */
  scopeChanged: boolean;
  /** Scope fields that differ (only when both reports carry a persisted scope). */
  scopeDifferences: string[];
  warnings: string[];
}

export interface SiteReportDiff {
  oldUrl: string;
  newUrl: string;
  coverage: DiffCoverage;
  pageSet: { added: string[]; removed: string[]; common: number };
  /** Issue instances, page + infrastructure, identified consistently. */
  issues: {
    new: IssueInstanceDelta[];
    resolved: IssueInstanceDelta[];
  };
  bySeverity: Record<Severity, SeverityChange>;
  /** Aggregate per-code instance counts (page + infrastructure). */
  issuesByCode: {
    new: IssueDelta[];
    resolved: IssueDelta[];
    increased: IssueDelta[];
    decreased: IssueDelta[];
    unchanged: IssueDelta[];
  };
  /** Net instance change per severity (new − resolved). */
  severityDelta: { high: number; medium: number; low: number };
  statusChanges: PageDelta[];
}

export interface DiffInputScopes {
  oldScope?: CrawlScope | null;
  newScope?: CrawlScope | null;
}

const SEVERITIES: Severity[] = ["high", "medium", "low", "info"];
const SEVERITY_RANK: Record<Severity, number> = { high: 3, medium: 2, low: 1, info: 0 };

interface IdentityBucket {
  scope: "page" | "site";
  url: string | null;
  code: string;
  issues: Issue[];
}

function identityKey(scope: "page" | "site", url: string | null, code: string): string {
  return `${scope}\u0000${url ?? ""}\u0000${code}`;
}

function bucketIssues(report: SiteReport): Map<string, IdentityBucket> {
  const map = new Map<string, IdentityBucket>();
  const add = (scope: "page" | "site", url: string | null, issue: Issue): void => {
    const key = identityKey(scope, url, issue.code);
    let bucket = map.get(key);
    if (!bucket) {
      bucket = { scope, url, code: issue.code, issues: [] };
      map.set(key, bucket);
    }
    bucket.issues.push(issue);
  };
  for (const page of report.pages ?? []) {
    for (const issue of page.issues ?? []) add("page", page.finalUrl, issue);
  }
  for (const issue of report.infrastructure?.issues ?? []) add("site", null, issue);
  return map;
}

function pageStatusMap(report: SiteReport): Map<string, number> {
  const map = new Map<string, number>();
  for (const page of report.pages ?? []) {
    map.set(page.finalUrl, page.status);
  }
  return map;
}

function safeNormalize(url: string): string {
  try {
    return normalizeStartUrl(url);
  } catch {
    return url;
  }
}

export function diffSiteReports(
  oldReport: SiteReport,
  newReport: SiteReport,
  scopes: DiffInputScopes = {},
): SiteReportDiff {
  const oldUrls = new Set((oldReport.pages ?? []).map((p) => p.finalUrl));
  const newUrls = new Set((newReport.pages ?? []).map((p) => p.finalUrl));
  const added = [...newUrls].filter((u) => !oldUrls.has(u)).sort();
  const removed = [...oldUrls].filter((u) => !newUrls.has(u)).sort();
  const common = [...oldUrls].filter((u) => newUrls.has(u)).length;

  // --- issue instances ---------------------------------------------------
  const oldBuckets = bucketIssues(oldReport);
  const newBuckets = bucketIssues(newReport);
  const allKeys = new Set([...oldBuckets.keys(), ...newBuckets.keys()]);

  const newInstances: IssueInstanceDelta[] = [];
  const resolvedInstances: IssueInstanceDelta[] = [];
  const bySeverity: Record<Severity, SeverityChange> = {
    high: { new: 0, resolved: 0, persisting: 0 },
    medium: { new: 0, resolved: 0, persisting: 0 },
    low: { new: 0, resolved: 0, persisting: 0 },
    info: { new: 0, resolved: 0, persisting: 0 },
  };
  const codeCounts = new Map<string, { oldCount: number; newCount: number }>();

  for (const key of allKeys) {
    const o = oldBuckets.get(key);
    const n = newBuckets.get(key);
    const ref = (n ?? o) as IdentityBucket;
    const oldCount = o?.issues.length ?? 0;
    const newCount = n?.issues.length ?? 0;

    const cc = codeCounts.get(ref.code) ?? { oldCount: 0, newCount: 0 };
    cc.oldCount += oldCount;
    cc.newCount += newCount;
    codeCounts.set(ref.code, cc);

    const persisting = Math.min(oldCount, newCount);
    if (persisting > 0 && n) bySeverity[n.issues[0].severity].persisting += persisting;

    if (newCount > oldCount && n) {
      const severity = n.issues[0].severity;
      const count = newCount - oldCount;
      bySeverity[severity].new += count;
      newInstances.push({
        scope: ref.scope,
        url: ref.url,
        code: ref.code,
        severity,
        count,
        ...(ref.scope === "page" && ref.url !== null && !oldUrls.has(ref.url) ? { onAddedPage: true } : {}),
      });
    } else if (oldCount > newCount && o) {
      const severity = o.issues[0].severity;
      const count = oldCount - newCount;
      bySeverity[severity].resolved += count;
      resolvedInstances.push({
        scope: ref.scope,
        url: ref.url,
        code: ref.code,
        severity,
        count,
        ...(ref.scope === "page" && ref.url !== null && !newUrls.has(ref.url) ? { onRemovedPage: true } : {}),
      });
    }
  }

  const byInstance = (a: IssueInstanceDelta, b: IssueInstanceDelta): number =>
    SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] ||
    a.code.localeCompare(b.code) ||
    (a.url ?? "").localeCompare(b.url ?? "");
  newInstances.sort(byInstance);
  resolvedInstances.sort(byInstance);

  const newCodes: IssueDelta[] = [];
  const resolvedCodes: IssueDelta[] = [];
  const increased: IssueDelta[] = [];
  const decreased: IssueDelta[] = [];
  const unchanged: IssueDelta[] = [];
  for (const [code, { oldCount, newCount }] of codeCounts) {
    const delta: IssueDelta = { code, oldCount, newCount };
    if (oldCount === 0 && newCount > 0) newCodes.push(delta);
    else if (oldCount > 0 && newCount === 0) resolvedCodes.push(delta);
    else if (newCount > oldCount) increased.push(delta);
    else if (newCount < oldCount) decreased.push(delta);
    else unchanged.push(delta);
  }
  const sortByCode = (a: IssueDelta, b: IssueDelta) => a.code.localeCompare(b.code);
  for (const list of [newCodes, resolvedCodes, increased, decreased, unchanged]) list.sort(sortByCode);

  // --- status codes ------------------------------------------------------
  const oldStatuses = pageStatusMap(oldReport);
  const newStatuses = pageStatusMap(newReport);
  const statusChanges: PageDelta[] = [];
  for (const url of oldUrls) {
    if (!newUrls.has(url)) continue;
    const oldStatus = oldStatuses.get(url) ?? null;
    const newStatus = newStatuses.get(url) ?? null;
    if (oldStatus !== newStatus) {
      statusChanges.push({ url, oldStatus, newStatus });
    }
  }
  statusChanges.sort((a, b) => a.url.localeCompare(b.url));

  // --- coverage / scope --------------------------------------------------
  const oldPagesCrawled = oldReport.summary?.crawledPages ?? oldUrls.size;
  const newPagesCrawled = newReport.summary?.crawledPages ?? newUrls.size;
  const warnings: string[] = [];
  let scopeChanged = false;
  let scopeDifferences: string[] = [];

  if (safeNormalize(oldReport.startUrl) !== safeNormalize(newReport.startUrl)) {
    scopeChanged = true;
    warnings.push(`Start URLs differ (${oldReport.startUrl} vs ${newReport.startUrl}); the crawls cover different scopes.`);
  }
  if (scopes.oldScope && scopes.newScope) {
    scopeDifferences = diffCrawlScopes(scopes.oldScope, scopes.newScope).filter((k) => k !== "startUrl");
    if (scopeDifferences.length > 0) {
      scopeChanged = true;
      warnings.push(
        `Crawl scope options differ (${scopeDifferences.join(", ")}); new/resolved counts may reflect coverage, not site changes.`,
      );
    }
  }
  if (added.length > 0 || removed.length > 0) {
    warnings.push(
      `Page coverage differs (${oldPagesCrawled} → ${newPagesCrawled} pages crawled; ${added.length} added, ${removed.length} removed). ` +
      `Issues on pages crawled only once count as new/resolved.`,
    );
  }

  return {
    oldUrl: oldReport.startUrl,
    newUrl: newReport.startUrl,
    coverage: { oldPagesCrawled, newPagesCrawled, scopeChanged, scopeDifferences, warnings },
    pageSet: { added, removed, common },
    issues: { new: newInstances, resolved: resolvedInstances },
    bySeverity,
    issuesByCode: { new: newCodes, resolved: resolvedCodes, increased, decreased, unchanged },
    severityDelta: {
      high: bySeverity.high.new - bySeverity.high.resolved,
      medium: bySeverity.medium.new - bySeverity.medium.resolved,
      low: bySeverity.low.new - bySeverity.low.resolved,
    },
    statusChanges,
  };
}

/** Severities at or above `severity` (high ≥ medium ≥ low). */
export function severitiesAtOrAbove(severity: Severity): Severity[] {
  return SEVERITIES.filter((s) => SEVERITY_RANK[s] >= SEVERITY_RANK[severity]);
}

/**
 * Severities that trip `--fail-on <severity>`. `info` never counts: info
 * findings are context (opt-outs, optional files), not defects.
 */
export function failOnSeverities(severity: Severity): Severity[] {
  return severitiesAtOrAbove(severity).filter((s) => s !== "info");
}

/** Number of new issue instances at `severity` or above (never counting info). */
export function countNewAtOrAbove(diff: SiteReportDiff, severity: Severity): number {
  return failOnSeverities(severity).reduce((sum, s) => sum + diff.bySeverity[s].new, 0);
}

const LIST_LIMIT = 50;

function describeInstance(d: IssueInstanceDelta): string {
  const where = d.scope === "site" ? "(site-wide)" : (d.url as string);
  const times = d.count > 1 ? ` ×${d.count}` : "";
  const note = d.onAddedPage ? " [page newly crawled]" : d.onRemovedPage ? " [page not crawled]" : "";
  return `[${d.severity}] ${d.code}${times} — ${where}${note}`;
}

export function renderDiffText(diff: SiteReportDiff): string {
  const lines: string[] = [];
  lines.push(`Diff: ${diff.oldUrl} → ${diff.newUrl}`);
  lines.push(
    `Pages crawled: ${diff.coverage.oldPagesCrawled} → ${diff.coverage.newPagesCrawled} ` +
    `(added ${diff.pageSet.added.length}, removed ${diff.pageSet.removed.length}, common ${diff.pageSet.common})`,
  );
  lines.push("Issue instances (new / resolved / persisting):");
  for (const s of SEVERITIES) {
    const c = diff.bySeverity[s];
    lines.push(`  ${`${s}:`.padEnd(8)} +${c.new} / -${c.resolved} / ${c.persisting}`);
  }
  for (const w of diff.coverage.warnings) lines.push(`Warning: ${w}`);
  lines.push("");

  const hasRegressions = diff.issues.new.length > 0 || diff.statusChanges.some((s) => regressed(s));
  const hasChanges =
    hasRegressions ||
    diff.issues.resolved.length > 0 ||
    diff.statusChanges.length > 0 ||
    diff.pageSet.added.length > 0 ||
    diff.pageSet.removed.length > 0;

  if (!hasChanges) {
    lines.push("No regressions and no improvements — reports are equivalent.");
    return lines.join("\n");
  }

  if (!hasRegressions) {
    lines.push("No regressions.");
    lines.push("");
  }

  if (diff.issues.new.length > 0) {
    const total = diff.issues.new.reduce((n, d) => n + d.count, 0);
    lines.push(`New issues (${total}):`);
    for (const d of diff.issues.new.slice(0, LIST_LIMIT)) lines.push(`  - ${describeInstance(d)}`);
    if (diff.issues.new.length > LIST_LIMIT) lines.push(`  ... and ${diff.issues.new.length - LIST_LIMIT} more`);
    lines.push("");
  }

  if (diff.issues.resolved.length > 0) {
    const total = diff.issues.resolved.reduce((n, d) => n + d.count, 0);
    lines.push(`Resolved issues (${total}):`);
    for (const d of diff.issues.resolved.slice(0, LIST_LIMIT)) lines.push(`  + ${describeInstance(d)}`);
    if (diff.issues.resolved.length > LIST_LIMIT) lines.push(`  ... and ${diff.issues.resolved.length - LIST_LIMIT} more`);
    lines.push("");
  }

  if (diff.statusChanges.length > 0) {
    lines.push(`Status code changes (${diff.statusChanges.length}):`);
    for (const s of diff.statusChanges) lines.push(`  ${regressed(s) ? "-" : "+"} ${s.url}: ${s.oldStatus} → ${s.newStatus}`);
    lines.push("");
  }

  if (diff.pageSet.added.length > 0) {
    lines.push(`Pages added (${diff.pageSet.added.length}):`);
    for (const u of diff.pageSet.added.slice(0, 20)) lines.push(`  + ${u}`);
    if (diff.pageSet.added.length > 20) lines.push(`  ... and ${diff.pageSet.added.length - 20} more`);
    lines.push("");
  }

  if (diff.pageSet.removed.length > 0) {
    lines.push(`Pages removed (${diff.pageSet.removed.length}):`);
    for (const u of diff.pageSet.removed.slice(0, 20)) lines.push(`  - ${u}`);
    if (diff.pageSet.removed.length > 20) lines.push(`  ... and ${diff.pageSet.removed.length - 20} more`);
    lines.push("");
  }

  return lines.join("\n").trimEnd();
}

function regressed(s: PageDelta): boolean {
  if (s.oldStatus == null || s.newStatus == null) return false;
  return s.oldStatus < 400 && s.newStatus >= 400;
}

export function renderDiffJson(diff: SiteReportDiff): string {
  return JSON.stringify(diff, null, 2);
}

export interface FailOnDecision {
  shouldFail: boolean;
  reason: string;
  /** New issue instances at `severity` or above. */
  delta: number;
}

/**
 * Regression gate: fail when NEW issue instances at `severity` or above
 * appeared since `previous`. Pre-existing issues never fail the gate.
 */
export function evaluateFailOn(
  current: SiteReport,
  previous: SiteReport | null,
  severity: Severity,
  scopes: DiffInputScopes = {},
): FailOnDecision {
  if (!previous) {
    return {
      shouldFail: false,
      reason: "No prior crawl found; skipping regression check.",
      delta: 0,
    };
  }
  return evaluateFailOnDiff(diffSiteReports(previous, current, scopes), severity);
}

export function evaluateFailOnDiff(diff: SiteReportDiff, severity: Severity): FailOnDecision {
  const delta = countNewAtOrAbove(diff, severity);
  const label = severity === "high" ? "high" : `${severity}-or-higher`;
  if (delta > 0) {
    return {
      shouldFail: true,
      reason: `${delta} new ${label}-severity issue instance(s) since the previous crawl.`,
      delta,
    };
  }
  return {
    shouldFail: false,
    reason: `No new ${label}-severity issues.`,
    delta,
  };
}
