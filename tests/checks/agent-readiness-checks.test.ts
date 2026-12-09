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
import type { PageReport } from "../../src/types.js";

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
    expect(policy.every((p) => p.status === "allowed" && p.source === "wildcard")).toBe(true);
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

  it("is unspecified when robots.txt has no applicable group", () => {
    const policy = evaluateAiBotPolicy("", "https://example.com");
    expect(policy.every((p) => p.status === "unspecified" && p.source === "none")).toBe(true);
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

  it("applies legacy anthropic-ai rules to ClaudeBot (Anthropic honours them)", () => {
    const policy = evaluateAiBotPolicy("User-agent: anthropic-ai\nDisallow: /\n", "https://example.com");
    const claude = policy.find((p) => p.userAgent === "ClaudeBot")!;
    expect(claude.status).toBe("blocked");
    expect(claude.source).toBe("specific");
    expect(claude.matchedRule).toBe("User-agent: anthropic-ai");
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
    expect(evaluateAiBotPolicy(rules, "https://example.com").every((p) => p.status === "blocked")).toBe(true);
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
    expect(signals).toEqual({ search: "yes", aiTrain: "no", aiInput: "yes" });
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
    expect(report.issues.some((i) => i.code === "AGENT_NO_EXPLICIT_AI_POLICY")).toBe(true);
    expect(report.issues.some((i) => i.code === "AGENT_HOMEPAGE_NO_ORG")).toBe(true);
  });

  it("returns a high score when most signals are present", () => {
    const goodLlms = `# Example\n\n## Docs\n- [API](https://example.com/api)\n- [Guide](https://example.com/guide)\n\nMore text to push past 200 bytes so the size sanity check passes for the agent-readiness rubric here.\n`;
    const robotsText = `User-agent: GPTBot\nAllow: /\n\nContent-Signal: search=yes, ai-train=no\n`;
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

  it("flags blocking AI search bots alongside a training opt-out (common AEO mistake)", () => {
    const report = reportFor(
      "User-agent: GPTBot\nUser-agent: ClaudeBot\nUser-agent: OAI-SearchBot\nUser-agent: PerplexityBot\nDisallow: /\n",
    );
    const issue = report.issues.find((i) => i.code === "AGENT_TRAINING_OPTOUT_BLOCKS_SEARCH");
    expect(issue?.severity).toBe("medium");
    expect(issue?.message).toMatch(/OAI-SearchBot/);
    expect(issue?.message).toMatch(/PerplexityBot/);
  });

  it("does not flag a training-only opt-out", () => {
    const report = reportFor("User-agent: GPTBot\nUser-agent: ClaudeBot\nUser-agent: Google-Extended\nDisallow: /\n");
    expect(report.issues.some((i) => i.code === "AGENT_TRAINING_OPTOUT_BLOCKS_SEARCH")).toBe(false);
    expect(report.issues.some((i) => i.code === "AGENT_AI_SEARCH_BOTS_BLOCKED")).toBe(false);
    expect(report.issues.some((i) => i.code === "AGENT_NO_EXPLICIT_AI_POLICY")).toBe(false);
  });

  it("flags AI search bots blocked by a blanket wildcard rule", () => {
    const report = reportFor("User-agent: *\nDisallow: /\n");
    expect(report.issues.some((i) => i.code === "AGENT_AI_SEARCH_BOTS_BLOCKED")).toBe(true);
    expect(report.issues.some((i) => i.code === "AGENT_TRAINING_OPTOUT_BLOCKS_SEARCH")).toBe(false);
  });

  it("does not count wildcard-only coverage as an explicit AI policy", () => {
    const report = reportFor("User-agent: *\nDisallow: /admin/\n");
    expect(report.issues.some((i) => i.code === "AGENT_NO_EXPLICIT_AI_POLICY")).toBe(true);
  });
});
