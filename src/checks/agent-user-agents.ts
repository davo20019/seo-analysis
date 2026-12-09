/**
 * Purpose-tagged AI user-agent registry (spec C1). Purposes, robots.txt
 * behaviour and IP lists as documented by each vendor, checked 2026-12.
 */

export type AiUserAgentPurpose = "training" | "search" | "user" | "agent" | "legacy" | "info";

export interface AiUserAgentInfo {
  /** robots.txt product token (or the agent's name when it has no token). */
  token: string;
  vendor: string;
  purpose: AiUserAgentPurpose;
  /** Whether the vendor says this agent follows robots.txt. */
  honorsRobots: boolean;
  /** Published IP-range JSON for verification. */
  ipListUrl?: string;
  docsUrl: string;
  note?: string;
  /** Vendor-published User-Agent string (used by the edge-block probe). */
  uaString?: string;
}

const OPENAI_DOCS = "https://developers.openai.com/api/docs/bots";
const ANTHROPIC_DOCS = "https://support.claude.com/en/articles/8896518";
const ANTHROPIC_IPS = "https://claude.com/crawling/bots.json";
const PERPLEXITY_DOCS = "https://docs.perplexity.ai/guides/bots";
const GOOGLE_COMMON_DOCS = "https://developers.google.com/crawling/docs/crawlers-fetchers/google-common-crawlers";
const APPLE_DOCS = "https://support.apple.com/en-us/119829";
const META_DOCS = "https://developers.facebook.com/docs/sharing/webmasters/web-crawlers";
const AMAZON_DOCS = "https://developer.amazon.com/amazonbot";
const MISTRAL_DOCS = "https://docs.mistral.ai/robots";

export const AI_USER_AGENTS: AiUserAgentInfo[] = [
  // Training-data crawlers and opt-out tokens
  { token: "GPTBot", vendor: "OpenAI", purpose: "training", honorsRobots: true, ipListUrl: "https://openai.com/gptbot.json", docsUrl: OPENAI_DOCS },
  { token: "ClaudeBot", vendor: "Anthropic", purpose: "training", honorsRobots: true, ipListUrl: ANTHROPIC_IPS, docsUrl: ANTHROPIC_DOCS },
  {
    token: "Google-Extended",
    vendor: "Google",
    purpose: "training",
    honorsRobots: true,
    docsUrl: GOOGLE_COMMON_DOCS,
    note: "robots.txt token only (no UA of its own). Controls Gemini training and grounding, not AI Overviews or AI Mode.",
  },
  { token: "Applebot-Extended", vendor: "Apple", purpose: "training", honorsRobots: true, docsUrl: APPLE_DOCS, note: "robots.txt token only; it never crawls." },
  { token: "CCBot", vendor: "Common Crawl", purpose: "training", honorsRobots: true, docsUrl: "https://commoncrawl.org/ccbot" },
  { token: "Meta-ExternalAgent", vendor: "Meta", purpose: "training", honorsRobots: true, docsUrl: META_DOCS },
  { token: "Amazonbot", vendor: "Amazon", purpose: "training", honorsRobots: true, docsUrl: AMAZON_DOCS },
  { token: "MistralAI-Training", vendor: "Mistral", purpose: "training", honorsRobots: true, docsUrl: MISTRAL_DOCS },
  {
    token: "Bytespider",
    vendor: "ByteDance",
    purpose: "training",
    honorsRobots: true,
    docsUrl: "https://bytespider.bytedance.com/",
    note: "robots.txt compliance reported as inconsistent.",
  },
  { token: "cohere-ai", vendor: "Cohere", purpose: "training", honorsRobots: true, docsUrl: "https://cohere.com/", note: "Unofficial token." },
  {
    token: "__usage_ai-training",
    vendor: "IETF AIPREF",
    purpose: "training",
    honorsRobots: true,
    docsUrl: "https://datatracker.ietf.org/doc/draft-kelley-aipref-training-preference-signal/",
    note: "Policy token, not a crawler; it never inherits `User-agent: *`. Google says it intends to support it in early 2027.",
  },
  // AI search / answer-engine indexes
  {
    token: "OAI-SearchBot",
    vendor: "OpenAI",
    purpose: "search",
    honorsRobots: true,
    ipListUrl: "https://openai.com/searchbot.json",
    docsUrl: OPENAI_DOCS,
    uaString: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; OAI-SearchBot/1.3; +https://openai.com/searchbot)",
  },
  {
    token: "Claude-SearchBot",
    vendor: "Anthropic",
    purpose: "search",
    honorsRobots: true,
    ipListUrl: ANTHROPIC_IPS,
    docsUrl: ANTHROPIC_DOCS,
    uaString: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-SearchBot/1.0; +Claude-SearchBot@anthropic.com)",
  },
  {
    token: "PerplexityBot",
    vendor: "Perplexity",
    purpose: "search",
    honorsRobots: true,
    ipListUrl: "https://www.perplexity.com/perplexitybot.json",
    docsUrl: PERPLEXITY_DOCS,
    uaString: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)",
  },
  {
    token: "Bingbot",
    vendor: "Microsoft",
    purpose: "search",
    honorsRobots: true,
    docsUrl: "https://www.bing.com/webmasters/help/which-crawlers-does-bing-use-8c184ec0",
    note: "Feeds Bing and Copilot answers.",
  },
  { token: "Applebot", vendor: "Apple", purpose: "search", honorsRobots: true, docsUrl: APPLE_DOCS, note: "Powers Siri, Spotlight and Safari search." },
  { token: "DuckAssistBot", vendor: "DuckDuckGo", purpose: "search", honorsRobots: true, docsUrl: "https://duckduckgo.com/duckduckgo-help-pages/results/duckassistbot" },
  { token: "Amzn-SearchBot", vendor: "Amazon", purpose: "search", honorsRobots: true, docsUrl: AMAZON_DOCS },
  { token: "meta-webindexer", vendor: "Meta", purpose: "search", honorsRobots: true, docsUrl: META_DOCS },
  { token: "MistralAI-Index", vendor: "Mistral", purpose: "search", honorsRobots: true, docsUrl: MISTRAL_DOCS },
  // User-triggered fetchers
  {
    token: "ChatGPT-User",
    vendor: "OpenAI",
    purpose: "user",
    honorsRobots: false,
    ipListUrl: "https://openai.com/chatgpt-user.json",
    docsUrl: OPENAI_DOCS,
    note: "OpenAI says robots.txt rules may not apply to user-initiated requests.",
    uaString: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot",
  },
  { token: "Claude-User", vendor: "Anthropic", purpose: "user", honorsRobots: true, ipListUrl: ANTHROPIC_IPS, docsUrl: ANTHROPIC_DOCS },
  {
    token: "Perplexity-User",
    vendor: "Perplexity",
    purpose: "user",
    honorsRobots: false,
    ipListUrl: "https://www.perplexity.com/perplexity-user.json",
    docsUrl: PERPLEXITY_DOCS,
    note: "Generally ignores robots.txt.",
  },
  { token: "Meta-ExternalFetcher", vendor: "Meta", purpose: "user", honorsRobots: false, docsUrl: META_DOCS, note: "May bypass robots.txt." },
  { token: "Amzn-User", vendor: "Amazon", purpose: "user", honorsRobots: false, docsUrl: AMAZON_DOCS, note: "May not follow all robots.txt rules." },
  { token: "MistralAI-User", vendor: "Mistral", purpose: "user", honorsRobots: true, docsUrl: MISTRAL_DOCS },
  // Agents (UA string only, no robots.txt token)
  {
    token: "Google-Agent",
    vendor: "Google",
    purpose: "agent",
    honorsRobots: false,
    docsUrl: "https://developers.google.com/crawling/docs/crawlers-fetchers/google-user-triggered-fetchers",
    note: "Web Bot Auth identity agent.bot.goog.",
  },
  { token: "Claude-Agent", vendor: "Anthropic", purpose: "agent", honorsRobots: false, docsUrl: "https://support.claude.com/en/articles/18234133" },
  {
    token: "ChatGPT agent",
    vendor: "OpenAI",
    purpose: "agent",
    honorsRobots: false,
    docsUrl: "https://developers.openai.com/commerce/agent-access",
    note: "No UA token; signs requests with `Signature-Agent: \"https://chatgpt.com\"`.",
  },
  // Legacy tokens
  { token: "anthropic-ai", vendor: "Anthropic", purpose: "legacy", honorsRobots: false, docsUrl: ANTHROPIC_DOCS, note: "ineffective; replace with ClaudeBot or Claude-SearchBot" },
  { token: "Claude-Web", vendor: "Anthropic", purpose: "legacy", honorsRobots: false, docsUrl: ANTHROPIC_DOCS, note: "ineffective; replace with ClaudeBot or Claude-SearchBot" },
  // Informational
  { token: "GoogleOther", vendor: "Google", purpose: "info", honorsRobots: true, docsUrl: GOOGLE_COMMON_DOCS },
  { token: "Google-CloudVertexBot", vendor: "Google", purpose: "info", honorsRobots: true, docsUrl: GOOGLE_COMMON_DOCS },
  { token: "OAI-AdsBot", vendor: "OpenAI", purpose: "info", honorsRobots: true, docsUrl: OPENAI_DOCS },
];

export function aiUserAgent(token: string): AiUserAgentInfo | undefined {
  const t = token.toLowerCase();
  return AI_USER_AGENTS.find((a) => a.token.toLowerCase() === t);
}

/** Search-purpose tokens checked by AI_SEARCH_CRAWLERS_BLOCKED. */
export const AI_SEARCH_TOKENS: readonly string[] = AI_USER_AGENTS.filter((a) => a.purpose === "search").map((a) => a.token);
