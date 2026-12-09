import { describe, expect, it } from "vitest";

import { assessReport, collectIssueInstances, AEO_CAPTION } from "../src/assess/index.js";
import { cannedReport, cleanReport, ORIGIN, testCatalog } from "./fixtures/canned-report.js";

const catalog = testCatalog();

describe("collectIssueInstances", () => {
  it("collects page, infrastructure and agent-readiness issues in a stable order", () => {
    const r = cannedReport();
    const all = collectIssueInstances(r);
    const pageCount = r.pages.reduce((n, p) => n + p.issues.length, 0);
    expect(all).toHaveLength(pageCount + r.infrastructure.issues.length + 1);
    expect(all.filter((i) => i.source === "agentReadiness").map((i) => i.code)).toEqual(["AI_SEARCH_CRAWLERS_BLOCKED"]);
    expect(all.find((i) => i.code === "ROBOTS_NO_SITEMAP")).toMatchObject({ scope: "site", url: null });
  });

  it("does not double count an agent-readiness issue that is also an infrastructure issue", () => {
    const r = cannedReport();
    r.infrastructure.issues.push({ ...r.agentReadiness!.issues[0] });
    expect(collectIssueInstances(r).filter((i) => i.code === "AI_SEARCH_CRAWLERS_BLOCKED")).toHaveLength(1);
  });
});

describe("assessReport: root causes", () => {
  const a = assessReport(cannedReport(), { catalog, maxPages: 100 });

  it("collapses a header code on >=80% of HTML pages into one site-wide cause listing the exceptions", () => {
    const f = a.findings.find((x) => x.code === "HEADER_HSTS_MISSING")!;
    expect(f.siteWide).not.toBeNull();
    expect(f.siteWide!.affectedHtmlPages).toBe(96);
    expect(f.siteWide!.exceptions).toEqual([`${ORIGIN}/legacy`, `${ORIGIN}/press`, `${ORIGIN}/team`, `${ORIGIN}/careers`].sort());
    const g = a.rootCauses.find((x) => x.kind === "site-wide" && x.codes.includes("HEADER_HSTS_MISSING"))!;
    expect(g.cause).toMatch(/set on all responses/i);
    expect(g.fix).toMatch(/fix once/i);
    expect(g.fix).toMatch(/Next\.js/);
    expect(g.fix).toMatch(/Cloudflare/);
    expect(g.exceptions).toHaveLength(4);
    // 87/100 is also >= 80%.
    expect(a.findings.find((x) => x.code === "HEADER_CACHE_CONTROL_AGGRESSIVE_NOCACHE")!.siteWide).not.toBeNull();
  });

  it("counts a site-wide code once toward the score, as a site issue", () => {
    const d = a.scorecards.seo.deductions.filter((x) => x.code === "HEADER_HSTS_MISSING");
    expect(d).toHaveLength(1);
    expect(d[0].ratio).toBe(1);
    expect(d[0].points).toBeCloseTo(0.06 * 1 * 1 * 100, 5);
    const item = a.actionPlan.find((x) => x.code === "HEADER_HSTS_MISSING")!;
    expect(item.scope).toBe("site-wide");
    expect(item.instances).toBe(1);
  });

  it("groups a code by URL template", () => {
    const g = a.rootCauses.find((x) => x.kind === "template" && x.codes[0] === "META_DESCRIPTION_MISSING")!;
    expect(g.label).toBe("/blog/*");
    expect(g.urls).toHaveLength(38);
    expect(g.cause).toMatch(/38 of 40 crawled pages under \/blog\/\*/);
  });

  it("groups same-value causes: shared broken link target and title suffix", () => {
    const link = a.rootCauses.find((x) => x.kind === "same-value" && x.codes.includes("INTERNAL_LINK_BROKEN"))!;
    expect(link.urls).toHaveLength(5);
    expect(link.label).toMatch(/old-page/);
    const suffix = a.rootCauses.find((x) => x.kind === "same-value" && x.label.includes("Example Corp Global Solutions"))!;
    expect(suffix.codes).toContain("TITLE_TOO_LONG");
    expect(suffix.urls).toHaveLength(30);
  });

  it("uses the platform fix when the catalog has one, else the generic or issue fix", () => {
    const md = a.findings.find((x) => x.code === "META_DESCRIPTION_MISSING")!;
    expect(md.platformFix?.platform).toBe("nextjs");
    expect(md.fix).toMatch(/metadata/);
    const broken = a.findings.find((x) => x.code === "INTERNAL_LINK_BROKEN")!;
    expect(broken.cataloged).toBe(false);
    expect(broken.pillar).toBe("seo");
    expect(broken.fix).toBe("Update or remove the link.");
    expect(broken.title).toMatch(/old-page/);
  });
});

describe("assessReport: scorecards", () => {
  it("SEO score follows 100 - sum(sev x evidence x ratio x 100) and ignores practitioner and info", () => {
    const a = assessReport(cannedReport(), { catalog });
    const total = a.scorecards.seo.deductions.reduce((n, d) => n + d.points, 0);
    expect(a.scorecards.seo.score).toBe(Math.max(0, Math.min(100, Math.round(100 - total))));
    expect(a.scorecards.seo.unscored).toContain("LOW_WORD_COUNT");
    expect(a.scorecards.seo.deductions.some((d) => d.code === "LOW_WORD_COUNT")).toBe(false);
    expect(a.scorecards.seo.deductions.some((d) => d.severity === "info")).toBe(false);
    const meta = a.scorecards.seo.deductions.find((d) => d.code === "META_DESCRIPTION_MISSING")!;
    expect(meta.ratio).toBeCloseTo(38 / 100, 5);
  });

  it("AEO: a high AI-search-crawler block fails a gate, blocks, and caps extractability at 40", () => {
    const a = assessReport(cannedReport(), { catalog });
    const gate = a.scorecards.aeo.gates.find((g) => g.id === "ai-search-crawlers")!;
    expect(gate.status).toBe("fail");
    expect(a.scorecards.aeo.status).toBe("blocked");
    expect(a.scorecards.aeo.capped).toBe(true);
    expect(a.scorecards.aeo.score).toBeLessThanOrEqual(40);
    expect(a.scorecards.aeo.caption).toBe(AEO_CAPTION);
    expect(a.scorecards.aeo.gates.find((g) => g.id === "log-ai-bots")!.status).toBe("not-checked");
  });

  it("a clean report scores 100 / accessible", () => {
    const a = assessReport(cleanReport(), { catalog });
    expect(a.scorecards.seo.score).toBe(100);
    expect(a.scorecards.agent.score).toBe(100);
    expect(a.scorecards.aeo.status).toBe("accessible");
    expect(a.actionPlan).toEqual([]);
  });

  it("captions do not overclaim", () => {
    const a = assessReport(cannedReport(), { catalog });
    for (const c of [a.scorecards.seo.caption, a.scorecards.aeo.caption, a.scorecards.agent.caption]) {
      expect(c).not.toMatch(/AI ranking|guaranteed|optimized for ChatGPT|AI SEO score/i);
    }
    expect(a.scorecards.aeo.caption).toMatch(/does not measure or predict how often you are cited/);
  });
});

describe("assessReport: plan, policy, protocols", () => {
  const a = assessReport(cannedReport(), { catalog, maxPages: 100 });

  it("puts high-severity and gate-failing codes first, ranked deterministically", () => {
    const first = a.actionPlan.filter((x) => x.bucket === "fix-first").map((x) => x.code);
    expect(first).toContain("AI_SEARCH_CRAWLERS_BLOCKED");
    expect(first).toContain("INTERNAL_LINK_BROKEN");
    expect(a.actionPlan.map((x) => x.rank)).toEqual(a.actionPlan.map((_, i) => i + 1));
    const buckets = a.actionPlan.map((x) => x.bucket);
    const order = { "fix-first": 0, next: 1, later: 2 } as const;
    expect([...buckets].sort((x, y) => order[x] - order[y])).toEqual(buckets);
    const meta = a.actionPlan.find((x) => x.code === "META_DESCRIPTION_MISSING")!;
    expect(meta.traffic?.clicks).toBe(1500);
    expect(meta.rootCauses.length).toBeGreaterThan(0);
    expect(meta.fixSource).toBe("platform");
  });

  it("builds the AI usage policy panel with mandatory notes", () => {
    const openai = a.policy.rows.find((r) => r.vendor === "OpenAI")!;
    expect(openai.training.state).toBe("blocked");
    expect(openai.search.state).toBe("blocked");
    expect(openai.search.signals.join(" ")).toMatch(/\* fallback/);
    expect(openai.user.state).toBe("no rule (allowed)");
    expect(openai.agent.state).toBe("not controllable by robots.txt");
    expect(a.policy.rows.find((r) => r.vendor === "Anthropic")!.search.state).toBe("partial");
    expect(a.policy.notes.join("\n")).toMatch(/Search generative AI setting/);
    expect(a.policy.notes.join("\n")).toMatch(/2027-02-01/);
    expect(a.policy.notes.join("\n")).toMatch(/2027-03-01/);
  });

  it("lists protocols as an inventory", () => {
    const byId = Object.fromEntries(a.scorecards.agent.protocols.map((p) => [p.id, p.state]));
    expect(byId["api-catalog"]).toBe("adopted");
    expect(byId["llms-txt"]).toBe("not-present");
    expect(byId["mcp"]).toBe("not-present");
    expect(byId["webmcp"]).toBe("not-checked");
  });

  it("reports coverage, blind spots and next commands", () => {
    expect(a.coverage.capReached).toBe(true);
    expect(a.coverage.notes.join(" ")).toMatch(/340/);
    expect(a.blindSpots.join(" ")).toMatch(/Search Console/);
    expect(a.nextCommands.some((c) => c.includes("seo-audit issues"))).toBe(true);
  });

  it("is deterministic", () => {
    const b = assessReport(cannedReport(), { catalog, maxPages: 100 });
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
  });

  it("degrades with no catalog entries and no platform", () => {
    const r = cannedReport();
    r.platform = null;
    const x = assessReport(r, { catalog: () => undefined });
    expect(x.platform).toBeNull();
    expect(x.findings.every((f) => !f.cataloged)).toBe(true);
    expect(x.findings.find((f) => f.code === "HEADER_HSTS_MISSING")!.fix).toBe(
      "Send Strict-Transport-Security: max-age=31536000; includeSubDomains.",
    );
    expect(x.rootCauses.find((g) => g.kind === "site-wide")!.fix).toMatch(/server, CDN or framework/);
  });

  it("flags likely client-rendered pages for --render", () => {
    const r = cannedReport();
    r.platform = { id: "react-spa", confidence: 0.8, evidence: [] };
    for (const p of r.pages.slice(0, 3)) p.checks.wordCount = 5;
    const x = assessReport(r, { catalog });
    expect(x.render.suggested).toBe(true);
    expect(x.render.candidates).toEqual(expect.arrayContaining(r.pages.slice(0, 3).map((p) => p.finalUrl)));
    expect(x.render.candidates).not.toContain(`${ORIGIN}/about`);
    expect(assessReport(cannedReport(), { catalog }).render.suggested).toBe(false);
    expect(x.nextCommands.some((c) => c.includes("--render"))).toBe(true);
  });
});

describe("primaryOrigin", () => {
  it("uses the origin most pages were served from after a redirect", async () => {
    const { primaryOrigin } = await import("../src/assess/urls.js");
    expect(primaryOrigin("https://example.com/", ["https://www.example.com/", "https://www.example.com/a"])).toBe("https://www.example.com");
    expect(primaryOrigin("https://example.com/", ["https://example.com/", "https://www.example.com/a"])).toBe("https://example.com");
    expect(primaryOrigin("https://example.com/", [])).toBe("https://example.com");
  });
});
