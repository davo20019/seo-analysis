import { DEFAULT_LIGHTHOUSE_PAGE_COUNT } from "../crawl/util.js";
import { DEFAULT_GSC_INSPECT_PAGES, MAX_GSC_INSPECT_PAGES } from "../enrichment/gsc-inspect.js";
import {
  AUDIT_FORMATS,
  bool,
  int,
  LOG_FORMATS,
  list,
  OUTPUT_FORMATS,
  parseWithTable,
  PILLARS,
  REPORT_FORMATS,
  SEVERITIES,
  str,
  UsageError,
  type AuditFormat,
  type FailOnSeverity,
  type LogFormat,
  type OptionTable,
  type OutputFormat,
  type ParsedValue,
  type Pillar,
  type ReportFormat,
} from "./args.js";
import { parseIgnoreRule, type IgnoreInput } from "./ignore.js";
import { resolveRequestHeaders, urlHasCredentials } from "./request-headers.js";

export type RenderMode = "off" | "on" | "auto";

/** --ignore / --config / --no-ignore (see src/cli/ignore.ts). */
export type IgnoreOptions = IgnoreInput;

export interface AuditOptions extends IgnoreOptions {
  /** Always true since v0.9 (agent readiness is on by default); `--agent-readiness` is accepted for compatibility. */
  agentReadiness: boolean;
  concurrency: number | null;
  crux: boolean;
  debug: boolean;
  gsc: boolean;
  gscProperty: string | null;
  gscDays: number | null;
  gscServiceAccountKeyFile: string | null;
  /** --gsc-inspect: Google's URL Inspection verdict for the most important pages. */
  gscInspect: boolean;
  /** --gsc-inspect-pages (1-2000). */
  gscInspectPages: number;
  ga4: boolean;
  ga4Property: string | null;
  ga4Days: number | null;
  ga4ServiceAccountKeyFile: string | null;
  excludePathPatterns: string[];
  extract: string | null;
  extractFile: string | null;
  format: AuditFormat;
  fullSitemap: boolean;
  htmlReportPath: string | null;
  includePathPatterns: string[];
  lighthouse: boolean;
  lighthousePages: number;
  noContentDedup: boolean;
  noLinkGraph: boolean;
  noPersist: boolean;
  noProgress: boolean;
  maxPages: number;
  outputPath: string | null;
  pdfReportPath: string | null;
  keywords: string[];
  keywordFile: string | null;
  extractTerms: boolean;
  topTerms: number;
  fromDirectory: string | null;
  /** True when pages are rendered from the start (--render). */
  render: boolean;
  /** off (--no-render) | on (--render) | auto (default: static crawl, then render if pages look client-rendered). */
  renderMode: RenderMode;
  /** --device: crawl as a phone (default, like Google's mobile-first indexing) or a desktop browser. */
  device: "mobile" | "desktop";
  renderTimeoutMs: number | null;
  includeBodyText: boolean;
  hardMaxPages: number | null;
  maxBodyBytes: number | null;
  gscMaxRows: number | null;
  experimental: boolean;
  /** --no-probes: skip the default origin probes (soft-404 baseline, well-known endpoints, markdown negotiation). */
  noProbes: boolean;
  /** --probe-ai-user-agents: opt-in requests that identify as AI crawlers (AGENT_EDGE_BLOCKS_AI_UA). */
  probeAiUserAgents: boolean;
  retries: number;
  sampleSitemap: boolean;
  seedSitemap: boolean;
  timeoutMs: number;
  urls: string[];
  /** --urls-file <path|->: audit exactly the listed URLs (one per line) as one site. */
  urlsFile: string | null;
  userAgent: string | null;
  /** --header / --basic-auth (and SEO_AUDIT_HEADERS / SEO_AUDIT_BASIC_AUTH). Secret: never echo the values. */
  requestHeaders: Record<string, string> | null;
  failOnSeverity: FailOnSeverity | null;
}

export interface DiffOptions extends IgnoreOptions {
  debug: boolean;
  format: OutputFormat;
  outputPath: string | null;
  failOnSeverity: FailOnSeverity | null;
  /** `diff <url>`: compare the two most recent persisted crawls. */
  autoUrl: string | null;
  /** `diff <old.json> <new.json>`. */
  oldPath: string | null;
  newPath: string | null;
}

export interface LogsOptions {
  debug: boolean;
  path: string;
  site: string;
  /** Input log format (--log-format; --format <logfmt> is the deprecated spelling). */
  logFormat: LogFormat;
  outputFormat: OutputFormat;
  verifyBots: boolean;
  verifyConcurrency: number | null;
  since: string | null;
  until: string | null;
  /** Deprecation notes to print on stderr. */
  deprecations: string[];
  outputPath: string | null;
  htmlReportPath: string | null;
  pdfReportPath: string | null;
  noProgress: boolean;
  failOnSeverity: FailOnSeverity | null;
}

export interface SavedCrawlSource {
  /** Report JSON (seo-audit --format json output, or a persisted crawl file). */
  from: string | null;
  /** Use the newest persisted crawl for this URL. */
  last: string | null;
}

export interface IssuesOptions extends SavedCrawlSource, IgnoreOptions {
  debug: boolean;
  codes: string[];
  url: string | null;
  severity: FailOnSeverity | "info" | null;
  pillar: Pillar | null;
  format: AuditFormat;
  outputPath: string | null;
}

export interface RecheckOptions extends SavedCrawlSource, IgnoreOptions {
  debug: boolean;
  urls: string[];
  codes: string[];
  maxPages: number;
  userAgent: string | null;
  /** --header / --basic-auth (and env); secret. */
  requestHeaders: Record<string, string> | null;
  format: OutputFormat;
  outputPath: string | null;
}

export interface ReportOptions extends SavedCrawlSource, IgnoreOptions {
  debug: boolean;
  format: ReportFormat;
  outputPath: string | null;
}

export type Command =
  | { kind: "help" }
  | { kind: "issues"; options: IssuesOptions }
  | { kind: "explain"; code: string; format: OutputFormat }
  | { kind: "codes"; format: OutputFormat; pillar: Pillar | null }
  | { kind: "report"; options: ReportOptions }
  | { kind: "mcp"; debug: boolean }
  | { kind: "version" }
  | { kind: "gsc-setup"; url: string | undefined; debug: boolean }
  | { kind: "audit"; options: AuditOptions }
  | { kind: "diff"; options: DiffOptions }
  | { kind: "logs"; options: LogsOptions }
  | { kind: "recheck"; options: RecheckOptions };

// ---------------------------------------------------------------------------
// Option tables. One per subcommand; every flag a subcommand accepts is here.
// ---------------------------------------------------------------------------

const COMMON: OptionTable = {
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
  debug: { type: "boolean" },
};

const OUTPUT: OptionTable = {
  json: { type: "boolean" },
  format: { type: "string", choices: OUTPUT_FORMATS },
  output: { type: "string" },
  "fail-on": { type: "string", choices: SEVERITIES },
};

const IGNORE: OptionTable = {
  ignore: { type: "string", multiple: true },
  config: { type: "string" },
  "no-ignore": { type: "boolean" },
};

const REQUEST_AUTH: OptionTable = {
  header: { type: "string", multiple: true },
  "basic-auth": { type: "string" },
};

export const AUDIT_TABLE: OptionTable = {
  ...COMMON,
  ...OUTPUT,
  ...IGNORE,
  ...REQUEST_AUTH,
  format: { type: "string", choices: AUDIT_FORMATS },
  "urls-file": { type: "string" },
  "max-pages": { type: "string", int: { min: 1, max: 1_000_000 } },
  "full-sitemap": { type: "boolean" },
  "sample-sitemap": { type: "boolean" },
  "timeout-ms": { type: "string", int: { min: 1, max: 600_000 } },
  concurrency: { type: "string", int: { min: 1, max: 256 } },
  retries: { type: "string", int: { min: 0, max: 20 } },
  "include-path": { type: "string", multiple: true },
  "exclude-path": { type: "string", multiple: true },
  "no-sitemap-seed": { type: "boolean" },
  lighthouse: { type: "boolean" },
  "lighthouse-pages": { type: "string", int: { min: 1, max: 100 } },
  crux: { type: "boolean" },
  "agent-readiness": { type: "boolean" },
  gsc: { type: "boolean" },
  "gsc-property": { type: "string" },
  "gsc-days": { type: "string", int: { min: 1, max: 486 } },
  "gsc-service-account-key-file": { type: "string" },
  "gsc-setup": { type: "boolean" },
  "gsc-inspect": { type: "boolean" },
  "gsc-inspect-pages": { type: "string", int: { min: 1, max: MAX_GSC_INSPECT_PAGES } },
  ga4: { type: "boolean" },
  "ga4-property": { type: "string" },
  "ga4-days": { type: "string", int: { min: 1, max: 3650 } },
  "ga4-service-account-key-file": { type: "string" },
  render: { type: "boolean" },
  "no-render": { type: "boolean" },
  device: { type: "string", choices: ["mobile", "desktop"] },
  // Internal: `--render auto` / `--render=auto` are rewritten to this before parsing.
  "render-mode": { type: "string", choices: ["auto"] },
  "include-body-text": { type: "boolean" },
  "hard-max-pages": { type: "string", int: { min: 1, max: 10_000_000 } },
  "max-body-bytes": { type: "string", int: { min: 1024, max: 1_000_000_000 } },
  "gsc-max-rows": { type: "string", int: { min: 1, max: 10_000_000 } },
  experimental: { type: "boolean" },
  "no-probes": { type: "boolean" },
  "probe-ai-user-agents": { type: "boolean" },
  "render-timeout-ms": { type: "string", int: { min: 100, max: 600_000 } },
  keyword: { type: "string", multiple: true },
  "keyword-file": { type: "string" },
  "extract-terms": { type: "boolean" },
  "top-terms": { type: "string", int: { min: 1, max: 1000 } },
  "from-directory": { type: "string" },
  extract: { type: "string" },
  "extract-file": { type: "string" },
  "no-progress": { type: "boolean" },
  "no-persist": { type: "boolean" },
  "no-content-dedup": { type: "boolean" },
  "no-link-graph": { type: "boolean" },
  "html-report": { type: "string" },
  "pdf-report": { type: "string" },
  "user-agent": { type: "string" },
};

export const DIFF_TABLE: OptionTable = {
  ...COMMON,
  ...OUTPUT,
  ...IGNORE,
  format: { type: "string", choices: ["text", "json"] },
};

const LOGS_FORMAT_CHOICES = [...new Set<string>([...LOG_FORMATS, ...OUTPUT_FORMATS])];

export const LOGS_TABLE: OptionTable = {
  ...COMMON,
  site: { type: "string" },
  "log-format": { type: "string", choices: LOG_FORMATS },
  // Output format. For one version a log format here still selects the input (deprecated).
  format: { type: "string", choices: LOGS_FORMAT_CHOICES },
  "no-verify-bots": { type: "boolean" },
  "verify-concurrency": { type: "string", int: { min: 1, max: 1024 } },
  since: { type: "string" },
  until: { type: "string" },
  json: { type: "boolean" },
  output: { type: "string" },
  "html-report": { type: "string" },
  "pdf-report": { type: "string" },
  "no-progress": { type: "boolean" },
  "fail-on": { type: "string", choices: SEVERITIES },
};

const SAVED: OptionTable = {
  from: { type: "string" },
  last: { type: "string" },
};

export const ISSUES_TABLE: OptionTable = {
  ...COMMON,
  ...SAVED,
  ...IGNORE,
  json: { type: "boolean" },
  format: { type: "string", choices: AUDIT_FORMATS },
  output: { type: "string" },
  code: { type: "string", multiple: true },
  url: { type: "string" },
  severity: { type: "string", choices: [...SEVERITIES, "info"] },
  pillar: { type: "string", choices: PILLARS },
};

export const RECHECK_TABLE: OptionTable = {
  ...COMMON,
  ...SAVED,
  ...IGNORE,
  ...REQUEST_AUTH,
  json: { type: "boolean" },
  format: { type: "string", choices: OUTPUT_FORMATS },
  output: { type: "string" },
  code: { type: "string", multiple: true },
  url: { type: "string", multiple: true },
  "max-pages": { type: "string", int: { min: 1, max: 500 } },
  "user-agent": { type: "string" },
};

export const REPORT_TABLE: OptionTable = {
  ...COMMON,
  ...SAVED,
  ...IGNORE,
  json: { type: "boolean" },
  format: { type: "string", choices: REPORT_FORMATS },
  output: { type: "string" },
};

export const CATALOG_TABLE: OptionTable = {
  ...COMMON,
  json: { type: "boolean" },
  format: { type: "string", choices: ["text", "json"] },
  pillar: { type: "string", choices: PILLARS },
};

export const MCP_TABLE: OptionTable = { ...COMMON };

// ---------------------------------------------------------------------------

export function isHttpUrl(s: string): boolean {
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

function validatePatterns(patterns: string[], flag: string): void {
  for (const pattern of patterns) {
    try {
      new RegExp(pattern);
    } catch (error) {
      const message = error instanceof Error ? error.message : "unknown regex error";
      throw new UsageError(`Invalid ${flag} pattern "${pattern}": ${message}`);
    }
  }
}

function outputFormat<F extends string = OutputFormat>(values: Record<string, ParsedValue>): F | "json" | "text" {
  const explicit = str(values, "format") as F | null;
  if (bool(values, "json")) {
    if (explicit && explicit !== "json") {
      throw new UsageError(`--json conflicts with --format ${explicit}.`);
    }
    return "json";
  }
  return explicit ?? "text";
}

function failOn(values: Record<string, ParsedValue>): FailOnSeverity | null {
  return str(values, "fail-on") as FailOnSeverity | null;
}

/** --ignore rules are validated here (bad regex = usage error); the config file is read when the command runs. */
function ignoreOptions(values: Record<string, ParsedValue>): IgnoreOptions {
  const ignore = list(values, "ignore");
  const configPath = str(values, "config");
  const noIgnore = bool(values, "no-ignore");
  if (noIgnore && (ignore.length > 0 || configPath)) {
    throw new UsageError("--no-ignore cannot be combined with --ignore or --config.");
  }
  for (const rule of ignore) parseIgnoreRule(rule, "--ignore");
  return { ignore, configPath, noIgnore };
}

function requestHeaders(values: Record<string, ParsedValue>, env: Record<string, string | undefined>): Record<string, string> | null {
  return resolveRequestHeaders({ headers: list(values, "header"), basicAuth: str(values, "basic-auth") }, env);
}

export function parseCommandLine(argv: string[], env: Record<string, string | undefined> = process.env): Command {
  const sub = argv[0];
  if (sub === "diff") return parseDiff(argv.slice(1));
  if (sub === "logs") return parseLogs(argv.slice(1));
  if (sub === "issues") return parseIssues(argv.slice(1));
  if (sub === "recheck") return parseRecheck(argv.slice(1), env);
  if (sub === "explain") return parseExplain(argv.slice(1));
  if (sub === "codes") return parseCodes(argv.slice(1));
  if (sub === "report") return parseReport(argv.slice(1));
  if (sub === "mcp") return parseMcp(argv.slice(1));
  return parseAudit(argv, env);
}

function savedSource(values: Record<string, ParsedValue>, positionals: string[], command: string): SavedCrawlSource {
  const from = str(values, "from");
  const last = str(values, "last");
  if (positionals.length > 0) {
    throw new UsageError(`${command} takes no positional arguments (got "${positionals.join(" ")}"); use --from <report.json> or --last <url>.`);
  }
  if (from && last) throw new UsageError(`${command}: use --from or --last, not both.`);
  if (!from && !last) throw new UsageError(`${command} needs a saved crawl: --from <report.json> or --last <url>.`);
  if (last && !isHttpUrl(last)) throw new UsageError(`--last must be an http(s) URL (got "${last}").`);
  return { from, last };
}

function parseIssues(argv: string[]): Command {
  const { values, positionals } = parseWithTable(argv, ISSUES_TABLE);
  const early = helpOrVersion(values);
  if (early) return early;
  return {
    kind: "issues",
    options: {
      ...savedSource(values, positionals, "issues"),
      ...ignoreOptions(values),
      debug: bool(values, "debug"),
      codes: list(values, "code").map((c) => c.toUpperCase()),
      url: str(values, "url"),
      severity: str(values, "severity") as IssuesOptions["severity"],
      pillar: str(values, "pillar") as Pillar | null,
      format: outputFormat<AuditFormat>(values),
      outputPath: str(values, "output"),
    },
  };
}

function parseRecheck(argv: string[], env: Record<string, string | undefined>): Command {
  const { values, positionals } = parseWithTable(argv, RECHECK_TABLE);
  const early = helpOrVersion(values);
  if (early) return early;
  // `recheck <url>` is shorthand for `recheck --last <url>`.
  const lastFromPositional = positionals.length === 1 && isHttpUrl(positionals[0]) && !str(values, "from") && !str(values, "last");
  const source = lastFromPositional
    ? { from: null, last: positionals[0] }
    : savedSource(values, positionals, "recheck");
  return {
    kind: "recheck",
    options: {
      ...source,
      ...ignoreOptions(values),
      debug: bool(values, "debug"),
      urls: list(values, "url"),
      codes: list(values, "code").map((c) => c.toUpperCase()),
      maxPages: int(values, "max-pages") ?? 25,
      userAgent: str(values, "user-agent"),
      requestHeaders: requestHeaders(values, env),
      format: outputFormat(values),
      outputPath: str(values, "output"),
    },
  };
}

function catalogFormat(values: Record<string, ParsedValue>): OutputFormat {
  return outputFormat(values) === "json" ? "json" : "text";
}

function parseExplain(argv: string[]): Command {
  const { values, positionals } = parseWithTable(argv, CATALOG_TABLE);
  const early = helpOrVersion(values);
  if (early) return early;
  if (positionals.length !== 1) throw new UsageError("explain takes exactly one issue code, e.g. seo-audit explain TITLE_MISSING.");
  return { kind: "explain", code: positionals[0].toUpperCase(), format: catalogFormat(values) };
}

function parseCodes(argv: string[]): Command {
  const { values, positionals } = parseWithTable(argv, CATALOG_TABLE);
  const early = helpOrVersion(values);
  if (early) return early;
  if (positionals.length > 0) throw new UsageError(`codes takes no positional arguments (got "${positionals.join(" ")}").`);
  return { kind: "codes", format: catalogFormat(values), pillar: str(values, "pillar") as Pillar | null };
}

function parseReport(argv: string[]): Command {
  const { values, positionals } = parseWithTable(argv, REPORT_TABLE);
  const early = helpOrVersion(values);
  if (early) return early;
  const source = savedSource(values, positionals, "report");
  const explicit = str(values, "format") as ReportFormat | null;
  if (bool(values, "json") && explicit && explicit !== "json") throw new UsageError(`--json conflicts with --format ${explicit}.`);
  const format: ReportFormat = bool(values, "json") ? "json" : (explicit ?? "markdown");
  const outputPath = str(values, "output");
  if (format === "pdf" && !outputPath) throw new UsageError("--format pdf needs --output <file.pdf> (PDF is binary).");
  return { kind: "report", options: { ...source, ...ignoreOptions(values), debug: bool(values, "debug"), format, outputPath } };
}

function parseMcp(argv: string[]): Command {
  const { values, positionals } = parseWithTable(argv, MCP_TABLE);
  const early = helpOrVersion(values);
  if (early) return early;
  if (positionals.length > 0) throw new UsageError(`mcp takes no arguments (got "${positionals.join(" ")}"); it speaks MCP over stdio.`);
  return { kind: "mcp", debug: bool(values, "debug") };
}

/** `--render auto` / `--render=auto` become `--render-mode=auto` (parseArgs booleans can't take values). */
function normalizeRenderFlag(argv: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--") {
      out.push(...argv.slice(i));
      break;
    }
    if (a === "--render" && argv[i + 1] === "auto") {
      out.push("--render-mode=auto");
      i += 1;
    } else if (a === "--render=auto") {
      out.push("--render-mode=auto");
    } else {
      out.push(a);
    }
  }
  return out;
}

function helpOrVersion(values: Record<string, ParsedValue>): Command | null {
  if (bool(values, "help")) return { kind: "help" };
  if (bool(values, "version")) return { kind: "version" };
  return null;
}

function parseDiff(argv: string[]): Command {
  const { values, positionals } = parseWithTable(argv, DIFF_TABLE);
  const early = helpOrVersion(values);
  if (early) return early;

  const base = {
    ...ignoreOptions(values),
    debug: bool(values, "debug"),
    format: outputFormat(values),
    outputPath: str(values, "output"),
    failOnSeverity: failOn(values),
  };

  if (positionals.length === 1 && isHttpUrl(positionals[0])) {
    return { kind: "diff", options: { ...base, autoUrl: positionals[0], oldPath: null, newPath: null } };
  }
  if (positionals.length === 2) {
    return {
      kind: "diff",
      options: { ...base, autoUrl: null, oldPath: positionals[0], newPath: positionals[1] },
    };
  }
  throw new UsageError("diff requires either <url> or <old.json> <new.json>.");
}

function parseLogs(argv: string[]): Command {
  const { values, positionals } = parseWithTable(argv, LOGS_TABLE);
  const early = helpOrVersion(values);
  if (early) return early;

  if (positionals.length === 0) {
    throw new UsageError("logs requires a log file path (use - for stdin): seo-audit logs <path|-> --site <url>.");
  }
  if (positionals.length > 1) {
    throw new UsageError(`logs takes exactly one log path (got ${positionals.length}: ${positionals.join(" ")}).`);
  }
  const site = str(values, "site");
  if (site === null) {
    throw new UsageError("--site <url> is required for `seo-audit logs`.");
  }
  if (!isHttpUrl(site)) {
    throw new UsageError(`--site must be an http(s) URL (got "${site}").`);
  }

  const deprecations: string[] = [];
  let logFormat = str(values, "log-format") as LogFormat | null;
  const formatValue = str(values, "format");
  let output: OutputFormat | null = null;
  if (formatValue !== null) {
    if ((LOG_FORMATS as readonly string[]).includes(formatValue)) {
      if (logFormat !== null) {
        throw new UsageError(`--format ${formatValue} conflicts with --log-format ${logFormat}; use --format for the output format.`);
      }
      logFormat = formatValue as LogFormat;
      deprecations.push(
        `--format ${formatValue} selects the input log format for one more version; use --log-format ${formatValue}. --format now selects the output format (text, json, agent, markdown, ndjson).`,
      );
    } else {
      output = formatValue as OutputFormat;
    }
  }
  if (bool(values, "json")) {
    if (output !== null && output !== "json") throw new UsageError(`--json conflicts with --format ${output}.`);
    output = "json";
  }

  return {
    kind: "logs",
    options: {
      debug: bool(values, "debug"),
      path: positionals[0],
      site,
      logFormat: logFormat ?? "auto",
      outputFormat: output ?? "text",
      verifyBots: !bool(values, "no-verify-bots"),
      verifyConcurrency: int(values, "verify-concurrency"),
      since: str(values, "since"),
      until: str(values, "until"),
      deprecations,
      outputPath: str(values, "output"),
      htmlReportPath: str(values, "html-report"),
      pdfReportPath: str(values, "pdf-report"),
      noProgress: bool(values, "no-progress"),
      failOnSeverity: failOn(values),
    },
  };
}

function parseAudit(argv: string[], env: Record<string, string | undefined>): Command {
  const { values, positionals } = parseWithTable(normalizeRenderFlag(argv), AUDIT_TABLE);
  const early = helpOrVersion(values);
  if (early) return early;

  if (bool(values, "gsc-setup")) {
    // Setup wizard short-circuits before crawl validation; URL is optional.
    return { kind: "gsc-setup", url: positionals[0], debug: bool(values, "debug") };
  }

  const options: AuditOptions = {
    ...ignoreOptions(values),
    agentReadiness: true,
    concurrency: int(values, "concurrency"),
    crux: bool(values, "crux"),
    debug: bool(values, "debug"),
    gsc: bool(values, "gsc"),
    gscProperty: str(values, "gsc-property"),
    gscDays: int(values, "gsc-days"),
    gscServiceAccountKeyFile: str(values, "gsc-service-account-key-file"),
    gscInspect: bool(values, "gsc-inspect"),
    gscInspectPages: int(values, "gsc-inspect-pages") ?? DEFAULT_GSC_INSPECT_PAGES,
    ga4: bool(values, "ga4"),
    ga4Property: str(values, "ga4-property"),
    ga4Days: int(values, "ga4-days"),
    ga4ServiceAccountKeyFile: str(values, "ga4-service-account-key-file"),
    excludePathPatterns: list(values, "exclude-path"),
    extract: str(values, "extract"),
    extractFile: str(values, "extract-file"),
    format: outputFormat<AuditFormat>(values),
    fullSitemap: bool(values, "full-sitemap"),
    htmlReportPath: str(values, "html-report"),
    includePathPatterns: list(values, "include-path"),
    lighthouse: bool(values, "lighthouse"),
    lighthousePages: int(values, "lighthouse-pages") ?? DEFAULT_LIGHTHOUSE_PAGE_COUNT,
    noContentDedup: bool(values, "no-content-dedup"),
    noLinkGraph: bool(values, "no-link-graph"),
    noPersist: bool(values, "no-persist"),
    noProgress: bool(values, "no-progress"),
    maxPages: int(values, "max-pages") ?? 10,
    outputPath: str(values, "output"),
    pdfReportPath: str(values, "pdf-report"),
    keywords: list(values, "keyword"),
    keywordFile: str(values, "keyword-file"),
    extractTerms: bool(values, "extract-terms"),
    topTerms: int(values, "top-terms") ?? 20,
    fromDirectory: str(values, "from-directory"),
    render: bool(values, "render"),
    // Default: static crawl, re-crawled with rendering only when pages look client-rendered.
    renderMode: bool(values, "no-render")
      ? "off"
      : str(values, "render-mode") === "auto" ? "auto" : bool(values, "render") ? "on" : "auto",
    device: (str(values, "device") as "mobile" | "desktop" | null) ?? "mobile",
    renderTimeoutMs: int(values, "render-timeout-ms"),
    includeBodyText: bool(values, "include-body-text"),
    hardMaxPages: int(values, "hard-max-pages"),
    maxBodyBytes: int(values, "max-body-bytes"),
    gscMaxRows: int(values, "gsc-max-rows"),
    experimental: bool(values, "experimental"),
    noProbes: bool(values, "no-probes"),
    probeAiUserAgents: bool(values, "probe-ai-user-agents"),
    retries: int(values, "retries") ?? 2,
    sampleSitemap: bool(values, "sample-sitemap"),
    seedSitemap: !bool(values, "no-sitemap-seed"),
    timeoutMs: int(values, "timeout-ms") ?? 10_000,
    urls: positionals,
    urlsFile: str(values, "urls-file"),
    userAgent: str(values, "user-agent"),
    requestHeaders: requestHeaders(values, env),
    failOnSeverity: failOn(values),
  };

  if (options.urlsFile !== null) {
    if (options.urls.length > 0) throw new UsageError("Use --urls-file or URL arguments, not both.");
    if (options.fromDirectory) throw new UsageError("--urls-file cannot be combined with --from-directory.");
    if (options.fullSitemap || options.sampleSitemap) {
      throw new UsageError("--urls-file audits exactly the listed URLs; drop --full-sitemap / --sample-sitemap.");
    }
  } else if (options.fromDirectory) {
    if (options.keywords.length === 0 && !options.keywordFile && !options.extractTerms) {
      throw new UsageError("Use --from-directory with --keyword, --keyword-file, or --extract-terms.");
    }
  } else if (options.urls.length === 0) {
    throw new UsageError("Provide at least one website URL to analyze.");
  } else {
    for (const url of options.urls) {
      if (!isHttpUrl(url)) {
        throw new UsageError(`Not an http(s) URL: "${url}" (include the scheme, e.g. https://${url}).`);
      }
      if (urlHasCredentials(url)) {
        throw new UsageError("Put credentials in --basic-auth or SEO_AUDIT_BASIC_AUTH, not in the URL (the URL is printed in reports).");
      }
    }
  }
  if (options.requestHeaders && options.lighthouse) {
    throw new UsageError("--lighthouse cannot be combined with --header / --basic-auth: Lighthouse would send the headers to every host the page loads.");
  }

  if (options.fullSitemap && options.sampleSitemap) {
    throw new UsageError("--sample-sitemap cannot be combined with --full-sitemap.");
  }
  if (options.sampleSitemap && !options.seedSitemap) {
    throw new UsageError("--sample-sitemap cannot be combined with --no-sitemap-seed.");
  }
  if (options.extract !== null && options.extractFile !== null) {
    throw new UsageError("Use --extract or --extract-file, not both.");
  }
  if (options.pdfReportPath && options.urls.length > 1) {
    throw new UsageError(`--pdf-report requires exactly one URL (got ${options.urls.length}).`);
  }

  if (bool(values, "no-render") && (bool(values, "render") || str(values, "render-mode") === "auto")) {
    throw new UsageError("--no-render cannot be combined with --render.");
  }
  if (options.noProbes && options.probeAiUserAgents) {
    throw new UsageError("--probe-ai-user-agents cannot be combined with --no-probes.");
  }

  validatePatterns(options.includePathPatterns, "--include-path");
  validatePatterns(options.excludePathPatterns, "--exclude-path");

  return { kind: "audit", options };
}
