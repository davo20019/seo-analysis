import type {
  AgentBotCategory,
  AgentBotPolicy,
  AgentContentSignals,
  AgentLlmsTxtAnalysis,
  AgentReadinessReport,
  AgentSchemaCoverage,
  AgentWellKnownProbe,
  Issue,
  MarkdownNegotiationResult,
  PageReport,
} from "../types.js";
import { parseRobotsTxt, type RobotsGroup, type RobotsRules } from "./robots-checks.js";
import { AI_USER_AGENTS } from "./agent-user-agents.js";
import { evaluateAiBotPolicy, parseContentSignals, parseContentUsage } from "./agent-policy.js";
import { evaluateLlmsTxt } from "./agent-llms.js";
import { checkDiscoveryConformance, checkMarkdownNegotiation } from "./agent-probes.js";

export {
  AI_USER_AGENTS,
  AI_SEARCH_TOKENS,
  aiUserAgent,
  type AiUserAgentInfo,
  type AiUserAgentPurpose,
} from "./agent-user-agents.js";
export {
  evaluateAiBotPolicy,
  checkAiSearchCrawlersBlocked,
  parseContentSignals,
  parseContentUsage,
  hasUsageAiTrainingGroup,
  checkAiPreferenceConflict,
} from "./agent-policy.js";
export {
  type ProbeFetcher,
  type Soft404Probe,
  probeSoft404,
  checkSoft404Sitewide,
  probeWellKnownEndpoints,
  checkWellKnownValidity,
  checkDiscoveryConformance,
  parseAgentmap,
  extractArdLinks,
  probeWebBotAuth,
  probeLinkHeader,
  probeMarkdownNegotiation,
  checkMarkdownNegotiation,
  probeEdgeBlocks,
} from "./agent-probes.js";
export { evaluateLlmsTxt, extractLlmsTxtLinks, checkLlmsTxtLinks } from "./agent-llms.js";

/** @deprecated Use AI_USER_AGENTS. Kept for back-compat. */
export interface AiBotInfo {
  token: string;
  operator: string;
  category: AgentBotCategory;
  /** Other robots.txt tokens the operator says this bot also honours. */
  aliases?: string[];
  note?: string;
}

/** @deprecated Use AI_USER_AGENTS. Derived view kept for back-compat. */
export const AI_BOTS: AiBotInfo[] = AI_USER_AGENTS.map((a) => ({
  token: a.token,
  operator: a.vendor,
  category: a.purpose,
  ...(a.note ? { note: a.note } : {}),
}));

export const KNOWN_AI_USER_AGENTS: readonly string[] = AI_USER_AGENTS.map((a) => a.token);

/** @deprecated Use parseRobotsTxt from robots-checks.ts. Thin wrapper kept for back-compat. */
export function parseRobotsGroups(text: string): RobotsGroup[] {
  return parseRobotsTxt(text).groups;
}

const ARTICLE_LIKE_SCHEMA_TYPES = new Set(["Article", "BlogPosting", "NewsArticle"]);
/** A post under a blog/news section: the section segment followed by a slug. */
const ARTICLE_LIKE_PATH_PATTERN = /\/(?:blog|post|posts|news|article|articles)\/[^/]+/i;
/** Listing pages inside those sections: pagination, taxonomy and feed URLs. */
const LISTING_PATH_PATTERN =
  /\/(?:blog|post|posts|news|article|articles)\/(?:page|tag|tags|category|categories|author|authors|archive|archives|topic|topics|feed|search)(?:\/|$)|\/page\/\d+\/?$/i;

/** Whether the URL path looks like an individual post (not the section index or a listing page). */
export function isArticleLikePath(pathname: string): boolean {
  return ARTICLE_LIKE_PATH_PATTERN.test(pathname) && !LISTING_PATH_PATTERN.test(pathname);
}

function isOriginRoot(url: string, origin: string): boolean {
  try {
    const u = new URL(url);
    return u.origin === origin && u.pathname === "/" && !u.search;
  } catch {
    return false;
  }
}

/**
 * The crawled page that stands for the homepage: the one requested at the
 * origin root (judged by its content after redirects, e.g. `/` → `/en`), else
 * one that landed on the root. A start URL deeper in the site is not the
 * homepage.
 */
export function findHomepage(pages: PageReport[], startUrl: string): PageReport | undefined {
  const origin = new URL(startUrl).origin;
  return pages.find((p) => isOriginRoot(p.url, origin)) ?? pages.find((p) => isOriginRoot(p.finalUrl, origin));
}

export function evaluateSchemaCoverage(
  pages: PageReport[],
  startUrl: string,
): AgentSchemaCoverage {
  const homepage = findHomepage(pages, startUrl);
  const homepageHasOrgOrWebsite = !!homepage?.checks.schemaTypes.some(
    (t) => t === "Organization" || t === "WebSite",
  );

  let articleLikePages = 0;
  let articleLikePagesWithSchema = 0;

  for (const page of pages) {
    let pathname: string;
    try {
      pathname = new URL(page.finalUrl).pathname;
    } catch {
      continue;
    }

    if (!isArticleLikePath(pathname)) continue;
    articleLikePages += 1;
    if (page.checks.schemaTypes.some((t) => ARTICLE_LIKE_SCHEMA_TYPES.has(t))) {
      articleLikePagesWithSchema += 1;
    }
  }

  return {
    homepageHasOrgOrWebsite,
    homepageCrawled: !!homepage,
    ...(homepage ? { homepageUrl: homepage.finalUrl } : {}),
    articleLikePages,
    articleLikePagesWithSchema,
  };
}

interface BuildArgs {
  startUrl: string;
  pages: PageReport[];
  robotsTxtPresent: boolean;
  robotsText: string;
  robotsRules: RobotsRules;
  sitemapPresent: boolean;
  llmsTxtPresent: boolean;
  llmsText: string | null;
  llmsFullTxtPresent: boolean;
  /** Ignored when `markdownNegotiation` is given (its `supported` wins). */
  markdownNegotiationSupported?: boolean;
  markdownNegotiation?: MarkdownNegotiationResult;
  linkHeaderPresent: boolean;
  linkHeaderRels: string[];
  /** Informational only (C6); not scored. */
  webBotAuthAdvertised: boolean;
  wellKnownProbes: AgentWellKnownProbe[];
  /** `Content-Signal` header values from the homepage response. */
  contentSignalHeader?: string[];
  /** `Content-Usage` header values from the homepage response. */
  contentUsageHeader?: string[];
  /** Issues computed elsewhere (e.g. async AGENT_LLMSTXT_LINKS_BROKEN, AGENT_EDGE_BLOCKS_AI_UA). */
  extraIssues?: Issue[];
}

export function buildAgentReadinessReport(args: BuildArgs): AgentReadinessReport {
  const origin = new URL(args.startUrl).origin;
  const robotsSource = args.robotsText.trim() ? args.robotsText : args.robotsRules;
  const aiBots = evaluateAiBotPolicy(
    robotsSource,
    origin,
    args.pages.map((p) => p.finalUrl),
  );
  const contentSignals = parseContentSignals(args.robotsText, args.contentSignalHeader);
  const contentUsage = parseContentUsage(args.robotsText, args.contentUsageHeader);
  const llmsTxtAnalysis = args.llmsText !== null ? evaluateLlmsTxt(args.llmsText) : null;
  const schemaCoverage = evaluateSchemaCoverage(args.pages, args.startUrl);
  const markdownNegotiationSupported =
    args.markdownNegotiation?.supported ?? args.markdownNegotiationSupported ?? false;

  const issues: Issue[] = [];
  const robotsControlled = aiBots.filter((b) => b.category !== "agent");

  if (!robotsControlled.some((b) => b.source === "specific")) {
    issues.push({
      code: "AGENT_NO_EXPLICIT_AI_POLICY",
      severity: "info",
      message:
        "robots.txt has no rules naming AI crawlers (GPTBot, ClaudeBot, OAI-SearchBot, PerplexityBot, etc.); they follow the `User-agent: *` group, if any. That's a valid choice.",
      recommendation:
        "If you want different treatment per purpose, add explicit groups: training (GPTBot, ClaudeBot, Google-Extended), AI search (OAI-SearchBot, Claude-SearchBot, PerplexityBot), user fetchers (ChatGPT-User, Claude-User).",
    });
  }

  issues.push(...userFetcherIssues(aiBots));

  if (args.llmsTxtPresent && llmsTxtAnalysis) {
    if (!llmsTxtAnalysis.hasH1) {
      issues.push({
        code: "AGENT_LLMSTXT_NO_H1",
        severity: "low",
        message: "llms.txt does not start with a top-level `# Heading`, the only required element in the llms.txt spec.",
        recommendation: "Open llms.txt with a single H1 naming the site or project.",
      });
    }
    if (llmsTxtAnalysis.sectionCount === 0) {
      issues.push({
        code: "AGENT_LLMSTXT_NO_SECTIONS",
        severity: "info",
        message: "llms.txt has no `## Section` headings (optional in the llms.txt spec).",
        recommendation:
          "If you list several resources, group them under named sections (e.g. Docs, API, Examples).",
      });
    }
    if (llmsTxtAnalysis.linkCount === 0) {
      issues.push({
        code: "AGENT_LLMSTXT_NO_LINKS",
        severity: "info",
        message: "llms.txt contains no markdown links (optional in the llms.txt spec).",
        recommendation: "Consider linking your most important documents so tools that read llms.txt know where to start.",
      });
    }
    if (llmsTxtAnalysis.byteSize > 0 && llmsTxtAnalysis.byteSize < 200) {
      issues.push({
        code: "AGENT_LLMSTXT_TOO_SMALL",
        severity: "info",
        message: `llms.txt is only ${llmsTxtAnalysis.byteSize} bytes, so tools that read it get little more than a title.`,
        recommendation: "Expand llms.txt to a meaningful summary plus links to key sections.",
      });
    }
  }

  if (schemaCoverage.articleLikePages > 0 && schemaCoverage.articleLikePagesWithSchema === 0) {
    const examples = args.pages
      .map((p) => p.finalUrl)
      .filter((u) => {
        try {
          return isArticleLikePath(new URL(u).pathname);
        } catch {
          return false;
        }
      })
      .slice(0, 3);
    issues.push({
      code: "AGENT_ARTICLES_NO_SCHEMA",
      severity: "low",
      message: `${schemaCoverage.articleLikePages} article-like page(s) have no Article/BlogPosting/NewsArticle JSON-LD, e.g. ${examples.join(", ")}.`,
      recommendation:
        "Add Article schema with headline, author and dates. It makes pages eligible for article rich results and states authorship and dates unambiguously. Google says no special schema is needed for its AI features, so treat this as a search-appearance and clarity fix.",
    });
  }

  if (schemaCoverage.homepageCrawled && !schemaCoverage.homepageHasOrgOrWebsite) {
    issues.push({
      code: "AGENT_HOMEPAGE_NO_ORG",
      severity: "low",
      message: `Homepage (${schemaCoverage.homepageUrl}) has no Organization or WebSite JSON-LD.`,
      recommendation:
        "Add Organization (and WebSite) schema to the homepage with your name, logo and sameAs profiles. It helps search engines resolve your brand as one entity and supports logo and site-name display. Google says no special schema is needed for its AI features.",
    });
  }

  if (args.markdownNegotiation) issues.push(...checkMarkdownNegotiation(args.markdownNegotiation));
  issues.push(...checkDiscoveryConformance(args.wellKnownProbes));
  issues.push(...(args.extraIssues ?? []));

  const subscores = {
    discoverability: scoreDiscoverability({
      robotsTxtPresent: args.robotsTxtPresent,
      sitemapPresent: args.sitemapPresent,
      linkHeaderPresent: args.linkHeaderPresent,
    }),
    contentAccessibility: scoreContentAccessibility({
      robotsTxtPresent: args.robotsTxtPresent,
      sitemapPresent: args.sitemapPresent,
      llmsTxtPresent: args.llmsTxtPresent,
      llmsTxtAnalysis,
      llmsFullTxtPresent: args.llmsFullTxtPresent,
      markdownNegotiationSupported,
    }),
    botAccessControl: scoreBotAccessControl({ aiBots, contentSignals }),
    capabilities: scoreCapabilities({
      probes: args.wellKnownProbes,
      schemaCoverage,
    }),
  };

  const score = Math.round(
    (subscores.discoverability +
      subscores.contentAccessibility +
      subscores.botAccessControl +
      subscores.capabilities) /
      4,
  );

  return {
    score,
    subscores,
    discoverability: {
      robotsTxtPresent: args.robotsTxtPresent,
      sitemapPresent: args.sitemapPresent,
      linkHeaderPresent: args.linkHeaderPresent,
      linkHeaderRels: args.linkHeaderRels,
    },
    contentAccessibility: {
      llmsTxtPresent: args.llmsTxtPresent,
      llmsTxtAnalysis,
      llmsFullTxtPresent: args.llmsFullTxtPresent,
      markdownNegotiationSupported,
      ...(args.markdownNegotiation ? { markdownNegotiation: args.markdownNegotiation } : {}),
    },
    botAccessControl: {
      aiBots,
      contentSignals,
      contentUsage,
      webBotAuthAdvertised: args.webBotAuthAdvertised,
    },
    capabilities: {
      probes: args.wellKnownProbes,
      schemaCoverage,
    },
    issues,
  };
}

/** Blocked user-triggered fetchers: informational (many ignore robots.txt anyway). */
function userFetcherIssues(aiBots: AgentBotPolicy[]): Issue[] {
  const blockedUser = aiBots.filter((b) => b.category === "user" && b.status === "blocked");
  if (blockedUser.length === 0) return [];
  return [{
    code: "AGENT_AI_USER_FETCHERS_BLOCKED",
    severity: "info",
    message: `robots.txt blocks user-initiated AI fetchers: ${blockedUser.map((b) => b.userAgent).join(", ")}. Assistants may fail to open pages users ask about, though some of these fetchers don't follow robots.txt.`,
    recommendation: "Allow user-initiated fetchers unless you deliberately don't want assistants to read pages on request.",
  }];
}

function scoreDiscoverability(args: {
  robotsTxtPresent: boolean;
  sitemapPresent: boolean;
  linkHeaderPresent: boolean;
}): number {
  let score = 0;
  if (args.robotsTxtPresent) score += 50;
  if (args.sitemapPresent) score += 35;
  if (args.linkHeaderPresent) score += 15;
  return score;
}

/** llms.txt + llms-full.txt ≤ 30, markdown negotiation ≤ 20, robots/sitemap 50. */
function scoreContentAccessibility(args: {
  robotsTxtPresent: boolean;
  sitemapPresent: boolean;
  llmsTxtPresent: boolean;
  llmsTxtAnalysis: AgentLlmsTxtAnalysis | null;
  llmsFullTxtPresent: boolean;
  markdownNegotiationSupported: boolean;
}): number {
  let score = 0;
  if (args.robotsTxtPresent) score += 25;
  if (args.sitemapPresent) score += 25;
  if (args.llmsTxtPresent) {
    score += 10;
    if (args.llmsTxtAnalysis?.hasH1) score += 5;
    if ((args.llmsTxtAnalysis?.linkCount ?? 0) >= 1) score += 5;
  }
  if (args.llmsFullTxtPresent) score += 10;
  if (args.markdownNegotiationSupported) score += 20;
  return Math.min(100, score);
}

/** Explicit AI-crawler groups (70) and declared content signals (30). Web Bot Auth isn't scored. */
function scoreBotAccessControl(args: {
  aiBots: AgentBotPolicy[];
  contentSignals: AgentContentSignals;
}): number {
  let score = 0;
  const evaluated = args.aiBots.filter((b) => b.category !== "agent");
  const explicit = evaluated.filter((b) => b.source === "specific").length;
  if (evaluated.length > 0) score += Math.round((explicit / evaluated.length) * 70);

  const signalsSet =
    (args.contentSignals.search !== "unspecified" ? 1 : 0) +
    (args.contentSignals.aiTrain !== "unspecified" ? 1 : 0) +
    (args.contentSignals.aiInput !== "unspecified" ? 1 : 0);
  score += signalsSet * 10;
  return Math.min(100, score);
}

/** Only validated well-known documents count. */
function scoreCapabilities(args: {
  probes: AgentWellKnownProbe[];
  schemaCoverage: AgentSchemaCoverage;
}): number {
  let score = 0;
  const validProbes = args.probes.filter((p) => p.present && p.valid !== false).length;
  if (args.probes.length > 0) {
    score += Math.round((validProbes / args.probes.length) * 50);
  }

  if (args.schemaCoverage.homepageHasOrgOrWebsite) score += 25;

  if (args.schemaCoverage.articleLikePages > 0) {
    const ratio = args.schemaCoverage.articleLikePagesWithSchema / args.schemaCoverage.articleLikePages;
    score += Math.round(ratio * 25);
  } else {
    score += 25;
  }

  return Math.min(100, score);
}
