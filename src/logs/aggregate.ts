import type { VerifiedBot, LogTimeWindow } from "../types.js";
import { isPageHit } from "./url-key.js";

export interface VerifiedLogEntry {
  ip: string;
  timestamp: string;
  method: string;
  url: string;
  status: number;
  userAgent: string;
  bot: VerifiedBot["name"];
  verified: boolean;
  /** Join key (see url-key.ts). Defaults to `url`. */
  key?: string;
}

export interface UrlAgg {
  /** Display URL (first seen form). Falls back to the map key when absent. */
  url?: string;
  hits: number;
  /** Hits that were 2xx responses to GET/HEAD. Derived from statusCounts when absent. */
  pageHits?: number;
  bots: Set<string>;
  statusCounts: Map<number, number>;
  firstSeen: string;
  lastSeen: string;
  /** Epoch ms of firstSeen/lastSeen; compare these, never the strings (offsets differ). */
  firstSeenMs?: number;
  lastSeenMs?: number;
}

export interface AggResult {
  urls: Map<string, UrlAgg>;
  bots: VerifiedBot[];
  timeWindow: LogTimeWindow;
}

interface BotAgg {
  hits: number;
  verifiedHits: number;
  urls: Set<string>;
  ips: Set<string>;
}

export function createAggregator(): {
  add(entry: VerifiedLogEntry): void;
  finish(): AggResult;
} {
  const urls = new Map<string, UrlAgg>();
  const bots = new Map<string, BotAgg>();
  let earliest: string | null = null;
  let latest: string | null = null;
  let earliestMs = Infinity;
  let latestMs = -Infinity;

  return {
    add(entry) {
      const key = entry.key ?? entry.url;
      let u = urls.get(key);
      const ms = Date.parse(entry.timestamp);
      if (u === undefined) {
        u = {
          url: entry.url,
          hits: 0,
          pageHits: 0,
          bots: new Set(),
          statusCounts: new Map(),
          firstSeen: entry.timestamp,
          lastSeen: entry.timestamp,
          firstSeenMs: ms,
          lastSeenMs: ms
        };
        urls.set(key, u);
      }
      u.hits += 1;
      if (isPageHit(entry.method, entry.status)) u.pageHits = (u.pageHits ?? 0) + 1;
      u.bots.add(entry.bot);
      u.statusCounts.set(entry.status, (u.statusCounts.get(entry.status) ?? 0) + 1);
      if (!Number.isNaN(ms)) {
        if (!(ms >= (u.firstSeenMs ?? NaN))) { u.firstSeen = entry.timestamp; u.firstSeenMs = ms; }
        if (!(ms <= (u.lastSeenMs ?? NaN))) { u.lastSeen = entry.timestamp; u.lastSeenMs = ms; }
      }

      let b = bots.get(entry.bot);
      if (b === undefined) {
        b = { hits: 0, verifiedHits: 0, urls: new Set(), ips: new Set() };
        bots.set(entry.bot, b);
      }
      b.hits += 1;
      if (entry.verified) b.verifiedHits += 1;
      b.urls.add(key);
      b.ips.add(entry.ip);

      if (!Number.isNaN(ms)) {
        if (ms < earliestMs) { earliestMs = ms; earliest = entry.timestamp; }
        if (ms > latestMs) { latestMs = ms; latest = entry.timestamp; }
      }
    },
    finish() {
      const orderedBots: VerifiedBot[] = [];
      const sortedNames = [...bots.keys()].sort((a, b) => (bots.get(b)!.hits - bots.get(a)!.hits));
      for (const name of sortedNames) {
        const ba = bots.get(name)!;
        orderedBots.push({
          name: name as VerifiedBot["name"],
          hits: ba.hits,
          uniqueUrls: ba.urls.size,
          uniqueIps: ba.ips.size,
          verifiedHits: ba.verifiedHits,
          unverifiedHits: ba.hits - ba.verifiedHits
        });
      }
      const window: LogTimeWindow =
        earliest === null || latest === null
          ? { earliest: "", latest: "", durationHours: 0 }
          : {
              earliest,
              latest,
              durationHours: Math.round((latestMs - earliestMs) / 3_600_000)
            };
      return { urls, bots: orderedBots, timeWindow: window };
    }
  };
}
