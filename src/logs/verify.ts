import { promises as dnsPromises } from "node:dns";

import type { BotName, BotVerificationMethod, DnsResolver } from "../types.js";
import { getBotDefinition, verificationMethodOf } from "./bots.js";
import { canonicalizeIp, ipEquals } from "./ip.js";
import type { IpRangeRegistry } from "./ip-ranges.js";

export { classifyBotFromUserAgent } from "./bots.js";

/**
 * verified     — IP proven to belong to the claimed bot's vendor.
 * spoofed      — IP definitively NOT the vendor's (PTR outside domain / NXDOMAIN,
 *                forward mismatch, or outside a successfully fetched range list).
 * unknown      — couldn't decide right now (DNS timeout/SERVFAIL, DNS unavailable,
 *                range list fetch failed). Never cached for long.
 * unverifiable — the vendor publishes no checkable method.
 */
export type VerificationStatus = "verified" | "spoofed" | "unknown" | "unverifiable";

export interface BotVerdict {
  bot: BotName;
  status: VerificationStatus;
  method: BotVerificationMethod;
  reason?: string;
}

export type DnsErrorKind = "not-found" | "transient";

const NOT_FOUND_CODES = new Set(["ENOTFOUND", "ENODATA", "NXDOMAIN", "ENONAME", "NOTFOUND", "NODATA"]);

/** ENOTFOUND/ENODATA mean "no such record" (a definitive answer); everything else may be transient. */
export function classifyDnsError(err: unknown): DnsErrorKind {
  const code = typeof (err as { code?: unknown })?.code === "string" ? (err as { code: string }).code : "";
  if (code !== "") return NOT_FOUND_CODES.has(code.toUpperCase()) ? "not-found" : "transient";
  const msg = err instanceof Error ? err.message : String(err);
  return /\b(ENOTFOUND|ENODATA|NXDOMAIN)\b/.test(msg) ? "not-found" : "transient";
}

/**
 * DNS resolver backed by `dns.promises.Resolver`, whose own timeout/tries bound
 * every query (no orphaned lookups) and whose cancel() aborts whatever is left.
 */
export function createSystemDnsResolver(opts: { timeoutMs?: number; tries?: number } = {}): DnsResolver {
  const resolver = new dnsPromises.Resolver({ timeout: opts.timeoutMs ?? 2_000, tries: opts.tries ?? 2 });
  return {
    reverse: (ip) => resolver.reverse(ip),
    resolve4: (host) => resolver.resolve4(host),
    resolve6: (host) => resolver.resolve6(host),
    cancel: () => resolver.cancel(),
  };
}

export async function probeDnsAvailable(resolver: DnsResolver): Promise<boolean> {
  try {
    const names = await resolver.reverse("8.8.8.8");
    return names.length > 0;
  } catch {
    return false;
  }
}

class TransientDnsError extends Error {}

export interface BotVerifierOptions {
  dnsResolver: DnsResolver;
  /** False when the DNS probe failed: DNS-verified bots then come back "unknown". */
  dnsAvailable?: boolean;
  /** Published IP ranges. Without it, range-verified bots come back "unknown". */
  ipRanges?: IpRangeRegistry;
  /** Outer guard per DNS call (the system resolver has its own, shorter timeout). */
  timeoutMs?: number;
  /** How long an "unknown" verdict is reused before trying again. */
  unknownTtlMs?: number;
  now?: () => number;
}

export interface BotVerifier {
  verify(ip: string, claimedBot: BotName): Promise<BotVerdict>;
}

export function createBotVerifier(opts: BotVerifierOptions): BotVerifier {
  const {
    dnsResolver,
    dnsAvailable = true,
    ipRanges,
    timeoutMs = 5_000,
    unknownTtlMs = 60_000,
    now = Date.now,
  } = opts;
  const cache = new Map<string, { verdict: BotVerdict; expires: number }>();
  const inFlight = new Map<string, Promise<BotVerdict>>();

  function withTimeout<T>(p: Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const t = setTimeout(() => reject(Object.assign(new Error("DNS timeout"), { code: "ETIMEOUT" })), timeoutMs);
      p.then(
        (v) => { clearTimeout(t); resolve(v); },
        (e) => { clearTimeout(t); reject(e); }
      );
    });
  }

  /** Resolve forward records; definitive "no record" → []; transient → throws. */
  async function forward(lookup: (h: string) => Promise<string[]>, host: string): Promise<string[]> {
    try {
      return await withTimeout(lookup(host));
    } catch (e) {
      if (classifyDnsError(e) === "not-found") return [];
      throw new TransientDnsError(String((e as Error)?.message ?? e));
    }
  }

  async function dnsAttempt(ip: string, suffixes: string[]): Promise<{ ok: boolean; reason?: string }> {
    let ptrNames: string[];
    try {
      ptrNames = await withTimeout(dnsResolver.reverse(ip));
    } catch (e) {
      if (classifyDnsError(e) === "not-found") return { ok: false, reason: "no PTR record" };
      throw new TransientDnsError(String((e as Error)?.message ?? e));
    }
    const matching = ptrNames
      .map((n) => n.toLowerCase().replace(/\.$/, ""))
      .filter((n) => suffixes.some((s) => n.endsWith(s)));
    if (matching.length === 0) return { ok: false, reason: `PTR ${ptrNames[0] ?? "(none)"} outside vendor domain` };

    let transient: TransientDnsError | null = null;
    for (const host of matching) {
      const results = await Promise.allSettled([forward(dnsResolver.resolve4, host), forward(dnsResolver.resolve6, host)]);
      for (const r of results) {
        if (r.status === "fulfilled") {
          if (r.value.some((f) => ipEquals(f, ip))) return { ok: true };
        } else {
          transient = r.reason as TransientDnsError;
        }
      }
    }
    if (transient !== null) throw transient;
    return { ok: false, reason: "forward DNS does not resolve back to the IP" };
  }

  async function verifyUncached(ip: string, bot: BotName): Promise<BotVerdict> {
    const def = getBotDefinition(bot);
    const method = verificationMethodOf(def);
    if (def === undefined || method === "none") {
      return { bot, status: "unverifiable", method, reason: "no published verification method" };
    }
    if (canonicalizeIp(ip) === null) {
      return { bot, status: "unknown", method, reason: "client IP is not a valid address" };
    }

    let rangesUnavailable = false;
    for (const url of def.rangeUrls ?? []) {
      const matcher = ipRanges === undefined ? null : await ipRanges.get(url);
      if (matcher === null) {
        rangesUnavailable = true;
        continue;
      }
      if (matcher.contains(ip)) return { bot, status: "verified", method };
    }

    const suffixes = def.dnsSuffixes ?? [];
    if (suffixes.length === 0) {
      return rangesUnavailable
        ? { bot, status: "unknown", method, reason: "published IP list could not be fetched" }
        : { bot, status: "spoofed", method, reason: "IP outside the vendor's published ranges" };
    }
    if (!dnsAvailable) {
      return { bot, status: "unknown", method, reason: "reverse DNS unavailable" };
    }

    let lastError = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await dnsAttempt(ip, suffixes);
        return r.ok
          ? { bot, status: "verified", method }
          : { bot, status: "spoofed", method, reason: r.reason };
      } catch (e) {
        if (!(e instanceof TransientDnsError)) throw e;
        lastError = e.message;
      }
    }
    return { bot, status: "unknown", method, reason: `DNS lookup failed: ${lastError}` };
  }

  return {
    verify(ip, claimedBot) {
      const key = `${canonicalizeIp(ip) ?? ip}|${claimedBot}`;
      const hit = cache.get(key);
      if (hit !== undefined && hit.expires > now()) return Promise.resolve(hit.verdict);
      const pending = inFlight.get(key);
      if (pending !== undefined) return pending;
      const p = verifyUncached(ip, claimedBot)
        .catch((e): BotVerdict => ({
          bot: claimedBot,
          status: "unknown",
          method: verificationMethodOf(getBotDefinition(claimedBot)),
          reason: String((e as Error)?.message ?? e),
        }))
        .then((verdict) => {
          const ttl = verdict.status === "unknown" ? unknownTtlMs : Infinity;
          cache.set(key, { verdict, expires: now() + ttl });
          inFlight.delete(key);
          return verdict;
        });
      inFlight.set(key, p);
      return p;
    },
  };
}
