import { describe, expect, it } from "vitest";

import { assessReport } from "../src/assess/index.js";
import type { AgentWellKnownProbe, SiteReport } from "../src/types.js";
import { cannedReport, ORIGIN, testCatalog } from "./fixtures/canned-report.js";

const catalog = testCatalog();

function withV09(r: SiteReport = cannedReport()): SiteReport {
  r.aiPolicy = {
    snippetOptOutPages: [`${ORIGIN}/pricing`, `${ORIGIN}/about`],
    bingAiTraining: { disallow: 3 },
    bingAiGrounding: {},
    bingLegacy: { noarchive: 2 },
    usageAiTrainingGroup: true,
    contentSignals: { search: "yes", aiTrain: "no", aiInput: "yes" },
    contentUsage: { rules: [{ path: "/", prefs: { "train-ai": "n" } }], invalid: [] },
    bots: [
      { userAgent: "GPTBot", status: "blocked", category: "training", operator: "OpenAI", source: "specific", matchedRule: "User-agent: GPTBot" },
      { userAgent: "OAI-SearchBot", status: "allowed", category: "search", operator: "OpenAI", source: "wildcard", matchedRule: "User-agent: *" },
      { userAgent: "ChatGPT-User", status: "allowed", category: "user", operator: "OpenAI", source: "none" },
      { userAgent: "ChatGPT agent", status: "allowed", category: "agent", operator: "OpenAI", source: "none" },
      { userAgent: "anthropic-ai", status: "blocked", category: "legacy", operator: "Anthropic", source: "specific", note: "ineffective" },
      { userAgent: "__usage_ai-training", status: "blocked", category: "training", operator: "IETF AIPREF", source: "specific" },
    ],
  };
  const probe = (name: string, path: string, extra: Partial<AgentWellKnownProbe> = {}): AgentWellKnownProbe => ({
    name, url: `${ORIGIN}${path}`, present: false, status: 404, ...extra,
  });
  r.infrastructure.originProbes = {
    soft404: { url: `${ORIGIN}/seo-audit-404-abc`, status: 404, finalUrl: `${ORIGIN}/seo-audit-404-abc`, soft404: false },
    wellKnown: [
      probe("api-catalog", "/.well-known/api-catalog", { present: true, status: 200, valid: true }),
      probe("agent-card", "/.well-known/agent-card.json", { status: 200, valid: false, invalidReason: "returns an HTML page" }),
      probe("mcp-server-card", "/.well-known/mcp/server-card.json", { legacy: true }),
      probe("oauth-authorization-server", "/.well-known/oauth-authorization-server"),
    ],
    markdownNegotiation: { supported: false, contentType: "text/html", vary: null, contentSignal: null, markdownTokens: null, bodyLooksHtml: true, alternates: [] },
    requests: 6,
    budget: 25,
  };
  // The checks layer reports AI search blocks at site level.
  delete r.agentReadiness;
  return r;
}

describe("policy panel from report.aiPolicy", () => {
  const a = assessReport(withV09(), { catalog });

  it("fills the matrix from aiPolicy, not agentReadiness", () => {
    expect(a.policy.available).toBe(true);
    expect(a.policy.source).toBe("aiPolicy");
    const openai = a.policy.rows.find((r) => r.vendor === "OpenAI")!;
    expect(openai.training.state).toBe("blocked");
    expect(openai.search.state).toBe("allowed");
    expect(openai.user.state).toBe("no rule (allowed)");
    expect(openai.agent.state).toBe("not controllable by robots.txt");
    expect(openai.agent.signals.join(" ")).toContain("ChatGPT agent");
    expect(a.policy.rows.some((r) => r.vendor === "IETF AIPREF")).toBe(false);
  });

  it("carries Content-Signal, Content-Usage, __usage_ai-training, Bing preferences and snippet opt-outs", () => {
    expect(a.policy.contentSignals).toEqual({ search: "yes", aiTrain: "no", aiInput: "yes" });
    expect(a.policy.contentUsage).toEqual(["/ train-ai=n"]);
    expect(a.policy.usageAiTrainingGroup).toBe(true);
    expect(a.policy.bing).toEqual({ aiTraining: [{ value: "disallow", pages: 3 }], aiGrounding: [], legacy: [{ value: "noarchive", pages: 2 }] });
    expect(a.policy.snippetOptOutPages).toBe(2);
    expect(a.policy.snippetOptOutUrls).toEqual([`${ORIGIN}/about`, `${ORIGIN}/pricing`]);
    expect(a.policy.notes.join(" ")).toMatch(/anthropic-ai has its own robots.txt group/);
  });

  it("keeps opt-outs unscored", () => {
    const base = assessReport(withV09(), { catalog });
    const r = withV09();
    r.aiPolicy!.bots[0].status = "allowed";
    r.aiPolicy!.snippetOptOutPages = [];
    const other = assessReport(r, { catalog });
    expect(other.scorecards.seo.score).toBe(base.scorecards.seo.score);
    expect(other.scorecards.aeo.score).toBe(base.scorecards.aeo.score);
    expect(other.scorecards.agent.score).toBe(base.scorecards.agent.score);
  });
});

describe("protocol inventory from infrastructure.originProbes", () => {
  const a = assessReport(withV09(), { catalog });
  const row = (id: string) => a.scorecards.agent.protocols.find((p) => p.id === id)!;

  it("marks valid documents adopted, invalid 2xx broken and 404s not present, with evidence and consumers", () => {
    expect(row("api-catalog")).toMatchObject({ state: "adopted", evidence: "official" });
    expect(row("a2a").state).toBe("broken");
    expect(row("a2a").detail).toMatch(/returns an HTML page/);
    expect(row("mcp").state).toBe("not-present");
    expect(row("oauth").state).toBe("not-present");
    expect(row("markdown").state).toBe("not-present");
    expect(row("a2a").consumers.length).toBeGreaterThan(0);
  });

  it("says not checked when origin probes were skipped", () => {
    const r = withV09();
    delete r.infrastructure.originProbes;
    const x = assessReport(r, { catalog });
    const api = x.scorecards.agent.protocols.find((p) => p.id === "api-catalog")!;
    expect(api.state).toBe("not-checked");
    expect(api.detail).toMatch(/--no-probes/);
  });

  it("reports the AI user-agent edge probe as not checked unless it ran, and says so when it did", () => {
    expect(a.scorecards.agent.edgeProbe.status).toBe("not-checked");
    expect(a.scorecards.agent.edgeProbe.detail).toMatch(/--probe-ai-user-agents/);
    expect(a.scorecards.agent.edgeProbe.detail).toMatch(/authorized to test/);
    const r = cannedReport();
    r.agentReadiness!.aiUserAgentProbe = { userAgents: ["OAI-SearchBot"], urls: [`${ORIGIN}/`] };
    const ran = assessReport(r, { catalog }).scorecards.agent.edgeProbe;
    expect(ran.status).toBe("pass");
    expect(ran.detail).toMatch(/OAI-SearchBot/);
  });
});

describe("render-only checks", () => {
  it("are labeled needs --render when the crawl was not rendered, and not listed when it was", () => {
    const a = assessReport(cannedReport(), { catalog });
    expect(a.renderOnly.map((r) => r.code)).toEqual(["CONTENT_JS_DEPENDENT", "RENDER_SEO_TAGS_CHANGED"]);
    expect(a.renderOnly.every((r) => r.label === "needs --render")).toBe(true);
    expect(assessReport(cannedReport(), { catalog, render: true }).renderOnly).toEqual([]);
  });

  it("does not pass the JS gate on static hints alone", () => {
    const r = cannedReport();
    r.pages[3].issues.push({ code: "CONTENT_JS_DEPENDENT", severity: "medium", message: "Empty #root.", recommendation: "SSR." });
    const gate = assessReport(r, { catalog }).scorecards.aeo.gates.find((g) => g.id === "js-content")!;
    expect(gate.status).toBe("not-checked");
    expect(gate.detail).toMatch(/--render/);
  });
});

describe("renderers show the new panels", () => {
  it("agent, markdown and HTML label render-only checks and the edge probe", async () => {
    const { renderAgent, renderMarkdown } = await import("../src/output/index.js");
    const { renderHtmlReport } = await import("../src/report.js");
    const report = withV09();
    report.pages[3].issues.push({ code: "CONTENT_JS_DEPENDENT", severity: "medium", message: "Empty #root.", recommendation: "SSR." });
    const a = assessReport(report, { catalog });
    const ctx = { tool: { name: "seo-audit", version: "0.0.0" }, generatedAt: "2026-12-08T00:00:00.000Z", options: {} };
    const agent = renderAgent([{ url: report.startUrl, report, assessment: a }], ctx);
    expect(agent).toContain("NEEDS_RENDER RENDER_SEO_TAGS_CHANGED coverage=none");
    expect(agent).toMatch(/FINDING CONTENT_JS_DEPENDENT[\s\S]*?\n {2}NEEDS_RENDER /);
    expect(agent).toContain("PROBES ai_user_agents=no");
    expect(agent).toContain("EDGE_PROBE not-checked");
    expect(agent).toContain("PROTOCOL a2a state=broken");
    expect(agent).toContain("CONTENT_USAGE / train-ai=n");
    expect(agent).toContain("BING ai-training=disallow:3");
    const md = renderMarkdown([{ url: report.startUrl, report, assessment: a }], ctx);
    expect(md).toContain("(needs --render)");
    expect(md).toContain("**Needs --render:**");
    const html = renderHtmlReport(report, a);
    expect(html).toContain("needs --render");
    expect(html).toContain("CDN/WAF response to AI crawler user agents");

    const ran = cannedReport();
    ran.agentReadiness!.aiUserAgentProbe = { userAgents: ["OAI-SearchBot"], urls: [`${ORIGIN}/`] };
    const ranText = renderAgent([{ url: ran.startUrl, report: ran, assessment: assessReport(ran, { catalog }) }], ctx);
    expect(ranText).toContain("PROBES ai_user_agents=yes user_agents=OAI-SearchBot");
  });
});
