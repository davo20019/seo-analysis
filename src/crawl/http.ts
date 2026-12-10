import { Agent, fetch as undiciFetch, type Dispatcher } from "undici";
import { gunzipSync } from "node:zlib";

import type { RedirectHop } from "../types.js";
import {
  DEFAULT_MAX_BODY_BYTES,
  MAX_REDIRECT_HOPS,
  RETRY_BASE_DELAY_MS,
  isHtmlContentType,
  isRetryableStatus,
  sleep,
  stripHash,
} from "./util.js";

export interface FetchResult {
  contentType: string | null;
  finalUrl: string;
  headers: Record<string, string>;
  redirectChain: RedirectHop[];
  status: number;
  text: string;
  /** True when the body was cut at `maxBodyBytes`. */
  truncated?: boolean;
  /** True when the body was not read (non-HTML response under `htmlOnly`). */
  bodySkipped?: boolean;
  /**
   * Raw values of repeated headers that matter for parsing (X-Robots-Tag,
   * Link, Content-Signal, Content-Usage), one entry per header line. `headers`
   * joins them with ", ", which loses X-Robots-Tag user-agent scoping.
   * Absent when the HTTP client could not expose raw headers.
   */
  headerLists?: Record<string, string[]>;
  /** Decoded (uncompressed) body size in bytes, as read (capped at maxBodyBytes). */
  bodyBytes?: number;
  /** --render only: the raw server HTML for the same navigation (before JavaScript ran). */
  rawHtml?: string;
  /** True when the body started with a byte order mark (it declares the encoding). */
  bom?: boolean;
  /**
   * Static fetches only. ttfbMs: request start to response headers for the
   * final URL (redirect hops excluded). totalMs: first request to body read,
   * redirects included. One measurement from the crawler's network.
   */
  timing?: { ttfbMs: number; totalMs: number };
}

export interface FetchOptions {
  retries: number;
  /** Applies to each request including its body read. */
  timeoutMs: number;
  userAgent: string;
  /** Maximum body bytes to read; defaults to 10 MB. */
  maxBodyBytes?: number;
  /**
   * Extra request headers (--header, --basic-auth) for the audited site only.
   * Sent to a URL only when its origin is in `origins`; never to other hosts.
   */
  siteHeaders?: SiteHeaders;
}

export interface SiteHeaders {
  /** Lower-case header names and their values. */
  headers: Record<string, string>;
  /** Origins (scheme://host[:port]) that receive the headers. */
  origins: string[];
}

/**
 * Origins that count as the audited site for request headers: the start
 * host and its www twin, on the start URL's port. An https start URL never
 * sends the headers over plain http.
 */
export function siteOriginsFor(startUrl: string): string[] {
  const u = new URL(startUrl);
  const host = u.hostname.toLowerCase();
  const hosts = host.startsWith("www.") ? [host, host.slice(4)] : [host, `www.${host}`];
  const schemes = u.protocol === "https:" ? ["https:"] : ["http:", "https:"];
  const port = u.port ? `:${u.port}` : "";
  return hosts.flatMap((h) => schemes.map((scheme) => `${scheme}//${h}${port}`));
}

/** The per-site header set, or undefined when there are no headers. */
export function buildSiteHeaders(startUrl: string, headers: Record<string, string> | undefined): SiteHeaders | undefined {
  if (!headers || Object.keys(headers).length === 0) return undefined;
  const lower: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = v;
  return { headers: lower, origins: siteOriginsFor(startUrl) };
}

/**
 * fetch() for probes that need the raw Response (bytes, headers) and may hit the
 * audited site: site headers are added only on the site's own origins, and
 * redirects are followed by hand so they never travel to another host.
 */
export async function fetchScoped(
  url: string,
  init: { method?: string; headers: Record<string, string>; signal?: AbortSignal },
  site: SiteHeaders | undefined,
  maxHops = 5,
): Promise<Response> {
  if (!site) return fetch(url, { ...init, redirect: "follow" });
  let current = url;
  for (let hop = 0; ; hop += 1) {
    const response = await fetch(current, {
      ...init,
      headers: { ...init.headers, ...siteHeadersFor(current, site) },
      redirect: "manual",
    });
    const location = response.headers.get("location");
    if (response.status < 300 || response.status >= 400 || !location || hop >= maxHops) return response;
    try {
      await response.body?.cancel();
    } catch {
      // ignore
    }
    current = new URL(location, current).href;
  }
}

/** The site headers that apply to `url` (empty for any other origin). */
export function siteHeadersFor(url: string, site: SiteHeaders | undefined): Record<string, string> {
  if (!site) return {};
  let origin: string;
  try {
    origin = new URL(url).origin;
  } catch {
    return {};
  }
  return site.origins.includes(origin) ? site.headers : {};
}

export interface FetchTextBehavior {
  /** Skip (cancel) the body when the final response is not HTML. */
  htmlOnly?: boolean;
  /** Gunzip bodies that start with gzip magic bytes (e.g. `.xml.gz` sitemaps). */
  gunzip?: boolean;
}

const REQUEST_HEADERS = {
  "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "accept-language": "en-US,en;q=0.5",
  "accept-encoding": "gzip, deflate, br",
  "upgrade-insecure-requests": "1",
  "dnt": "1",
  "sec-fetch-dest": "document",
  "sec-fetch-mode": "navigate",
  "sec-fetch-site": "none",
  "sec-fetch-user": "?1",
  "sec-gpc": "1"
};

export function extractHeaderMap(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key.toLowerCase()] = value;
  });
  return out;
}

async function cancelBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Ignore: the stream may already be closed or aborted.
  }
}

/** Reads up to `maxBytes` from the response body. */
export async function readBodyCapped(
  response: Response,
  maxBytes: number
): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  if (!response.body) {
    return { bytes: new Uint8Array(0), truncated: false };
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;

    if (total + value.byteLength > maxBytes) {
      chunks.push(value.subarray(0, maxBytes - total));
      total = maxBytes;
      truncated = true;
      try {
        await reader.cancel();
      } catch {
        // ignore
      }
      break;
    }

    chunks.push(value);
    total += value.byteLength;
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes, truncated };
}

function charsetFromContentType(contentType: string | null): string | null {
  const match = contentType?.match(/charset\s*=\s*["']?([^"';\s]+)/i);
  return match ? match[1] : null;
}

function bomEncoding(bytes: Uint8Array): { encoding: string; skip: number } | null {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return { encoding: "utf-8", skip: 3 };
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { encoding: "utf-16be", skip: 2 };
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { encoding: "utf-16le", skip: 2 };
  return null;
}

function sniffMetaCharset(bytes: Uint8Array): string | null {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 2048));
  const metaCharset = head.match(/<meta[^>]+charset\s*=\s*["']?\s*([A-Za-z0-9_.:-]+)/i);
  if (metaCharset) return metaCharset[1];
  const xmlDecl = head.match(/^\s*<\?xml[^>]+encoding\s*=\s*["']([A-Za-z0-9_.:-]+)["']/i);
  return xmlDecl ? xmlDecl[1] : null;
}

function makeDecoder(label: string | null): TextDecoder | null {
  if (!label) return null;
  try {
    return new TextDecoder(label.trim().toLowerCase());
  } catch {
    return null;
  }
}

/**
 * Decodes a response body: Content-Type charset first, then BOM, then a
 * `<meta charset>` / `http-equiv` / XML declaration sniff of the first 2 KB,
 * falling back to UTF-8. A BOM always wins over meta sniffing.
 */
export function decodeBody(bytes: Uint8Array, contentType: string | null): string {
  const bom = bomEncoding(bytes);
  const headerDecoder = makeDecoder(charsetFromContentType(contentType));

  if (bom) {
    return new TextDecoder(bom.encoding).decode(bytes.subarray(bom.skip));
  }

  if (headerDecoder) {
    return headerDecoder.decode(bytes);
  }

  const sniffed = makeDecoder(sniffMetaCharset(bytes));
  // A UTF-16 meta declaration in an ASCII-compatible document is bogus.
  if (sniffed && !sniffed.encoding.startsWith("utf-16")) {
    return sniffed.decode(bytes);
  }

  return new TextDecoder("utf-8").decode(bytes);
}

function isGzipMagic(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

/** Headers whose repeated values we keep separately (see FetchResult.headerLists). */
export const RAW_HEADER_NAMES = new Set(["x-robots-tag", "link", "content-signal", "content-usage"]);

type HeaderSink = Record<string, string[]>;

type DispatchFn = (opts: unknown, handler: Record<string | symbol, unknown>) => unknown;

function recordRaw(sink: HeaderSink, name: string, value: string): void {
  const key = name.toLowerCase();
  if (!RAW_HEADER_NAMES.has(key)) return;
  (sink[key] ??= []).push(value);
}

/**
 * fetch joins repeated response headers with ", ". To keep X-Robots-Tag lines
 * separate we compose an interceptor onto our own undici Agent (the `undici`
 * package, not the copy bundled in Node, so this behaves the same on every
 * supported Node version) that copies the raw header lines. Supports both the
 * legacy `onHeaders(raw[])` and the newer `onResponseStart(headers)` handler APIs.
 */
const baseAgent = new Agent();

function rawHeaderDispatcher(sink: HeaderSink): Dispatcher | undefined {
  try {
    return baseAgent.compose((dispatch) => (opts, handler) => {
      const wrapped = new Proxy(handler, {
        get(target, prop, receiver) {
          if (prop === "onHeaders" && typeof target.onHeaders === "function") {
            return (status: number, raw: Array<Buffer | string>, ...rest: unknown[]) => {
              for (let i = 0; i + 1 < raw.length; i += 2) recordRaw(sink, raw[i].toString(), raw[i + 1].toString());
              return (target.onHeaders as (...a: unknown[]) => unknown).call(target, status, raw, ...rest);
            };
          }
          if (prop === "onResponseStart" && typeof target.onResponseStart === "function") {
            return (controller: unknown, status: number, headers: Record<string, string | string[]>, ...rest: unknown[]) => {
              for (const [name, value] of Object.entries(headers ?? {})) {
                for (const v of Array.isArray(value) ? value : [value]) recordRaw(sink, name, String(v));
              }
              return (target.onResponseStart as (...a: unknown[]) => unknown).call(target, controller, status, headers, ...rest);
            };
          }
          const value = Reflect.get(target, prop, receiver);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      return dispatch(opts, wrapped);
    });
  } catch {
    return undefined;
  }
}

async function fetchOnce(
  url: string,
  options: FetchOptions,
  controller: AbortController,
  sink?: HeaderSink
): Promise<Response> {
  const dispatcher = (sink ? rawHeaderDispatcher(sink) : undefined) ?? baseAgent;
  return undiciFetch(url, {
    redirect: "manual",
    headers: {
      "user-agent": options.userAgent,
      ...REQUEST_HEADERS,
      ...siteHeadersFor(url, options.siteHeaders)
    },
    signal: controller.signal,
    dispatcher
  }) as unknown as Promise<Response>;
}

/** Raw lists when every joined header we track was captured consistently. */
function finalizeHeaderLists(sink: HeaderSink, headers: Record<string, string>): Record<string, string[]> | undefined {
  const out: Record<string, string[]> = {};
  for (const name of RAW_HEADER_NAMES) {
    const joined = headers[name];
    if (joined === undefined) continue;
    const list = sink[name];
    // Guard against a mismatch (e.g. a dispatcher we didn't wrap): fall back to the joined value.
    out[name] = list && list.join(", ") === joined ? list : [joined];
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Fetches a URL following redirects manually. Redirect chains and loop
 * detection use exact URLs (only the fragment is dropped), so `/about` ->
 * `/about/` is a normal redirect, not a loop. The timeout covers each
 * request's headers and body.
 */
export async function fetchText(
  url: string,
  options: FetchOptions,
  behavior: FetchTextBehavior = {}
): Promise<FetchResult> {
  let currentUrl = stripHash(url);
  const redirectChain: RedirectHop[] = [];
  const visitedRedirects = new Set<string>();
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const startedAt = performance.now();

  while (true) {
    if (visitedRedirects.has(currentUrl)) {
      throw new Error(`Redirect loop detected for ${currentUrl}.`);
    }

    visitedRedirects.add(currentUrl);

    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(new Error(`Timed out after ${options.timeoutMs}ms`)),
      options.timeoutMs
    );

    try {
      const sink: HeaderSink = {};
      const hopStartedAt = performance.now();
      const response = await fetchOnce(currentUrl, options, controller, sink);
      const ttfbMs = Math.round(performance.now() - hopStartedAt);
      const location = response.headers.get("location");

      if (response.status >= 300 && response.status < 400 && location) {
        await cancelBody(response);

        if (redirectChain.length >= MAX_REDIRECT_HOPS) {
          throw new Error(`Exceeded ${MAX_REDIRECT_HOPS} redirect hops.`);
        }

        const nextUrl = stripHash(new URL(location, currentUrl).toString());
        redirectChain.push({
          fromUrl: currentUrl,
          toUrl: nextUrl,
          status: response.status
        });
        currentUrl = nextUrl;
        continue;
      }

      const contentType = response.headers.get("content-type");
      const headers = extractHeaderMap(response.headers);
      const headerLists = finalizeHeaderLists(sink, headers);
      const base = {
        contentType,
        finalUrl: stripHash(response.url || currentUrl),
        headers,
        redirectChain,
        status: response.status,
        ...(headerLists ? { headerLists } : {})
      };

      if (behavior.htmlOnly && contentType && !isHtmlContentType(contentType)) {
        await cancelBody(response);
        return { ...base, text: "", bodySkipped: true, timing: { ttfbMs, totalMs: Math.round(performance.now() - startedAt) } };
      }

      let { bytes, truncated } = await readBodyCapped(response, maxBodyBytes);

      if (behavior.gunzip && isGzipMagic(bytes)) {
        bytes = gunzipSync(bytes, { maxOutputLength: maxBodyBytes });
      }

      return {
        ...base,
        text: decodeBody(bytes, contentType),
        bodyBytes: bytes.byteLength,
        ...(bomEncoding(bytes) ? { bom: true } : {}),
        ...(truncated ? { truncated: true } : {}),
        timing: { ttfbMs, totalMs: Math.round(performance.now() - startedAt) }
      };
    } finally {
      clearTimeout(timeout);
    }
  }
}

/** Longest Retry-After the crawler will honor; a longer one is treated as "come back later". */
export const MAX_RETRY_AFTER_MS = 30_000;
/** Longest every worker pauses for one origin after a 429/503. */
export const MAX_ORIGIN_PAUSE_MS = 5_000;

/** Milliseconds from a Retry-After header (delta-seconds or HTTP-date), or null. */
export function parseRetryAfter(value: string | undefined, now = Date.now()): number | null {
  if (!value) return null;
  const v = value.trim();
  if (/^\d+$/.test(v)) return Number(v) * 1000;
  const at = Date.parse(v);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

/**
 * Per-origin pause. When a site answers 429/503, every worker waits before its
 * next request to that origin, so the crawl slows down instead of hammering it.
 */
const originPauseUntil = new Map<string, number>();

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}

async function waitForOrigin(url: string): Promise<void> {
  const until = originPauseUntil.get(originOf(url));
  if (until === undefined) return;
  const wait = until - Date.now();
  if (wait > 0) await sleep(wait);
}

function pauseOrigin(url: string, ms: number): void {
  const origin = originOf(url);
  const until = Date.now() + ms;
  if ((originPauseUntil.get(origin) ?? 0) < until) originPauseUntil.set(origin, until);
}

/** Test hook. */
export function resetOriginPauses(): void {
  originPauseUntil.clear();
}

export async function fetchTextWithRetry(
  url: string,
  options: FetchOptions,
  behavior: FetchTextBehavior = {}
): Promise<FetchResult> {
  let lastError: unknown = null;

  for (let attempt = 0; attempt <= options.retries; attempt += 1) {
    try {
      await waitForOrigin(url);
      const response = await fetchText(url, options, behavior);

      if (isRetryableStatus(response.status)) {
        const backoff = RETRY_BASE_DELAY_MS * 2 ** attempt;
        const retryAfter = parseRetryAfter(response.headers["retry-after"]);
        if (response.status === 429 || response.status === 503) {
          // Slow every worker down for this origin, not just this request.
          pauseOrigin(url, Math.min(retryAfter ?? backoff * 4, MAX_ORIGIN_PAUSE_MS));
        }
        const tooLong = retryAfter !== null && retryAfter > MAX_RETRY_AFTER_MS;
        if (attempt < options.retries && !tooLong) {
          await sleep(Math.max(backoff, retryAfter ?? 0));
          continue;
        }
      }

      return response;
    } catch (error) {
      lastError = error;

      if (attempt >= options.retries) {
        throw error;
      }

      await sleep(RETRY_BASE_DELAY_MS * 2 ** attempt);
    }
  }

  throw (lastError instanceof Error ? lastError : new Error(`Unable to fetch ${url}`));
}

export async function probeFetch(
  url: string,
  init: { method?: "GET" | "HEAD"; headers?: Record<string, string> },
  options: FetchOptions
): Promise<{ status: number; headers: Record<string, string>; text: string; finalUrl: string }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs);
  try {
    const request = (target: string, redirect: "follow" | "manual") =>
      fetch(target, {
        method: init.method ?? "GET",
        redirect,
        headers: {
          "user-agent": options.userAgent,
          ...siteHeadersFor(target, options.siteHeaders),
          ...(init.headers ?? {})
        },
        signal: controller.signal
      });
    let response: Response;
    let finalUrl: string;
    if (!options.siteHeaders) {
      response = await request(url, "follow");
      finalUrl = response.url || url;
    } else {
      // Follow redirects by hand so the site headers never reach another origin.
      finalUrl = url;
      response = await request(url, "manual");
      for (let hops = 0; response.status >= 300 && response.status < 400 && response.headers.get("location"); hops += 1) {
        if (hops >= MAX_REDIRECT_HOPS) throw new Error(`Exceeded ${MAX_REDIRECT_HOPS} redirect hops.`);
        await cancelBody(response);
        finalUrl = new URL(response.headers.get("location") as string, finalUrl).toString();
        response = await request(finalUrl, "manual");
      }
    }
    let text = "";
    if (init.method !== "HEAD") {
      const { bytes } = await readBodyCapped(response, options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES);
      text = decodeBody(bytes, response.headers.get("content-type"));
    }
    return {
      status: response.status,
      headers: extractHeaderMap(response.headers),
      text,
      finalUrl
    };
  } finally {
    clearTimeout(timeout);
  }
}
