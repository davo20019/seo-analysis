import { writeFile } from "node:fs/promises";

import { collectIssueInstances, type Assessment, type IssueInstance } from "../assess/index.js";
import { SEVERITY_RANK } from "../assess/collect.js";
import { EXIT_OK } from "../cli/args.js";
import type { IssuesOptions } from "../cli/options.js";
import { toolInfo } from "../cli/version.js";
import { oneLine, quoted, relativeTo, SCHEMA_VERSION } from "../output/common.js";
import { md, mdUrl } from "../output/markdown.js";
import type { SiteReport } from "../types.js";
import { ignoredLine, loadIgnoreRules, mergeIgnored, type IgnoreSummary } from "../cli/ignore.js";
import { buildCsv, buildSarif } from "../output/sarif.js";
import { loadSavedReports, savedResults } from "./saved.js";

export interface IssueFilter {
  codes?: string[];
  url?: string | null;
  severity?: IssuesOptions["severity"];
  pillar?: string | null;
}

export interface IssueRow extends IssueInstance {
  site: string;
  title: string;
  fix: string;
  pillar: string;
  evidence: string | null;
  siteWide: boolean;
}

function urlMatches(url: string | null, filter: string, origin: string): boolean {
  if (url === null) return false;
  if (url === filter) return true;
  const rel = relativeTo(origin, url);
  return rel === filter || url.includes(filter);
}

/** Issue instances of one report, enriched with assessment data and filtered. */
export function selectIssues(report: SiteReport, assessment: Assessment, filter: IssueFilter): IssueRow[] {
  const byCode = new Map(assessment.findings.map((f) => [f.code, f]));
  const codes = filter.codes && filter.codes.length > 0 ? new Set(filter.codes.map((c) => c.toUpperCase())) : null;
  const min = filter.severity ? SEVERITY_RANK[filter.severity] : -1;
  return collectIssueInstances(report)
    .filter((i) => (codes ? codes.has(i.code) : true))
    .filter((i) => SEVERITY_RANK[i.severity] >= min)
    .filter((i) => (filter.url ? urlMatches(i.url, filter.url, assessment.origin) : true))
    .filter((i) => (filter.pillar ? byCode.get(i.code)?.pillar === filter.pillar : true))
    .map((i) => {
      const f = byCode.get(i.code);
      return {
        ...i,
        site: report.startUrl,
        title: f?.title ?? i.code,
        fix: f?.fix ?? i.recommendation,
        pillar: f?.pillar ?? "seo",
        evidence: f?.evidence ?? null,
        siteWide: Boolean(f?.siteWide),
      };
    })
    .sort(
      (a, b) =>
        SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] ||
        (a.code < b.code ? -1 : a.code > b.code ? 1 : 0) ||
        ((a.url ?? "") < (b.url ?? "") ? -1 : (a.url ?? "") > (b.url ?? "") ? 1 : 0),
    );
}

export function renderIssues(
  rows: IssueRow[],
  format: IssuesOptions["format"],
  filter: IssueFilter,
  ignored: IgnoreSummary | null = null,
): string {
  switch (format) {
    case "json":
      return JSON.stringify(
        { schemaVersion: SCHEMA_VERSION, tool: toolInfo(), filter, count: rows.length, ...(ignored ? { ignored } : {}), issues: rows },
        null,
        2,
      );
    case "ndjson": {
      const lines = rows.map((r) => JSON.stringify({ type: "issue", ...r }));
      if (ignored) lines.push(JSON.stringify({ type: "ignored", ...ignored }));
      return lines.join("\n");
    }
    case "csv":
      return buildCsv(rows);
    case "sarif":
      return JSON.stringify(buildSarif(rows, toolInfo(), { sites: [...new Set(rows.map((r) => r.site))], ignored }), null, 2);
    case "agent": {
      const out = [`ISSUES count=${rows.length}`];
      if (ignored) out.push(ignoredLine(ignored));
      let code = "";
      for (const r of rows) {
        if (r.code !== code) {
          code = r.code;
          out.push(`CODE ${r.code} severity=${r.severity} pillar=${r.pillar} evidence=${r.evidence ?? "uncataloged"}${r.siteWide ? " site_wide=yes" : ""}`);
          out.push(`  TITLE ${oneLine(r.title)}`);
          out.push(`  FIX ${oneLine(r.fix)}`);
        }
        out.push(`  AT ${r.url ?? "(site)"} ${quoted(r.message)}`);
      }
      out.push("END");
      return out.join("\n");
    }
    case "markdown": {
      const out = [`# Issues (${rows.length})`, "", ...(ignored ? [md(ignoredLine(ignored, "Ignored:")), ""] : []), "| Severity | Code | URL | Detail | Fix |", "|---|---|---|---|---|"];
      for (const r of rows) out.push(`| ${r.severity} | \`${r.code}\` | ${r.url ? mdUrl(r.url) : "site-wide"} | ${md(r.message)} | ${md(r.fix)} |`);
      return out.join("\n");
    }
    case "text": {
      const out: string[] = ignored ? [ignoredLine(ignored, "Ignored:")] : [];
      if (rows.length === 0) return [...out, "No matching issues."].join("\n");
      let code = "";
      for (const r of rows) {
        if (r.code !== code) {
          code = r.code;
          const n = rows.filter((x) => x.code === r.code).length;
          if (out.length) out.push("");
          out.push(`${r.code} [${r.severity}] ${n} instance(s): ${r.title}`);
          out.push(`  Fix: ${r.fix}`);
        }
        out.push(`  - ${r.url ?? "(site-wide)"}: ${r.message}`);
      }
      return out.join("\n");
    }
  }
}

export async function runIssues(options: IssuesOptions): Promise<number> {
  const saved = await loadSavedReports(options);
  const rules = await loadIgnoreRules(options);
  const filter: IssueFilter = { codes: options.codes, url: options.url, severity: options.severity, pillar: options.pillar };
  const results = savedResults(saved, rules);
  const rows = results.flatMap((r) => ("report" in r ? selectIssues(r.report, r.assessment, filter) : []));
  const ignored = mergeIgnored(results.map((r) => ("report" in r ? r.ignored : null)));
  if (ignored) process.stderr.write(`${ignoredLine(ignored)}\n`);
  const out = renderIssues(rows, options.format, filter, ignored);
  if (options.outputPath) {
    await writeFile(options.outputPath, `${out}\n`, "utf8");
    process.stderr.write(`Issues written to ${options.outputPath}\n`);
  } else {
    process.stdout.write(`${out}\n`);
  }
  process.stderr.write(`${rows.length} issue instance(s) from ${saved.map((s) => s.path).join(", ")}\n`);
  return EXIT_OK;
}
