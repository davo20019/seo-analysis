// `--format sarif` (SARIF 2.1.0) and `--format csv`: one record per issue
// instance, for code-scanning dashboards (github/codeql-action/upload-sarif)
// and spreadsheets.

import { createHash } from "node:crypto";

import { collectIssueInstances } from "../assess/index.js";
import { compareStrings, SEVERITY_RANK } from "../assess/collect.js";
import { mergeIgnored, type IgnoreSummary } from "../cli/ignore.js";
import { getIssueDefinition } from "../issues/catalog.js";
import type { Severity } from "../types.js";
import { isOk, type OutputContext, type SiteResult, type ToolInfo } from "./common.js";

/** One issue instance, flattened. `IssueRow` (issues command) fits this shape. */
export interface FlatIssue {
  site: string;
  code: string;
  severity: Severity;
  pillar: string;
  scope: "page" | "site";
  /** Page URL; null for site-level instances. */
  url: string | null;
  message: string;
  title: string;
  fix: string;
}

export function flattenResults(results: SiteResult[]): FlatIssue[] {
  const out: FlatIssue[] = [];
  for (const r of results) {
    if (!isOk(r)) continue;
    const byCode = new Map(r.assessment.findings.map((f) => [f.code, f]));
    for (const i of collectIssueInstances(r.report)) {
      const f = byCode.get(i.code);
      out.push({
        site: r.report.startUrl,
        code: i.code,
        severity: i.severity,
        pillar: f?.pillar ?? "seo",
        scope: i.scope,
        url: i.url,
        message: i.message,
        title: f?.title ?? i.code,
        fix: f?.fix ?? i.recommendation,
      });
    }
  }
  return out.sort(
    (a, b) =>
      SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] ||
      compareStrings(a.code, b.code) ||
      compareStrings(a.site, b.site) ||
      compareStrings(a.url ?? "", b.url ?? "") ||
      compareStrings(a.message, b.message),
  );
}

// ---------------------------------------------------------------------------
// SARIF 2.1.0
// ---------------------------------------------------------------------------

export const SARIF_SCHEMA = "https://json.schemastore.org/sarif-2.1.0.json";
export const SARIF_VERSION = "2.1.0";
const INFORMATION_URI = "https://github.com/davo20019/seo-analysis";

export type SarifLevel = "error" | "warning" | "note";

export function sarifLevel(severity: Severity): SarifLevel {
  return severity === "high" ? "error" : severity === "medium" ? "warning" : "note";
}

function fingerprint(i: FlatIssue): string {
  return createHash("sha256").update(`${i.code}\u0000${i.url ?? i.site}\u0000${i.message}`).digest("hex").slice(0, 32);
}

/**
 * One run for the whole invocation (GitHub code scanning rejects several runs
 * from the same tool and category). One rule per issue code; one result per
 * instance, located at the page URL (site-level findings at the start URL).
 */
export function buildSarif(
  issues: FlatIssue[],
  tool: ToolInfo,
  extra: { sites?: string[]; ignored?: IgnoreSummary | null } = {},
): Record<string, unknown> {
  const codes = [...new Set(issues.map((i) => i.code))].sort(compareStrings);
  const ruleIndex = new Map(codes.map((c, idx) => [c, idx]));
  const rules = codes.map((code) => {
    const def = getIssueDefinition(code);
    const sample = issues.find((i) => i.code === code)!;
    const title = def?.title ?? sample.title;
    const fix = sample.fix || def?.fix || "";
    return {
      id: code,
      name: code,
      shortDescription: { text: title },
      ...(def?.why ? { fullDescription: { text: def.why } } : {}),
      help: { text: fix },
      ...(def?.sources?.[0] ? { helpUri: def.sources[0] } : {}),
      defaultConfiguration: { level: sarifLevel(def?.severity ?? sample.severity) },
      properties: {
        tags: ["seo-audit", def?.pillar ?? sample.pillar],
        ...(def ? { evidence: def.evidence } : {}),
      },
    };
  });
  const results = issues.map((i) => ({
    ruleId: i.code,
    ruleIndex: ruleIndex.get(i.code)!,
    level: sarifLevel(i.severity),
    message: { text: i.message },
    locations: [{ physicalLocation: { artifactLocation: { uri: i.url ?? i.site } } }],
    partialFingerprints: { "seoAuditInstance/v1": fingerprint(i) },
    properties: { severity: i.severity, scope: i.scope, site: i.site },
  }));
  return {
    $schema: SARIF_SCHEMA,
    version: SARIF_VERSION,
    runs: [
      {
        tool: { driver: { name: tool.name, version: tool.version, semanticVersion: tool.version, informationUri: INFORMATION_URI, rules } },
        results,
        columnKind: "unicodeCodePoints",
        properties: {
          ...(extra.sites ? { sites: extra.sites } : {}),
          ...(extra.ignored ? { ignored: extra.ignored } : {}),
        },
      },
    ],
  };
}

export function renderSarif(results: SiteResult[], ctx: OutputContext): string {
  const ok = results.filter(isOk);
  const ignored = mergeIgnored(ok.map((r) => r.ignored));
  return JSON.stringify(buildSarif(flattenResults(results), ctx.tool, { sites: results.map((r) => r.url), ignored }), null, 2);
}

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

export const CSV_COLUMNS = ["code", "severity", "pillar", "url", "message", "scope", "site"] as const;

/** RFC 4180 cell; text cells that a spreadsheet would run as a formula get a leading quote. */
export function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function buildCsv(issues: FlatIssue[]): string {
  const lines = [CSV_COLUMNS.join(",")];
  for (const i of issues) {
    lines.push([i.code, i.severity, i.pillar, i.url ?? "", i.message, i.scope, i.site].map(csvCell).join(","));
  }
  return lines.join("\r\n");
}

export function renderCsv(results: SiteResult[]): string {
  return buildCsv(flattenResults(results));
}
