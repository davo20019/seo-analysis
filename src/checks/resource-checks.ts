// Internal page resources: CSS, JavaScript and images referenced by crawled
// pages. robots.txt is checked for every distinct resource (no requests); the
// HTTP status and size of a bounded sample is checked after the crawl.
//
// RESOURCE_BROKEN / IMAGE_BROKEN: the file returns 4xx/5xx (401/403/407/408/429
// are skipped: they usually mean the crawler was refused, not a missing file).
// RESOURCE_BLOCKED_BY_ROBOTS / IMAGE_BLOCKED_BY_ROBOTS: Disallowed for
// Googlebot (Googlebot-Image for images, falling back to Googlebot).
// RESOURCE_EXCEEDS_GOOGLEBOT_LIMIT: CSS/JS over 2 MB uncompressed; Googlebot
// reads the first 2 MB of each resource fetch.
// https://developers.google.com/search/docs/crawling-indexing/googlebot

import type { CheerioAPI } from "cheerio";

import type { Issue, PageReport, PageResourceKind, ResourceCheckReport } from "../types.js";
import { isAllowed, robotsGroupKind, type RobotsGroup } from "./robots-checks.js";
import { makeIssue, pushIssue, summarizeValues } from "../crawl/util.js";
import { fetchScoped, type SiteHeaders } from "../crawl/http.js";

export interface PageResources {
  css: string[];
  js: string[];
  image: string[];
}

/** Distinct resource URLs whose status is requested after the crawl. Skipped with --no-probes. */
export const RESOURCE_PROBE_BUDGET = 40;
const RESOURCE_PROBE_CONCURRENCY = 4;
/** Per page and kind; keeps facts small on image-heavy pages. */
const MAX_RESOURCES_PER_KIND = 150;
/** Googlebot reads the first 2 MB (uncompressed) of each resource. */
export const GOOGLEBOT_RESOURCE_LIMIT = 2 * 1024 * 1024;

const JS_TYPES = new Set(["", "text/javascript", "application/javascript", "module", "text/ecmascript", "application/ecmascript", "application/x-javascript"]);

const KIND_LABEL: Record<PageResourceKind, string> = { css: "CSS", js: "JS", image: "image" };

function resolveInternal(raw: string | undefined, baseUrl: string, hosts: Set<string>): string | null {
  const value = raw?.trim();
  if (!value || /^(data|blob|javascript|about):/i.test(value)) return null;
  try {
    const url = new URL(value, baseUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (!hosts.has(url.hostname)) return null;
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

/** Internal stylesheets, scripts and <img> sources the page loads. */
export function extractPageResources($: CheerioAPI, baseUrl: string, hosts: Set<string>): PageResources {
  const css = new Set<string>();
  const js = new Set<string>();
  const image = new Set<string>();
  $("link[rel][href]").each((_, el) => {
    const rel = ($(el).attr("rel") ?? "").toLowerCase().split(/\s+/);
    // "alternate stylesheet" is not loaded by default.
    if (!rel.includes("stylesheet") || rel.includes("alternate")) return;
    const url = resolveInternal($(el).attr("href"), baseUrl, hosts);
    if (url && css.size < MAX_RESOURCES_PER_KIND) css.add(url);
  });
  $("script[src]").each((_, el) => {
    const type = ($(el).attr("type") ?? "").trim().toLowerCase();
    // Googlebot runs an evergreen Chromium: nomodule scripts are not loaded.
    if (!JS_TYPES.has(type) || $(el).attr("nomodule") !== undefined) return;
    const url = resolveInternal($(el).attr("src"), baseUrl, hosts);
    if (url && js.size < MAX_RESOURCES_PER_KIND) js.add(url);
  });
  $("img[src]").each((_, el) => {
    const url = resolveInternal($(el).attr("src"), baseUrl, hosts);
    if (url && image.size < MAX_RESOURCES_PER_KIND) image.add(url);
  });
  return { css: [...css], js: [...js], image: [...image] };
}

/** robots.txt verdict for a resource: Googlebot for CSS/JS, Googlebot-Image (else Googlebot) for images. */
export function resourceAllowedForGoogle(groups: RobotsGroup[], kind: PageResourceKind, url: string): boolean {
  const agent = kind === "image" && robotsGroupKind(groups, "Googlebot-Image") === "specific" ? "Googlebot-Image" : "Googlebot";
  return isAllowed(groups, agent, url);
}

/** Statuses that mean the file is missing or failing, not that the crawler was refused. */
export function isBrokenResourceStatus(status: number): boolean {
  if (status >= 500 && status < 600) return true;
  if (status >= 400 && status < 500) return ![401, 403, 407, 408, 429].includes(status);
  return false;
}

export interface ResourceProbeResult {
  /** Final status after redirects; 0 when the request failed. */
  status: number;
  /** Uncompressed size when known (CSS/JS only); capped just past the Googlebot limit. */
  bytes: number | null;
}

export type ResourceProber = (url: string, kind: PageResourceKind) => Promise<ResourceProbeResult>;

async function countBody(response: Response, limit: number): Promise<number> {
  if (!response.body) return 0;
  const reader = response.body.getReader();
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value?.byteLength ?? 0;
      if (total > limit) break;
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // already closed
    }
  }
  return total;
}

async function cancel(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // ignore
  }
}

/**
 * HEAD first (asking for an uncompressed length); GET when HEAD fails or, for
 * CSS/JS, when the uncompressed size is unknown. A GET body is read only up
 * to just past 2 MB.
 */
export function httpResourceProber(options: { userAgent: string; timeoutMs: number; siteHeaders?: SiteHeaders }): ResourceProber {
  const request = async (url: string, method: "HEAD" | "GET") => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs);
    try {
      const response = await fetchScoped(
        url,
        { method, headers: { "user-agent": options.userAgent, accept: "*/*", "accept-encoding": "identity" }, signal: controller.signal },
        options.siteHeaders,
      );
      return { response, done: () => clearTimeout(timer) };
    } catch (error) {
      clearTimeout(timer);
      throw error;
    }
  };
  return async (url, kind) => {
    const measure = kind !== "image";
    try {
      const head = await request(url, "HEAD");
      await cancel(head.response);
      head.done();
      const status = head.response.status;
      const encoding = (head.response.headers.get("content-encoding") ?? "identity").trim().toLowerCase();
      const length = Number(head.response.headers.get("content-length"));
      const knownLength = encoding === "identity" && Number.isFinite(length) && length > 0 ? length : null;
      if (status >= 200 && status < 300 && (!measure || knownLength !== null)) {
        return { status, bytes: measure ? knownLength : null };
      }
      const get = await request(url, "GET");
      try {
        if (get.response.status >= 200 && get.response.status < 300 && measure) {
          return { status: get.response.status, bytes: await countBody(get.response, GOOGLEBOT_RESOURCE_LIMIT) };
        }
        await cancel(get.response);
        return { status: get.response.status, bytes: null };
      } finally {
        get.done();
      }
    } catch {
      return { status: 0, bytes: null };
    }
  };
}

interface ResourceEntry {
  url: string;
  kind: PageResourceKind;
  pages: PageReport[];
}

function collect(pages: PageReport[], resourcesOf: (page: PageReport) => PageResources | undefined): ResourceEntry[] {
  const byUrl = new Map<string, ResourceEntry>();
  for (const page of pages) {
    const res = resourcesOf(page);
    if (!res) continue;
    for (const kind of ["css", "js", "image"] as const) {
      for (const url of res[kind]) {
        // A URL used both as script and image is kept under its first kind.
        const entry = byUrl.get(url) ?? { url, kind, pages: [] };
        if (!entry.pages.includes(page)) entry.pages.push(page);
        byUrl.set(url, entry);
      }
    }
  }
  return [...byUrl.values()];
}

/** CSS/JS first (they decide rendering), then images; most-referenced first, then by URL. */
function probeOrder(entries: ResourceEntry[]): ResourceEntry[] {
  const rank = (kind: PageResourceKind) => (kind === "image" ? 1 : 0);
  return [...entries].sort(
    (a, b) => rank(a.kind) - rank(b.kind) || b.pages.length - a.pages.length || (a.url < b.url ? -1 : a.url > b.url ? 1 : 0),
  );
}

export interface ResourceCheckInput {
  pages: PageReport[];
  resourcesOf: (page: PageReport) => PageResources | undefined;
  robotsGroups: RobotsGroup[];
  /** Hosts the fetched robots.txt applies to. */
  robotsHosts: Set<string>;
  /** Null with --no-probes: robots.txt only, no requests. */
  prober: ResourceProber | null;
  budget?: number;
}

/** Runs the resource checks, adds per-page issues and returns the site summary. */
export async function checkPageResources(input: ResourceCheckInput): Promise<ResourceCheckReport> {
  const entries = collect(input.pages, input.resourcesOf);
  const budget = input.prober ? input.budget ?? RESOURCE_PROBE_BUDGET : 0;
  const report: ResourceCheckReport = {
    distinctResources: entries.length,
    checked: 0,
    budget,
    broken: [],
    blockedByRobots: [],
    oversized: [],
  };

  const blocked = new Set<string>();
  if (input.robotsGroups.length > 0) {
    for (const entry of entries) {
      let host: string;
      try {
        host = new URL(entry.url).hostname;
      } catch {
        continue;
      }
      if (!input.robotsHosts.has(host)) continue;
      if (!resourceAllowedForGoogle(input.robotsGroups, entry.kind, entry.url)) blocked.add(entry.url);
    }
  }

  const results = new Map<string, ResourceProbeResult>();
  if (input.prober) {
    // Blocked resources are not requested: Googlebot would not fetch them either.
    const sample = probeOrder(entries.filter((e) => !blocked.has(e.url))).slice(0, budget);
    let next = 0;
    const prober = input.prober;
    const worker = async () => {
      while (next < sample.length) {
        const entry = sample[next++];
        let result = await prober(entry.url, entry.kind);
        // One retry for server errors and failed requests, which are often transient.
        if (result.status === 0 || result.status >= 500) result = await prober(entry.url, entry.kind);
        results.set(entry.url, result);
      }
    };
    await Promise.all(Array.from({ length: Math.min(RESOURCE_PROBE_CONCURRENCY, sample.length) }, worker));
    report.checked = sample.length;
  }

  const sorted = [...entries].sort((a, b) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0));
  for (const entry of sorted) {
    const result = results.get(entry.url);
    if (blocked.has(entry.url)) report.blockedByRobots.push({ url: entry.url, kind: entry.kind, pages: entry.pages.length });
    if (result && isBrokenResourceStatus(result.status)) {
      report.broken.push({ url: entry.url, kind: entry.kind, status: result.status, pages: entry.pages.length });
    }
    if (result && entry.kind !== "image" && result.bytes !== null && result.bytes > GOOGLEBOT_RESOURCE_LIMIT) {
      report.oversized.push({ url: entry.url, kind: entry.kind, bytes: result.bytes, pages: entry.pages.length });
    }
  }

  for (const page of input.pages) {
    const res = input.resourcesOf(page);
    if (!res) continue;
    for (const issue of pageResourceIssues(page.finalUrl, res, blocked, results)) pushIssue(page.issues, issue);
  }
  return report;
}

function relative(url: string, pageUrl: string): string {
  try {
    const u = new URL(url);
    return u.origin === new URL(pageUrl).origin ? `${u.pathname}${u.search}` : url;
  } catch {
    return url;
  }
}

export function pageResourceIssues(
  pageUrl: string,
  res: PageResources,
  blocked: Set<string>,
  results: Map<string, ResourceProbeResult>,
): Issue[] {
  const issues: Issue[] = [];
  const renderKinds = [...res.css.map((u) => ["css", u] as const), ...res.js.map((u) => ["js", u] as const)];
  const brokenRender = renderKinds
    .filter(([, u]) => isBrokenResourceStatus(results.get(u)?.status ?? 200))
    .map(([k, u]) => `${relative(u, pageUrl)} (${KIND_LABEL[k]}, ${results.get(u)?.status})`);
  const brokenImages = res.image
    .filter((u) => !res.css.includes(u) && !res.js.includes(u))
    .filter((u) => isBrokenResourceStatus(results.get(u)?.status ?? 200))
    .map((u) => `${relative(u, pageUrl)} (${results.get(u)?.status})`);
  const blockedRender = renderKinds.filter(([, u]) => blocked.has(u)).map(([k, u]) => `${relative(u, pageUrl)} (${KIND_LABEL[k]})`);
  const blockedImages = res.image.filter((u) => blocked.has(u) && !res.css.includes(u) && !res.js.includes(u)).map((u) => relative(u, pageUrl));
  const oversized = renderKinds
    .filter(([, u]) => (results.get(u)?.bytes ?? 0) > GOOGLEBOT_RESOURCE_LIMIT)
    .map(([k, u]) => `${relative(u, pageUrl)} (${KIND_LABEL[k]}, over ${(GOOGLEBOT_RESOURCE_LIMIT / 1024 / 1024).toFixed(0)} MB)`);

  if (brokenRender.length > 0) {
    issues.push(makeIssue(
      "RESOURCE_BROKEN",
      "medium",
      `${brokenRender.length} CSS/JS file(s) the page loads return errors: ${summarizeValues(brokenRender, 5)}.`,
      "Restore the files or fix the references in the template.",
    ));
  }
  if (blockedRender.length > 0) {
    issues.push(makeIssue(
      "RESOURCE_BLOCKED_BY_ROBOTS",
      "medium",
      `${blockedRender.length} CSS/JS file(s) the page loads are disallowed for Googlebot in robots.txt: ${summarizeValues(blockedRender, 5)}.`,
      "Allow Googlebot to fetch the CSS and JavaScript needed to render the page.",
    ));
  }
  if (oversized.length > 0) {
    issues.push(makeIssue(
      "RESOURCE_EXCEEDS_GOOGLEBOT_LIMIT",
      "medium",
      `${oversized.length} CSS/JS file(s) are larger than the 2 MB Googlebot reads per file: ${summarizeValues(oversized, 5)}.`,
      "Split or trim the bundle so each file stays under 2 MB uncompressed.",
    ));
  }
  if (brokenImages.length > 0) {
    issues.push(makeIssue(
      "IMAGE_BROKEN",
      "low",
      `${brokenImages.length} image(s) return errors: ${summarizeValues(brokenImages, 5)}.`,
      "Fix the image URLs or restore the files.",
    ));
  }
  if (blockedImages.length > 0) {
    issues.push(makeIssue(
      "IMAGE_BLOCKED_BY_ROBOTS",
      "low",
      `${blockedImages.length} image(s) are disallowed for Google Images in robots.txt: ${summarizeValues(blockedImages, 5)}.`,
      "Allow the images in robots.txt if they should appear in image search.",
    ));
  }
  return issues;
}
