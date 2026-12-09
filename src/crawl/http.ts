import type { RedirectHop } from "../types.js";
import { MAX_REDIRECT_HOPS, RETRY_BASE_DELAY_MS, isRetryableStatus, normalizeUrl, sleep } from "./util.js";

export interface FetchResult {
  contentType: string | null;
  finalUrl: string;
  headers: Record<string, string>;
  redirectChain: RedirectHop[];
  status: number;
  text: string;
}

export interface FetchOptions {
  retries: number;
  timeoutMs: number;
  userAgent: string;
}

export async function fetchResponse(url: string, options: FetchOptions): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs);

  try {
    return await fetch(url, {
      redirect: "manual",
      headers: {
        "user-agent": options.userAgent,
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
      },
      signal: controller.signal
    });
  } finally {
    clearTimeout(timeout);
  }
}

export function extractHeaderMap(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key.toLowerCase()] = value;
  });
  return out;
}

export async function fetchText(url: string, options: FetchOptions): Promise<FetchResult> {
  let currentUrl = normalizeUrl(url);
  const redirectChain: RedirectHop[] = [];
  const visitedRedirects = new Set<string>();

  while (true) {
    if (visitedRedirects.has(currentUrl)) {
      throw new Error(`Redirect loop detected for ${currentUrl}.`);
    }

    visitedRedirects.add(currentUrl);

    const response = await fetchResponse(currentUrl, options);
    const location = response.headers.get("location");

    if (response.status >= 300 && response.status < 400 && location) {
      if (redirectChain.length >= MAX_REDIRECT_HOPS) {
        throw new Error(`Exceeded ${MAX_REDIRECT_HOPS} redirect hops.`);
      }

      const nextUrl = normalizeUrl(new URL(location, currentUrl).toString());
      redirectChain.push({
        fromUrl: currentUrl,
        toUrl: nextUrl,
        status: response.status
      });
      currentUrl = nextUrl;
      continue;
    }

    return {
      contentType: response.headers.get("content-type"),
      finalUrl: normalizeUrl(response.url || currentUrl),
      headers: extractHeaderMap(response.headers),
      redirectChain,
      status: response.status,
      text: await response.text()
    };
  }
}

export async function fetchTextWithRetry(url: string, options: FetchOptions): Promise<FetchResult> {
  let lastError: unknown = null;

  for (let attempt = 0; attempt <= options.retries; attempt += 1) {
    try {
      const response = await fetchText(url, options);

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
    const text = init.method === "HEAD" ? "" : await response.text();
    return {
      status: response.status,
      headers: extractHeaderMap(response.headers),
      text
    };
  } finally {
    clearTimeout(timeout);
  }
}
