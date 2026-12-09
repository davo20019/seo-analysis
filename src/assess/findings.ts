import type { PlatformId } from "../issues/catalog.js";
import type { Severity } from "../types.js";
import { compareStrings, SEVERITY_RANK } from "./collect.js";
import type { CatalogLookup, Finding, FindingMessage, IssueInstance, IssuePillar } from "./types.js";

/** Share of crawled HTML pages a same-message code must reach to collapse into one site-wide cause. */
export const SITE_WIDE_RATIO = 0.8;
/** Below this many HTML pages, "every page" is not evidence of a shared cause. */
export const SITE_WIDE_MIN_PAGES = 3;

/**
 * AEO extractability inputs (spec 4.2 B). The spec's SCHEMA_JSONLD_INVALID_JSON
 * is emitted as JSONLD_PARSE_ERROR.
 */
export const AEO_EXTRACT_CODES = new Set([
  "CONTENT_DATE_MISSING",
  "SCHEMA_DATE_INCONSISTENT",
  "CONTENT_BYLINE_MISSING",
  "ENTITY_ORG_SAMEAS_MISSING",
  "SITE_TRUST_PAGES_MISSING",
  "CONTENT_STRUCTURE_FLAT",
  "HTML_EXCEEDS_GOOGLEBOT_LIMIT",
  "JSONLD_PARSE_ERROR",
]);

function defaultPillar(code: string): IssuePillar {
  if (AEO_EXTRACT_CODES.has(code) || code.startsWith("AI_")) return "aeo";
  if (code.startsWith("A11Y_")) return "accessibility";
  if (code.startsWith("AGENT_")) return "agentic";
  return "seo";
}

function humanize(code: string): string {
  const s = code.toLowerCase().replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function mostCommon(values: string[]): string {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || compareStrings(a[0], b[0]))[0]?.[0] ?? "";
}

export function buildFindings(
  instances: IssueInstance[],
  htmlPages: string[],
  catalog: CatalogLookup,
  platform: PlatformId | null,
): Finding[] {
  const byCode = new Map<string, IssueInstance[]>();
  for (const i of instances) {
    const list = byCode.get(i.code);
    if (list) list.push(i);
    else byCode.set(i.code, [i]);
  }
  const htmlSet = new Set(htmlPages);

  const findings: Finding[] = [];
  for (const [code, list] of byCode) {
    const def = catalog(code);
    const bySeverity: Record<Severity, number> = { high: 0, medium: 0, low: 0, info: 0 };
    for (const i of list) bySeverity[i.severity] += 1;
    const pagesBySeverity: Record<Severity, number> = { high: 0, medium: 0, low: 0, info: 0 };
    for (const sev of Object.keys(pagesBySeverity) as Severity[]) {
      pagesBySeverity[sev] = new Set(list.filter((i) => i.severity === sev && i.url).map((i) => i.url)).size;
    }
    const severity = (["high", "medium", "low", "info"] as Severity[]).find((s) => bySeverity[s] > 0) ?? "info";
    const scope = list.some((i) => i.scope === "page") ? "page" : "site";
    const urls = [...new Set(list.flatMap((i) => (i.url ? [i.url] : [])))].sort(compareStrings);

    const msgMap = new Map<string, { count: number; urls: Set<string> }>();
    for (const i of list) {
      const m = msgMap.get(i.message) ?? { count: 0, urls: new Set<string>() };
      m.count += 1;
      if (i.url) m.urls.add(i.url);
      msgMap.set(i.message, m);
    }
    const messages: FindingMessage[] = [...msgMap.entries()]
      .map(([message, m]) => ({ message, count: m.count, urls: [...m.urls].sort(compareStrings) }))
      .sort((a, b) => b.count - a.count || compareStrings(a.message, b.message));

    const recommendation = mostCommon(list.map((i) => i.recommendation));
    const genericFix = def?.fix ?? recommendation;
    const platformText = platform && def?.platformFixes ? def.platformFixes[platform] : undefined;
    const platformFix = platform && platformText ? { platform, text: platformText } : null;

    // Site-wide collapse: same message on >= 80% of crawled HTML pages.
    let siteWide: Finding["siteWide"] = null;
    if (scope === "page" && htmlPages.length >= SITE_WIDE_MIN_PAGES) {
      const top = messages[0];
      const affectedHtml = top.urls.filter((u) => htmlSet.has(u));
      if (affectedHtml.length >= SITE_WIDE_MIN_PAGES && affectedHtml.length >= SITE_WIDE_RATIO * htmlPages.length) {
        const affectedSet = new Set(affectedHtml);
        siteWide = {
          htmlPages: htmlPages.length,
          affectedHtmlPages: affectedHtml.length,
          exceptions: htmlPages.filter((u) => !affectedSet.has(u)).sort(compareStrings),
          message: top.message,
        };
      }
    }

    findings.push({
      code,
      severity,
      bySeverity,
      pagesBySeverity,
      pillar: def?.pillar ?? defaultPillar(code),
      evidence: def?.evidence ?? null,
      cataloged: Boolean(def),
      title: def?.title ?? (messages.length === 1 ? messages[0].message : humanize(code)),
      why: def?.why ?? null,
      fix: platformFix?.text ?? genericFix,
      genericFix,
      platformFix,
      sources: [...(def?.sources ?? [])],
      scope,
      count: list.length,
      urls,
      messages,
      siteWide,
    });
  }

  return findings.sort(
    (a, b) =>
      SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] ||
      Math.max(b.urls.length, 1) - Math.max(a.urls.length, 1) ||
      compareStrings(a.code, b.code),
  );
}
