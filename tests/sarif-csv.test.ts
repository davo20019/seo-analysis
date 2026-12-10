import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { parseCommandLine } from "../src/cli/options.js";
import { getIssueDefinition } from "../src/issues/catalog.js";
import { buildCsv, buildSarif, sarifLevel, type FlatIssue } from "../src/output/index.js";
import { csvCell } from "../src/output/sarif.js";
import { runCli, tinySite, withServer } from "./helpers/cli.js";

const rows: FlatIssue[] = [
  { site: "https://x.test/", code: "TITLE_MISSING", severity: "high", pillar: "seo", scope: "page", url: "https://x.test/a", message: "No <title>.", title: "Title missing", fix: "Add a title." },
  { site: "https://x.test/", code: "TITLE_MISSING", severity: "high", pillar: "seo", scope: "page", url: "https://x.test/b", message: "No <title>.", title: "Title missing", fix: "Add a title." },
  { site: "https://x.test/", code: "HEADER_HSTS_MISSING", severity: "low", pillar: "security", scope: "site", url: null, message: "No HSTS.", title: "HSTS", fix: "Send HSTS." },
  { site: "https://x.test/", code: "NOT_IN_CATALOG_CODE", severity: "medium", pillar: "seo", scope: "page", url: "https://x.test/c", message: 'say "hi", =1+1', title: "T", fix: "F" },
];

/** The SARIF 2.1.0 fields GitHub code scanning and most viewers require. */
function assertValidSarif(doc: any): void {
  expect(doc.version).toBe("2.1.0");
  expect(doc.$schema).toMatch(/sarif-2\.1\.0/);
  expect(Array.isArray(doc.runs)).toBe(true);
  expect(doc.runs).toHaveLength(1);
  const run = doc.runs[0];
  expect(typeof run.tool.driver.name).toBe("string");
  expect(typeof run.tool.driver.version).toBe("string");
  const rules = run.tool.driver.rules as any[];
  const ids = rules.map((r) => r.id);
  expect(new Set(ids).size).toBe(ids.length);
  for (const r of rules) {
    expect(r.id).toMatch(/^[A-Z0-9_]+$/);
    expect(typeof r.shortDescription.text).toBe("string");
    expect(typeof r.help.text).toBe("string");
    if (r.helpUri !== undefined) expect(r.helpUri).toMatch(/^https:\/\//);
    expect(["error", "warning", "note"]).toContain(r.defaultConfiguration.level);
  }
  for (const res of run.results as any[]) {
    expect(ids).toContain(res.ruleId);
    expect(rules[res.ruleIndex].id).toBe(res.ruleId);
    expect(["error", "warning", "note"]).toContain(res.level);
    expect(typeof res.message.text).toBe("string");
    expect(res.locations).toHaveLength(1);
    expect(() => new URL(res.locations[0].physicalLocation.artifactLocation.uri)).not.toThrow();
    expect(typeof res.partialFingerprints["seoAuditInstance/v1"]).toBe("string");
  }
}

describe("SARIF output", () => {
  it("maps severity to SARIF levels", () => {
    expect([sarifLevel("high"), sarifLevel("medium"), sarifLevel("low"), sarifLevel("info")]).toEqual(["error", "warning", "note", "note"]);
  });

  it("has one rule per code (catalog title, why, fix and first source) and one result per instance at the page URL", () => {
    const doc = buildSarif(rows, { name: "seo-audit", version: "9.9.9" }) as any;
    assertValidSarif(doc);
    const rules = doc.runs[0].tool.driver.rules;
    expect(rules.map((r: any) => r.id)).toEqual(["HEADER_HSTS_MISSING", "NOT_IN_CATALOG_CODE", "TITLE_MISSING"]);
    const title = rules.find((r: any) => r.id === "TITLE_MISSING");
    const def = getIssueDefinition("TITLE_MISSING")!;
    expect(title.shortDescription.text).toBe(def.title);
    expect(title.fullDescription.text).toBe(def.why);
    expect(title.help.text).toBe("Add a title.");
    expect(title.helpUri).toBe(def.sources[0]);
    expect(title.defaultConfiguration.level).toBe("error");
    expect(rules.find((r: any) => r.id === "NOT_IN_CATALOG_CODE").helpUri).toBeUndefined();
    const results = doc.runs[0].results;
    expect(results).toHaveLength(4);
    expect(results.filter((r: any) => r.ruleId === "TITLE_MISSING").map((r: any) => r.locations[0].physicalLocation.artifactLocation.uri)).toEqual([
      "https://x.test/a",
      "https://x.test/b",
    ]);
    // Site-level findings are located at the start URL.
    expect(results.find((r: any) => r.ruleId === "HEADER_HSTS_MISSING").locations[0].physicalLocation.artifactLocation.uri).toBe("https://x.test/");
    expect(results.find((r: any) => r.ruleId === "HEADER_HSTS_MISSING").level).toBe("note");
    expect(new Set(results.map((r: any) => r.partialFingerprints["seoAuditInstance/v1"])).size).toBe(4);
  });

  it("an empty audit is still a valid SARIF log", () => {
    const doc = buildSarif([], { name: "seo-audit", version: "1" }) as any;
    assertValidSarif(doc);
    expect(doc.runs[0].results).toEqual([]);
  });
});

describe("CSV output", () => {
  it("one row per instance with a header; quotes and formula-looking cells are escaped", () => {
    const csv = buildCsv(rows).split("\r\n");
    expect(csv[0]).toBe("code,severity,pillar,url,message,scope,site");
    expect(csv).toHaveLength(5);
    expect(csv).toContain("HEADER_HSTS_MISSING,low,security,,No HSTS.,site,https://x.test/");
    expect(csv).toContain('NOT_IN_CATALOG_CODE,medium,seo,https://x.test/c,"say ""hi"", =1+1",page,https://x.test/');
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvCell("-1")).toBe("'-1");
    expect(csvCell("a\nb")).toBe('"a\nb"');
  });
});

describe("csv / sarif on the CLI", () => {
  let dir: string;
  let env: Record<string, string>;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "seo-sarif-"));
    env = { SEO_AUDIT_CRAWLS_DIR: join(dir, "crawls") };
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("parses --format csv|sarif for audit, issues and report, not for diff", () => {
    for (const argv of [["https://x.test"], ["issues", "--last", "https://x.test"], ["report", "--last", "https://x.test"]]) {
      for (const f of ["csv", "sarif"]) {
        const cmd = parseCommandLine([...argv, "--format", f], {}) as { options: { format: string } };
        expect(cmd.options.format).toBe(f);
      }
    }
    expect(() => parseCommandLine(["diff", "a.json", "b.json", "--format", "sarif"], {})).toThrow(/must be one of/);
  });

  it("audit --format sarif, issues --format csv and report --format sarif agree on the instances", async () => {
    await withServer(tinySite({ missingTitle: true }), async (origin) => {
      const base = ["--max-pages", "2", "--concurrency", "1", "--retries", "0", "--no-sitemap-seed", "--no-render"];
      const out = join(dir, "a.sarif");
      const audit = await runCli([origin, ...base, "--format", "sarif", "--output", out], { env });
      expect(audit.code).toBe(0);
      const doc = JSON.parse(await readFile(out, "utf8"));
      assertValidSarif(doc);
      const titleMissing = doc.runs[0].results.filter((r: any) => r.ruleId === "TITLE_MISSING");
      expect(titleMissing).toHaveLength(1);
      expect(titleMissing[0].locations[0].physicalLocation.artifactLocation.uri).toBe(`${origin}/about`);
      expect(titleMissing[0].level).toBe("error");

      const csv = await runCli(["issues", "--last", origin, "--format", "csv"], { env });
      expect(csv.code).toBe(0);
      const lines = csv.stdout.trim().split("\r\n");
      expect(lines[0]).toBe("code,severity,pillar,url,message,scope,site");
      expect(lines.filter((l) => l.startsWith("TITLE_MISSING,high,seo,"))).toHaveLength(1);
      expect(lines.length - 1).toBe(doc.runs[0].results.length);

      const report = await runCli(["report", "--last", origin, "--format", "sarif"], { env });
      const again = JSON.parse(report.stdout);
      assertValidSarif(again);
      expect(again.runs[0].results.length).toBe(doc.runs[0].results.length);
    });
  }, 60_000);
});
