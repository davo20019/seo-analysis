import type { HreflangAlternate, Issue, RedirectHop, PageChecks, PageReport, Severity } from "../types.js";

export const DEFAULT_TIMEOUT_MS = 10_000;
export const DEFAULT_MAX_PAGES = 10;
export const DEFAULT_CONCURRENCY = 6;
export const DEFAULT_RETRIES = 2;
export const DEFAULT_LIGHTHOUSE_PAGE_COUNT = 3;
/** Google indexes the mobile version of pages, so the crawl identifies as a phone by default. */
export const MOBILE_USER_AGENT =
  "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36";
export const DESKTOP_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36";
export const DEFAULT_USER_AGENT = MOBILE_USER_AGENT;
export type CrawlDevice = "mobile" | "desktop";
export function userAgentForDevice(device: CrawlDevice): string {
  return device === "desktop" ? DESKTOP_USER_AGENT : MOBILE_USER_AGENT;
}

/**
 * The robots.txt user agent to judge crawlability for. A configured user agent
 * that names a crawler (e.g. "Googlebot", "bingbot/2.0") is used as is;
 * a browser user agent means "would Google crawl this?", so Googlebot.
 */
export function robotsEvaluationAgent(userAgent: string | undefined): string {
  const ua = (userAgent ?? "").trim();
  if (!ua) return "Googlebot";
  if (/^[A-Za-z0-9_-]+(?:\/\S*)?$/.test(ua)) return ua;
  const crawler = ua.match(/\b([A-Za-z][A-Za-z0-9_-]*bot[A-Za-z0-9_-]*)\b/i);
  return crawler ? crawler[1] : "Googlebot";
}
export const MAX_QUEUE_FACTOR = 20;
export const MAX_SITEMAP_FILES = 50;
export const MAX_REDIRECT_HOPS = 10;
export const RETRY_BASE_DELAY_MS = 250;
export const RETRYABLE_STATUS_CODES = new Set([408, 425, 429, 500, 502, 503, 504]);
export const SUSPICIOUS_METADATA_PATTERNS = [/\[object object\]/i, /\bundefined\b/i, /\bnull\b/i];
export const LOCALE_SEGMENT_PATTERN = /^[a-z]{2}(?:-[a-z]{2})?$/i;
export const HREFLANG_PATTERN = /^(x-default|[a-z]{2,3}(?:-[a-z0-9]{2,8})*)$/i;
export const NON_DESCRIPTIVE_ANCHOR_TEXTS = new Set([
  "article",
  "check it out",
  "click here",
  "continue reading",
  "details",
  "discover",
  "download",
  "explore",
  "find out more",
  "go",
  "here",
  "learn more",
  "link",
  "more",
  "more info",
  "more information",
  "open",
  "page",
  "read more",
  "read this",
  "see details",
  "see more",
  "source",
  "start",
  "tap here",
  "this article",
  "this page",
  "view all",
  "view details",
  "view more",
  "visit",
  "website"
]);
export const SKIP_FILE_PATTERN =
  /\.(?:7z|aac|apk|avi|avif|bin|bmp|bz2|css|csv|dmg|docx?|eot|epub|exe|flac|flv|gif|gz|heic|ico|iso|jar|jpe?g|js|json|m4a|m4v|map|mid|mkv|mov|mp3|mp4|mpe?g|msi|odp|ods|odt|ogg|ogv|otf|pdf|pkg|png|pptx?|psd|rar|rss|rtf|svg|swf|tar|tgz|tiff?|ttf|txt|wasm|wav|webm|webp|wma|wmv|woff2?|xlsx?|xml|xz|zip)$/i;
export const DEFAULT_MAX_BODY_BYTES = 10 * 1024 * 1024;
export const DEFAULT_HARD_MAX_PAGES = 10_000;

export interface PathFilters {
  exclude: RegExp[];
  include: RegExp[];
}

export interface HreflangExtractionResult {
  duplicateLangs: string[];
  invalidEntries: string[];
  links: HreflangAlternate[];
}

export function createEmptyChecks(): PageChecks {
  return {
    title: null,
    titleLength: 0,
    metaDescription: null,
    metaDescriptionLength: 0,
    canonical: null,
    htmlLang: null,
    expectedLocale: null,
    hreflang: [],
    robotsMeta: null,
    h1s: [],
    wordCount: 0,
    imagesTotal: 0,
    imagesMissingAlt: 0,
    internalLinks: 0,
    incomingInternalLinks: 0,
    internalLinksWithoutAnchorText: 0,
    internalLinksWithNonDescriptiveAnchorText: 0,
    externalLinks: 0,
    inSitemap: false,
    openGraph: {
      title: null,
      description: null,
      image: null
    },
    schemaTypes: [],
    bodyText: null
  };
}

/** A host plus its www/non-www twin. */
export function hostVariants(host: string): string[] {
  const lower = host.toLowerCase();
  return lower.startsWith("www.") ? [lower, lower.slice(4)] : [lower, `www.${lower}`];
}

/** Exact URL identity: only the fragment is removed. */
export function stripHash(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  parsed.hash = "";
  return parsed.toString();
}

/**
 * Dedup key for the crawl queue: drops the fragment and trailing slashes.
 * Never use it as a request URL or for redirect detection.
 */
export function normalizeUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  parsed.hash = "";

  if (parsed.pathname !== "/" && parsed.pathname.endsWith("/")) {
    parsed.pathname = parsed.pathname.replace(/\/+$/, "");
  }

  return parsed.toString();
}

/**
 * True when a single redirect only adds or drops a trailing slash on the same
 * URL (/about -> /about/). Servers do this for every directory-style URL; a
 * link written without the slash costs one cheap hop and is not worth a finding.
 */
export function isTrailingSlashRedirect(hops: RedirectHop[]): boolean {
  if (hops.length !== 1) return false;
  try {
    const from = new URL(hops[0].fromUrl);
    const to = new URL(hops[0].toUrl);
    if (from.origin !== to.origin || from.search !== to.search) return false;
    return from.pathname + "/" === to.pathname || to.pathname + "/" === from.pathname;
  } catch {
    return false;
  }
}

export function truncate(value: string, maxLength = 90): string {
  if (value.length <= maxLength) {
    return value;
  }

  return `${value.slice(0, Math.max(0, maxLength - 1))}…`;
}

export function summarizeValues(values: Iterable<string>, maxItems = 3, maxLength = 90): string {
  const uniqueValues = [...new Set(values)];

  if (uniqueValues.length === 0) {
    return "none";
  }

  const preview = uniqueValues.slice(0, maxItems).map((value) => truncate(value, maxLength)).join(", ");

  if (uniqueValues.length > maxItems) {
    return `${preview}, +${uniqueValues.length - maxItems} more`;
  }

  return preview;
}

export function normalizeLangTag(value: string | null | undefined): string | null {
  if (!value) {
    return null;
  }

  const normalized = value.trim().replace(/_/g, "-").toLowerCase();
  return normalized.length > 0 ? normalized : null;
}

export function getPrimaryLangTag(value: string | null | undefined): string | null {
  const normalized = normalizeLangTag(value);

  if (!normalized || normalized === "x-default") {
    return null;
  }

  return normalized.split("-")[0] ?? null;
}

const LANGUAGE_NAMES = new Intl.DisplayNames(["en"], { type: "language", fallback: "none" });

// Two-letter path segments that are real ISO 639-1 codes but far more often
// ordinary English words in URLs ("/my/account", "/to/...").
const AMBIGUOUS_LOCALE_SEGMENTS = new Set(["my", "to", "is", "so", "be", "am", "as", "or", "an", "on"]);

function isKnownLanguageCode(code: string): boolean {
  try {
    return LANGUAGE_NAMES.of(code) !== undefined;
  } catch {
    return false;
  }
}

export function inferExpectedLocale(url: string): string | null {
  const [firstSegment] = new URL(url).pathname.split("/").filter(Boolean);

  if (!firstSegment || !LOCALE_SEGMENT_PATTERN.test(firstSegment)) {
    return null;
  }

  const primary = getPrimaryLangTag(firstSegment);
  if (!primary || !isKnownLanguageCode(primary)) {
    return null;
  }
  // A bare ambiguous word ("/my") is not a locale; a region-qualified one ("/my-mm") is.
  if (!firstSegment.includes("-") && AMBIGUOUS_LOCALE_SEGMENTS.has(primary)) {
    return null;
  }

  return primary;
}

export function shouldSkipUrl(url: URL): boolean {
  if (!["http:", "https:"].includes(url.protocol)) {
    return true;
  }

  return SKIP_FILE_PATTERN.test(url.pathname);
}

export function makeIssue(
  code: string,
  severity: Severity,
  message: string,
  recommendation: string
): Issue {
  return { code, severity, message, recommendation };
}

export function pushIssue(issues: Issue[], issue: Issue): void {
  if (!issues.some((existing) => existing.code === issue.code)) {
    issues.push(issue);
  }
}

export function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

export function hasSuspiciousMetadataValue(value: string | null): boolean {
  if (!value) {
    return false;
  }

  return SUSPICIOUS_METADATA_PATTERNS.some((pattern) => pattern.test(value));
}

export function normalizeComparableText(value: string): string {
  return value
    .toLowerCase()
    .replace(/&nbsp;/gi, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function isNonDescriptiveAnchorText(value: string): boolean {
  const normalized = normalizeComparableText(value);

  if (!normalized) {
    return false;
  }

  return NON_DESCRIPTIVE_ANCHOR_TEXTS.has(normalized);
}

export function isRetryableStatus(status: number): boolean {
  return RETRYABLE_STATUS_CODES.has(status);
}

export function isHtmlContentType(contentType: string | null): boolean {
  const normalized = contentType?.toLowerCase() ?? "";
  return normalized.includes("text/html") || normalized.includes("application/xhtml+xml");
}

export function compilePatterns(rawPatterns: string[] | undefined, label: string): RegExp[] {
  return (rawPatterns ?? []).map((pattern) => {
    try {
      return new RegExp(pattern);
    } catch (error) {
      const message = error instanceof Error ? error.message : "unknown regex error";
      throw new Error(`Invalid ${label} pattern "${pattern}": ${message}`);
    }
  });
}

export function matchesPathFilters(url: string, filters: PathFilters): boolean {
  const parsed = new URL(url);
  const value = `${parsed.pathname}${parsed.search}`;

  if (filters.include.length > 0 && !filters.include.some((pattern) => pattern.test(value))) {
    return false;
  }

  if (filters.exclude.some((pattern) => pattern.test(value))) {
    return false;
  }

  return true;
}

export function pageHasIssue(page: PageReport, code: string): boolean {
  return page.issues.some((issue) => issue.code === code);
}

export function pageHasAnyIssue(page: PageReport, codes: string[]): boolean {
  return page.issues.some((issue) => codes.includes(issue.code));
}

export function isIndexableHtmlPage(page: PageReport): boolean {
  return (
    page.status >= 200 &&
    page.status < 400 &&
    isHtmlContentType(page.contentType) &&
    !hasNoindex(page) &&
    !pageHasIssue(page, "URL_REDIRECTS_OFFSITE")
  );
}

/** Issue codes that mean a page asked not to be indexed (meta or header level). */
export const NOINDEX_ISSUE_CODES = ["ROBOTS_NOINDEX", "HEADER_X_ROBOTS_NOINDEX"];

export function hasNoindex(page: PageReport): boolean {
  return pageHasAnyIssue(page, NOINDEX_ISSUE_CODES);
}

/**
 * Resolves a URL to a crawled page: exact requested URL, then exact final
 * URL, then the trailing-slash-insensitive dedup key of either.
 */
export function buildPageLookup(pages: PageReport[]): (url: string) => PageReport | undefined {
  const requested = new Map<string, PageReport>();
  const final = new Map<string, PageReport>();
  const loose = new Map<string, PageReport>();

  const safeKey = (url: string): string | null => {
    try {
      return normalizeUrl(url);
    } catch {
      return null;
    }
  };

  for (const page of pages) {
    if (!requested.has(page.url)) requested.set(page.url, page);
    if (!final.has(page.finalUrl)) final.set(page.finalUrl, page);
  }
  for (const page of pages) {
    for (const url of [page.finalUrl, page.url]) {
      const key = safeKey(url);
      if (key && !loose.has(key)) loose.set(key, page);
    }
  }

  return (url: string) => {
    const exact = requested.get(url) ?? final.get(url);
    if (exact) return exact;
    const key = safeKey(url);
    return key ? loose.get(key) : undefined;
  };
}
