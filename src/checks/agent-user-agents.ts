/**
 * Purpose-tagged AI user-agent registry (spec C1). Purposes, robots.txt
 * behaviour, UA strings and IP lists as documented by each vendor, checked
 * 2026-12-09. Every vendor warns that UA strings can be spoofed; the IP lists
 * (or Web Bot Auth) are the reliable way to verify a request.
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
  /** User-Agent string sent by the edge-block probe (vendor-published unless `uaVerified` is false). */
  uaString?: string;
  /** False when the vendor publishes only the token, so `uaString` is a best guess that contains it. */
  uaVerified?: boolean;
  /**
   * Token whose robots.txt group this agent follows when robots.txt has no
   * group naming it (before falling back to `*`), as documented by the vendor.
   */
  fallbackToken?: string;
}

const OPENAI_DOCS = "https://developers.openai.com/api/docs/bots";
const ANTHROPIC_DOCS =
  "https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler";
const ANTHROPIC_IPS = "https://claude.com/crawling/bots.json";
const PERPLEXITY_DOCS = "https://docs.perplexity.ai/docs/resources/perplexity-crawlers";
const GOOGLE_COMMON_DOCS = "https://developers.google.com/crawling/docs/crawlers-fetchers/google-common-crawlers";
const GOOGLE_USER_DOCS = "https://developers.google.com/crawling/docs/crawlers-fetchers/google-user-triggered-fetchers";
const APPLE_DOCS = "https://support.apple.com/en-us/119829";
const META_DOCS = "https://developers.facebook.com/documentation/sharing/webmasters/web-crawlers";
const AMAZON_DOCS = "https://developer.amazon.com/docs/amazonbot/amazonbot";
const MISTRAL_DOCS = "https://docs.mistral.ai/robots";

export const AI_USER_AGENTS: AiUserAgentInfo[] = [
  // Training-data crawlers and opt-out tokens
  {
    token: "GPTBot",
    vendor: "OpenAI",
    purpose: "training",
    honorsRobots: true,
    ipListUrl: "https://openai.com/gptbot.json",
    docsUrl: OPENAI_DOCS,
    uaString: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.4; +https://openai.com/gptbot",
  },
  {
    token: "ClaudeBot",
    vendor: "Anthropic",
    purpose: "training",
    honorsRobots: true,
    ipListUrl: ANTHROPIC_IPS,
    docsUrl: ANTHROPIC_DOCS,
    note: "Since 2026-10-30 Anthropic also recognizes a machine-readable no-training signal based on the IETF aipref drafts (rolling out gradually); a robots.txt group naming ClaudeBot takes precedence.",
  },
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
  {
    token: "Meta-ExternalAgent",
    vendor: "Meta",
    purpose: "training",
    honorsRobots: true,
    docsUrl: META_DOCS,
    note: "Meta describes its use cases as \"such as training foundation AI models\".",
  },
  {
    token: "Amazonbot",
    vendor: "Amazon",
    purpose: "training",
    honorsRobots: true,
    ipListUrl: "https://developer.amazon.com/amazonbot/ip-addresses/",
    docsUrl: AMAZON_DOCS,
    note: "Amazon reads the noarchive robots meta value as \"do not use the page for model training\".",
  },
  { token: "MistralAI-Training", vendor: "Mistral", purpose: "training", honorsRobots: true, docsUrl: MISTRAL_DOCS },
  {
    token: "Bytespider",
    vendor: "ByteDance",
    purpose: "training",
    honorsRobots: true,
    docsUrl: "https://bytespider.bytedance.com/",
    note: "robots.txt compliance reported as inconsistent; the vendor's docs host did not resolve on 2026-12-09.",
  },
  { token: "cohere-ai", vendor: "Cohere", purpose: "training", honorsRobots: true, docsUrl: "https://cohere.com/", note: "Unofficial token." },
  {
    token: "__usage_ai-training",
    vendor: "IETF AIPREF",
    purpose: "training",
    honorsRobots: true,
    docsUrl: "https://datatracker.ietf.org/doc/draft-kelley-aipref-training-preference-signal/",
    note: "Policy token, not a crawler; it never inherits `User-agent: *`. Bing honors it from 2027-02-01 and Google intends to support it in early 2027.",
  },
  // AI search / answer-engine indexes
  {
    token: "OAI-SearchBot",
    vendor: "OpenAI",
    purpose: "search",
    honorsRobots: true,
    ipListUrl: "https://openai.com/searchbot.json",
    docsUrl: OPENAI_DOCS,
    note: "Blocked sites aren't shown in ChatGPT search answers but can still appear as navigational links.",
    uaString:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36; compatible; OAI-SearchBot/1.4; +https://openai.com/searchbot",
  },
  {
    token: "Claude-SearchBot",
    vendor: "Anthropic",
    purpose: "search",
    honorsRobots: true,
    ipListUrl: ANTHROPIC_IPS,
    docsUrl: ANTHROPIC_DOCS,
    // Anthropic publishes the token only; this string carries the token so token-matching rules apply.
    uaString: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-SearchBot/1.0; +Claude-SearchBot@anthropic.com)",
    uaVerified: false,
  },
  {
    token: "PerplexityBot",
    vendor: "Perplexity",
    purpose: "search",
    honorsRobots: true,
    ipListUrl: "https://www.perplexity.ai/perplexitybot.json",
    docsUrl: PERPLEXITY_DOCS,
    uaString: "Mozilla/5.0 (compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)",
  },
  {
    token: "Bingbot",
    vendor: "Microsoft",
    purpose: "search",
    honorsRobots: true,
    docsUrl: "https://www.bing.com/webmasters/help/which-crawlers-does-bing-use-8c184ec0",
    note: "Feeds Bing and Copilot answers.",
  },
  {
    token: "Applebot",
    vendor: "Apple",
    purpose: "search",
    honorsRobots: true,
    ipListUrl: "http://search.developer.apple.com/applebot.json",
    docsUrl: APPLE_DOCS,
    note: "Powers Siri, Spotlight and Safari search; Apple says the data may also help train its foundation models (opt out with Applebot-Extended). Follows the Googlebot group when robots.txt names Googlebot but not Applebot.",
    fallbackToken: "Googlebot",
  },
  { token: "DuckAssistBot", vendor: "DuckDuckGo", purpose: "search", honorsRobots: true, docsUrl: "https://duckduckgo.com/duckduckgo-help-pages/results/duckassistbot" },
  {
    token: "Amzn-SearchBot",
    vendor: "Amazon",
    purpose: "search",
    honorsRobots: true,
    ipListUrl: "https://developer.amazon.com/amazonbot/searchbot-ip-addresses/",
    docsUrl: AMAZON_DOCS,
    note: "When robots.txt doesn't name it, Amazon says it follows the rules given to other search bots, without saying which, so its access is unclear.",
  },
  { token: "meta-webindexer", vendor: "Meta", purpose: "search", honorsRobots: true, docsUrl: META_DOCS },
  { token: "MistralAI-Index", vendor: "Mistral", purpose: "search", honorsRobots: true, ipListUrl: "https://mistral.ai/mistralai-index-ips.json", docsUrl: MISTRAL_DOCS },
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
    ipListUrl: "https://www.perplexity.ai/perplexity-user.json",
    docsUrl: PERPLEXITY_DOCS,
    note: "Generally ignores robots.txt.",
    uaString: "Mozilla/5.0 (compatible; Perplexity-User/1.0; +https://perplexity.ai/perplexity-user)",
  },
  { token: "Meta-ExternalFetcher", vendor: "Meta", purpose: "user", honorsRobots: false, docsUrl: META_DOCS, note: "May bypass robots.txt." },
  {
    token: "Amzn-User",
    vendor: "Amazon",
    purpose: "user",
    honorsRobots: false,
    ipListUrl: "https://developer.amazon.com/amazonbot/live-ip-addresses/",
    docsUrl: AMAZON_DOCS,
    note: "May not follow all robots.txt rules.",
  },
  { token: "MistralAI-User", vendor: "Mistral", purpose: "user", honorsRobots: true, ipListUrl: "https://mistral.ai/mistralai-user-ips.json", docsUrl: MISTRAL_DOCS },
  {
    token: "Google-GeminiNotebook",
    vendor: "Google",
    purpose: "user",
    honorsRobots: false,
    docsUrl: GOOGLE_USER_DOCS,
    note: "Fetches URLs added as Gemini Notebook sources; replaces Google-NotebookLM (supported until 2026-08). Google says user-triggered fetchers generally ignore robots.txt.",
  },
  // Agents (UA string only, no robots.txt token)
  {
    token: "Google-Agent",
    vendor: "Google",
    purpose: "agent",
    honorsRobots: false,
    ipListUrl: "https://developers.google.com/static/crawling/ipranges/user-triggered-agents.json",
    docsUrl: GOOGLE_USER_DOCS,
    note: "Google is experimenting with Web Bot Auth for it, identity https://agent.bot.goog.",
  },
  {
    token: "Claude-Agent",
    vendor: "Anthropic",
    purpose: "agent",
    honorsRobots: false,
    ipListUrl: "https://claude.com/.well-known/sail",
    docsUrl: "https://support.claude.com/en/articles/18234133-how-do-anthropic-hosted-browsers-identify-themselves-when-they-browse-the-web-on-a-user-s-behalf",
    note: "Anthropic-hosted browsers (e.g. Claude Duet) add the Claude-Agent token to a normal browser UA; match the token and verify against the IP list.",
  },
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
  {
    token: "OAI-AdsBot",
    vendor: "OpenAI",
    purpose: "info",
    honorsRobots: true,
    ipListUrl: "https://openai.com/adsbot.json",
    docsUrl: OPENAI_DOCS,
    note: "Only visits pages submitted as ads; OpenAI doesn't say whether it follows robots.txt.",
  },
  { token: "Meta-ExternalAds", vendor: "Meta", purpose: "info", honorsRobots: true, docsUrl: META_DOCS, note: "Crawls for advertising and other business products." },
];

export function aiUserAgent(token: string): AiUserAgentInfo | undefined {
  const t = token.toLowerCase();
  return AI_USER_AGENTS.find((a) => a.token.toLowerCase() === t);
}

/** Search-purpose tokens checked by AI_SEARCH_CRAWLERS_BLOCKED. */
export const AI_SEARCH_TOKENS: readonly string[] = AI_USER_AGENTS.filter((a) => a.purpose === "search").map((a) => a.token);
