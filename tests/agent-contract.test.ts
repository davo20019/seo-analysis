// Contract tests for agent use: exit codes, stdout carries only data in every
// format, no prompts without a TTY, schema-valid JSON, deterministic output,
// drill-down without recrawling.

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runCli, tinySite, withServer } from "./helpers/cli.js";
import { reportSchemaValidator } from "./helpers/schema.js";

let dir: string;
let env: Record<string, string>;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "seo-contract-"));
  env = { SEO_AUDIT_CRAWLS_DIR: join(dir, "crawls") };
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function stripVolatile(s: string): string {
  return s
    .replace(/"generatedAt": "[^"]+"/g, '"generatedAt": "X"')
    .replace(/"(crawledAt|fetchedAt|startedAt|finishedAt|timestamp)": "[^"]+"/g, '"$1": "X"')
    .replace(/"(durationMs|responseTimeMs|elapsedMs|ttfbMs|totalMs)": \d+(\.\d+)?/g, '"$1": 0')
    // Medians and the slowest-pages ranking are timing data.
    .replace(/^( *)"responseTimes": \{[\s\S]*?\n\1\}/gm, '$1"responseTimes": {}')
    .replace(/\b(ttfb_median_ms|ttfb_p90_ms)=\d+/g, "$1=0")
    .replace(/Generated \d{4}-\d{2}-\d{2}/g, "Generated X");
}

describe("agent contract", () => {
  it("every output format writes only data to stdout and exits 0", async () => {
    await withServer(tinySite(), async (origin) => {
      for (const format of ["text", "json", "agent", "markdown", "ndjson"]) {
        const r = await runCli([origin, "--max-pages", "2", "--format", format, "--no-persist"], { env });
        expect(r.code, `${format}: ${r.stderr}`).toBe(0);
        expect(r.stdout).not.toMatch(/Crawl(ing|ed)? .*pages?\.\.\./);
        expect(r.stdout).not.toMatch(/^Warning:|^Report written/m);
        if (format === "json") expect(() => JSON.parse(r.stdout)).not.toThrow();
        if (format === "ndjson") {
          const lines = r.stdout.trim().split("\n");
          for (const l of lines) expect(() => JSON.parse(l)).not.toThrow();
          expect(JSON.parse(lines[lines.length - 1]).type).toBe("summary");
        }
        if (format === "agent") {
          expect(r.stdout).toMatch(/^# seo-audit agent report/);
          expect(r.stdout.trimEnd()).toMatch(/\nEND$/);
        }
        if (format === "markdown") expect(r.stdout).toMatch(/^# SEO audit: /);
      }
    });
  }, 60_000);

  it("JSON output from the real CLI validates against schema/report.schema.json", async () => {
    await withServer(tinySite({ missingTitle: true }), async (origin) => {
      const r = await runCli([origin, "--max-pages", "2", "--json", "--no-persist"], { env });
      expect(r.code).toBe(0);
      const data = JSON.parse(r.stdout);
      expect(reportSchemaValidator()(data)).toBeNull();
      expect(data[0].schemaVersion).toBe("1.0");
      expect(data[0].tool.name).toBe("@davo20019/seo-audit");
      expect(data[0].assessment.scorecards.seo.score).toBeTypeOf("number");
    });
  }, 30_000);

  it("output is deterministic apart from timestamps and timings", async () => {
    await withServer(tinySite({ missingTitle: true }), async (origin) => {
      for (const format of ["agent", "json", "markdown"]) {
        const a = await runCli([origin, "--max-pages", "2", "--format", format, "--no-persist"], { env });
        const b = await runCli([origin, "--max-pages", "2", "--format", format, "--no-persist"], { env });
        expect(stripVolatile(a.stdout)).toBe(stripVolatile(b.stdout));
      }
    });
  }, 60_000);

  it("exit codes: 2 for usage errors, 3 for runtime errors, 1 when --fail-on trips", async () => {
    const usage = await runCli(["--max-pages", "zero", "https://example.com"], { env });
    expect(usage.code).toBe(2);
    expect(usage.stdout).toBe("");

    const unknownCode = await runCli(["explain", "NOT_A_CODE"], { env });
    expect(unknownCode.code).toBe(2);

    const noSaved = await runCli(["issues", "--last", "https://never-crawled.example"], { env });
    expect(noSaved.code).toBe(3);
    expect(noSaved.stdout).toBe("");
    expect(noSaved.stderr).toMatch(/No saved crawl/);

    // Exit 3 for a site that throws is covered in audit-command.test.ts (injected crawler).

    let broken = false;
    await withServer((req, res) => tinySite({ missingTitle: broken })(req, res), async (origin) => {
      expect((await runCli([origin, "--max-pages", "2", "--fail-on", "high"], { env })).code).toBe(0);
      broken = true;
      const r = await runCli([origin, "--max-pages", "2", "--fail-on", "high", "--format", "agent"], { env });
      expect(r.code).toBe(1);
      expect(r.stdout).toMatch(/TITLE_MISSING/);
    });
  }, 60_000);

  it("never prompts without a TTY: --gsc-setup fails fast", async () => {
    const r = await runCli(["--gsc-setup", "https://example.com"], { env, stdin: "" });
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/TTY/);
  });

  it("drills down into the saved crawl without recrawling", async () => {
    let hits = 0;
    await withServer(
      (req, res) => {
        hits += 1;
        tinySite({ missingTitle: true })(req, res);
      },
      async (origin) => {
        const audit = await runCli([origin, "--max-pages", "2", "--json", "--output", join(dir, "r.json")], { env });
        expect(audit.code).toBe(0);
        expect(audit.stdout).toBe("");
        const after = hits;

        const issues = await runCli(["issues", "--last", origin, "--code", "TITLE_MISSING", "--format", "json"], { env });
        expect(issues.code).toBe(0);
        const parsed = JSON.parse(issues.stdout);
        expect(parsed.count).toBe(1);
        expect(parsed.issues[0].url).toBe(`${origin}/about`);

        const fromFile = await runCli(["issues", "--from", join(dir, "r.json"), "--url", "/about", "--format", "agent"], { env });
        expect(fromFile.stdout).toMatch(/TITLE_MISSING/);

        const md = await runCli(["report", "--last", origin], { env });
        expect(md.code).toBe(0);
        expect(md.stdout).toMatch(/^# SEO audit: /);

        const html = join(dir, "r.html");
        const h = await runCli(["report", "--from", join(dir, "r.json"), "--format", "html", "--output", html], { env });
        expect(h.code).toBe(0);
        expect(await readFile(html, "utf8")).toMatch(/Action plan/);

        expect(hits).toBe(after); // no recrawl
      },
    );
  }, 60_000);

  it("explain and codes work offline", async () => {
    const codes = await runCli(["codes", "--format", "json"], { env });
    expect(codes.code).toBe(0);
    expect(Array.isArray(JSON.parse(codes.stdout))).toBe(true);
  });

  it("logs: --log-format with agent output, and the deprecated --format <logfmt> still works", async () => {
    const log = join(dir, "access.log");
    await writeFile(
      log,
      '66.249.66.1 - - [08/Dec/2026:10:00:00 +0000] "GET / HTTP/1.1" 200 512 "-" "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"\r\n',
    );
    const a = await runCli(["logs", log, "--site", "https://example.com", "--log-format", "combined", "--no-verify-bots", "--format", "agent"], { env });
    expect(a.code, a.stderr).toBe(0);
    expect(a.stdout).toMatch(/^# seo-audit log analysis/);
    expect(a.stdout).toMatch(/^BOT /m);

    const old = await runCli(["logs", log, "--site", "https://example.com", "--format", "combined", "--no-verify-bots"], { env });
    expect(old.code).toBe(0);
    expect(old.stderr).toMatch(/Deprecated: --format combined/);
  }, 30_000);
});
