import {
  bool,
  int,
  LOG_FORMATS,
  list,
  OUTPUT_FORMATS,
  parseWithTable,
  SEVERITIES,
  str,
  UsageError,
  type FailOnSeverity,
  type LogFormat,
  type OptionTable,
  type OutputFormat,
  type ParsedValue,
} from "./args.js";

export interface AuditOptions {
  agentReadiness: boolean;
  concurrency: number | null;
  crux: boolean;
  debug: boolean;
  gsc: boolean;
  gscProperty: string | null;
  gscDays: number | null;
  gscServiceAccountKeyFile: string | null;
  ga4: boolean;
  ga4Property: string | null;
  ga4Days: number | null;
  ga4ServiceAccountKeyFile: string | null;
  excludePathPatterns: string[];
  extract: string | null;
  extractFile: string | null;
  format: OutputFormat;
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
  render: boolean;
  renderTimeoutMs: number | null;
  retries: number;
  sampleSitemap: boolean;
  seedSitemap: boolean;
  timeoutMs: number;
  urls: string[];
  userAgent: string | null;
  failOnSeverity: FailOnSeverity | null;
}

export interface DiffOptions {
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
  format: LogFormat;
  verifyBots: boolean;
  since: string | null;
  until: string | null;
  json: boolean;
  outputPath: string | null;
  htmlReportPath: string | null;
  pdfReportPath: string | null;
  noProgress: boolean;
  failOnSeverity: FailOnSeverity | null;
}

export type Command =
  | { kind: "help" }
  | { kind: "version" }
  | { kind: "gsc-setup"; url: string | undefined; debug: boolean }
  | { kind: "audit"; options: AuditOptions }
  | { kind: "diff"; options: DiffOptions }
  | { kind: "logs"; options: LogsOptions };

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

export const AUDIT_TABLE: OptionTable = {
  ...COMMON,
  ...OUTPUT,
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
  ga4: { type: "boolean" },
  "ga4-property": { type: "string" },
  "ga4-days": { type: "string", int: { min: 1, max: 3650 } },
  "ga4-service-account-key-file": { type: "string" },
  render: { type: "boolean" },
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
};

export const LOGS_TABLE: OptionTable = {
  ...COMMON,
  site: { type: "string" },
  // NOTE: for `logs`, --format selects the *input* log format (historical).
  format: { type: "string", choices: LOG_FORMATS },
  "no-verify-bots": { type: "boolean" },
  since: { type: "string" },
  until: { type: "string" },
  json: { type: "boolean" },
  output: { type: "string" },
  "html-report": { type: "string" },
  "pdf-report": { type: "string" },
  "no-progress": { type: "boolean" },
  "fail-on": { type: "string", choices: SEVERITIES },
};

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

function outputFormat(values: Record<string, ParsedValue>): OutputFormat {
  const explicit = str(values, "format") as OutputFormat | null;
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

export function parseCommandLine(argv: string[]): Command {
  const sub = argv[0];
  if (sub === "diff") return parseDiff(argv.slice(1));
  if (sub === "logs") return parseLogs(argv.slice(1));
  return parseAudit(argv);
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

  return {
    kind: "logs",
    options: {
      debug: bool(values, "debug"),
      path: positionals[0],
      site,
      format: (str(values, "format") as LogFormat | null) ?? "auto",
      verifyBots: !bool(values, "no-verify-bots"),
      since: str(values, "since"),
      until: str(values, "until"),
      json: bool(values, "json"),
      outputPath: str(values, "output"),
      htmlReportPath: str(values, "html-report"),
      pdfReportPath: str(values, "pdf-report"),
      noProgress: bool(values, "no-progress"),
      failOnSeverity: failOn(values),
    },
  };
}

function parseAudit(argv: string[]): Command {
  const { values, positionals } = parseWithTable(argv, AUDIT_TABLE);
  const early = helpOrVersion(values);
  if (early) return early;

  if (bool(values, "gsc-setup")) {
    // Setup wizard short-circuits before crawl validation; URL is optional.
    return { kind: "gsc-setup", url: positionals[0], debug: bool(values, "debug") };
  }

  const options: AuditOptions = {
    agentReadiness: bool(values, "agent-readiness"),
    concurrency: int(values, "concurrency"),
    crux: bool(values, "crux"),
    debug: bool(values, "debug"),
    gsc: bool(values, "gsc"),
    gscProperty: str(values, "gsc-property"),
    gscDays: int(values, "gsc-days"),
    gscServiceAccountKeyFile: str(values, "gsc-service-account-key-file"),
    ga4: bool(values, "ga4"),
    ga4Property: str(values, "ga4-property"),
    ga4Days: int(values, "ga4-days"),
    ga4ServiceAccountKeyFile: str(values, "ga4-service-account-key-file"),
    excludePathPatterns: list(values, "exclude-path"),
    extract: str(values, "extract"),
    extractFile: str(values, "extract-file"),
    format: outputFormat(values),
    fullSitemap: bool(values, "full-sitemap"),
    htmlReportPath: str(values, "html-report"),
    includePathPatterns: list(values, "include-path"),
    lighthouse: bool(values, "lighthouse"),
    lighthousePages: int(values, "lighthouse-pages") ?? 1,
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
    renderTimeoutMs: int(values, "render-timeout-ms"),
    retries: int(values, "retries") ?? 2,
    sampleSitemap: bool(values, "sample-sitemap"),
    seedSitemap: !bool(values, "no-sitemap-seed"),
    timeoutMs: int(values, "timeout-ms") ?? 10_000,
    urls: positionals,
    userAgent: str(values, "user-agent"),
    failOnSeverity: failOn(values),
  };

  if (options.fromDirectory) {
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
    }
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

  validatePatterns(options.includePathPatterns, "--include-path");
  validatePatterns(options.excludePathPatterns, "--exclude-path");

  return { kind: "audit", options };
}
