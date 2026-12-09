import { describe, expect, it } from "vitest";

import * as pkg from "../src/index.js";
import type { ActionItem, AeoScorecard, AgentScorecard, Assessment, AssessOptions, Finding, PolicyPanel, RootCauseGroup, Scorecard } from "../src/index.js";
import { cannedReport } from "./fixtures/canned-report.js";

describe("package entry", () => {
  it("exports the v0.9 assessment, output, persistence, MCP and config APIs", () => {
    for (const name of [
      "assessReport",
      "renderResults",
      "buildJsonEntries",
      "renderAgent",
      "renderMarkdown",
      "renderNdjson",
      "latestCrawlForUrl",
      "crawlsDir",
      "McpServer",
      "configDir",
    ] as const) {
      expect(typeof pkg[name], name).toBe("function");
    }
    expect(pkg.SCHEMA_VERSION).toMatch(/^\d+\.\d+$/);
    expect(pkg.MCP_PROTOCOL_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("exported types line up with assessReport's output", () => {
    const opts: AssessOptions = { maxPages: 100 };
    const a: Assessment = pkg.assessReport(cannedReport(), opts);
    const f: Finding | undefined = a.findings[0];
    const item: ActionItem | undefined = a.actionPlan[0];
    const rc: RootCauseGroup | undefined = a.rootCauses[0];
    const seo: Scorecard = a.scorecards.seo;
    const aeo: AeoScorecard = a.scorecards.aeo;
    const agent: AgentScorecard = a.scorecards.agent;
    const policy: PolicyPanel = a.policy;
    expect([f, item, rc, seo, aeo, agent, policy].every((x) => x !== undefined)).toBe(true);
    const text = pkg.renderResults("agent", [{ url: a.site, report: cannedReport(), assessment: a }], {
      tool: { name: "seo-audit", version: "0.0.0" },
      generatedAt: "2026-01-01T00:00:00.000Z",
      options: {},
    });
    expect(text).toContain("END_SITE");
  });
});
