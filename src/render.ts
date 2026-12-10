import type { BrowserContext, Browser, Response as PlaywrightResponse, Route } from "playwright";
import { launchChromium } from "./playwright-loader.js";
import { RAW_HEADER_NAMES, siteHeadersFor, type FetchResult, type SiteHeaders } from "./crawl/http.js";
import type { RedirectHop } from "./types.js";

/** Minimal shape of a Playwright Request needed to rebuild a redirect chain. */
export interface RedirectableRequest {
  url(): string;
  redirectedFrom(): RedirectableRequest | null;
  response(): Promise<{ status(): number } | null>;
}

function stripFragment(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return url;
  }
}

/** Rebuilds the redirect chain that led to `request` via `redirectedFrom()`. */
export async function buildRedirectChain(request: RedirectableRequest): Promise<RedirectHop[]> {
  const hops: RedirectHop[] = [];
  let current = request;
  let previous = current.redirectedFrom();

  while (previous) {
    const response = await previous.response().catch(() => null);
    hops.unshift({
      fromUrl: stripFragment(previous.url()),
      toUrl: stripFragment(current.url()),
      status: response?.status() ?? 0,
    });
    current = previous;
    previous = current.redirectedFrom();
  }

  return hops;
}

const MAX_ROUTED_REDIRECTS = 10;

function redirectTarget(status: number, location: string | undefined, from: string): string | null {
  if (status < 300 || status >= 400 || !location) return null;
  try {
    return new URL(location, from).toString();
  } catch {
    return null;
  }
}

/**
 * Send the site headers on one request to the site's own origin, and never
 * to another host. Chromium does not route redirect hops, and headers set
 * with route.continue() stay on every hop. So a response is fetched first
 * without following redirects: no redirect, it is served as is; a redirect
 * chain that stays on the site's origins is replayed with continue() so the
 * browser records the real chain; a chain that leaves them is served as the
 * first 3xx, and the browser follows it without the headers.
 */
async function routeWithSiteHeaders(route: Route, site: SiteHeaders, timeoutMs: number): Promise<void> {
  const request = route.request();
  try {
    const headers = { ...(await request.allHeaders()), ...siteHeadersFor(request.url(), site) };
    const first = await route.fetch({ headers, maxRedirects: 0, timeout: timeoutMs });
    let next = redirectTarget(first.status(), first.headers()["location"], request.url());
    if (next === null) {
      await route.fulfill({ response: first });
      return;
    }
    const api = request.frame().page().context().request;
    let staysOnSite = false;
    for (let hop = 0; hop < MAX_ROUTED_REDIRECTS; hop += 1) {
      if (!site.origins.includes(new URL(next).origin)) break;
      const r = await api.get(next, { headers: { ...headers, ...siteHeadersFor(next, site) }, maxRedirects: 0, timeout: timeoutMs });
      const after = redirectTarget(r.status(), r.headers()["location"], next);
      await r.dispose().catch(() => undefined);
      if (after === null) {
        staysOnSite = true;
        break;
      }
      next = after;
    }
    if (staysOnSite) await route.continue({ headers });
    else await route.fulfill({ response: first });
  } catch {
    await route.abort("failed").catch(() => undefined);
  }
}

export interface RenderOptions {
  timeoutMs: number;
  userAgent: string;
  /** Request headers for the audited site's own origins only (see siteHeadersFor). */
  siteHeaders?: SiteHeaders;
}

export async function renderPage(
  url: string,
  options: RenderOptions,
  context: BrowserContext,
): Promise<FetchResult> {
  const page = await context.newPage();
  try {
    await page.setExtraHTTPHeaders({ "user-agent": options.userAgent });
    const site = options.siteHeaders;
    if (site) {
      await page.route((u) => site.origins.includes(u.origin), (route) => routeWithSiteHeaders(route, site, options.timeoutMs));
    }

    const response: PlaywrightResponse | null = await page.goto(url, {
      waitUntil: "networkidle",
      timeout: options.timeoutMs,
    });

    if (!response) {
      throw new Error(`renderPage: no response for ${url}`);
    }

    const status = response.status();
    const finalUrl = page.url();
    const text = await page.content();
    const rawHtml = await response.text().catch(() => undefined);
    const headers = normalizeHeaders(await response.allHeaders());
    const headerLists: Record<string, string[]> = {};
    for (const { name, value } of await response.headersArray().catch(() => [] as Array<{ name: string; value: string }>)) {
      const key = name.toLowerCase();
      if (!RAW_HEADER_NAMES.has(key)) continue;
      (headerLists[key] ??= []).push(value);
    }
    const contentType = headers["content-type"] ?? null;

    const redirectChain = await buildRedirectChain(response.request());

    return {
      contentType,
      finalUrl,
      redirectChain,
      status,
      text,
      headers,
      headerLists,
      ...(rawHtml !== undefined ? { rawHtml, bodyBytes: Buffer.byteLength(rawHtml) } : {}),
    };
  } finally {
    await page.close();
  }
}

function normalizeHeaders(raw: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    out[k.toLowerCase()] = v;
  }
  return out;
}

export interface BrowserLaunchOptions {
  headless?: boolean;
}

export async function launchRenderBrowser(
  options: BrowserLaunchOptions = {},
): Promise<Browser> {
  return launchChromium({ headless: options.headless ?? true });
}

const RENDER_RETRY_BASE_DELAY_MS = 250;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export async function renderPageWithRetry(
  url: string,
  options: RenderOptions,
  context: BrowserContext,
  retries: number,
  renderImpl: typeof renderPage = renderPage,
): Promise<FetchResult> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await renderImpl(url, options, context);
    } catch (error) {
      lastError = error;
      if (attempt >= retries) throw error;
      await sleep(RENDER_RETRY_BASE_DELAY_MS * 2 ** attempt);
    }
  }
  throw (lastError instanceof Error ? lastError : new Error(`Unable to render ${url}`));
}
