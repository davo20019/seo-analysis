import { isIP } from "node:net";
import tls from "node:tls";

import { load } from "cheerio";

import { isAllowed, type RobotsGroup } from "../checks/robots-checks.js";
import type { Issue, SiteProbeReport, TlsCertificateInfo } from "../types.js";
import { fetchScoped, fetchText, readBodyCapped, type FetchOptions } from "./http.js";

/**
 * Site-level probes that need a few extra requests (skipped with --no-probes):
 * - host canonicalization: the http:// and www/non-www twins of the start page
 *   (at most 2 requests),
 * - the TLS certificate of the start host (1 connection, a 2nd only to confirm
 *   an outdated protocol),
 * - the favicon Google shows in results (1 request).
 */

export interface HtmlProbeResult {
  status: number;
  finalUrl: string;
  contentType: string | null;
  text: string;
  linkHeader: string | null;
}

export interface BytesProbeResult {
  status: number;
  finalUrl: string;
  contentType: string | null;
  bytes: Uint8Array;
}

export interface SiteProbeDeps {
  html: (url: string) => Promise<HtmlProbeResult | null>;
  bytes: (url: string) => Promise<BytesProbeResult | null>;
  tls: (host: string, port: number, legacy: boolean) => Promise<TlsCertificateInfo>;
  now: Date;
}

export interface SiteProbeArgs {
  /** The start URL as requested. */
  startUrl: string;
  startPage: {
    finalUrl: string;
    status: number;
    /** Start page HTML (leading part is enough), when it was HTML. */
    html: string | null;
    canonical: string | null;
  };
  robotsGroups: RobotsGroup[];
  /** Origins the robots.txt rules apply to. */
  robotsOrigins: string[];
}

const PROBE_TIMEOUT_CAP_MS = 10_000;
const DAY_MS = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Default network implementations
// ---------------------------------------------------------------------------

export function defaultSiteProbeDeps(options: FetchOptions): SiteProbeDeps {
  const timeoutMs = Math.min(options.timeoutMs, PROBE_TIMEOUT_CAP_MS);
  return {
    html: async (url) => {
      try {
        const r = await fetchText(url, { ...options, retries: 0, timeoutMs, maxBodyBytes: 512 * 1024 }, { htmlOnly: true });
        return { status: r.status, finalUrl: r.finalUrl, contentType: r.contentType, text: r.text, linkHeader: r.headers.link ?? null };
      } catch {
        return null;
      }
    },
    bytes: async (url) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetchScoped(
          url,
          { headers: { "user-agent": options.userAgent, accept: "image/*,*/*;q=0.8" }, signal: controller.signal },
          options.siteHeaders,
        );
        const { bytes } = await readBodyCapped(response, 64 * 1024);
        return { status: response.status, finalUrl: response.url || url, contentType: response.headers.get("content-type"), bytes };
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    },
    tls: (host, port, legacy) => inspectTlsCertificate(host, port, timeoutMs, legacy),
    now: new Date(),
  };
}

function certName(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const pick = record.O ?? record.CN;
  return typeof pick === "string" ? pick : Array.isArray(pick) ? String(pick[0]) : null;
}

/** One TLS handshake to read the certificate and negotiated protocol. Never throws or hangs. */
export function inspectTlsCertificate(host: string, port: number, timeoutMs: number, legacy = false): Promise<TlsCertificateInfo> {
  const base: TlsCertificateInfo = {
    host,
    port,
    protocol: null,
    validFrom: null,
    validTo: null,
    daysLeft: null,
    issuer: null,
    hostnameMatches: true,
  };
  return new Promise((resolve) => {
    let settled = false;
    let socket: tls.TLSSocket | null = null;
    const finish = (info: TlsCertificateInfo) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket?.destroy();
      resolve(info);
    };
    const timer = setTimeout(() => finish({ ...base, error: "timeout" }), timeoutMs);
    try {
      socket = tls.connect({
        host,
        port,
        ...(isIP(host) ? {} : { servername: host }),
        rejectUnauthorized: false,
        ...(legacy ? { minVersion: "TLSv1" as const, ciphers: "DEFAULT:@SECLEVEL=0" } : {}),
      });
      socket.once("secureConnect", () => {
        try {
          const s = socket as tls.TLSSocket;
          const cert = s.getPeerCertificate();
          if (!cert || Object.keys(cert).length === 0) {
            finish({ ...base, protocol: s.getProtocol(), error: "no certificate" });
            return;
          }
          const validTo = Date.parse(cert.valid_to);
          const validFrom = Date.parse(cert.valid_from);
          finish({
            ...base,
            protocol: s.getProtocol(),
            validFrom: Number.isNaN(validFrom) ? null : new Date(validFrom).toISOString(),
            validTo: Number.isNaN(validTo) ? null : new Date(validTo).toISOString(),
            daysLeft: Number.isNaN(validTo) ? null : Math.floor((validTo - Date.now()) / DAY_MS),
            issuer: certName(cert.issuer),
            hostnameMatches: tls.checkServerIdentity(host, cert) === undefined,
          });
        } catch (error) {
          finish({ ...base, error: (error as Error).message });
        }
      });
      socket.once("error", (error: NodeJS.ErrnoException) => finish({ ...base, error: error.code ?? error.message }));
    } catch (error) {
      finish({ ...base, error: (error as Error).message });
    }
  });
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function canonicalOf(result: HtmlProbeResult): string | null {
  if (result.text) {
    const href = load(result.text)('link[rel~="canonical" i][href]').first().attr("href");
    if (href) {
      try {
        return new URL(href, result.finalUrl).toString();
      } catch {
        // fall through to the header
      }
    }
  }
  const header = result.linkHeader?.match(/<([^>]+)>\s*;[^,]*\brel\s*=\s*"?canonical"?/i);
  if (header) {
    try {
      return new URL(header[1], result.finalUrl).toString();
    } catch {
      return null;
    }
  }
  return null;
}

function resolveUrl(value: string | null, base: string): URL | null {
  if (!value) return null;
  try {
    return new URL(value, base);
  } catch {
    return null;
  }
}

/** Hosts where a www twin is meaningless (IPs, localhost, single-label names). */
function hasWwwTwin(host: string): boolean {
  if (isIP(host.replace(/^\[|\]$/g, "")) || !host.includes(".") || host === "localhost" || host.endsWith(".localhost")) return false;
  if (host.startsWith("www.")) return true;
  // Only a bare domain (example.com, example.co.uk) has a www twin worth probing;
  // blog.example.com's "www.blog" is not a real alternative.
  const labels = host.split(".");
  return labels.length === 2 || (labels.length === 3 && labels[1].length <= 3 && labels[2].length === 2);
}

function is2xx(status: number): boolean {
  return status >= 200 && status < 300;
}

// ---------------------------------------------------------------------------
// Image header sniffing (PNG, GIF, ICO dimensions; HTML detection)
// ---------------------------------------------------------------------------

export function imageDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.length >= 24 && view.readUInt32BE(0) === 0x89504e47 && view.readUInt32BE(12) === 0x49484452) {
    return { width: view.readUInt32BE(16), height: view.readUInt32BE(20) };
  }
  if (view.length >= 10 && view.toString("latin1", 0, 4) === "GIF8") {
    return { width: view.readUInt16LE(6), height: view.readUInt16LE(8) };
  }
  if (view.length >= 22 && view.readUInt16LE(0) === 0 && view.readUInt16LE(2) === 1) {
    const count = view.readUInt16LE(4);
    let best: { width: number; height: number } | null = null;
    for (let i = 0; i < count && 6 + 16 * i + 16 <= view.length; i += 1) {
      const width = view[6 + 16 * i] || 256;
      const height = view[6 + 16 * i + 1] || 256;
      if (!best || width * height > best.width * best.height) best = { width, height };
    }
    return best;
  }
  return null;
}

function looksLikeHtml(contentType: string | null, bytes: Uint8Array): boolean {
  if (contentType && /text\/html/i.test(contentType)) return true;
  const head = Buffer.from(bytes.subarray(0, 512)).toString("utf8").replace(/^﻿/, "").trimStart().toLowerCase();
  return head.startsWith("<!doctype html") || head.startsWith("<html");
}

/** Icon link hrefs Google reads from the home page, `rel=icon` first. */
export function declaredIcons(html: string, baseUrl: string): string[] {
  const $ = load(html);
  const primary: string[] = [];
  const apple: string[] = [];
  $("link[rel][href]").each((_, el) => {
    const rel = ($(el).attr("rel") ?? "").toLowerCase().split(/\s+/);
    const href = ($(el).attr("href") ?? "").trim();
    if (!href) return;
    let resolved: string;
    try {
      resolved = new URL(href, baseUrl).toString();
    } catch {
      return;
    }
    if (rel.includes("icon")) primary.push(resolved);
    else if (rel.includes("apple-touch-icon") || rel.includes("apple-touch-icon-precomposed")) apple.push(resolved);
  });
  return [...primary, ...apple];
}

// ---------------------------------------------------------------------------
// The probes
// ---------------------------------------------------------------------------

type HostVariant = SiteProbeReport["hostVariants"][number];

async function probeHosts(args: SiteProbeArgs, deps: SiteProbeDeps, counter: { n: number }): Promise<{ variants: HostVariant[]; issues: Issue[] }> {
  const variants: HostVariant[] = [];
  const issues: Issue[] = [];
  const start = args.startPage;
  if (!is2xx(start.status)) return { variants, issues };
  const final = new URL(start.finalUrl);
  const requested = resolveUrl(args.startUrl, args.startUrl);
  const startCanonical = resolveUrl(start.canonical, start.finalUrl);

  const fetchVariant = async (url: string) => {
    counter.n += 1;
    const result = await deps.html(url);
    const variant: HostVariant = {
      url,
      status: result?.status ?? null,
      finalUrl: result?.finalUrl ?? null,
      canonical: result ? canonicalOf(result) : null,
    };
    variants.push(variant);
    return variant;
  };

  // Protocol: http:// should redirect to https://.
  if (final.protocol === "https:") {
    // Starting on http:// and landing on https:// already shows the redirect.
    if (requested?.protocol !== "http:") {
      const httpUrl = new URL(final.toString());
      httpUrl.protocol = "http:";
      if (httpUrl.port === "443") httpUrl.port = "";
      const v = await fetchVariant(httpUrl.toString());
      const landed = resolveUrl(v.finalUrl, httpUrl.toString());
      const canonical = resolveUrl(v.canonical, v.finalUrl ?? httpUrl.toString());
      if (v.status !== null && is2xx(v.status) && landed?.protocol === "http:") {
        // A canonical to https consolidates search signals, but visitors still stay on http://.
        const consolidated = canonical?.protocol === "https:";
        issues.push({
          code: "HOST_HTTP_NOT_REDIRECTED",
          severity: consolidated ? "low" : "medium",
          message: `${httpUrl.toString()} answers ${v.status} over http:// instead of redirecting to ${final.toString()}${consolidated ? ". Its canonical points to https, so search engines consolidate it, but visitors who arrive on http:// stay unencrypted" : ", and has no canonical pointing to https"}.`,
          recommendation: "Permanently redirect (301/308) every http:// URL to the same https:// URL.",
        });
      }
    }
  } else if (final.protocol === "http:") {
    const httpsUrl = new URL(final.toString());
    httpsUrl.protocol = "https:";
    if (httpsUrl.port === "80") httpsUrl.port = "";
    const v = await fetchVariant(httpsUrl.toString());
    const landed = resolveUrl(v.finalUrl, httpsUrl.toString());
    if (v.status !== null && is2xx(v.status) && landed?.protocol === "https:") {
      const consolidated = startCanonical?.protocol === "https:";
      issues.push({
        code: "HOST_HTTP_NOT_REDIRECTED",
        severity: consolidated ? "low" : "medium",
        message: `${final.toString()} is served over http:// without redirecting, although ${httpsUrl.toString()} works (${v.status})${consolidated ? "; its canonical already points to https" : ""}.`,
        recommendation: "Permanently redirect (301/308) every http:// URL to the same https:// URL, and use https URLs in canonicals and sitemaps.",
      });
    }
  }

  // www and non-www should not both serve the page.
  const host = final.hostname.toLowerCase();
  if (hasWwwTwin(host)) {
    const twinHost = host.startsWith("www.") ? host.slice(4) : `www.${host}`;
    const twinUrl = new URL(final.toString());
    twinUrl.hostname = twinHost;
    const v = await fetchVariant(twinUrl.toString());
    const landed = resolveUrl(v.finalUrl, twinUrl.toString());
    if (v.status !== null && is2xx(v.status) && landed?.hostname.toLowerCase() === twinHost) {
      const primaryCanonicalHost = (startCanonical?.hostname ?? host).toLowerCase();
      const twinCanonicalHost = (resolveUrl(v.canonical, v.finalUrl ?? twinUrl.toString())?.hostname ?? twinHost).toLowerCase();
      if (primaryCanonicalHost !== twinCanonicalHost) {
        issues.push({
          code: "HOST_WWW_NOT_CONSOLIDATED",
          severity: "low",
          message: `Both ${final.toString()} and ${twinUrl.toString()} answer 200 without redirecting to one another, and their canonicals don't agree on one host.`,
          recommendation: `Pick one host and 301-redirect the other to it (for example ${twinUrl.host} → ${final.host}), keeping the path.`,
        });
      }
    }
  }
  return { variants, issues };
}

/** Handshake errors that can mean "server only speaks TLS < 1.2" (confirmed by a second, legacy handshake). */
const OUTDATED_ERROR = /UNSUPPORTED_PROTOCOL|PROTOCOL_VERSION|VERSION_TOO_LOW|NO_PROTOCOLS_AVAILABLE|NO_SUITABLE|HANDSHAKE_FAILURE/i;

async function probeTls(args: SiteProbeArgs, deps: SiteProbeDeps, counter: { n: number }): Promise<{ info: TlsCertificateInfo | null; issues: Issue[] }> {
  const final = resolveUrl(args.startPage.finalUrl, args.startUrl);
  const requested = resolveUrl(args.startUrl, args.startUrl);
  const target = final?.protocol === "https:" ? final : requested?.protocol === "https:" ? requested : null;
  if (!target) return { info: null, issues: [] };
  const host = target.hostname.replace(/^\[|\]$/g, "");
  const port = target.port ? Number(target.port) : 443;
  counter.n += 1;
  let info = await deps.tls(host, port, false);
  const issues: Issue[] = [];

  if (info.error) {
    if (OUTDATED_ERROR.test(info.error)) {
      counter.n += 1;
      const legacy = await deps.tls(host, port, true);
      if (!legacy.error && (legacy.protocol === "TLSv1" || legacy.protocol === "TLSv1.1")) {
        info = legacy;
        issues.push({
          code: "TLS_PROTOCOL_OUTDATED",
          severity: "high",
          message: `${host}:${port} doesn't negotiate TLS 1.2 or 1.3; it only answered with ${legacy.protocol}. Current browsers refuse TLS 1.0 and 1.1.`,
          recommendation: "Enable TLS 1.2 and TLS 1.3 on the server, load balancer or CDN.",
        });
      }
    }
    if (issues.length === 0) return { info, issues };
  }

  const now = deps.now.getTime();
  const validTo = info.validTo ? Date.parse(info.validTo) : NaN;
  const validFrom = info.validFrom ? Date.parse(info.validFrom) : NaN;
  if (!Number.isNaN(validTo)) {
    const remaining = validTo - now;
    const days = Math.floor(remaining / DAY_MS);
    info = { ...info, daysLeft: days };
    const date = new Date(validTo).toISOString().slice(0, 10);
    if (remaining <= 0) {
      issues.push({
        code: "TLS_CERT_EXPIRED",
        severity: "high",
        message: `The TLS certificate for ${host} expired on ${date}${info.issuer ? ` (issuer: ${info.issuer})` : ""}. Browsers and crawlers refuse the connection.`,
        recommendation: "Renew the certificate now and check that automatic renewal works.",
      });
    } else {
      // Short-lived certificates (90 days or less) always sit near expiry;
      // flag only when less than a quarter of the lifetime is left.
      const lifetime = Number.isNaN(validFrom) ? Number.POSITIVE_INFINITY : validTo - validFrom;
      if (remaining < lifetime / 4 && remaining <= 30 * DAY_MS) {
        issues.push({
          code: "TLS_CERT_EXPIRING",
          severity: remaining <= 14 * DAY_MS ? "medium" : "low",
          message: `The TLS certificate for ${host} expires on ${date} (${days} day(s) left${Number.isFinite(lifetime) ? ` of a ${Math.round(lifetime / DAY_MS)}-day lifetime` : ""})${info.issuer ? `; issuer: ${info.issuer}` : ""}. Automatic renewal may have stopped.`,
          recommendation: "Renew the certificate and fix automatic renewal before it expires.",
        });
      }
    }
  }
  if (!info.hostnameMatches) {
    issues.push({
      code: "TLS_CERT_HOSTNAME_MISMATCH",
      severity: "high",
      message: `The TLS certificate served for ${host} doesn't cover that hostname${info.issuer ? ` (issuer: ${info.issuer})` : ""}. Browsers show a security error.`,
      recommendation: "Install a certificate whose subject alternative names include this hostname.",
    });
  }
  return { info, issues };
}

/** Googlebot-Image obeys its own group, else the Googlebot group, else `*`. */
function faviconRobotsAgent(groups: RobotsGroup[]): string {
  return groups.some((g) => g.userAgents.includes("googlebot-image")) ? "Googlebot-Image" : "Googlebot";
}

async function probeFavicon(
  args: SiteProbeArgs,
  deps: SiteProbeDeps,
  counter: { n: number },
): Promise<{ favicon: SiteProbeReport["favicon"]; issues: Issue[] }> {
  const start = args.startPage;
  if (!is2xx(start.status) || start.html === null) return { favicon: null, issues: [] };
  // The home page: the root, or where the root start URL redirected (e.g. / -> /en).
  const home = new URL(start.finalUrl);
  const requested = resolveUrl(args.startUrl, args.startUrl);
  const isHome = (home.pathname === "/" && !home.search) || (requested?.pathname === "/" && !requested.search);
  if (!isHome) return { favicon: null, issues: [] };

  const icons = declaredIcons(start.html, start.finalUrl);
  const declared = icons.length > 0;
  const target = declared ? icons[0] : new URL("/favicon.ico", home.origin).toString();
  const targetUrl = new URL(target);
  const favicon: NonNullable<SiteProbeReport["favicon"]> = {
    url: targetUrl.protocol === "data:" ? null : target,
    declared,
    status: null,
    contentType: null,
    width: null,
    height: null,
  };
  if (!/^https?:$/.test(targetUrl.protocol)) return { favicon, issues: [] };

  const issues: Issue[] = [];
  if (args.robotsOrigins.includes(targetUrl.origin) && args.robotsGroups.length > 0) {
    const agent = faviconRobotsAgent(args.robotsGroups);
    if (!isAllowed(args.robotsGroups, agent, `${targetUrl.pathname}${targetUrl.search}`)) {
      issues.push({
        code: "FAVICON_BLOCKED",
        severity: "low",
        message: `robots.txt disallows the favicon ${target} for ${agent}, so Google can't show it in search results.`,
        recommendation: `Allow ${targetUrl.pathname} for Googlebot-Image in robots.txt.`,
      });
      return { favicon, issues };
    }
  }

  counter.n += 1;
  const result = await deps.bytes(target);
  if (!result) return { favicon, issues };
  favicon.status = result.status;
  favicon.contentType = result.contentType;
  const html = looksLikeHtml(result.contentType, result.bytes);
  if (!is2xx(result.status) || html) {
    const what = is2xx(result.status) ? "returns an HTML page" : `returns ${result.status}`;
    issues.push(declared
      ? {
          code: "FAVICON_BROKEN",
          severity: "low",
          message: `The favicon declared on the home page, ${target}, ${what}, so Google can't use it.`,
          recommendation: "Point the icon link at a URL that returns the image with a 200 status.",
        }
      : {
          code: "FAVICON_MISSING",
          severity: "low",
          message: `The home page has no <link rel="icon"> and ${target} ${what}, so Google shows a generic icon in search results.`,
          recommendation: "Add <link rel=\"icon\" href=\"/favicon.ico\"> (or a PNG/SVG) with a square icon, ideally larger than 48x48 px.",
        });
    return { favicon, issues };
  }

  const dims = imageDimensions(result.bytes);
  if (dims) {
    favicon.width = dims.width;
    favicon.height = dims.height;
    if (dims.width !== dims.height || dims.width < 8) {
      issues.push({
        code: "FAVICON_NOT_SQUARE",
        severity: "low",
        message: `The favicon ${target} is ${dims.width}x${dims.height} px. Google requires a square icon of at least 8x8 px.`,
        recommendation: "Use a square icon, ideally larger than 48x48 px.",
      });
    }
  }
  return { favicon, issues };
}

/** Host canonicalization, TLS and favicon probes. Never throws. */
export async function runSiteProbes(args: SiteProbeArgs, deps: SiteProbeDeps): Promise<{ report: SiteProbeReport; issues: Issue[] }> {
  const counter = { n: 0 };
  const [hosts, tlsResult, faviconResult] = await Promise.all([
    probeHosts(args, deps, counter).catch(() => ({ variants: [] as HostVariant[], issues: [] as Issue[] })),
    probeTls(args, deps, counter).catch(() => ({ info: null, issues: [] as Issue[] })),
    probeFavicon(args, deps, counter).catch(() => ({ favicon: null, issues: [] as Issue[] })),
  ]);
  return {
    report: {
      hostVariants: hosts.variants,
      tls: tlsResult.info,
      favicon: faviconResult.favicon,
      requests: counter.n,
    },
    issues: [...hosts.issues, ...tlsResult.issues, ...faviconResult.issues],
  };
}
