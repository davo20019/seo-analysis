import type { BotCategory, BotName, BotVerificationMethod } from "../types.js";

/**
 * Known crawler / agent user agents and how each vendor lets you verify them.
 *
 * Sources (checked 2026-12):
 *  - Google: reverse DNS (googlebot.com / google.com) and googlebot.json ranges.
 *  - Bing: reverse DNS search.msn.com. Apple: applebot.apple.com. Yandex: yandex.{ru,net,com}.
 *    Baidu: baidu.{com,jp}. Amazon: crawl.amazonbot.amazon.
 *  - OpenAI: gptbot.json / searchbot.json / chatgpt-user.json.
 *  - Perplexity: perplexitybot.json / perplexity-user.json.
 *  - Anthropic: one unlabelled list for all Claude agents at claude.com/crawling/bots.json
 *    (no reverse-DNS scheme documented).
 *  - Meta, ByteDance, Common Crawl, Mistral, Cohere: no machine-checkable method we rely on.
 *
 * Google-Extended / Applebot-Extended are robots.txt tokens only, never a UA.
 */

export const GOOGLEBOT_RANGES = "https://developers.google.com/static/search/apis/ipranges/googlebot.json";
export const OPENAI_GPTBOT_RANGES = "https://openai.com/gptbot.json";
export const OPENAI_SEARCHBOT_RANGES = "https://openai.com/searchbot.json";
export const OPENAI_CHATGPT_USER_RANGES = "https://openai.com/chatgpt-user.json";
export const PERPLEXITYBOT_RANGES = "https://www.perplexity.com/perplexitybot.json";
export const PERPLEXITY_USER_RANGES = "https://www.perplexity.com/perplexity-user.json";
export const ANTHROPIC_RANGES = "https://claude.com/crawling/bots.json";

export interface BotDefinition {
  name: BotName;
  vendor: string;
  category: BotCategory;
  ua: RegExp;
  /** Published IP-range JSON URLs; an IP inside any of them is verified. */
  rangeUrls?: string[];
  /** Reverse-DNS suffixes (with leading dot) for PTR + forward-confirm verification. */
  dnsSuffixes?: string[];
}

const GOOGLE_DNS = [".googlebot.com", ".google.com"];

/** Order matters: more specific patterns first. */
export const BOT_DEFINITIONS: BotDefinition[] = [
  { name: "google-inspectiontool", vendor: "Google", category: "search", ua: /Google-InspectionTool/i, rangeUrls: [GOOGLEBOT_RANGES], dnsSuffixes: GOOGLE_DNS },
  { name: "googleother", vendor: "Google", category: "other", ua: /GoogleOther/i, rangeUrls: [GOOGLEBOT_RANGES], dnsSuffixes: GOOGLE_DNS },
  { name: "googlebot", vendor: "Google", category: "search", ua: /Googlebot/i, rangeUrls: [GOOGLEBOT_RANGES], dnsSuffixes: GOOGLE_DNS },
  { name: "bingbot", vendor: "Microsoft", category: "search", ua: /bingbot/i, dnsSuffixes: [".search.msn.com"] },
  { name: "applebot", vendor: "Apple", category: "search", ua: /Applebot/i, dnsSuffixes: [".applebot.apple.com"] },
  { name: "duckduckbot", vendor: "DuckDuckGo", category: "search", ua: /DuckDuckBot/i, dnsSuffixes: [".duckduckgo.com"] },
  { name: "yandexbot", vendor: "Yandex", category: "search", ua: /Yandex(?:Bot|MobileBot|Images)/i, dnsSuffixes: [".yandex.ru", ".yandex.net", ".yandex.com"] },
  { name: "baiduspider", vendor: "Baidu", category: "search", ua: /Baiduspider/i, dnsSuffixes: [".baidu.com", ".baidu.jp"] },

  { name: "oai-searchbot", vendor: "OpenAI", category: "ai-crawler", ua: /OAI-SearchBot/i, rangeUrls: [OPENAI_SEARCHBOT_RANGES] },
  { name: "chatgpt-user", vendor: "OpenAI", category: "ai-user", ua: /ChatGPT-User/i, rangeUrls: [OPENAI_CHATGPT_USER_RANGES] },
  { name: "gptbot", vendor: "OpenAI", category: "ai-crawler", ua: /GPTBot/i, rangeUrls: [OPENAI_GPTBOT_RANGES] },

  { name: "claude-searchbot", vendor: "Anthropic", category: "ai-crawler", ua: /Claude-SearchBot/i, rangeUrls: [ANTHROPIC_RANGES] },
  { name: "claude-user", vendor: "Anthropic", category: "ai-user", ua: /Claude-User/i, rangeUrls: [ANTHROPIC_RANGES] },
  { name: "claudebot", vendor: "Anthropic", category: "ai-crawler", ua: /ClaudeBot|Claude-Web|anthropic-ai/i, rangeUrls: [ANTHROPIC_RANGES] },

  { name: "perplexity-user", vendor: "Perplexity", category: "ai-user", ua: /Perplexity-User/i, rangeUrls: [PERPLEXITY_USER_RANGES] },
  { name: "perplexitybot", vendor: "Perplexity", category: "ai-crawler", ua: /PerplexityBot/i, rangeUrls: [PERPLEXITYBOT_RANGES] },

  { name: "meta-externalfetcher", vendor: "Meta", category: "ai-user", ua: /meta-externalfetcher/i },
  { name: "meta-externalagent", vendor: "Meta", category: "ai-crawler", ua: /meta-externalagent/i },
  { name: "bytespider", vendor: "ByteDance", category: "ai-crawler", ua: /Bytespider/i },
  { name: "ccbot", vendor: "Common Crawl", category: "ai-crawler", ua: /CCBot/i },
  { name: "amazonbot", vendor: "Amazon", category: "ai-crawler", ua: /Amazonbot/i, dnsSuffixes: [".crawl.amazonbot.amazon"] },
  { name: "mistralai-user", vendor: "Mistral AI", category: "ai-user", ua: /MistralAI-User/i },
  { name: "cohere-ai", vendor: "Cohere", category: "ai-user", ua: /cohere-ai/i },
];

const BY_NAME = new Map<BotName, BotDefinition>(BOT_DEFINITIONS.map((d) => [d.name, d]));

export function getBotDefinition(name: BotName): BotDefinition | undefined {
  return BY_NAME.get(name);
}

export function classifyBotFromUserAgent(ua: string): BotName | null {
  if (ua === "") return null;
  for (const def of BOT_DEFINITIONS) {
    if (def.ua.test(ua)) return def.name;
  }
  return null;
}

export function verificationMethodOf(def: BotDefinition | undefined): BotVerificationMethod {
  if (def === undefined) return "none";
  const ranges = (def.rangeUrls?.length ?? 0) > 0;
  const dns = (def.dnsSuffixes?.length ?? 0) > 0;
  if (ranges && dns) return "ip-ranges+reverse-dns";
  if (ranges) return "ip-ranges";
  if (dns) return "reverse-dns";
  return "none";
}
