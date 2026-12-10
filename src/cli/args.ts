import { parseArgs as nodeParseArgs } from "node:util";

/**
 * Stable process exit codes. Documented in --help; scripts and agents rely on them.
 */
export const EXIT_OK = 0;
/** --fail-on tripped (all outputs are written before exiting). */
export const EXIT_FAILURE = 1;
/** Bad flags / arguments. Nothing was crawled. */
export const EXIT_USAGE = 2;
/** Runtime failure: a site could not be audited, network/IO error, missing optional dependency, unreadable input file. */
export const EXIT_RUNTIME = 3;

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

export const SEVERITIES = ["high", "medium", "low"] as const;
export type FailOnSeverity = (typeof SEVERITIES)[number];

/**
 * Output formats for commands that print a report. Add a value here (and a
 * renderer in the command) to support a new format; `--json` stays an alias
 * for `--format json`.
 */
export const OUTPUT_FORMATS = ["text", "json", "agent", "markdown", "ndjson"] as const;
export type OutputFormat = (typeof OUTPUT_FORMATS)[number];

/** One record per issue instance: CSV rows or SARIF 2.1.0 results (audit, issues, report). */
export const ISSUE_EXPORT_FORMATS = ["csv", "sarif"] as const;

/** Formats for `seo-audit <url>` and `seo-audit issues`. */
export const AUDIT_FORMATS = [...OUTPUT_FORMATS, ...ISSUE_EXPORT_FORMATS] as const;
export type AuditFormat = (typeof AUDIT_FORMATS)[number];

/** Formats `seo-audit report` can re-render a saved crawl into. */
export const REPORT_FORMATS = [...OUTPUT_FORMATS, ...ISSUE_EXPORT_FORMATS, "html", "pdf"] as const;
export type ReportFormat = (typeof REPORT_FORMATS)[number];

export const PILLARS = ["seo", "aeo", "agentic", "performance", "accessibility", "security"] as const;
export type Pillar = (typeof PILLARS)[number];

export const LOG_FORMATS = ["auto", "combined", "json", "cloudflare", "fastly"] as const;
export type LogFormat = (typeof LOG_FORMATS)[number];

interface BaseSpec {
  short?: string;
  multiple?: boolean;
}
interface BooleanSpec extends BaseSpec {
  type: "boolean";
}
interface StringSpec extends BaseSpec {
  type: "string";
  /** Restrict the value to one of these. */
  choices?: readonly string[];
  /** Parse as a strict base-10 integer within [min, max]. */
  int?: { min: number; max: number };
}
export type OptionSpec = BooleanSpec | StringSpec;
export type OptionTable = Record<string, OptionSpec>;

export type ParsedValue = string | boolean | number | Array<string | number> | undefined;

export interface ParsedArgs {
  values: Record<string, ParsedValue>;
  positionals: string[];
}

const INTEGER_RE = /^\d+$/;

export function parseInteger(raw: string, flag: string, range: { min: number; max: number }): number {
  const trimmed = raw.trim();
  if (!INTEGER_RE.test(trimmed)) {
    throw new UsageError(
      `--${flag} must be an integer between ${range.min} and ${range.max} (got "${raw}").`,
    );
  }
  const value = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(value) || value < range.min || value > range.max) {
    throw new UsageError(
      `--${flag} must be an integer between ${range.min} and ${range.max} (got "${raw}").`,
    );
  }
  return value;
}

function validateValue(name: string, spec: StringSpec, raw: string): string | number {
  if (spec.choices && !spec.choices.includes(raw)) {
    throw new UsageError(`--${name} must be one of: ${spec.choices.join(", ")} (got "${raw}").`);
  }
  if (spec.int) {
    return parseInteger(raw, name, spec.int);
  }
  return raw;
}

interface NodeParseError extends Error {
  code?: string;
}

function translateParseError(error: unknown): UsageError {
  const err = error as NodeParseError;
  const message = err?.message ?? String(error);
  switch (err?.code) {
    case "ERR_PARSE_ARGS_UNKNOWN_OPTION": {
      const match = /Unknown option '([^']+)'/.exec(message);
      return new UsageError(`Unknown option: ${match?.[1] ?? message}`);
    }
    case "ERR_PARSE_ARGS_INVALID_OPTION_VALUE": {
      // Covers both "missing value" and "value looks like another flag".
      const match = /Option '(-\w, )?(--[\w-]+)/.exec(message);
      const flag = match?.[2];
      if (flag && /argument is ambiguous/.test(message)) {
        return new UsageError(
          `Missing value for ${flag} (the next argument looks like a flag; use ${flag}=<value> if the value starts with "-").`,
        );
      }
      if (flag && /argument missing/.test(message)) {
        return new UsageError(`Missing value for ${flag}.`);
      }
      if (flag && /does not take an argument/.test(message)) {
        return new UsageError(`${flag} does not take a value.`);
      }
      return new UsageError(message.split("\n")[0]);
    }
    case "ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL":
      return new UsageError(`Unexpected argument: ${message}`);
    default:
      return new UsageError(message.split("\n")[0]);
  }
}

/**
 * Strict, table-driven parser built on node:util parseArgs. Values for
 * `--flag=value` and `--flag value` are handled identically, values may
 * contain "=", unknown flags are rejected, and a string flag followed by
 * another flag is a usage error rather than silently consuming it.
 */
export function parseWithTable(argv: string[], table: OptionTable): ParsedArgs {
  const config: Record<string, { type: "string" | "boolean"; short?: string; multiple?: boolean }> = {};
  for (const [name, spec] of Object.entries(table)) {
    config[name] = {
      type: spec.type,
      ...(spec.short ? { short: spec.short } : {}),
      ...(spec.multiple ? { multiple: true } : {}),
    };
  }

  let parsed: { values: Record<string, string | boolean | Array<string | boolean> | undefined>; positionals: string[] };
  try {
    parsed = nodeParseArgs({
      args: argv,
      options: config,
      strict: true,
      allowPositionals: true,
    }) as typeof parsed;
  } catch (error) {
    throw translateParseError(error);
  }

  const values: Record<string, ParsedValue> = {};
  for (const [name, spec] of Object.entries(table)) {
    const raw = parsed.values[name];
    if (raw === undefined) continue;
    if (spec.type === "boolean") {
      values[name] = Array.isArray(raw) ? raw.length > 0 : Boolean(raw);
      continue;
    }
    if (Array.isArray(raw)) {
      values[name] = raw.map((v) => validateValue(name, spec, String(v)));
    } else {
      values[name] = validateValue(name, spec, String(raw));
    }
  }

  return { values, positionals: parsed.positionals };
}

export function str(values: Record<string, ParsedValue>, name: string): string | null {
  const v = values[name];
  return typeof v === "string" ? v : null;
}

export function int(values: Record<string, ParsedValue>, name: string): number | null {
  const v = values[name];
  return typeof v === "number" ? v : null;
}

export function bool(values: Record<string, ParsedValue>, name: string): boolean {
  return values[name] === true;
}

export function list(values: Record<string, ParsedValue>, name: string): string[] {
  const v = values[name];
  return Array.isArray(v) ? v.map(String) : [];
}
