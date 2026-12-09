import type { IpRangeFetcher } from "../types.js";
import { createCidrMatcher, type CidrMatcher } from "./ip.js";

const DEFAULT_FETCH_TIMEOUT_MS = 5_000;

/**
 * Extract CIDR prefixes from a published range file. Google, OpenAI, Perplexity
 * and Anthropic all use `{ prefixes: [{ ipv4Prefix } | { ipv6Prefix }] }`.
 */
export function parseIpRangeJson(json: unknown): string[] {
  const prefixes = (json as { prefixes?: unknown } | null)?.prefixes;
  if (!Array.isArray(prefixes)) return [];
  const out: string[] = [];
  for (const p of prefixes) {
    if (p === null || typeof p !== "object") continue;
    const rec = p as Record<string, unknown>;
    if (typeof rec.ipv4Prefix === "string") out.push(rec.ipv4Prefix);
    if (typeof rec.ipv6Prefix === "string") out.push(rec.ipv6Prefix);
  }
  return out;
}

/** Real-network fetcher: one GET with a short timeout. */
export const defaultIpRangeFetcher: IpRangeFetcher = async (url) => {
  const res = await fetch(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(DEFAULT_FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};

export interface IpRangeRegistry {
  /** Matcher for a range URL, fetched at most once per registry; null if unavailable. */
  get(url: string): Promise<CidrMatcher | null>;
  /** URLs whose fetch failed (or returned no usable prefixes). */
  failures(): string[];
}

export function createIpRangeRegistry(fetcher: IpRangeFetcher = defaultIpRangeFetcher): IpRangeRegistry {
  const cache = new Map<string, Promise<CidrMatcher | null>>();
  const failed = new Set<string>();
  return {
    get(url) {
      let p = cache.get(url);
      if (p === undefined) {
        p = (async () => {
          try {
            const matcher = createCidrMatcher(parseIpRangeJson(await fetcher(url)));
            // An empty list would make every claim look spoofed; treat as unavailable.
            if (matcher.size === 0) {
              failed.add(url);
              return null;
            }
            return matcher;
          } catch {
            failed.add(url);
            return null;
          }
        })();
        cache.set(url, p);
      }
      return p;
    },
    failures() {
      return [...failed];
    },
  };
}
