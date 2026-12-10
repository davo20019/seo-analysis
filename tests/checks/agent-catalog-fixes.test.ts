// Regression tests for the 2026-12-09 catalog-accuracy pass: robots fallbacks,
// Bing directive scope, markdown Content-Signal, discovery specs, homepage and
// article detection.
import { describe, expect, it } from "vitest";
import { load } from "cheerio";

import {
  AI_USER_AGENTS,
  aiUserAgent,
  buildAgentReadinessReport,
  checkAiPreferenceConflict,
  checkAiSearchCrawlersBlocked,
  checkDiscoveryConformance,
  evaluateAiBotPolicy,
  evaluateSchemaCoverage,
  parseContentSignals,
  parseContentUsage,
} from "../../src/checks/agent-readiness-checks.js";
import { checkMergedAiGroups, mergedAiGroupConflicts } from "../../src/checks/agent-policy.js";
import { isArticleLikePath } from "../../src/checks/agent-readiness-checks.js";
import { parseRobotsTxt } from "../../src/checks/robots-checks.js";
import {
  bingAiPreferences,
  bingLegacyDirectives,
  buildBingLegacyIssue,
  checkRobotsDirectives,
  genericAiPreferenceDirectives,
  parseRobotsDirectives,
} from "../../src/checks/robots-directives.js";
import type { AgentWellKnownProbe, PageReport } from "../../src/types.js";

const groupsOf = (text: string) => parseRobotsTxt(text).groups;

describe("registry (2026-12-09 vendor docs)", () => {
  it("uses the current vendor UA strings for the edge probe", () => {
    expect(aiUserAgent("OAI-SearchBot")?.uaString).toContain("Chrome/131.0.0.0 Safari/537.36; compatible; OAI-SearchBot/1.4; +https://openai.com/searchbot");
    expect(aiUserAgent("PerplexityBot")?.uaString).toBe("Mozilla/5.0 (compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)");
    expect(aiUserAgent("GPTBot")?.uaString).toContain("GPTBot/1.4");
    expect(aiUserAgent("Claude-SearchBot")?.uaVerified).toBe(false);
  });

  it("lists current IP lists and new tokens", () => {
    expect(aiUserAgent("PerplexityBot")?.ipListUrl).toBe("https://www.perplexity.ai/perplexitybot.json");
    expect(aiUserAgent("Claude-Agent")?.ipListUrl).toBe("https://claude.com/.well-known/sail");
    expect(aiUserAgent("Google-Agent")?.ipListUrl).toBe("https://developers.google.com/static/crawling/ipranges/user-triggered-agents.json");
    expect(aiUserAgent("OAI-AdsBot")?.ipListUrl).toBe("https://openai.com/adsbot.json");
    expect(aiUserAgent("MistralAI-Index")?.ipListUrl).toBe("https://mistral.ai/mistralai-index-ips.json");
    expect(aiUserAgent("Google-GeminiNotebook")?.purpose).toBe("user");
    expect(aiUserAgent("Meta-ExternalAds")?.purpose).toBe("info");
    expect(aiUserAgent("Applebot")?.fallbackToken).toBe("Googlebot");
    expect(AI_USER_AGENTS.every((a) => !/perplexity\.com|guides\/bots|docs\/sharing/.test(`${a.docsUrl} ${a.ipListUrl ?? ""}`))).toBe(true);
  });
});

describe("Applebot follows the Googlebot group when it has none", () => {
  it("doesn't flag Applebot as inherited from * when a Googlebot group allows it (false positive fix)", () => {
    const groups = groupsOf("User-agent: *\nDisallow: /\n\nUser-agent: Googlebot\nAllow: /\n");
    const issues = checkAiSearchCrawlersBlocked(groups, ["/"], { robotsBlocksAll: false });
    expect(issues[0].message).not.toContain("Applebot");
    const applebot = evaluateAiBotPolicy(groups, "https://example.com").find((b) => b.userAgent === "Applebot");
    expect(applebot).toMatchObject({ status: "allowed", source: "fallback", matchedRule: "User-agent: Googlebot" });
  });

  it("flags Applebot when the Googlebot group blocks it (false negative fix)", () => {
    const groups = groupsOf("User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nAllow: /\n");
    const issues = checkAiSearchCrawlersBlocked(groups, ["/"], { robotsBlocksAll: false });
    expect(issues).toHaveLength(1);
    expect(issues[0].severity).toBe("medium");
    expect(issues[0].message).toContain("Applebot (it follows the `User-agent: Googlebot` group");
  });

  it("uses Applebot's own group when there is one", () => {
    const groups = groupsOf("User-agent: Googlebot\nDisallow: /\n\nUser-agent: Applebot\nAllow: /\n");
    expect(evaluateAiBotPolicy(groups, "https://example.com").find((b) => b.userAgent === "Applebot")).toMatchObject({ status: "allowed", source: "specific" });
  });

  it("doesn't guess for an unnamed Amzn-SearchBot", () => {
    const issues = checkAiSearchCrawlersBlocked(groupsOf("User-agent: *\nDisallow: /\n"), ["/"], { robotsBlocksAll: false });
    expect(issues[0].message).not.toContain("Amzn-SearchBot");
    const named = checkAiSearchCrawlersBlocked(groupsOf("User-agent: Amzn-SearchBot\nDisallow: /\n"), ["/"], { robotsBlocksAll: false });
    expect(named[0].message).toContain("Amzn-SearchBot");
  });

  it("mentions OpenAI's navigational-link nuance", () => {
    const issues = checkAiSearchCrawlersBlocked(groupsOf("User-agent: OAI-SearchBot\nDisallow: /\n"), ["/"], { robotsBlocksAll: false });
    expect(issues[0].recommendation).toContain("navigational link");
  });
});

describe("AI_ROBOTS_GROUPS_MERGED", () => {
  // confidentreplies.com shape: Cloudflare-managed block, then the owner's Allow group.
  const robots = [
    "User-agent: *",
    "Content-Signal: search=yes,ai-train=no",
    "Allow: /",
    "",
    "User-agent: GPTBot",
    "User-agent: ClaudeBot",
    "User-agent: Google-Extended",
    "Disallow: /",
    "",
    "User-agent: GPTBot",
    "User-agent: ClaudeBot",
    "User-agent: Google-Extended",
    "Allow: /",
    "",
  ].join("\n");

  it("reports the merged groups as info and keeps the allowed verdict", () => {
    const groups = groupsOf(robots);
    expect(mergedAiGroupConflicts(groups).map((c) => [c.token, c.allowed])).toEqual([
      ["GPTBot", true],
      ["ClaudeBot", true],
      ["Google-Extended", true],
    ]);
    const issues = checkMergedAiGroups(groups);
    expect(issues.map((i) => [i.code, i.severity])).toEqual([["AI_ROBOTS_GROUPS_MERGED", "info"]]);
    expect(issues[0].message).toContain("GPTBot, ClaudeBot, Google-Extended end up allowed at /");
    const gpt = evaluateAiBotPolicy(groups, "https://example.com").find((b) => b.userAgent === "GPTBot");
    expect(gpt?.status).toBe("allowed");
    expect(gpt?.note).toContain("2 robots.txt groups name it and disagree");
  });

  it("is silent for a single group or agreeing groups", () => {
    expect(checkMergedAiGroups(groupsOf("User-agent: GPTBot\nDisallow: /\n"))).toEqual([]);
    expect(checkMergedAiGroups(groupsOf("User-agent: GPTBot\nDisallow: /a\n\nUser-agent: GPTBot\nDisallow: /b\n"))).toEqual([]);
  });
});

describe("AI_PREFERENCE_CONFLICT: markdown Content-Signal", () => {
  const robots = "User-agent: *\nContent-Signal: search=yes, ai-train=no\nAllow: /\n";
  const base = () => ({
    signals: parseContentSignals(robots),
    usage: parseContentUsage(robots),
    aiSearchBlocked: false,
    groups: groupsOf(robots),
  });

  it("flags Cloudflare's default ai-train=yes on markdown responses against robots.txt ai-train=no", () => {
    const issues = checkAiPreferenceConflict({ ...base(), markdownContentSignal: "ai-train=yes, search=yes, ai-input=yes" });
    expect(issues.map((i) => i.code)).toEqual(["AI_PREFERENCE_CONFLICT"]);
    expect(issues[0].message).toContain("ai-train=no");
    expect(issues[0].message).toContain("Markdown for Agents");
    expect(issues[0].recommendation).toContain("markdown responses");
  });

  it("is silent when the markdown header agrees or is absent", () => {
    // The ai-train=no opt-out alone isn't backed by crawler rules, so compare messages, not emptiness.
    const without = checkAiPreferenceConflict(base());
    const agreeing = checkAiPreferenceConflict({ ...base(), markdownContentSignal: "search=yes, ai-train=no" });
    expect(agreeing).toEqual(without);
    expect(without[0]?.message ?? "").not.toContain("markdown");
  });

  it("states the current training-signal support dates", () => {
    const issues = checkAiPreferenceConflict(base());
    expect(issues[0].message).toContain("2026-10-30");
    expect(issues[0].message).toContain("2027-02-01");
    expect(issues[0].message).toContain("early 2027");
  });
});

describe("Bing ai-training scope and legacy wording", () => {
  const g = (head: string, h: string[] = []) => parseRobotsDirectives(load(`<html><head>${head}</head><body></body></html>`), h);

  it("counts only bingbot-scoped ai-training / ai-grounding", () => {
    expect(bingAiPreferences(g(`<meta name="robots" content="ai-training:disallow">`))).toEqual({});
    expect(bingAiPreferences(g(`<meta name="bingbot" content="ai-training:disallow">`))).toEqual({ aiTraining: "disallow" });
    expect(bingAiPreferences(g("", ["bingbot: ai-grounding:disallow"]))).toEqual({ aiGrounding: "disallow" });
    expect(genericAiPreferenceDirectives(g(`<meta name="robots" content="noarchive, ai-training:disallow">`))).toEqual(["ai-training"]);
  });

  it("keeps the legacy finding when the new values are only in a generic robots tag, and says why", () => {
    const groups = g(`<meta name="robots" content="noarchive, ai-training:disallow">`);
    expect(bingLegacyDirectives(groups)).toEqual(["noarchive"]);
    const issue = buildBingLegacyIssue(new Map([["noarchive", ["https://a/1"]]]), new Date("2026-12-09"), 1);
    expect(issue?.message).toContain("unconfirmed that Bing reads them");
    expect(issue?.message).toContain("2026-12-15");
    expect(issue?.recommendation).toContain("Amazonbot");
  });

  it("omits the Amazon note when only nocache is used", () => {
    expect(buildBingLegacyIssue(new Map([["nocache", ["https://a/1"]]]), new Date("2026-12-09"))?.recommendation).not.toContain("Amazon");
  });

  it("points AI_SNIPPET_OPTOUT at Search Console's generative AI control", () => {
    const issues = checkRobotsDirectives(g(`<meta name="robots" content="nosnippet">`));
    expect(issues[0].recommendation).toContain("Search generative AI");
  });
});

describe("AGENT_DISCOVERY_NONCONFORMANT: MCP and ARD both accepted", () => {
  const probe = (name: string, extra: Partial<AgentWellKnownProbe> = {}): AgentWellKnownProbe => ({
    name,
    url: `https://example.com/.well-known/${name}`,
    status: 200,
    present: true,
    valid: true,
    headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
    ...extra,
  });

  it("accepts ai-catalog.json alone, ard.json alone, and a catalog without CORS", () => {
    expect(checkDiscoveryConformance([probe("ai-catalog")])).toEqual([]);
    expect(checkDiscoveryConformance([probe("ard")])).toEqual([]);
    expect(checkDiscoveryConformance([probe("ai-catalog", { headers: { "content-type": "application/json" } })])).toEqual([]);
    expect(checkDiscoveryConformance([probe("mcp-server-card", { legacy: true }), probe("ard")])).toEqual([]);
  });

  it("explains both catalog locations for a lone legacy server card", () => {
    const issues = checkDiscoveryConformance([probe("mcp-server-card", { legacy: true })]);
    expect(issues[0].message).toContain("/.well-known/ai-catalog.json (MCP) or /.well-known/ard.json (ARD)");
  });

  it("accepts A2A 1.0 cards and notes pre-1.0 cards", () => {
    expect(checkDiscoveryConformance([probe("agent-card")])).toEqual([]);
    const issues = checkDiscoveryConformance([probe("agent-card", { specProblems: ["pre-1.0 A2A card: top-level url without supportedInterfaces"] })]);
    expect(issues[0].message).toContain("supportedInterfaces[].url");
  });
});

const pageAt = (url: string, schemaTypes: string[] = [], finalUrl = url) =>
  ({ url, finalUrl, status: 200, contentType: "text/html", issues: [], checks: { schemaTypes } }) as unknown as PageReport;

describe("homepage and article-like detection", () => {
  it("judges the homepage by where / redirects (e.g. /en)", () => {
    const pages = [pageAt("https://example.com/", ["Organization", "WebSite"], "https://example.com/en"), pageAt("https://example.com/en/faq")];
    const cov = evaluateSchemaCoverage(pages, "https://example.com/");
    expect(cov).toMatchObject({ homepageHasOrgOrWebsite: true, homepageCrawled: true, homepageUrl: "https://example.com/en" });
  });

  it("doesn't treat a deep start URL as the homepage", () => {
    const pages = [pageAt("https://example.com/en/faq")];
    const cov = evaluateSchemaCoverage(pages, "https://example.com/en/faq");
    expect(cov.homepageCrawled).toBe(false);
    const report = buildAgentReadinessReport({
      startUrl: "https://example.com/en/faq",
      pages,
      robotsTxtPresent: true,
      robotsText: "",
      robotsRules: {},
      sitemapPresent: true,
      llmsTxtPresent: false,
      llmsText: null,
      llmsFullTxtPresent: false,
      linkHeaderPresent: false,
      linkHeaderRels: [],
      webBotAuthAdvertised: false,
      wellKnownProbes: [],
    });
    expect(report.issues.map((i) => i.code)).not.toContain("AGENT_HOMEPAGE_NO_ORG");
  });

  it("counts posts, not blog indexes, pagination or taxonomy pages", () => {
    for (const p of ["/en/blog", "/en/blog/", "/blog/page/2", "/news/category/x", "/blog/tag/seo/", "/posts/page/3/"]) {
      expect(isArticleLikePath(p), p).toBe(false);
    }
    for (const p of ["/en/blog/magic-e-rule", "/blog/2024/05/post", "/news/launch/"]) {
      expect(isArticleLikePath(p), p).toBe(true);
    }
    const cov = evaluateSchemaCoverage([pageAt("https://example.com/en/blog")], "https://example.com/");
    expect(cov.articleLikePages).toBe(0);
  });

  it("names example URLs in AGENT_ARTICLES_NO_SCHEMA", () => {
    const report = buildAgentReadinessReport({
      startUrl: "https://example.com/",
      pages: [pageAt("https://example.com/", ["Organization"]), pageAt("https://example.com/blog/a-post")],
      robotsTxtPresent: true,
      robotsText: "",
      robotsRules: {},
      sitemapPresent: true,
      llmsTxtPresent: false,
      llmsText: null,
      llmsFullTxtPresent: false,
      linkHeaderPresent: false,
      linkHeaderRels: [],
      webBotAuthAdvertised: false,
      wellKnownProbes: [],
    });
    expect(report.issues.find((i) => i.code === "AGENT_ARTICLES_NO_SCHEMA")?.message).toContain("https://example.com/blog/a-post");
  });
});
