import type {
  AgentBotCategory,
  AgentBotPolicy,
  AgentContentSignals,
  AgentContentSignalValue,
  AgentLlmsTxtAnalysis,
  AgentReadinessReport,
  AgentSchemaCoverage,
  AgentWellKnownProbe,
  Issue,
  PageReport,
} from "../types.js";
import type { RobotsRule, RobotsRules } from "./robots-checks.js";

export interface AiBotInfo {
  token: string;
  operator: string;
  category: AgentBotCategory;
  /** Other robots.txt tokens the operator says this bot also honours. */
  aliases?: string[];
  note?: string;
}

/**
 * AI crawler robots.txt tokens (verified 2026-12 against operator docs):
 * OpenAI https://developers.openai.com/api/docs/bots
 * Anthropic https://support.claude.com/en/articles/8896518
 * Perplexity https://docs.perplexity.ai/guides/bots
 * Google https://developers.google.com/search/docs/crawling-indexing/google-common-crawlers
 * Apple https://support.apple.com/en-us/119829
 * Meta https://developers.facebook.com/docs/sharing/webmasters/web-crawlers/
 * Amazon https://developer.amazon.com/amazonbot
 * Mistral https://docs.mistral.ai/robots
 * DuckDuckGo https://duckduckgo.com/duckduckgo-help-pages/results/duckassistbot
 * Common Crawl https://commoncrawl.org/ccbot
 */
export const AI_BOTS: AiBotInfo[] = [
  // Training-data crawlers / opt-out tokens
  { token: "GPTBot", operator: "OpenAI", category: "training" },
  {
    token: "ClaudeBot",
    operator: "Anthropic",
    category: "training",
    aliases: ["anthropic-ai", "claude-web"],
  },
  {
    token: "Google-Extended",
    operator: "Google",
    category: "training",
    note: "Control token only; doesn't affect Google Search or AI Overviews.",
  },
  { token: "Applebot-Extended", operator: "Apple", category: "training", note: "Control token only; doesn't crawl." },
  { token: "Meta-ExternalAgent", operator: "Meta", category: "training" },
  { token: "CCBot", operator: "Common Crawl", category: "training" },
  { token: "Bytespider", operator: "ByteDance", category: "training", note: "robots.txt compliance reported as inconsistent." },
  { token: "Amazonbot", operator: "Amazon", category: "training" },
  { token: "anthropic-ai", operator: "Anthropic", category: "training", note: "Legacy token; ClaudeBot honours rules written for it." },
  { token: "cohere-ai", operator: "Cohere", category: "training", note: "Legacy/unofficial token." },
  // AI search / answer-engine crawlers
  { token: "OAI-SearchBot", operator: "OpenAI", category: "search" },
  { token: "Claude-SearchBot", operator: "Anthropic", category: "search" },
  { token: "PerplexityBot", operator: "Perplexity", category: "search" },
  { token: "Applebot", operator: "Apple", category: "search", note: "Powers Siri/Spotlight/Safari search." },
  { token: "DuckAssistBot", operator: "DuckDuckGo", category: "search" },
  { token: "Amzn-SearchBot", operator: "Amazon", category: "search" },
  { token: "MistralAI-Index", operator: "Mistral", category: "search" },
  { token: "Meta-WebIndexer", operator: "Meta", category: "search" },
  // User-initiated fetchers
  { token: "ChatGPT-User", operator: "OpenAI", category: "user", note: "OpenAI says robots.txt rules may not apply." },
  { token: "Claude-User", operator: "Anthropic", category: "user" },
  { token: "Perplexity-User", operator: "Perplexity", category: "user", note: "Generally ignores robots.txt." },
  { token: "Meta-ExternalFetcher", operator: "Meta", category: "user", note: "May bypass robots.txt." },
  { token: "MistralAI-User", operator: "Mistral", category: "user" },
  { token: "Amzn-User", operator: "Amazon", category: "user", note: "May not follow all robots.txt rules." },
];

export const KNOWN_AI_USER_AGENTS: readonly string[] = AI_BOTS.map((b) => b.token);

// ---------------------------------------------------------------------------
// Local robots.txt group resolution (RFC 9309). TODO: switch to the shared
// parser in robots-checks.ts once it implements RFC 9309 groups.
// ---------------------------------------------------------------------------

interface RobotsGroup {
  agents: string[];
  rules: RobotsRule[];
}

function normalizeAgent(value: string): string {
  return value.trim().split("/")[0].trim().toLowerCase();
}

export function parseRobotsGroups(text: string): RobotsGroup[] {
  const groups: RobotsGroup[] = [];
  let current: RobotsGroup | null = null;
  let collectingAgents = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === "user-agent") {
      if (!current || !collectingAgents) {
        current = { agents: [], rules: [] };
        groups.push(current);
        collectingAgents = true;
      }
      if (value) current.agents.push(normalizeAgent(value));
    } else if (key === "sitemap") {
      continue; // not part of any group
    } else {
      collectingAgents = false;
      if (!current) continue;
      if ((key === "allow" || key === "disallow") && value) {
        current.rules.push({ type: key, path: value });
      }
    }
  }
  return groups;
}

function groupsFromLegacyRules(rules: RobotsRules): RobotsGroup[] {
  return Object.entries(rules).map(([ua, r]) => ({ agents: [normalizeAgent(ua)], rules: r }));
}

function patternMatches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith("$");
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const re = new RegExp(
    "^" + body.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + (anchored ? "$" : ""),
  );
  return re.test(path);
}

function isPathAllowed(path: string, rules: RobotsRule[]): boolean {
  let best: RobotsRule | null = null;
  for (const rule of rules) {
    if (!rule.path || !patternMatches(rule.path, path)) continue;
    if (
      !best ||
      rule.path.length > best.path.length ||
      (rule.path.length === best.path.length && rule.type === "allow")
    ) {
      best = rule;
    }
  }
  return !best || best.type === "allow";
}

function resolveGroup(
  groups: RobotsGroup[],
  bot: AiBotInfo,
): { rules: RobotsRule[]; source: "specific" | "wildcard"; matchedAgent: string } | null {
  for (const token of [bot.token, ...(bot.aliases ?? [])]) {
    const t = token.toLowerCase();
    const matched = groups.filter((g) => g.agents.includes(t));
    if (matched.length > 0) {
      return { rules: matched.flatMap((g) => g.rules), source: "specific", matchedAgent: token };
    }
  }
  const wildcard = groups.filter((g) => g.agents.includes("*"));
  if (wildcard.length > 0) return { rules: wildcard.flatMap((g) => g.rules), source: "wildcard", matchedAgent: "*" };
  return null;
}

const WELL_KNOWN_PROBE_PATHS: Array<{ name: string; path: string }> = [
  { name: "agent-skills", path: "/.well-known/agent-skills/index.json" },
  { name: "api-catalog", path: "/.well-known/api-catalog" },
  { name: "mcp-server-card", path: "/.well-known/mcp/server-card.json" },
  { name: "oauth-authorization-server", path: "/.well-known/oauth-authorization-server" },
  { name: "oauth-protected-resource", path: "/.well-known/oauth-protected-resource" },
];

const WEB_BOT_AUTH_PATH = "/.well-known/http-message-signatures-directory";

const ARTICLE_LIKE_SCHEMA_TYPES = new Set(["Article", "BlogPosting", "NewsArticle"]);
const ARTICLE_LIKE_PATH_PATTERN = /\/(?:blog|post|posts|news|article|articles)(?:\/|$)/i;

/**
 * Effective robots.txt policy per AI bot. A bot's own group (or an alias the
 * operator honours) overrides `User-agent: *`; otherwise `*` applies. Besides
 * `/`, the given crawled URLs are probed so path-level blocks show as partial.
 */
export function evaluateAiBotPolicy(
  robots: RobotsRules | string,
  origin: string,
  probeUrls: string[] = [],
): AgentBotPolicy[] {
  const groups = typeof robots === "string" ? parseRobotsGroups(robots) : groupsFromLegacyRules(robots);
  const probePaths: string[] = [];
  for (const u of probeUrls) {
    try {
      const url = new URL(u, origin);
      if (url.origin !== origin) continue;
      const p = url.pathname + url.search;
      if (p !== "/" && !probePaths.includes(p)) probePaths.push(p);
    } catch {
      // skip malformed URLs
    }
  }

  return AI_BOTS.map((bot) => {
    const base: AgentBotPolicy = {
      userAgent: bot.token,
      status: "unspecified",
      category: bot.category,
      operator: bot.operator,
      source: "none",
      ...(bot.note ? { note: bot.note } : {}),
    };
    const group = resolveGroup(groups, bot);
    if (!group) return base;
    const rootAllowed = isPathAllowed("/", group.rules);
    const blockedPaths = probePaths.filter((p) => !isPathAllowed(p, group.rules)).slice(0, 20);
    return {
      ...base,
      status: !rootAllowed ? "blocked" : blockedPaths.length > 0 ? "partial" : "allowed",
      source: group.source,
      matchedRule: `User-agent: ${group.matchedAgent}`,
      ...(blockedPaths.length > 0 ? { blockedPaths } : {}),
    };
  });
}

export function parseContentSignals(robotsText: string): AgentContentSignals {
  const signals: AgentContentSignals = {
    search: "unspecified",
    aiTrain: "unspecified",
    aiInput: "unspecified",
  };

  const lines = robotsText.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    if (key !== "content-signal" && key !== "content-signals") continue;

    const value = line.slice(colon + 1).trim();
    for (const part of value.split(",")) {
      const eq = part.indexOf("=");
      if (eq < 0) continue;
      const name = part.slice(0, eq).trim().toLowerCase();
      const raw = part.slice(eq + 1).trim().toLowerCase();
      const normalized: AgentContentSignalValue =
        raw === "yes" || raw === "allow" || raw === "true"
          ? "yes"
          : raw === "no" || raw === "disallow" || raw === "false"
            ? "no"
            : "unspecified";

      if (normalized === "unspecified") continue;
      if (name === "search") signals.search = normalized;
      else if (name === "ai-train") signals.aiTrain = normalized;
      else if (name === "ai-input") signals.aiInput = normalized;
    }
  }

  return signals;
}

export function evaluateLlmsTxt(text: string): AgentLlmsTxtAnalysis {
  const byteSize = Buffer.byteLength(text, "utf8");
  const hasH1 = /^\s*#\s+\S/m.test(text);
  const sectionMatches = text.match(/^\s*##\s+\S/gm);
  const sectionCount = sectionMatches ? sectionMatches.length : 0;
  const linkMatches = text.match(/\[[^\]]+\]\(([^)]+)\)/g);
  const linkCount = linkMatches ? linkMatches.length : 0;
  return { hasH1, sectionCount, linkCount, byteSize };
}

export function evaluateSchemaCoverage(
  pages: PageReport[],
  startUrl: string,
): AgentSchemaCoverage {
  const startOrigin = new URL(startUrl).origin;
  const startPath = new URL(startUrl).pathname.replace(/\/+$/, "") || "/";

  const homepage = pages.find((page) => {
    try {
      const u = new URL(page.finalUrl);
      const path = u.pathname.replace(/\/+$/, "") || "/";
      return u.origin === startOrigin && (path === "/" || path === startPath);
    } catch {
      return false;
    }
  });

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

    if (!ARTICLE_LIKE_PATH_PATTERN.test(pathname)) continue;
    articleLikePages += 1;
    if (page.checks.schemaTypes.some((t) => ARTICLE_LIKE_SCHEMA_TYPES.has(t))) {
      articleLikePagesWithSchema += 1;
    }
  }

  return { homepageHasOrgOrWebsite, articleLikePages, articleLikePagesWithSchema };
}

export interface ProbeFetcher {
  (url: string, init?: { method?: "GET" | "HEAD"; headers?: Record<string, string> }): Promise<{
    status: number;
    headers: Record<string, string>;
    text: string;
  }>;
}

export async function probeWellKnownEndpoints(
  origin: string,
  fetcher: ProbeFetcher,
): Promise<AgentWellKnownProbe[]> {
  const results = await Promise.allSettled(
    WELL_KNOWN_PROBE_PATHS.map(async ({ name, path }) => {
      const url = `${origin}${path}`;
      const res = await fetcher(url, { method: "GET" });
      return {
        name,
        url,
        status: res.status,
        present: res.status >= 200 && res.status < 300,
      } satisfies AgentWellKnownProbe;
    }),
  );

  return results.map((r, idx) => {
    if (r.status === "fulfilled") return r.value;
    return {
      name: WELL_KNOWN_PROBE_PATHS[idx].name,
      url: `${origin}${WELL_KNOWN_PROBE_PATHS[idx].path}`,
      status: null,
      present: false,
    };
  });
}

export async function probeWebBotAuth(
  origin: string,
  fetcher: ProbeFetcher,
): Promise<boolean> {
  try {
    const res = await fetcher(`${origin}${WEB_BOT_AUTH_PATH}`, { method: "GET" });
    return res.status >= 200 && res.status < 300;
  } catch {
    return false;
  }
}

export async function probeMarkdownNegotiation(
  url: string,
  fetcher: ProbeFetcher,
): Promise<boolean> {
  try {
    const res = await fetcher(url, {
      method: "GET",
      headers: { Accept: "text/markdown" },
    });
    if (res.status < 200 || res.status >= 300) return false;
    const contentType = (res.headers["content-type"] ?? "").toLowerCase();
    return contentType.includes("text/markdown") || contentType.includes("application/markdown");
  } catch {
    return false;
  }
}

export async function probeLinkHeader(
  url: string,
  fetcher: ProbeFetcher,
): Promise<{ present: boolean; rels: string[] }> {
  try {
    const res = await fetcher(url, { method: "HEAD" });
    const headerValue = res.headers["link"] ?? "";
    if (!headerValue) return { present: false, rels: [] };
    const rels = parseLinkHeaderRels(headerValue);
    return { present: true, rels };
  } catch {
    return { present: false, rels: [] };
  }
}

function parseLinkHeaderRels(value: string): string[] {
  const rels = new Set<string>();
  for (const part of value.split(",")) {
    const match = part.match(/rel\s*=\s*"?([^";]+)"?/i);
    if (match) {
      for (const rel of match[1].split(/\s+/)) {
        if (rel) rels.add(rel.toLowerCase());
      }
    }
  }
  return [...rels];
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
  markdownNegotiationSupported: boolean;
  linkHeaderPresent: boolean;
  linkHeaderRels: string[];
  webBotAuthAdvertised: boolean;
  wellKnownProbes: AgentWellKnownProbe[];
}

export function buildAgentReadinessReport(args: BuildArgs): AgentReadinessReport {
  const origin = new URL(args.startUrl).origin;
  const robotsSource = args.robotsText.trim() ? args.robotsText : args.robotsRules;
  const aiBots = evaluateAiBotPolicy(
    robotsSource,
    origin,
    args.pages.map((p) => p.finalUrl),
  );
  const contentSignals = parseContentSignals(args.robotsText);
  const llmsTxtAnalysis = args.llmsText !== null ? evaluateLlmsTxt(args.llmsText) : null;
  const schemaCoverage = evaluateSchemaCoverage(args.pages, args.startUrl);

  const issues: Issue[] = [];

  if (!aiBots.some((b) => b.source === "specific")) {
    issues.push({
      code: "AGENT_NO_EXPLICIT_AI_POLICY",
      severity: "low",
      message:
        "robots.txt has no explicit rules for known AI crawlers (GPTBot, ClaudeBot, PerplexityBot, etc.); they follow the `User-agent: *` group, if any.",
      recommendation:
        "Decide per crawler type — training (GPTBot, ClaudeBot, Google-Extended), AI search (OAI-SearchBot, Claude-SearchBot, PerplexityBot), user fetchers — and add explicit User-agent groups so the choice is intentional.",
    });
  }

  issues.push(...aiCrawlerPolicyIssues(aiBots));

  if (args.llmsTxtPresent && llmsTxtAnalysis) {
    if (!llmsTxtAnalysis.hasH1) {
      issues.push({
        code: "AGENT_LLMSTXT_NO_H1",
        severity: "low",
        message: "llms.txt does not start with a top-level `# Heading`.",
        recommendation: "Open llms.txt with a single H1 naming the site so agents have an anchor for context.",
      });
    }
    if (llmsTxtAnalysis.sectionCount === 0) {
      issues.push({
        code: "AGENT_LLMSTXT_NO_SECTIONS",
        severity: "low",
        message: "llms.txt has no `## Section` headings.",
        recommendation:
          "Group key resources under named sections (e.g. Docs, API, Examples) so agents can pick the right one.",
      });
    }
    if (llmsTxtAnalysis.linkCount === 0) {
      issues.push({
        code: "AGENT_LLMSTXT_NO_LINKS",
        severity: "low",
        message: "llms.txt contains no markdown links.",
        recommendation: "Link to your most important canonical documents so agents know what to read first.",
      });
    }
    if (llmsTxtAnalysis.byteSize > 0 && llmsTxtAnalysis.byteSize < 200) {
      issues.push({
        code: "AGENT_LLMSTXT_TOO_SMALL",
        severity: "low",
        message: `llms.txt is only ${llmsTxtAnalysis.byteSize} bytes — likely too thin to be useful.`,
        recommendation: "Expand llms.txt to a meaningful summary plus links to key sections.",
      });
    }
  }

  if (schemaCoverage.articleLikePages > 0 && schemaCoverage.articleLikePagesWithSchema === 0) {
    issues.push({
      code: "AGENT_ARTICLES_NO_SCHEMA",
      severity: "low",
      message: `${schemaCoverage.articleLikePages} article-like page(s) have no Article/BlogPosting/NewsArticle JSON-LD.`,
      recommendation: "Add Article schema so agents can extract author, datePublished, and headline reliably.",
    });
  }

  if (
    args.pages.length > 0 &&
    isLikelyHomepageInPages(args.pages, args.startUrl) &&
    !schemaCoverage.homepageHasOrgOrWebsite
  ) {
    issues.push({
      code: "AGENT_HOMEPAGE_NO_ORG",
      severity: "low",
      message: "Homepage has no Organization or WebSite JSON-LD.",
      recommendation:
        "Add Organization (and ideally WebSite) schema to the homepage so agents can identify the publisher.",
    });
  }

  const subscores = {
    discoverability: scoreDiscoverability({
      robotsTxtPresent: args.robotsTxtPresent,
      sitemapPresent: args.sitemapPresent,
      linkHeaderPresent: args.linkHeaderPresent,
    }),
    contentAccessibility: scoreContentAccessibility({
      llmsTxtPresent: args.llmsTxtPresent,
      llmsTxtAnalysis,
      llmsFullTxtPresent: args.llmsFullTxtPresent,
      markdownNegotiationSupported: args.markdownNegotiationSupported,
    }),
    botAccessControl: scoreBotAccessControl({
      aiBots,
      contentSignals,
      webBotAuthAdvertised: args.webBotAuthAdvertised,
    }),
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
      markdownNegotiationSupported: args.markdownNegotiationSupported,
    },
    botAccessControl: {
      aiBots,
      contentSignals,
      webBotAuthAdvertised: args.webBotAuthAdvertised,
    },
    capabilities: {
      probes: args.wellKnownProbes,
      schemaCoverage,
    },
    issues,
  };
}

/**
 * AEO checks on the AI crawler policy. The common mistake: blocking AI search
 * crawlers (which decide whether the site can be cited in ChatGPT search,
 * Claude, Perplexity…) when the intent was only to opt out of model training.
 */
function aiCrawlerPolicyIssues(aiBots: AgentBotPolicy[]): Issue[] {
  const issues: Issue[] = [];
  const blocked = (category: AgentBotCategory) =>
    aiBots.filter((b) => b.category === category && b.status === "blocked");
  const blockedSearch = blocked("search");
  const trainingOptOut = blocked("training").filter((b) => b.source === "specific");
  const names = (list: AgentBotPolicy[]) => list.map((b) => b.userAgent).join(", ");

  if (blockedSearch.length > 0 && trainingOptOut.length > 0) {
    issues.push({
      code: "AGENT_TRAINING_OPTOUT_BLOCKS_SEARCH",
      severity: "medium",
      message: `robots.txt blocks AI training crawlers (${names(trainingOptOut)}) and also AI search/answer crawlers (${names(blockedSearch)}). Blocking the search crawlers keeps the site out of AI search answers and citations, not just out of training data.`,
      recommendation:
        "If the goal is only to opt out of training, block GPTBot, ClaudeBot, Google-Extended, Applebot-Extended, CCBot etc. and allow OAI-SearchBot, Claude-SearchBot, PerplexityBot and other search crawlers.",
    });
  } else if (blockedSearch.length > 0) {
    issues.push({
      code: "AGENT_AI_SEARCH_BOTS_BLOCKED",
      severity: "medium",
      message: `robots.txt blocks AI search/answer crawlers: ${names(blockedSearch)}${
        blockedSearch.every((b) => b.source === "wildcard") ? " (via the `User-agent: *` group)" : ""
      }. The site can't be indexed for, or cited in, those AI search products.`,
      recommendation:
        "Allow AI search crawlers (OAI-SearchBot, Claude-SearchBot, PerplexityBot, Applebot, DuckAssistBot) unless exclusion from AI search is intended.",
    });
  }

  const blockedUser = blocked("user");
  if (blockedUser.length > 0) {
    issues.push({
      code: "AGENT_AI_USER_FETCHERS_BLOCKED",
      severity: "low",
      message: `robots.txt blocks user-initiated AI fetchers: ${names(blockedUser)}. Assistants may fail to open pages users ask about (some of these fetchers don't follow robots.txt anyway).`,
      recommendation: "Allow user-initiated fetchers unless you deliberately don't want assistants to read pages on request.",
    });
  }
  return issues;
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

function scoreContentAccessibility(args: {
  llmsTxtPresent: boolean;
  llmsTxtAnalysis: AgentLlmsTxtAnalysis | null;
  llmsFullTxtPresent: boolean;
  markdownNegotiationSupported: boolean;
}): number {
  let score = 0;
  if (args.llmsTxtPresent) score += 30;
  if (args.llmsTxtAnalysis) {
    if (args.llmsTxtAnalysis.hasH1) score += 10;
    if (args.llmsTxtAnalysis.sectionCount >= 1) score += 10;
    if (args.llmsTxtAnalysis.linkCount >= 1) score += 10;
    if (args.llmsTxtAnalysis.byteSize >= 200) score += 10;
  }
  if (args.llmsFullTxtPresent) score += 15;
  if (args.markdownNegotiationSupported) score += 15;
  return Math.min(100, score);
}

function scoreBotAccessControl(args: {
  aiBots: AgentBotPolicy[];
  contentSignals: AgentContentSignals;
  webBotAuthAdvertised: boolean;
}): number {
  let score = 0;
  const explicit = args.aiBots.filter((b) => b.source === "specific").length;
  const totalBots = args.aiBots.length;
  if (totalBots > 0) {
    score += Math.round((explicit / totalBots) * 60);
  }

  const signalsSet =
    (args.contentSignals.search !== "unspecified" ? 1 : 0) +
    (args.contentSignals.aiTrain !== "unspecified" ? 1 : 0) +
    (args.contentSignals.aiInput !== "unspecified" ? 1 : 0);
  score += signalsSet * 10;

  if (args.webBotAuthAdvertised) score += 10;
  return Math.min(100, score);
}

function scoreCapabilities(args: {
  probes: AgentWellKnownProbe[];
  schemaCoverage: AgentSchemaCoverage;
}): number {
  let score = 0;
  const presentProbes = args.probes.filter((p) => p.present).length;
  if (args.probes.length > 0) {
    score += Math.round((presentProbes / args.probes.length) * 50);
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

function isLikelyHomepageInPages(pages: PageReport[], startUrl: string): boolean {
  try {
    const start = new URL(startUrl);
    const startPath = start.pathname.replace(/\/+$/, "") || "/";
    return pages.some((page) => {
      try {
        const u = new URL(page.finalUrl);
        const path = u.pathname.replace(/\/+$/, "") || "/";
        return u.origin === start.origin && (path === "/" || path === startPath);
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}
