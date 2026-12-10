import { describe, expect, it } from "vitest";

import { UsageError } from "../src/cli/args.js";
import { parseCommandLine, type Command } from "../src/cli/options.js";

function parse(argv: string[]): Command {
  return parseCommandLine(argv);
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

function opts<K extends Command["kind"]>(argv: string[], kind: K): Extract<Command, { kind: K }> {
  const c = parse(argv);
  if (c.kind !== kind) throw new Error(`expected ${kind}, got ${c.kind}`);
  return c as Extract<Command, { kind: K }>;
}

describe("audit: v0.9 flags", () => {
  it("accepts every output format and keeps --json as an alias", () => {
    for (const f of ["text", "json", "agent", "markdown", "ndjson"]) {
      expect(opts(["https://x.test", "--format", f], "audit").options.format).toBe(f);
    }
    expect(opts(["https://x.test", "--json"], "audit").options.format).toBe("json");
    expect(usage(["https://x.test", "--json", "--format", "agent"])).toMatch(/conflicts/);
  });

  it("parses --render, --render auto and --render=auto", () => {
    expect(opts(["https://x.test", "--render"], "audit").options.renderMode).toBe("on");
    expect(opts(["https://x.test", "--render", "auto"], "audit").options.renderMode).toBe("auto");
    expect(opts(["https://x.test", "--render=auto"], "audit").options.renderMode).toBe("auto");
    const o = opts(["https://x.test", "--render", "auto", "https://y.test"], "audit").options;
    expect(o.urls).toEqual(["https://x.test", "https://y.test"]);
    // Default is auto: static crawl, rendered only if pages look client-rendered.
    expect(opts(["https://x.test"], "audit").options.renderMode).toBe("auto");
    expect(opts(["https://x.test", "--no-render"], "audit").options.renderMode).toBe("off");
    expect(() => opts(["https://x.test", "--no-render", "--render"], "audit")).toThrow(/--no-render/);
    expect(opts(["https://x.test"], "audit").options.device).toBe("mobile");
    expect(opts(["https://x.test", "--device", "desktop"], "audit").options.device).toBe("desktop");
  });

  it("wires body text, caps, gsc rows and experimental", () => {
    const o = opts(
      ["https://x.test", "--include-body-text", "--hard-max-pages", "500", "--max-body-bytes", "1000000", "--gsc-max-rows", "5000", "--experimental"],
      "audit",
    ).options;
    expect(o).toMatchObject({ includeBodyText: true, hardMaxPages: 500, maxBodyBytes: 1_000_000, gscMaxRows: 5000, experimental: true });
  });

  it("parses --no-probes and the opt-in --probe-ai-user-agents; they conflict", () => {
    expect(opts(["https://x.test"], "audit").options).toMatchObject({ noProbes: false, probeAiUserAgents: false, agentReadiness: true });
    expect(opts(["https://x.test", "--no-probes"], "audit").options.noProbes).toBe(true);
    expect(opts(["https://x.test", "--probe-ai-user-agents"], "audit").options.probeAiUserAgents).toBe(true);
    expect(opts(["https://x.test", "--agent-readiness"], "audit").options.agentReadiness).toBe(true);
    expect(usage(["https://x.test", "--no-probes", "--probe-ai-user-agents"])).toMatch(/cannot be combined/);
  });
});

describe("logs: --log-format and output formats", () => {
  it("--log-format selects the input; --format with a log format still works but is deprecated", () => {
    const a = opts(["logs", "a.log", "--site", "https://x.test", "--log-format", "cloudflare"], "logs").options;
    expect(a.logFormat).toBe("cloudflare");
    expect(a.deprecations).toEqual([]);
    const b = opts(["logs", "a.log", "--site", "https://x.test", "--format", "fastly"], "logs").options;
    expect(b.logFormat).toBe("fastly");
    expect(b.deprecations.join(" ")).toMatch(/--log-format/);
  });

  it("--format accepts output formats for logs", () => {
    const a = opts(["logs", "a.log", "--site", "https://x.test", "--format", "agent"], "logs").options;
    expect(a.outputFormat).toBe("agent");
    expect(a.logFormat).toBe("auto");
    expect(opts(["logs", "a.log", "--site", "https://x.test", "--json"], "logs").options.outputFormat).toBe("json");
  });

  it("wires --verify-concurrency", () => {
    expect(opts(["logs", "a.log", "--site", "https://x.test", "--verify-concurrency", "8"], "logs").options.verifyConcurrency).toBe(8);
  });
});

describe("drill-down subcommands", () => {
  it("issues needs --from or --last and parses filters", () => {
    const c = opts(["issues", "--last", "https://x.test", "--code", "TITLE_MISSING", "--code", "H1_MISSING", "--severity", "medium", "--pillar", "seo", "--url", "/blog"], "issues");
    expect(c.options).toMatchObject({
      last: "https://x.test",
      from: null,
      codes: ["TITLE_MISSING", "H1_MISSING"],
      severity: "medium",
      pillar: "seo",
      url: "/blog",
      format: "text",
    });
    expect(usage(["issues"])).toMatch(/--from|--last/);
    expect(usage(["issues", "--from", "a.json", "--last", "https://x.test"])).toMatch(/not both/);
  });

  it("explain takes one code; codes lists the catalog", () => {
    expect(opts(["explain", "title_missing"], "explain").code).toBe("TITLE_MISSING");
    expect(usage(["explain"])).toMatch(/code/);
    expect(opts(["codes", "--format", "json"], "codes").format).toBe("json");
  });

  it("report re-renders a saved crawl", () => {
    const c = opts(["report", "--last", "https://x.test", "--format", "markdown"], "report");
    expect(c.options).toMatchObject({ last: "https://x.test", format: "markdown" });
    expect(usage(["report", "--last", "https://x.test", "--format", "pdf"])).toMatch(/--output/);
    expect(usage(["report", "--format", "html"])).toMatch(/--from|--last/);
  });

  it("mcp takes no positionals", () => {
    expect(parse(["mcp"]).kind).toBe("mcp");
    expect(usage(["mcp", "extra"])).toMatch(/mcp/);
  });
});
