import type { BotName, Issue } from "../types.js";
import { getBotDefinition } from "./bots.js";

/**
 * LOG_AI_BOT_BLOCKED: verified AI search / user-triggered fetchers that the
 * edge (CDN/WAF) keeps refusing. Training crawlers (GPTBot, ClaudeBot, CCBot…)
 * are out of scope: blocking those is a legitimate choice.
 */

const MIN_VERIFIED_HITS = 20;
const MIN_REFUSED_RATIO = 0.1;

/** AI search indexers. Their bots.ts category is "ai-crawler", so list them explicitly. */
const AI_SEARCH_BOTS = new Set<BotName>(["oai-searchbot", "claude-searchbot", "perplexitybot"]);

const DISPLAY_NAMES: Partial<Record<BotName, string>> = {
  "oai-searchbot": "OAI-SearchBot",
  "chatgpt-user": "ChatGPT-User",
  "claude-searchbot": "Claude-SearchBot",
  "claude-user": "Claude-User",
  perplexitybot: "PerplexityBot",
  "perplexity-user": "Perplexity-User",
  "meta-externalfetcher": "Meta-ExternalFetcher",
  "mistralai-user": "MistralAI-User",
  "cohere-ai": "cohere-ai",
};

export interface AiBotRefusalStat {
  bot: BotName;
  /** Hits whose IP was verified against the vendor's ranges / rDNS. */
  verifiedHits: number;
  /** Verified hits answered with 403, 429 or 5xx. */
  refusedHits: number;
}

export function isRefusedStatus(status: number): boolean {
  return status === 403 || status === 429 || (status >= 500 && status < 600);
}

export function isAiSearchOrUserBot(bot: BotName): boolean {
  return AI_SEARCH_BOTS.has(bot) || getBotDefinition(bot)?.category === "ai-user";
}

export function findAiBotBlocked(stats: AiBotRefusalStat[]): Issue[] {
  const blocked = stats
    .filter(
      (s) =>
        isAiSearchOrUserBot(s.bot) &&
        s.verifiedHits >= MIN_VERIFIED_HITS &&
        s.refusedHits / s.verifiedHits >= MIN_REFUSED_RATIO
    )
    .sort((a, b) => b.refusedHits / b.verifiedHits - a.refusedHits / a.verifiedHits || b.verifiedHits - a.verifiedHits);
  if (blocked.length === 0) return [];
  const message = blocked
    .map((s) => {
      const pct = Math.round((s.refusedHits / s.verifiedHits) * 100);
      const name = DISPLAY_NAMES[s.bot] ?? s.bot;
      return `Verified ${name} requests are being refused ${pct}% of the time (${s.refusedHits} of ${s.verifiedHits} verified hits returned 403/429/5xx).`;
    })
    .join(" ");
  return [
    {
      code: "LOG_AI_BOT_BLOCKED",
      severity: "high",
      message,
      recommendation:
        "Allow-list verified AI search crawlers at the edge (CDN/WAF bot settings). Blocked AI search and user fetchers can't read pages to show or cite them.",
    },
  ];
}
