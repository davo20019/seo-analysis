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
}

export interface FetchOptions {
  retries: number;
  /** Applies to each request including its body read. */
  timeoutMs: number;
  userAgent: string;
  /** Maximum body bytes to read; defaults to 10 MB. */
  maxBodyBytes?: number;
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

async function fetchOnce(url: string, options: FetchOptions, controller: AbortController): Promise<Response> {
  return fetch(url, {
    redirect: "manual",
    headers: {
      "user-agent": options.userAgent,
      ...REQUEST_HEADERS
    },
    signal: controller.signal
  });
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
      const response = await fetchOnce(currentUrl, options, controller);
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
      const base = {
        contentType,
        finalUrl: stripHash(response.url || currentUrl),
        headers: extractHeaderMap(response.headers),
        redirectChain,
        status: response.status
      };

      if (behavior.htmlOnly && contentType && !isHtmlContentType(contentType)) {
        await cancelBody(response);
        return { ...base, text: "", bodySkipped: true };
      }

      let { bytes, truncated } = await readBodyCapped(response, maxBodyBytes);

      if (behavior.gunzip && isGzipMagic(bytes)) {
        bytes = gunzipSync(bytes, { maxOutputLength: maxBodyBytes * 10 });
      }

      return {
        ...base,
        text: decodeBody(bytes, contentType),
        ...(truncated ? { truncated: true } : {})
      };
    } finally {
      clearTimeout(timeout);
    }
  }
}

export async function fetchTextWithRetry(
  url: string,
  options: FetchOptions,
  behavior: FetchTextBehavior = {}
): Promise<FetchResult> {
  let lastError: unknown = null;

  for (let attempt = 0; attempt <= options.retries; attempt += 1) {
    try {
      const response = await fetchText(url, options, behavior);

      if (attempt < options.retries && isRetryableStatus(response.status)) {
        await sleep(RETRY_BASE_DELAY_MS * 2 ** attempt);
        continue;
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
): Promise<{ status: number; headers: Record<string, string>; text: string }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs);
  try {
    const response = await fetch(url, {
      method: init.method ?? "GET",
      redirect: "follow",
      headers: {
        "user-agent": options.userAgent,
        ...(init.headers ?? {})
      },
      signal: controller.signal
    });
    let text = "";
    if (init.method !== "HEAD") {
      const { bytes } = await readBodyCapped(response, options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES);
      text = decodeBody(bytes, response.headers.get("content-type"));
    }
    return {
      status: response.status,
      headers: extractHeaderMap(response.headers),
      text
    };
  } finally {
    clearTimeout(timeout);
  }
}
