import { describe, it, expect } from "vitest";
import {
  buildAgentReadinessReport,
  evaluateAiBotPolicy,
  evaluateLlmsTxt,
  evaluateSchemaCoverage,
  parseContentSignals,
  KNOWN_AI_USER_AGENTS,
} from "../../src/checks/agent-readiness-checks.js";
import { parseRobotsRules } from "../../src/checks/robots-checks.js";
import type { AgentBotPolicy, PageReport } from "../../src/types.js";

function makePage(overrides: Partial<PageReport> & { url: string; schemaTypes?: string[] }): PageReport {
  return {
    url: overrides.url,
    finalUrl: overrides.finalUrl ?? overrides.url,
    status: 200,
    contentType: "text/html",
    redirectChain: [],
    checks: {
      title: null,
      titleLength: 0,
      metaDescription: null,
      metaDescriptionLength: 0,
      canonical: null,
      htmlLang: null,
      expectedLocale: null,
      hreflang: [],
      robotsMeta: null,
      h1s: [],
      wordCount: 0,
      imagesTotal: 0,
      imagesMissingAlt: 0,
      internalLinks: 0,
      incomingInternalLinks: 0,
      internalLinksWithoutAnchorText: 0,
      internalLinksWithNonDescriptiveAnchorText: 0,
      externalLinks: 0,
      inSitemap: false,
      openGraph: { title: null, description: null, image: null },
      schemaTypes: overrides.schemaTypes ?? [],
      bodyText: null,
    },
    issues: [],
    discoveredLinks: [],
  };
}

/** Entries decided by robots.txt groups (agents and the no-fallback AIPREF token excluded). */
const robotsControlled = (policy: AgentBotPolicy[]) =>
  policy.filter((p) => p.category !== "agent" && p.userAgent !== "__usage_ai-training");

describe("evaluateAiBotPolicy", () => {
  it("classifies explicit allow and disallow blocks", () => {
    const rules = parseRobotsRules(`
User-agent: GPTBot
Disallow: /

User-agent: ClaudeBot
Allow: /
`);
    const policy = evaluateAiBotPolicy(rules, "https://example.com");
    const gpt = policy.find((p) => p.userAgent === "GPTBot");
    const claude = policy.find((p) => p.userAgent === "ClaudeBot");
    expect(gpt?.status).toBe("blocked");
    expect(claude?.status).toBe("allowed");
  });

  it("applies the wildcard group when an AI bot has no group of its own", () => {
    const policy = evaluateAiBotPolicy("User-agent: *\nDisallow: /\n", "https://example.com");
    const gpt = policy.find((p) => p.userAgent === "GPTBot")!;
    expect(gpt.status).toBe("blocked");
    expect(gpt.source).toBe("wildcard");
    expect(gpt.matchedRule).toBe("User-agent: *");
  });

  it("reports wildcard-allowed bots as allowed via the wildcard group", () => {
    const policy = evaluateAiBotPolicy("User-agent: *\nDisallow: /admin/\n", "https://example.com");
    expect(policy.every((p) => p.status === "allowed")).toBe(true);
    expect(robotsControlled(policy).every((p) => p.source === "wildcard")).toBe(true);
  });

  it("lets a specific group override the wildcard group", () => {
    const policy = evaluateAiBotPolicy(
      "User-agent: *\nDisallow: /\n\nUser-agent: OAI-SearchBot\nAllow: /\n",
      "https://example.com",
    );
    expect(policy.find((p) => p.userAgent === "OAI-SearchBot")?.status).toBe("allowed");
    expect(policy.find((p) => p.userAgent === "OAI-SearchBot")?.source).toBe("specific");
    expect(policy.find((p) => p.userAgent === "GPTBot")?.status).toBe("blocked");
  });

  it("groups consecutive user-agent lines (RFC 9309)", () => {
    const policy = evaluateAiBotPolicy(
      "User-agent: GPTBot\nUser-agent: CCBot\nDisallow: /\n",
      "https://example.com",
    );
    expect(policy.find((p) => p.userAgent === "GPTBot")?.status).toBe("blocked");
    expect(policy.find((p) => p.userAgent === "CCBot")?.status).toBe("blocked");
  });

  it("is allowed by default when robots.txt has no applicable group", () => {
    const policy = evaluateAiBotPolicy("", "https://example.com");
    expect(policy.every((p) => p.status === "allowed" && p.source === "none")).toBe(true);
  });

  it("marks a bot partial when crawled pages are blocked but / is allowed", () => {
    const policy = evaluateAiBotPolicy("User-agent: ClaudeBot\nDisallow: /blog/\n", "https://example.com", [
      "https://example.com/blog/post-1",
      "https://example.com/about",
    ]);
    const claude = policy.find((p) => p.userAgent === "ClaudeBot")!;
    expect(claude.status).toBe("partial");
    expect(claude.blockedPaths).toEqual(["/blog/post-1"]);
  });

  it("supports * and $ in paths with longest-match, Allow wins ties", () => {
    const text = "User-agent: GPTBot\nDisallow: /*.pdf$\nDisallow: /p\nAllow: /p\n";
    const policy = evaluateAiBotPolicy(text, "https://example.com", [
      "https://example.com/doc.pdf",
      "https://example.com/page",
    ]);
    const gpt = policy.find((p) => p.userAgent === "GPTBot")!;
    expect(gpt.blockedPaths).toEqual(["/doc.pdf"]);
  });

  it("treats anthropic-ai as a legacy token that doesn't control ClaudeBot", () => {
    const policy = evaluateAiBotPolicy("User-agent: anthropic-ai\nDisallow: /\n", "https://example.com");
    expect(policy.find((p) => p.userAgent === "ClaudeBot")!.status).toBe("allowed");
    const legacy = policy.find((p) => p.userAgent === "anthropic-ai")!;
    expect(legacy.category).toBe("legacy");
    expect(legacy.note).toMatch(/ineffective/);
  });

  it("classifies bots as training / search / user", () => {
    const policy = evaluateAiBotPolicy("", "https://example.com");
    const cat = (ua: string) => policy.find((p) => p.userAgent === ua)?.category;
    expect(cat("GPTBot")).toBe("training");
    expect(cat("ClaudeBot")).toBe("training");
    expect(cat("Google-Extended")).toBe("training");
    expect(cat("OAI-SearchBot")).toBe("search");
    expect(cat("Claude-SearchBot")).toBe("search");
    expect(cat("PerplexityBot")).toBe("search");
    expect(cat("ChatGPT-User")).toBe("user");
    expect(cat("Claude-User")).toBe("user");
    expect(cat("Perplexity-User")).toBe("user");
  });

  it("parses the legacy RobotsRules map too", () => {
    const rules = parseRobotsRules("User-agent: *\nDisallow: /\n");
    expect(robotsControlled(evaluateAiBotPolicy(rules, "https://example.com")).every((p) => p.status === "blocked")).toBe(true);
  });

  it("returns one entry per known AI user agent", () => {
    const policy = evaluateAiBotPolicy({}, "https://example.com");
    expect(policy).toHaveLength(KNOWN_AI_USER_AGENTS.length);
  });
});

describe("parseContentSignals", () => {
  it("parses content-signal directives with comma-separated key=value pairs", () => {
    const signals = parseContentSignals(
      `User-agent: *\nContent-Signal: search=yes, ai-train=no, ai-input=yes\n`,
    );
    expect(signals).toMatchObject({ search: "yes", aiTrain: "no", aiInput: "yes" });
  });

  it("returns unspecified when no signals are declared", () => {
    expect(parseContentSignals("User-agent: *\nDisallow: /private/\n")).toEqual({
      search: "unspecified",
      aiTrain: "unspecified",
      aiInput: "unspecified",
    });
  });
});

describe("evaluateLlmsTxt", () => {
  it("counts headings, links, and bytes", () => {
    const text = `# Example
A short summary.

## Docs
- [API](https://example.com/api)
- [Guide](https://example.com/guide)

## Examples
- [Sample](https://example.com/sample)
`;
    const result = evaluateLlmsTxt(text);
    expect(result.hasH1).toBe(true);
    expect(result.sectionCount).toBe(2);
    expect(result.linkCount).toBe(3);
    expect(result.byteSize).toBeGreaterThan(50);
  });

  it("flags missing H1 and zero links on an empty file", () => {
    const result = evaluateLlmsTxt("");
    expect(result.hasH1).toBe(false);
    expect(result.sectionCount).toBe(0);
    expect(result.linkCount).toBe(0);
    expect(result.byteSize).toBe(0);
  });
});

describe("evaluateSchemaCoverage", () => {
  it("detects Organization/WebSite on the homepage", () => {
    const pages = [
      makePage({ url: "https://example.com/", schemaTypes: ["Organization"] }),
      makePage({ url: "https://example.com/about" }),
    ];
    const cov = evaluateSchemaCoverage(pages, "https://example.com/");
    expect(cov.homepageHasOrgOrWebsite).toBe(true);
  });

  it("counts article-like pages with and without Article schema", () => {
    const pages = [
      makePage({ url: "https://example.com/blog/foo", schemaTypes: ["BlogPosting"] }),
      makePage({ url: "https://example.com/blog/bar" }),
      makePage({ url: "https://example.com/news/baz", schemaTypes: ["NewsArticle"] }),
      makePage({ url: "https://example.com/about" }),
    ];
    const cov = evaluateSchemaCoverage(pages, "https://example.com/");
    expect(cov.articleLikePages).toBe(3);
    expect(cov.articleLikePagesWithSchema).toBe(2);
  });
});

describe("buildAgentReadinessReport", () => {
  it("returns a low score for a site with no readiness signals", () => {
    const report = buildAgentReadinessReport({
      startUrl: "https://example.com/",
      pages: [makePage({ url: "https://example.com/" })],
      robotsTxtPresent: false,
      robotsText: "",
      robotsRules: {},
      sitemapPresent: false,
      llmsTxtPresent: false,
      llmsText: null,
      llmsFullTxtPresent: false,
      markdownNegotiationSupported: false,
      linkHeaderPresent: false,
      linkHeaderRels: [],
      webBotAuthAdvertised: false,
      wellKnownProbes: [],
    });
    expect(report.score).toBeLessThan(40);
    expect(report.issues.find((i) => i.code === "AGENT_NO_EXPLICIT_AI_POLICY")?.severity).toBe("info");
    expect(report.issues.some((i) => i.code === "AGENT_HOMEPAGE_NO_ORG")).toBe(true);
  });

  it("returns a high score when most signals are present", () => {
    const goodLlms = `# Example\n\n## Docs\n- [API](https://example.com/api)\n- [Guide](https://example.com/guide)\n\nMore text to push past 200 bytes so the size sanity check passes for the agent-readiness rubric here.\n`;
    const robotsText = `User-agent: GPTBot\nAllow: /\n\nUser-agent: *\nContent-Signal: search=yes, ai-train=no\nAllow: /\n`;
    const robotsRules = parseRobotsRules(robotsText);
    const report = buildAgentReadinessReport({
      startUrl: "https://example.com/",
      pages: [
        makePage({ url: "https://example.com/", schemaTypes: ["Organization", "WebSite"] }),
        makePage({ url: "https://example.com/blog/foo", schemaTypes: ["BlogPosting"] }),
      ],
      robotsTxtPresent: true,
      robotsText,
      robotsRules,
      sitemapPresent: true,
      llmsTxtPresent: true,
      llmsText: goodLlms,
      llmsFullTxtPresent: true,
      markdownNegotiationSupported: true,
      linkHeaderPresent: true,
      linkHeaderRels: ["alternate"],
      webBotAuthAdvertised: true,
      wellKnownProbes: [
        { name: "agent-skills", url: "https://example.com/.well-known/agent-skills/index.json", status: 200, present: true },
        { name: "api-catalog", url: "https://example.com/.well-known/api-catalog", status: 200, present: true },
        { name: "mcp-server-card", url: "https://example.com/.well-known/mcp/server-card.json", status: 200, present: true },
        { name: "oauth-authorization-server", url: "https://example.com/.well-known/oauth-authorization-server", status: 200, present: true },
        { name: "oauth-protected-resource", url: "https://example.com/.well-known/oauth-protected-resource", status: 404, present: false },
      ],
    });
    expect(report.score).toBeGreaterThanOrEqual(70);
    expect(report.issues.some((i) => i.code === "AGENT_NO_EXPLICIT_AI_POLICY")).toBe(false);
    expect(report.issues.some((i) => i.code === "AGENT_HOMEPAGE_NO_ORG")).toBe(false);
    expect(report.botAccessControl.contentSignals.search).toBe("yes");
    expect(report.botAccessControl.contentSignals.aiTrain).toBe("no");
  });

  it("flags article-like pages without Article schema", () => {
    const report = buildAgentReadinessReport({
      startUrl: "https://example.com/",
      pages: [
        makePage({ url: "https://example.com/", schemaTypes: ["Organization"] }),
        makePage({ url: "https://example.com/blog/post-a" }),
        makePage({ url: "https://example.com/blog/post-b" }),
      ],
      robotsTxtPresent: true,
      robotsText: "",
      robotsRules: {},
      sitemapPresent: true,
      llmsTxtPresent: false,
      llmsText: null,
      llmsFullTxtPresent: false,
      markdownNegotiationSupported: false,
      linkHeaderPresent: false,
      linkHeaderRels: [],
      webBotAuthAdvertised: false,
      wellKnownProbes: [],
    });
    expect(report.issues.some((i) => i.code === "AGENT_ARTICLES_NO_SCHEMA")).toBe(true);
    expect(report.capabilities.schemaCoverage.articleLikePages).toBe(2);
    expect(report.capabilities.schemaCoverage.articleLikePagesWithSchema).toBe(0);
  });

  const baseArgs = {
    startUrl: "https://example.com/",
    pages: [makePage({ url: "https://example.com/", schemaTypes: ["Organization"] })],
    robotsTxtPresent: true,
    robotsText: "",
    robotsRules: {},
    sitemapPresent: true,
    llmsTxtPresent: false,
    llmsText: null,
    llmsFullTxtPresent: false,
    markdownNegotiationSupported: false,
    linkHeaderPresent: false,
    linkHeaderRels: [],
    webBotAuthAdvertised: false,
    wellKnownProbes: [],
  };

  const reportFor = (robotsText: string) =>
    buildAgentReadinessReport({
      startUrl: "https://example.com/",
      pages: [makePage({ url: "https://example.com/", schemaTypes: ["Organization"] })],
      robotsTxtPresent: true,
      robotsText,
      robotsRules: parseRobotsRules(robotsText),
      sitemapPresent: true,
      llmsTxtPresent: false,
      llmsText: null,
      llmsFullTxtPresent: false,
      markdownNegotiationSupported: false,
      linkHeaderPresent: false,
      linkHeaderRels: [],
      webBotAuthAdvertised: false,
      wellKnownProbes: [],
    });

  it("leaves AI_SEARCH_CRAWLERS_BLOCKED and AI_PREFERENCE_CONFLICT to the default path", () => {
    const report = reportFor("User-agent: *\nContent-Signal: search=yes\nDisallow: /\n");
    const codes = report.issues.map((i) => i.code);
    expect(codes).not.toContain("AI_SEARCH_CRAWLERS_BLOCKED");
    expect(codes).not.toContain("AI_PREFERENCE_CONFLICT");
    expect(codes).not.toContain("AGENT_AI_SEARCH_BOTS_BLOCKED");
    expect(codes).not.toContain("AGENT_TRAINING_OPTOUT_BLOCKS_SEARCH");
  });

  it("does not flag a training-only opt-out", () => {
    const report = reportFor("User-agent: GPTBot\nUser-agent: ClaudeBot\nUser-agent: Google-Extended\nDisallow: /\n");
    expect(report.issues).toEqual([]);
  });

  it("reports blocked user fetchers as info", () => {
    const report = reportFor("User-agent: ChatGPT-User\nDisallow: /\n");
    expect(report.issues.find((i) => i.code === "AGENT_AI_USER_FETCHERS_BLOCKED")?.severity).toBe("info");
  });

  it("does not count wildcard-only coverage as an explicit AI policy", () => {
    const report = reportFor("User-agent: *\nDisallow: /admin/\n");
    expect(report.issues.some((i) => i.code === "AGENT_NO_EXPLICIT_AI_POLICY")).toBe(true);
  });

  it("downgrades llms.txt section/link checks to info, keeps NO_H1 low", () => {
    const report = buildAgentReadinessReport({ ...baseArgs, llmsTxtPresent: true, llmsText: "Just text, no heading." });
    const sev = (code: string) => report.issues.find((i) => i.code === code)?.severity;
    expect(sev("AGENT_LLMSTXT_NO_H1")).toBe("low");
    expect(sev("AGENT_LLMSTXT_NO_SECTIONS")).toBe("info");
    expect(sev("AGENT_LLMSTXT_NO_LINKS")).toBe("info");
    expect(report.contentAccessibility.llmsTxtAnalysis?.baseUrl).toBeNull();
  });

  it("rewords schema checks around rich results and entity clarity", () => {
    const report = buildAgentReadinessReport({
      ...baseArgs,
      pages: [makePage({ url: "https://example.com/" }), makePage({ url: "https://example.com/blog/a" })],
    });
    const articles = report.issues.find((i) => i.code === "AGENT_ARTICLES_NO_SCHEMA")!;
    const org = report.issues.find((i) => i.code === "AGENT_HOMEPAGE_NO_ORG")!;
    expect(articles.severity).toBe("low");
    expect(org.severity).toBe("low");
    expect(articles.recommendation).toMatch(/rich result/i);
    expect(articles.recommendation).toMatch(/no special schema/i);
    expect(org.recommendation).toMatch(/entity/i);
  });

  it("includes markdown, discovery and extra issues; uses headers for signals", () => {
    const report = buildAgentReadinessReport({
      ...baseArgs,
      markdownNegotiation: {
        supported: true, contentType: "text/markdown", vary: null, contentSignal: null, markdownTokens: null,
        bodyLooksHtml: false, defaultAcceptGetsMarkdown: false, alternates: [],
      },
      wellKnownProbes: [
        { name: "agent-json", url: "https://example.com/.well-known/agent.json", status: 200, present: true, valid: true, legacy: true },
      ],
      contentSignalHeader: ["ai-train=no"],
      contentUsageHeader: ["train-ai=n"],
      extraIssues: [{ code: "AGENT_LLMSTXT_LINKS_BROKEN", severity: "low", message: "m", recommendation: "r" }],
    });
    const codes = report.issues.map((i) => i.code);
    expect(codes).toContain("AGENT_MARKDOWN_NEGOTIATION_FLAWED");
    expect(codes).toContain("AGENT_DISCOVERY_NONCONFORMANT");
    expect(codes).toContain("AGENT_LLMSTXT_LINKS_BROKEN");
    expect(report.contentAccessibility.markdownNegotiationSupported).toBe(true);
    expect(report.contentAccessibility.markdownNegotiation?.vary).toBeNull();
    expect(report.botAccessControl.contentSignals.aiTrain).toBe("no");
    expect(report.botAccessControl.contentUsage?.rules).toEqual([{ path: null, prefs: { "train-ai": "n" } }]);
  });

  it("scores only valid well-known probes and gives no points for web-bot-auth", () => {
    const probe = { name: "api-catalog", url: "https://example.com/.well-known/api-catalog", status: 200 };
    const valid = buildAgentReadinessReport({ ...baseArgs, wellKnownProbes: [{ ...probe, present: true, valid: true }] });
    const invalid = buildAgentReadinessReport({ ...baseArgs, wellKnownProbes: [{ ...probe, present: false, valid: false }] });
    expect(valid.subscores.capabilities).toBeGreaterThan(invalid.subscores.capabilities);
    const withAuth = buildAgentReadinessReport({ ...baseArgs, webBotAuthAdvertised: true });
    const withoutAuth = buildAgentReadinessReport({ ...baseArgs, webBotAuthAdvertised: false });
    expect(withAuth.subscores.botAccessControl).toBe(withoutAuth.subscores.botAccessControl);
    expect(withAuth.botAccessControl.webBotAuthAdvertised).toBe(true);
  });

  it("caps llms.txt at 30 and markdown at 20 content points", () => {
    const goodLlms = `# Example\n\n> Summary\n\n## Docs\n- [API](https://example.com/api)\n${"x".repeat(300)}\n`;
    const full = buildAgentReadinessReport({
      ...baseArgs,
      robotsTxtPresent: false,
      sitemapPresent: false,
      llmsTxtPresent: true,
      llmsText: goodLlms,
      llmsFullTxtPresent: true,
    });
    expect(full.subscores.contentAccessibility).toBe(30);
    const md = buildAgentReadinessReport({ ...baseArgs, robotsTxtPresent: false, sitemapPresent: false, markdownNegotiationSupported: true });
    expect(md.subscores.contentAccessibility).toBe(20);
  });
});
