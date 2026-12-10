// Human visits referred by AI assistants, from the log Referer field
// (chatgpt.com, perplexity.ai, claude.ai...). Informational data, not findings.

import type { LogAiReferrals } from "../types.js";
import { aiReferrerSource } from "../checks/ai-referrers.js";
import type { RawLogEntry } from "./parse.js";
import { resolveLogUrl } from "./url-key.js";

/** User agents that are clearly not a person's browser (known bots are excluded before this). */
const NON_HUMAN_UA = /bot|crawl|spider|slurp|curl|wget|python|httpclient|okhttp|go-http|java\/|headless|preview|fetch|scrapy|axios|node-fetch|libwww|monitor/i;
const STATIC_ASSET = /\.(?:css|js|mjs|map|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|eot|mp4|webm|mp3|json|xml|txt|pdf|zip)(?:$|\?)/i;
const TOP_PAGES = 10;

export function createAiReferralCounter(site: string): {
  add: (entry: RawLogEntry) => void;
  finish: () => LogAiReferrals;
} {
  let visits = 0;
  const bySource: Record<string, number> = {};
  const byPage = new Map<string, number>();
  return {
    add(entry) {
      if (!entry.referer || entry.method !== "GET") return;
      if (!entry.userAgent || NON_HUMAN_UA.test(entry.userAgent)) return;
      const source = aiReferrerSource(entry.referer);
      if (!source) return;
      if (STATIC_ASSET.test(entry.url)) return;
      visits += 1;
      bySource[source] = (bySource[source] ?? 0) + 1;
      const url = resolveLogUrl(entry.url, site);
      byPage.set(url, (byPage.get(url) ?? 0) + 1);
    },
    finish() {
      const topPages = [...byPage.entries()]
        .map(([url, n]) => ({ url, visits: n }))
        .sort((a, b) => b.visits - a.visits || (a.url < b.url ? -1 : 1))
        .slice(0, TOP_PAGES);
      const sortedSources = Object.fromEntries(Object.entries(bySource).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)));
      return { visits, bySource: sortedSources, topPages };
    },
  };
}
