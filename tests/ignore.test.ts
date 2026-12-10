import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { applyIgnoreRules, ignoredLine, loadIgnoreRules, parseIgnoreRule, ruleMatches, unknownRuleCodes } from "../src/cli/ignore.js";
import { parseCommandLine } from "../src/cli/options.js";
import { recheckSaved } from "../src/commands/recheck.js";
import type { Issue, PageReport, SiteReport } from "../src/types.js";
import { runCli, tinySite, withServer } from "./helpers/cli.js";
import { reportSchemaValidator } from "./helpers/schema.js";

const issue = (code: string, severity: Issue["severity"] = "medium", message = `${code} message`): Issue => ({ code, severity, message, recommendation: "" });
const page = (url: string, issues: Issue[]): PageReport => ({ url, finalUrl: url, status: 200, contentType: "text/html", issues, checks: {}, discoveredLinks: [] }) as unknown as PageReport;

function report(): SiteReport {
  const infraIssues = [issue("HEADER_HSTS_MISSING", "low"), issue("LLMS_TXT_MISSING", "info")];
  return {
    startUrl: "https://x.test/",
    infrastructure: {
      robotsTxt: { url: "", present: true, status: 200, sitemaps: [], blocksAllCrawlers: false },
      sitemap: { url: "", present: true, status: 200, urlCount: 0, knownUrls: 0, coverageLimited: false, isIndex: false },
      llmsTxt: { url: "", present: false, status: 404, isEmpty: false },
      issues: infraIssues,
    },
    agentReadiness: { issues: [issue("HEADER_HSTS_MISSING", "low")] } as unknown as SiteReport["agentReadiness"],
    summary: {
      crawledPages: 2,
      issueTotals: { high: 1, medium: 2, low: 1, info: 1 },
      pagesWithNoindex: 0, pagesMissingTitle: 1, pagesMissingDescription: 0,
      internalLinksChecked: 0, pagesWithBrokenInternalLinks: 0, pagesWithRedirectingInternalLinks: 0,
      pagesWithAnchorTextIssues: 0, pagesWithFewIncomingInternalLinks: 0, orphanCandidatePages: 0,
      pagesMissingFromSitemap: 0, pagesWithHreflangIssues: 0,
      topIssues: [], duplicateTitles: [], duplicateMetaDescriptions: [],
      priorityIssues: [{ code: "TITLE_MISSING", severity: "high", url: "https://x.test/blog/a", rankedBy: "gsc", rankValue: 1, metrics: {} }],
    },
    pages: [
      page("https://x.test/", [issue("TITLE_TOO_LONG")]),
      page("https://x.test/blog/a", [issue("TITLE_TOO_LONG"), issue("TITLE_MISSING", "high")]),
    ],
    lighthouse: [],
  };
}

describe("ignore rules", () => {
  it("parses CODE, CODE@regex and prefix wildcards; rejects bad rules", () => {
    expect(parseIgnoreRule("title_missing", "--ignore")).toMatchObject({ code: "TITLE_MISSING", pattern: null });
    const r = parseIgnoreRule("TITLE_TOO_LONG@/blog/", "--ignore");
    expect(r.pattern?.source).toBe("\\/blog\\/");
    expect(parseIgnoreRule("LH_*", "--ignore").code).toBe("LH_*");
    expect(parseIgnoreRule("X@a@b", "--ignore").pattern?.test("a@b")).toBe(true);
    expect(() => parseIgnoreRule("not a code", "--ignore")).toThrow(/not an ignore rule/);
    expect(() => parseIgnoreRule("X@(", "--ignore")).toThrow(/invalid URL regex/);
    expect(() => parseIgnoreRule("X@", "--ignore")).toThrow(/empty URL pattern/);
    expect(() => parseIgnoreRule("*", "--ignore")).toThrow(/not an ignore rule/);
  });

  it("matches by code, prefix and URL regex", () => {
    const blog = parseIgnoreRule("TITLE_TOO_LONG@/blog/", "t");
    expect(ruleMatches(blog, "TITLE_TOO_LONG", "https://x.test/blog/a")).toBe(true);
    expect(ruleMatches(blog, "TITLE_TOO_LONG", "https://x.test/")).toBe(false);
    expect(ruleMatches(blog, "TITLE_MISSING", "https://x.test/blog/a")).toBe(false);
    expect(ruleMatches(parseIgnoreRule("LH_*", "t"), "LH_RENDER_BLOCKING", "https://x.test/")).toBe(true);
    expect(unknownRuleCodes([parseIgnoreRule("NOPE_NOT_A_CODE", "t"), parseIgnoreRule("TITLE_MISSING", "t"), parseIgnoreRule("ZZZ_*", "t")])).toEqual(["NOPE_NOT_A_CODE", "ZZZ_*"]);
  });

  it("removes ignored instances from pages, site issues and totals, counts them, and leaves the input alone", () => {
    const input = report();
    const before = JSON.stringify(input);
    const { report: out, ignored } = applyIgnoreRules(input, [
      parseIgnoreRule("TITLE_TOO_LONG@/blog/", "--ignore"),
      parseIgnoreRule("TITLE_MISSING", ".seo-audit.json"),
      parseIgnoreRule("HEADER_HSTS_MISSING@x\\.test", "--ignore"),
    ]);
    expect(JSON.stringify(input)).toBe(before);
    expect(out.pages[0].issues.map((i) => i.code)).toEqual(["TITLE_TOO_LONG"]);
    expect(out.pages[1].issues).toEqual([]);
    expect(out.infrastructure.issues.map((i) => i.code)).toEqual(["LLMS_TXT_MISSING"]);
    expect(out.agentReadiness?.issues).toEqual([]);
    expect(out.summary.issueTotals).toEqual({ high: 0, medium: 1, low: 0, info: 1 });
    expect(out.summary.priorityIssues).toEqual([]);
    expect(ignored).toEqual({
      instances: 3,
      codes: { HEADER_HSTS_MISSING: 1, TITLE_MISSING: 1, TITLE_TOO_LONG: 1 },
      rules: ["TITLE_TOO_LONG@/blog/", "TITLE_MISSING", "HEADER_HSTS_MISSING@x\\.test"],
      sources: ["--ignore", ".seo-audit.json"],
    });
    expect(ignoredLine(ignored!)).toBe(
      "IGNORED 3 instances across 3 codes (--ignore, .seo-audit.json; 3 rules): HEADER_HSTS_MISSING=1 TITLE_MISSING=1 TITLE_TOO_LONG=1",
    );
    expect(applyIgnoreRules(input, [])).toEqual({ report: input, ignored: null });
  });

  describe("config file", () => {
    let dir: string;
    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), "seo-ignore-"));
    });
    afterEach(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    it("reads ./.seo-audit.json when present, adds --ignore values, and warns on unknown codes", async () => {
      await writeFile(join(dir, ".seo-audit.json"), JSON.stringify({ ignore: ["TITLE_MISSING", "TYPO_CODE"] }));
      const warnings: string[] = [];
      const rules = await loadIgnoreRules({ ignore: ["H1_MISSING"], configPath: null, noIgnore: false }, { cwd: dir, warn: (m) => warnings.push(m) });
      expect(rules.map((r) => `${r.source}:${r.raw}`)).toEqual([".seo-audit.json:TITLE_MISSING", ".seo-audit.json:TYPO_CODE", "--ignore:H1_MISSING"]);
      expect(warnings.join("")).toMatch(/TYPO_CODE/);
      expect(await loadIgnoreRules({ ignore: [], configPath: null, noIgnore: true }, { cwd: dir })).toEqual([]);
    });

    it("is optional by default but required when --config names it; bad JSON is a usage error", async () => {
      expect(await loadIgnoreRules({ ignore: [], configPath: null, noIgnore: false }, { cwd: dir })).toEqual([]);
      await expect(loadIgnoreRules({ ignore: [], configPath: join(dir, "missing.json"), noIgnore: false })).rejects.toThrow(/Could not read config/);
      await writeFile(join(dir, "bad.json"), "{ ignore: nope");
      await expect(loadIgnoreRules({ ignore: [], configPath: join(dir, "bad.json"), noIgnore: false })).rejects.toThrow(/not valid JSON/);
      await writeFile(join(dir, "shape.json"), JSON.stringify({ ignore: "TITLE_MISSING" }));
      await expect(loadIgnoreRules({ ignore: [], configPath: join(dir, "shape.json"), noIgnore: false })).rejects.toThrow(/array of strings/);
    });
  });

  it("CLI parsing: --ignore (repeatable), --config, --no-ignore on every command that reports issues", () => {
    const audit = parseCommandLine(["https://x.test", "--ignore", "TITLE_MISSING", "--ignore=LH_*@/blog/", "--config", "c.json"], {});
    expect(audit.kind === "audit" && audit.options).toMatchObject({ ignore: ["TITLE_MISSING", "LH_*@/blog/"], configPath: "c.json", noIgnore: false });
    for (const argv of [
      ["issues", "--last", "https://x.test", "--ignore", "X_Y"],
      ["report", "--last", "https://x.test", "--ignore", "X_Y"],
      ["diff", "a.json", "b.json", "--ignore", "X_Y"],
      ["recheck", "https://x.test", "--ignore", "X_Y"],
    ]) {
      const cmd = parseCommandLine(argv, {});
      expect((cmd as { options: { ignore: string[] } }).options.ignore).toEqual(["X_Y"]);
    }
    expect(() => parseCommandLine(["https://x.test", "--ignore", "X@("], {})).toThrow(/invalid URL regex/);
    expect(() => parseCommandLine(["https://x.test", "--no-ignore", "--ignore", "X"], {})).toThrow(/--no-ignore/);
  });

  it("recheck leaves ignored codes out of fixed / remaining / new", async () => {
    const saved = report();
    const result = await recheckSaved(
      { report: saved, render: false },
      { urls: ["https://x.test/blog/a"], codes: [], maxPages: 5, rules: [parseIgnoreRule("TITLE_TOO_LONG", "--ignore")] },
      { analyze: async () => ({ ...saved, pages: [page("https://x.test/blog/a", [issue("TITLE_TOO_LONG"), issue("H1_MISSING")])] }) },
    );
    expect(result.pages[0]).toMatchObject({ fixed: ["TITLE_MISSING"], remaining: [], added: ["H1_MISSING"] });
    expect(result.ignored?.codes).toEqual({ TITLE_TOO_LONG: 2 });
  });
});

describe("ignore rules end to end (CLI, local server)", () => {
  let dir: string;
  let env: Record<string, string>;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "seo-ignore-cli-"));
    env = { SEO_AUDIT_CRAWLS_DIR: join(dir, "crawls") };
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const base = ["--max-pages", "2", "--concurrency", "1", "--retries", "0", "--no-sitemap-seed", "--no-render"];

  it("audit: ignored findings leave the output, scores and --fail-on, and are counted on one line", async () => {
    let broken = false;
    await withServer((req, res) => tinySite({ missingTitle: broken })(req, res), async (origin) => {
      expect((await runCli([origin, ...base, "--json", "--output", join(dir, "a.json")], { env })).code).toBe(0);
      broken = true;

      const plain = await runCli([origin, ...base, "--format", "agent", "--fail-on", "high", "--no-persist"], { env });
      expect(plain.code).toBe(1);
      expect(plain.stdout).toMatch(/^FINDING TITLE_MISSING /m);

      await writeFile(join(dir, "cfg.json"), JSON.stringify({ ignore: ["TITLE_MISSING@/about$"] }));
      const ignored = await runCli([origin, ...base, "--format", "agent", "--fail-on", "high", "--no-persist", "--config", join(dir, "cfg.json")], { env });
      expect(ignored.code).toBe(0);
      expect(ignored.stdout).not.toMatch(/^FINDING TITLE_MISSING /m);
      expect(ignored.stdout).toMatch(/^IGNORED 1 instance across 1 code \(.*cfg\.json; 1 rule\): TITLE_MISSING=1$/m);
      expect(ignored.stderr).toMatch(/IGNORED 1 instance/);

      const json = await runCli([origin, ...base, "--json", "--no-persist", "--ignore", "TITLE_MISSING"], { env });
      const parsed = JSON.parse(json.stdout);
      expect(reportSchemaValidator()(parsed)).toBeNull();
      const entry = parsed[0];
      expect(entry.ignored).toMatchObject({ instances: 1, codes: { TITLE_MISSING: 1 }, rules: ["TITLE_MISSING"] });
      expect(entry.options.ignore).toEqual(["TITLE_MISSING"]);
      expect(entry.assessment.findings.map((f: { code: string }) => f.code)).not.toContain("TITLE_MISSING");
      const unfiltered = JSON.parse((await runCli([origin, ...base, "--json", "--no-persist"], { env })).stdout)[0];
      expect(unfiltered.ignored).toBeUndefined();
      expect(entry.summary.issueTotals.high).toBe(unfiltered.summary.issueTotals.high - 1);

      // The saved crawl keeps every instance; issues/report/diff apply rules when reading it.
      expect((await runCli([origin, ...base, "--json", "--output", join(dir, "b.json")], { env })).code).toBe(0);
      const issues = await runCli(["issues", "--last", origin, "--format", "agent", "--ignore", "TITLE_MISSING"], { env });
      expect(issues.stdout).toMatch(/^IGNORED 1 instance/m);
      expect(issues.stdout).not.toMatch(/CODE TITLE_MISSING/);
      const all = await runCli(["issues", "--last", origin, "--format", "agent", "--code", "TITLE_MISSING"], { env });
      expect(all.stdout).toMatch(/CODE TITLE_MISSING/);
      const md = await runCli(["report", "--last", origin, "--format", "markdown", "--ignore", "TITLE_MISSING"], { env });
      expect(md.stdout).toMatch(/Ignored by configuration: 1 instance/);

      const diffFail = await runCli(["diff", join(dir, "a.json"), join(dir, "b.json"), "--fail-on", "high"], { env });
      expect(diffFail.code).toBe(1);
      const diffPass = await runCli(["diff", join(dir, "a.json"), join(dir, "b.json"), "--fail-on", "high", "--ignore", "TITLE_MISSING"], { env });
      expect(diffPass.code).toBe(0);
      expect(diffPass.stderr).toMatch(/IGNORED 1 instance/);
      expect(JSON.parse(await readFile(join(dir, "b.json"), "utf8"))[0].ignored).toBeUndefined();
    });
  }, 60_000);
});
