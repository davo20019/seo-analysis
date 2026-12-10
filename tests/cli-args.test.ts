import { describe, expect, it } from "vitest";

import { UsageError } from "../src/cli/args.js";
import { parseCommandLine, type AuditOptions, type LogsOptions } from "../src/cli/options.js";

function audit(argv: string[]): AuditOptions {
  const cmd = parseCommandLine(argv);
  if (cmd.kind !== "audit") throw new Error(`expected audit, got ${cmd.kind}`);
  return cmd.options;
}

function logs(argv: string[]): LogsOptions {
  const cmd = parseCommandLine(argv);
  if (cmd.kind !== "logs") throw new Error(`expected logs, got ${cmd.kind}`);
  return cmd.options;
}

function usage(argv: string[]): string {
  try {
    parseCommandLine(argv);
  } catch (error) {
    expect(error).toBeInstanceOf(UsageError);
    return (error as Error).message;
  }
  throw new Error(`expected a UsageError for ${argv.join(" ")}`);
}

describe("parseCommandLine: audit", () => {
  it("keeps '=' inside --exclude-path=, --include-path= and --output= values", () => {
    const o = audit([
      "https://x.test",
      "--exclude-path=[?&]sort=",
      "--include-path=^/a=b",
      "--output=out=1.json",
    ]);
    expect(o.excludePathPatterns).toEqual(["[?&]sort="]);
    expect(o.includePathPatterns).toEqual(["^/a=b"]);
    expect(o.outputPath).toBe("out=1.json");
  });

  it("accepts repeated --include-path / --exclude-path / --keyword", () => {
    const o = audit(["https://x.test", "--include-path", "^/a", "--include-path", "^/b", "--keyword", "k1", "--keyword=k2"]);
    expect(o.includePathPatterns).toEqual(["^/a", "^/b"]);
    expect(o.keywords).toEqual(["k1", "k2"]);
  });

  it("rejects non-strict integers", () => {
    expect(usage(["https://x.test", "--max-pages", "5abc"])).toMatch(/--max-pages must be an integer/);
    expect(usage(["https://x.test", "--max-pages=1e3"])).toMatch(/--max-pages must be an integer/);
    expect(usage(["https://x.test", "--concurrency", "2.5"])).toMatch(/--concurrency/);
  });

  it("range-checks --gsc-days, --ga4-days and --render-timeout-ms", () => {
    expect(usage(["https://x.test", "--gsc-days", "0"])).toMatch(/--gsc-days must be an integer between 1 and/);
    expect(usage(["https://x.test", "--gsc-days", "100000"])).toMatch(/--gsc-days/);
    expect(usage(["https://x.test", "--ga4-days", "0"])).toMatch(/--ga4-days/);
    expect(usage(["https://x.test", "--render-timeout-ms", "0"])).toMatch(/--render-timeout-ms/);
    expect(audit(["https://x.test", "--render-timeout-ms", "45000"]).renderTimeoutMs).toBe(45000);
  });

  it("allows --retries 0", () => {
    expect(audit(["https://x.test", "--retries", "0"]).retries).toBe(0);
  });

  it("treats -h and --help as help, -v and --version as version", () => {
    expect(parseCommandLine(["-h"]).kind).toBe("help");
    expect(parseCommandLine(["--help"]).kind).toBe("help");
    expect(parseCommandLine(["https://x.test", "-h"]).kind).toBe("help");
    expect(parseCommandLine(["-v"]).kind).toBe("version");
    expect(parseCommandLine(["--version"]).kind).toBe("version");
    expect(parseCommandLine(["diff", "--help"]).kind).toBe("help");
    expect(parseCommandLine(["logs", "-h"]).kind).toBe("help");
  });

  it("rejects unknown flags and a string flag followed by another flag", () => {
    expect(usage(["https://x.test", "--nope"])).toMatch(/Unknown option: --nope/);
    expect(usage(["https://x.test", "--output", "--json"])).toMatch(/Missing value for --output/);
    expect(usage(["https://x.test", "--output"])).toMatch(/Missing value for --output/);
  });

  it("rejects non-URL positionals", () => {
    expect(usage(["example.com"])).toMatch(/Not an http\(s\) URL/);
  });

  it("validates --fail-on choices", () => {
    expect(usage(["https://x.test", "--fail-on", "critical"])).toMatch(/--fail-on must be one of: high, medium, low/);
    expect(audit(["https://x.test", "--fail-on=medium"]).failOnSeverity).toBe("medium");
  });

  it("maps --json to --format json and rejects conflicts", () => {
    expect(audit(["https://x.test", "--json"]).format).toBe("json");
    expect(audit(["https://x.test", "--format", "json"]).format).toBe("json");
    expect(audit(["https://x.test"]).format).toBe("text");
    expect(usage(["https://x.test", "--json", "--format", "text"])).toMatch(/conflicts/);
  });

  it("rejects --pdf-report with several URLs before crawling", () => {
    expect(usage(["https://a.test", "https://b.test", "--pdf-report", "r.pdf"])).toMatch(/exactly one URL/);
  });

  it("rejects --extract with --extract-file", () => {
    expect(usage(["https://x.test", "--extract", "{}", "--extract-file", "f.json"])).toMatch(/not both/);
  });

  it("keeps defaults", () => {
    const o = audit(["https://x.test"]);
    expect(o.maxPages).toBe(10);
    expect(o.timeoutMs).toBe(10_000);
    expect(o.retries).toBe(2);
    expect(o.lighthousePages).toBe(3);
    expect(o.topTerms).toBe(20);
    expect(o.seedSitemap).toBe(true);
    expect(o.concurrency).toBeNull();
  });

  it("parses --gsc-inspect and range-checks --gsc-inspect-pages", () => {
    const off = audit(["https://x.test"]);
    expect(off.gscInspect).toBe(false);
    expect(off.gscInspectPages).toBe(20);
    const on = audit(["https://x.test", "--gsc-inspect", "--gsc-inspect-pages", "2000"]);
    expect(on.gscInspect).toBe(true);
    expect(on.gscInspectPages).toBe(2000);
    expect(usage(["https://x.test", "--gsc-inspect-pages", "0"])).toMatch(/--gsc-inspect-pages/);
    expect(usage(["https://x.test", "--gsc-inspect-pages", "2001"])).toMatch(/--gsc-inspect-pages/);
  });

  it("returns gsc-setup without requiring a URL", () => {
    expect(parseCommandLine(["--gsc-setup"]).kind).toBe("gsc-setup");
  });
});

describe("parseCommandLine: diff", () => {
  it("parses diff <url>", () => {
    const cmd = parseCommandLine(["diff", "https://x.test", "--fail-on", "high"]);
    expect(cmd).toMatchObject({ kind: "diff", options: { autoUrl: "https://x.test", failOnSeverity: "high" } });
  });

  it("parses diff <old> <new> with --output=", () => {
    const cmd = parseCommandLine(["diff", "a.json", "b.json", "--json", "--output=d=1.json"]);
    expect(cmd).toMatchObject({
      kind: "diff",
      options: { oldPath: "a.json", newPath: "b.json", format: "json", outputPath: "d=1.json" },
    });
  });

  it("requires a url or two paths", () => {
    expect(usage(["diff"])).toMatch(/diff requires/);
    expect(usage(["diff", "a.json"])).toMatch(/diff requires/);
  });
});

describe("parseCommandLine: logs", () => {
  it("does not let --site swallow the next flag", () => {
    expect(usage(["logs", "access.log", "--site", "--json"])).toMatch(/Missing value for --site/);
  });

  it("parses the full flag set", () => {
    const o = logs([
      "logs", "access.log", "--site", "https://x.test", "--format", "cloudflare", "--no-verify-bots",
      "--since", "2026-01-01", "--json", "--output", "o.json", "--fail-on", "low",
    ]);
    expect(o).toMatchObject({
      path: "access.log", site: "https://x.test", logFormat: "cloudflare", verifyBots: false,
      since: "2026-01-01", outputFormat: "json", outputPath: "o.json", failOnSeverity: "low",
    });
  });

  it("accepts - for stdin", () => {
    expect(logs(["logs", "-", "--site", "https://x.test"]).path).toBe("-");
  });

  it("requires --site and a path", () => {
    expect(usage(["logs", "access.log"])).toMatch(/--site/);
    expect(usage(["logs", "--site", "https://x.test"])).toMatch(/log file path/);
  });

  it("validates --format choices", () => {
    expect(usage(["logs", "a.log", "--site", "https://x.test", "--format", "csv"])).toMatch(/--format must be one of/);
  });
});
