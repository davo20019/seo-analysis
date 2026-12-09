import { describe, expect, it } from "vitest";

import { assessReport, collectIssueInstances, htmlPageUrls } from "../src/assess/index.js";
import { renderResults, type OutputContext, type SiteResult } from "../src/output/index.js";
import type { SiteReport } from "../src/types.js";
import { cannedReport, ORIGIN, testCatalog } from "./fixtures/canned-report.js";

const ctx: OutputContext = {
  tool: { name: "@davo20019/seo-audit", version: "0.0.0-test" },
  generatedAt: "2026-12-08T12:00:00.000Z",
  options: { maxPages: 100 },
};

function results(report: SiteReport = cannedReport()): SiteResult[] {
  return [{ url: report.startUrl, report, assessment: assessReport(report, { catalog: testCatalog(), maxPages: 100 }) }];
}

/** Expand the agent format back into (code, url) pairs plus site-wide info. */
function parseAgent(text: string, origin: string) {
  const pairs = new Set<string>();
  const siteCodes = new Set<string>();
  const siteWide = new Map<string, Set<string>>();
  const pages: string[] = [];
  let code: string | null = null;
  let inPages = false;
  const expand = (line: string): string[] => {
    const m = /^\s*(?:URLS|ALSO)(?: (\S+))? \[\d+\]: (.*)$/.exec(line);
    if (!m) return [];
    const prefix = m[1];
    return m[2].split(" ").map((rest) => (prefix ? `${origin}${prefix}${rest === "." ? "" : rest}` : rest));
  };
  for (const line of text.split("\n")) {
    const f = /^FINDING (\S+) .*scope=(\S+)/.exec(line);
    if (f) {
      code = f[1];
      inPages = false;
      if (f[2] === "site") siteCodes.add(code);
      continue;
    }
    if (/^PAGES /.test(line)) {
      code = null;
      inPages = true;
      continue;
    }
    if (/^\S/.test(line)) {
      code = null;
      inPages = false;
      continue;
    }
    if (inPages) {
      pages.push(...expand(line));
      continue;
    }
    if (!code) continue;
    for (const u of expand(line)) pairs.add(`${code} ${u}`);
    const at = /^\s+AT (\S+) /.exec(line);
    if (at) pairs.add(`${code} ${origin}${at[1]}`);
    const sw = /^\s+SITE_WIDE all \d+ HTML pages(?: except \[\d+\]: (.*))?$/.exec(line);
    if (sw) siteWide.set(code, new Set((sw[1] ?? "").split(" ").filter(Boolean).map((p) => `${origin}${p}`)));
  }
  return { pairs, siteCodes, siteWide, pages };
}

describe("output formats", () => {
  it("agent output contains every issue instance from the json output", () => {
    const r = results();
    const json = JSON.parse(renderResults("json", r, ctx));
    const agent = renderResults("agent", r, ctx);
    const parsed = parseAgent(agent, ORIGIN);
    const html = new Set(htmlPageUrls(r[0].report as SiteReport));
    expect(parsed.pages).toHaveLength(100);
    const instances = collectIssueInstances(json[0]);
    expect(instances.length).toBeGreaterThan(300);
    for (const i of instances) {
      if (i.url === null) {
        expect(parsed.siteCodes.has(i.code), i.code).toBe(true);
        continue;
      }
      const sw = parsed.siteWide.get(i.code);
      const viaSiteWide = sw !== undefined && html.has(i.url) && !sw.has(i.url) && parsed.pages.includes(i.url);
      expect(parsed.pairs.has(`${i.code} ${i.url}`) || viaSiteWide, `${i.code} ${i.url}`).toBe(true);
    }
  });

  it("markdown output contains every issue instance", () => {
    const r = results();
    const report = r[0].report as SiteReport;
    const mdText = renderResults("markdown", r, ctx);
    const a = (r[0] as { assessment: ReturnType<typeof assessReport> }).assessment;
    const appendix = mdText.slice(mdText.indexOf("## Appendix A"));
    const sections = appendix.split(/\n### /);
    for (const i of collectIssueInstances(report)) {
      const section = sections.find((s) => s.startsWith(`\`${i.code}\``));
      expect(section, i.code).toBeDefined();
      if (i.url === null) continue;
      const f = a.findings.find((x) => x.code === i.code)!;
      if (f.siteWide && !f.siteWide.exceptions.includes(i.url)) {
        expect(section!).toMatch(/on all \d+ crawled HTML pages/);
        expect(appendix).toContain(`<${i.url}>`); // listed under crawled pages
      } else {
        expect(section!, `${i.code} ${i.url}`).toContain(`<${i.url}>`);
      }
    }
  });

  it("collapses site-wide codes to one entry that lists exceptions, not every URL", () => {
    const agent = renderResults("agent", results(), ctx);
    const block = agent.split("\nFINDING HEADER_HSTS_MISSING ")[1].split("\nFINDING ")[0];
    expect(block).toMatch(/SITE_WIDE all 100 HTML pages except \[4\]: \/careers \/legacy \/press \/team/);
    expect(block).not.toContain("/blog/post-1 ");
    expect(agent).toMatch(/ROOT_CAUSE RC1 site-wide codes=HEADER_HSTS_MISSING/);
    expect(agent).toMatch(/FIX Fix once at the server\/CDN\/framework config: Next\.js/);
    const text = renderResults("text", results(), ctx);
    expect(text).toMatch(/top_issues=.*\(\+3 site-wide, see Root causes\)/);
    expect(text).toMatch(/RC1 \[site-wide\]/);
  });

  it("renders are byte-identical for the same report", () => {
    for (const format of ["agent", "json", "markdown", "ndjson", "text"] as const) {
      expect(renderResults(format, results(), ctx), format).toBe(renderResults(format, results(), ctx));
    }
  });

  it("agent output carries no raw page dumps; reports its size", () => {
    const report = cannedReport();
    for (const p of report.pages) p.checks.bodyText = `BODYTEXT-SENTINEL ${"lorem ".repeat(200)}`;
    const agent = renderResults("agent", results(report), ctx);
    expect(agent).not.toContain("BODYTEXT-SENTINEL");
    expect(agent).not.toMatch(/<html|<body/i);
    const sizes = {
      agent: Buffer.byteLength(renderResults("agent", results(), ctx)),
      json: Buffer.byteLength(renderResults("json", results(), ctx)),
      markdown: Buffer.byteLength(renderResults("markdown", results(), ctx)),
    };
    // Recorded, not capped: completeness comes first.
    console.log(`canned 100-page sizes (bytes): ${JSON.stringify(sizes)}`);
    expect(sizes.agent).toBeLessThan(sizes.json);
  });

  it("ndjson has one line per issue instance plus one summary", () => {
    const r = results();
    const lines = renderResults("ndjson", r, ctx).split("\n").map((l) => JSON.parse(l));
    const n = collectIssueInstances(r[0].report as SiteReport).length;
    expect(lines).toHaveLength(n + 1);
    expect(lines.slice(0, n).every((l) => l.type === "issue")).toBe(true);
    expect(lines[n].type).toBe("summary");
    expect(lines[n].scores.seo).toBeTypeOf("number");
  });

  it("json entries carry schemaVersion, tool, generatedAt, options and assessment", () => {
    const [entry] = JSON.parse(renderResults("json", results(), ctx));
    expect(entry.schemaVersion).toBe("1.0");
    expect(entry.tool).toEqual(ctx.tool);
    expect(entry.generatedAt).toBe(ctx.generatedAt);
    expect(entry.options).toEqual({ maxPages: 100 });
    expect(entry.assessment.scorecards.seo.score).toBeTypeOf("number");
    expect(entry.pages).toHaveLength(100);
  });

  it("markdown neutralizes HTML from page data", () => {
    const report = cannedReport();
    report.pages[0].issues.push({ code: "X_TEST", severity: "low", message: "<script>alert(1)</script>", recommendation: "r" });
    const out = renderResults("markdown", results(report), ctx);
    expect(out).not.toContain("<script>");
    expect(out).toContain("&lt;script&gt;");
  });

  it("renders error entries in every format", () => {
    const r: SiteResult[] = [{ url: "https://down.example", error: "ECONNREFUSED" }];
    expect(renderResults("agent", r, ctx)).toMatch(/ERROR ECONNREFUSED/);
    expect(JSON.parse(renderResults("json", r, ctx))[0].error).toBe("ECONNREFUSED");
    expect(renderResults("markdown", r, ctx)).toMatch(/could not be audited/);
    expect(JSON.parse(renderResults("ndjson", r, ctx)).type).toBe("error");
  });
});
