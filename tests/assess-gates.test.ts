import { describe, expect, it } from "vitest";

import { assessReport, isGateCode } from "../src/assess/index.js";
import { AEO_EXTRACT_CODES } from "../src/assess/findings.js";
import { getIssueDefinition, listIssueDefinitions } from "../src/issues/catalog.js";
import { cannedReport } from "./fixtures/canned-report.js";

// Spec 4.2 B: the codes the AEO gates are built from, as the checks layer emits them.
const GATE_INPUTS = [
  "AI_SEARCH_CRAWLERS_BLOCKED",
  "AI_SNIPPET_OPTOUT",
  "CONTENT_JS_DEPENDENT",
  "ROBOTS_TXT_SERVER_ERROR",
  "ROBOTS_UNREACHABLE",
  "LOG_AI_BOT_BLOCKED",
  "ROBOTS_NOINDEX",
  "ROBOTS_META_BOT_NOINDEX",
  "HEADER_X_ROBOTS_NOINDEX",
  "ROBOTS_BLOCKS_ALL",
];

describe("AEO gate codes", () => {
  it("every gate input is a cataloged code and is recognized as a gate code", () => {
    for (const code of GATE_INPUTS) {
      expect(getIssueDefinition(code), code).toBeDefined();
      expect(isGateCode(code), code).toBe(true);
    }
  });

  it("no other cataloged code is treated as a gate code", () => {
    const extra = listIssueDefinitions()
      .map((d) => d.code)
      .filter((c) => isGateCode(c) && !GATE_INPUTS.includes(c));
    expect(extra).toEqual([]);
  });

  it("every extractability input is cataloged", () => {
    for (const code of AEO_EXTRACT_CODES) expect(getIssueDefinition(code), code).toBeDefined();
  });

  it("fails the gate from real infrastructure codes with the real catalog", () => {
    const r = cannedReport();
    delete r.agentReadiness;
    r.infrastructure.issues.push(
      { code: "AI_SEARCH_CRAWLERS_BLOCKED", severity: "high", message: "OAI-SearchBot inherits Disallow: / from *.", recommendation: "Allow it." },
      { code: "ROBOTS_TXT_SERVER_ERROR", severity: "high", message: "robots.txt returned 503.", recommendation: "Fix it." },
    );
    const a = assessReport(r);
    const gate = (id: string) => a.scorecards.aeo.gates.find((g) => g.id === id)!;
    expect(gate("ai-search-crawlers").status).toBe("fail");
    expect(gate("robots-reachable").status).toBe("fail");
    expect(gate("indexable").codes).toEqual(["ROBOTS_NOINDEX"]);
    expect(a.scorecards.aeo.status).toBe("blocked");
  });

  it("leaves no emitted code uncataloged when assessed with the real catalog", () => {
    const a = assessReport(cannedReport());
    // INTERNAL_LINK_BROKEN etc. in the fixture are real codes; everything should resolve.
    expect(a.findings.filter((f) => !f.cataloged).map((f) => f.code)).toEqual([]);
  });
});
