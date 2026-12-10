// Issue suppression / baseline: --ignore CODE, --ignore CODE@<url-regex> and
// `.seo-audit.json` ({ "ignore": [...] }). Ignored instances leave findings,
// scores and --fail-on, but are always counted in the output (IGNORED line,
// `ignored` field) so nothing disappears silently. Saved crawls keep every
// instance; rules are applied when a report is rendered or gated.

import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { buildSummary } from "../crawl/site-checks.js";
import { getIssueDefinition, ISSUE_CATALOG } from "../issues/catalog.js";
import type { Issue, PageReport, SiteReport } from "../types.js";
import { UsageError } from "./args.js";

/** Read from the current directory unless --config names another file. */
export const IGNORE_CONFIG_FILE = ".seo-audit.json";

export interface IgnoreRule {
  /** Upper-case code; a trailing `*` matches every code with that prefix. */
  code: string;
  /** Tested (unanchored) against the page URL; site-level findings use the site's start URL. */
  pattern: RegExp | null;
  /** The rule as written, e.g. `TITLE_TOO_LONG@/blog/`. */
  raw: string;
  /** `--ignore`, `ignore` (MCP) or the config file path. */
  source: string;
}

/** CLI/MCP inputs for ignore rules. */
export interface IgnoreInput {
  ignore: string[];
  /** --config <path>; null = `.seo-audit.json` in the current directory when it exists. */
  configPath: string | null;
  /** --no-ignore: apply no rules at all. */
  noIgnore: boolean;
}

export interface IgnoreSummary {
  /** Ignored issue instances. */
  instances: number;
  /** Ignored instances per code. */
  codes: Record<string, number>;
  /** Every rule in effect, as written. */
  rules: string[];
  /** Where the rules came from. */
  sources: string[];
}

const CODE_RE = /^[A-Z0-9_]+\*?$/;

export function parseIgnoreRule(raw: string, source: string): IgnoreRule {
  const text = raw.trim();
  const at = text.indexOf("@");
  const code = (at === -1 ? text : text.slice(0, at)).trim().toUpperCase();
  const patternText = at === -1 ? null : text.slice(at + 1);
  if (!CODE_RE.test(code) || code === "*") {
    throw new UsageError(`${source}: "${raw}" is not an ignore rule (CODE or CODE@<url-regex>).`);
  }
  let pattern: RegExp | null = null;
  if (patternText !== null) {
    if (patternText === "") throw new UsageError(`${source}: "${raw}" has an empty URL pattern after "@".`);
    try {
      pattern = new RegExp(patternText);
    } catch (error) {
      throw new UsageError(`${source}: invalid URL regex in "${raw}": ${(error as Error).message}`);
    }
  }
  return { code, pattern, raw: text, source };
}

/** Codes in the rules that match nothing in the catalog (likely typos). */
export function unknownRuleCodes(rules: IgnoreRule[]): string[] {
  const out = new Set<string>();
  for (const r of rules) {
    if (r.code.endsWith("*")) {
      const prefix = r.code.slice(0, -1);
      if (![...ISSUE_CATALOG.keys()].some((c) => c.startsWith(prefix))) out.add(r.code);
    } else if (!getIssueDefinition(r.code)) {
      out.add(r.code);
    }
  }
  return [...out].sort();
}

async function readConfigRules(path: string, explicit: boolean): Promise<IgnoreRule[] | null> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (!explicit && (error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new UsageError(`Could not read config ${path}: ${(error as Error).message}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^﻿/, ""));
  } catch (error) {
    throw new UsageError(`Config ${path} is not valid JSON: ${(error as Error).message}`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new UsageError(`Config ${path} must be a JSON object like { "ignore": ["CODE", "CODE@url-regex"] }.`);
  }
  const ignore = (parsed as Record<string, unknown>).ignore;
  if (ignore === undefined) return [];
  if (!Array.isArray(ignore) || !ignore.every((x) => typeof x === "string")) {
    throw new UsageError(`Config ${path}: "ignore" must be an array of strings.`);
  }
  return ignore.map((r) => parseIgnoreRule(r, path));
}

/**
 * Rules from the config file (or `.seo-audit.json` in `cwd` when present) plus
 * the --ignore / MCP `ignore` values. Unknown codes produce a warning on stderr.
 */
export async function loadIgnoreRules(
  input: IgnoreInput,
  opts: { cwd?: string; flagSource?: string; warn?: (message: string) => void } = {},
): Promise<IgnoreRule[]> {
  if (input.noIgnore) return [];
  const cwd = opts.cwd ?? process.cwd();
  const explicit = input.configPath !== null;
  const configPath = input.configPath ?? join(cwd, IGNORE_CONFIG_FILE);
  const fromConfig = (await readConfigRules(configPath, explicit)) ?? [];
  const configLabel = explicit ? input.configPath! : IGNORE_CONFIG_FILE;
  const rules = [
    ...fromConfig.map((r) => ({ ...r, source: configLabel })),
    ...input.ignore.map((r) => parseIgnoreRule(r, opts.flagSource ?? "--ignore")),
  ];
  const unknown = unknownRuleCodes(rules);
  if (unknown.length > 0) {
    (opts.warn ?? ((m) => process.stderr.write(`${m}\n`)))(
      `Warning: ignore rule(s) name unknown issue code(s): ${unknown.join(", ")} (see \`seo-audit codes\`).`,
    );
  }
  return rules;
}

export function ruleMatches(rule: IgnoreRule, code: string, url: string): boolean {
  const codeOk = rule.code.endsWith("*") ? code.startsWith(rule.code.slice(0, -1)) : code === rule.code;
  if (!codeOk) return false;
  if (!rule.pattern) return true;
  rule.pattern.lastIndex = 0;
  return rule.pattern.test(url);
}

/**
 * The report without ignored instances (page, infrastructure and agent
 * readiness issues; summary totals recounted), plus what was ignored. The
 * input report is not modified. With no rules, returns the same report.
 */
export function applyIgnoreRules(report: SiteReport, rules: IgnoreRule[]): { report: SiteReport; ignored: IgnoreSummary | null } {
  if (rules.length === 0) return { report, ignored: null };
  const codes: Record<string, number> = {};
  let instances = 0;
  const keep = (issue: Issue, url: string): boolean => {
    if (!rules.some((r) => ruleMatches(r, issue.code, url))) return true;
    codes[issue.code] = (codes[issue.code] ?? 0) + 1;
    instances += 1;
    return false;
  };
  const pages: PageReport[] = (report.pages ?? []).map((p) => ({ ...p, issues: (p.issues ?? []).filter((i) => keep(i, p.finalUrl)) }));
  const siteUrl = report.startUrl;
  const infrastructure = report.infrastructure
    ? { ...report.infrastructure, issues: (report.infrastructure.issues ?? []).filter((i) => keep(i, siteUrl)) }
    : report.infrastructure;
  // Agent readiness repeats some infrastructure codes; count each site-level instance once.
  const infraKeys = new Set((report.infrastructure?.issues ?? []).map((i) => `${i.code}\u0000${i.message}`));
  const agentReadiness = report.agentReadiness
    ? {
        ...report.agentReadiness,
        issues: report.agentReadiness.issues.filter((i) =>
          infraKeys.has(`${i.code}\u0000${i.message}`) ? !rules.some((r) => ruleMatches(r, i.code, siteUrl)) : keep(i, siteUrl),
        ),
      }
    : report.agentReadiness;
  const summary = report.summary
    ? (() => {
        const recount = buildSummary(pages, infrastructure, report.summary.duplicateTitles ?? [], report.summary.duplicateMetaDescriptions ?? []);
        const priority = report.summary.priorityIssues?.filter((e) => !rules.some((r) => ruleMatches(r, e.code, e.url)));
        return {
          ...report.summary,
          issueTotals: recount.issueTotals,
          topIssues: recount.topIssues,
          ...(priority ? { priorityIssues: priority } : {}),
        };
      })()
    : report.summary;
  const filtered: SiteReport = {
    ...report,
    pages,
    infrastructure,
    summary,
    ...(agentReadiness ? { agentReadiness } : {}),
  };
  const sources = [...new Set(rules.map((r) => r.source))];
  return { report: filtered, ignored: { instances, codes: sortKeys(codes), rules: rules.map((r) => r.raw), sources } };
}

function sortKeys(obj: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(obj).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** `IGNORED 3 instances across 2 codes (.seo-audit.json, --ignore): A=2 B=1` */
export function ignoredLine(s: IgnoreSummary, tag = "IGNORED"): string {
  const n = Object.keys(s.codes).length;
  const per = Object.entries(s.codes).map(([c, k]) => `${c}=${k}`).join(" ");
  return `${tag} ${s.instances} instance${s.instances === 1 ? "" : "s"} across ${n} code${n === 1 ? "" : "s"} (${s.sources.join(", ")}; ${s.rules.length} rule${s.rules.length === 1 ? "" : "s"})${per ? `: ${per}` : ""}`;
}

/** Combine per-site summaries (issues command over several reports). */
export function mergeIgnored(list: Array<IgnoreSummary | null | undefined>): IgnoreSummary | null {
  const present = list.filter((x): x is IgnoreSummary => Boolean(x));
  if (present.length === 0) return null;
  const codes: Record<string, number> = {};
  for (const s of present) for (const [c, n] of Object.entries(s.codes)) codes[c] = (codes[c] ?? 0) + n;
  return {
    instances: present.reduce((n, s) => n + s.instances, 0),
    codes: sortKeys(codes),
    rules: present[0].rules,
    sources: present[0].sources,
  };
}
