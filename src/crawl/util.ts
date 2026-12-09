import type { HreflangAlternate, Issue, PageChecks, PageReport, Severity } from "../types.js";

export const DEFAULT_TIMEOUT_MS = 10_000;
export const DEFAULT_MAX_PAGES = 10;
export const DEFAULT_CONCURRENCY = 6;
export const DEFAULT_RETRIES = 2;
export const DEFAULT_LIGHTHOUSE_PAGE_COUNT = 1;
export const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:142.0) Gecko/20100101 Firefox/142.0";
export const MAX_QUEUE_FACTOR = 20;
export const MAX_SITEMAP_FILES = 20;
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
  /\.(?:avif|css|gif|ico|jpe?g|js|json|map|mp3|mp4|pdf|png|svg|txt|webm|webp|woff2?|xml|zip)$/i;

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

export function normalizeUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  parsed.hash = "";

  if (parsed.pathname !== "/" && parsed.pathname.endsWith("/")) {
    parsed.pathname = parsed.pathname.replace(/\/+$/, "");
  }

  return parsed.toString();
}

export function truncate(value: string, maxLength = 90): string {
  if (value.length <= maxLength) {
    return value;
  }

  return `${value.slice(0, Math.max(0, maxLength - 1))}…`;
}

export function summarizeValues(values: Iterable<string>, maxItems = 3): string {
  const uniqueValues = [...new Set(values)];

  if (uniqueValues.length === 0) {
    return "none";
  }

  const preview = uniqueValues.slice(0, maxItems).map((value) => truncate(value)).join(", ");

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

export function inferExpectedLocale(url: string): string | null {
  const [firstSegment] = new URL(url).pathname.split("/").filter(Boolean);

  if (!firstSegment || !LOCALE_SEGMENT_PATTERN.test(firstSegment)) {
    return null;
  }

  return getPrimaryLangTag(firstSegment);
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
    !pageHasIssue(page, "ROBOTS_NOINDEX")
  );
}
