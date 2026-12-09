import type { Issue } from "../types.js";

export interface ParsedLink {
  url: string;
  rel: string[];
  params: Record<string, string>;
}

export function parseLinkHeader(value: string | undefined | null): ParsedLink[] {
  if (!value) return [];
  const links: ParsedLink[] = [];
  const entries = splitLinkHeader(value);

  for (const entry of entries) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const urlMatch = trimmed.match(/^<([^>]+)>(.*)$/);
    if (!urlMatch) continue;
    const url = urlMatch[1].trim();
    const rest = urlMatch[2];
    const params: Record<string, string> = {};

    for (const part of rest.split(";")) {
      const seg = part.trim();
      if (!seg) continue;
      const eq = seg.indexOf("=");
      if (eq < 0) continue;
      const key = seg.slice(0, eq).trim().toLowerCase();
      let val = seg.slice(eq + 1).trim();
      if (val.startsWith('"') && val.endsWith('"')) {
        val = val.slice(1, -1);
      }
      params[key] = val;
    }

    const rel = (params.rel ?? "")
      .split(/\s+/)
      .map((r) => r.toLowerCase())
      .filter((r) => r.length > 0);

    links.push({ url, rel, params });
  }

  return links;
}

function splitLinkHeader(value: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let inQuote = false;
  let buffer = "";

  for (const ch of value) {
    if (ch === '"' && !inQuote) inQuote = true;
    else if (ch === '"' && inQuote) inQuote = false;
    else if (ch === "<" && !inQuote) depth += 1;
    else if (ch === ">" && !inQuote) depth -= 1;

    if (ch === "," && !inQuote && depth === 0) {
      out.push(buffer);
      buffer = "";
      continue;
    }
    buffer += ch;
  }

  if (buffer.trim()) out.push(buffer);
  return out;
}

// ---------------------------------------------------------------------------
// X-Robots-Tag
// Spec: https://developers.google.com/search/docs/crawling-indexing/robots-meta-tag
//  - comma-separated rules; an optional `<user-agent>:` prefix scopes the rules
//    that follow it in the same header value; rules without a UA apply to all.
//  - multiple X-Robots-Tag headers may be sent; header name, UA and values are
//    case-insensitive; conflicting rules → the more restrictive one applies.
//  - `none` = noindex, nofollow. `max-snippet:0` = nosnippet. `-1` = no limit.
// ---------------------------------------------------------------------------

export interface XRobotsDirective {
  /** Lower-cased user-agent token the rule is scoped to, or null for all crawlers. */
  userAgent: string | null;
  name: string;
  value: string | null;
}

/** Rules that take a `name: value` form (so the colon is NOT a user-agent prefix). */
const VALUE_DIRECTIVES = new Set(["max-snippet", "max-image-preview", "max-video-preview", "unavailable_after"]);

const KNOWN_FLAG_DIRECTIVES = new Set([
  "all", "noindex", "index", "nofollow", "follow", "none", "nosnippet", "indexifembedded",
  "notranslate", "noimageindex", "noarchive", "nocache", "nositelinkssearchbox", "noai", "noimageai",
]);

function looksLikeDirective(token: string): boolean {
  const t = token.trim().toLowerCase();
  if (!t) return false;
  if (KNOWN_FLAG_DIRECTIVES.has(t)) return true;
  const colon = t.indexOf(":");
  if (colon < 0) return false;
  const key = t.slice(0, colon).trim();
  // `<ua>: <rule>` or a value rule such as `max-snippet: 20`.
  return VALUE_DIRECTIVES.has(key) || /^[a-z][a-z0-9._-]*$/.test(key);
}

function parseOneValue(raw: string, out: XRobotsDirective[]): void {
  let scope: string | null = null;
  const pieces = raw.split(",");
  for (let i = 0; i < pieces.length; i += 1) {
    let token = pieces[i].trim();
    if (!token) continue;

    // Peel an optional user-agent prefix: `googlebot: noindex`, `otherbot:`.
    let colon = token.indexOf(":");
    if (colon >= 0) {
      const key = token.slice(0, colon).trim().toLowerCase();
      if (!VALUE_DIRECTIVES.has(key)) {
        scope = key;
        token = token.slice(colon + 1).trim();
        if (!token) continue;
        colon = token.indexOf(":");
      }
    }

    if (colon >= 0) {
      const name = token.slice(0, colon).trim().toLowerCase();
      let value = token.slice(colon + 1).trim();
      if (name === "unavailable_after") {
        // RFC 822/850 dates contain commas — glue following pieces back on
        // until we reach something that looks like another rule.
        while (i + 1 < pieces.length && !looksLikeDirective(pieces[i + 1])) {
          i += 1;
          value += "," + pieces[i];
        }
        value = value.trim();
      }
      out.push({ userAgent: scope, name, value: value || null });
    } else {
      out.push({ userAgent: scope, name: token.toLowerCase(), value: null });
    }
  }
}

/**
 * Parse one or more X-Robots-Tag header values. A UA prefix scopes the
 * following rules only within the same header value (Google's examples send
 * one header per UA). When the HTTP client has already joined repeated
 * headers with ", " the boundaries are lost and a prefix carries over.
 */
export function parseXRobotsTag(values: string | string[] | null | undefined): XRobotsDirective[] {
  if (!values) return [];
  const list = Array.isArray(values) ? values : [values];
  const out: XRobotsDirective[] = [];
  for (const v of list) parseOneValue(v, out);
  return out;
}

/** Unscoped rules and rules for `googlebot` apply to Google Search. */
function appliesToGoogle(d: XRobotsDirective): boolean {
  return d.userAgent === null || d.userAgent === "googlebot";
}

/** Google accepts "widely adopted" formats incl. RFC 822, RFC 850 and ISO 8601. */
function parseRobotsDate(value: string): Date | null {
  // RFC 850 "Friday, 25-Jun-10 15:00:00 PST" → "Friday, 25 Jun 2010 15:00:00 PST".
  const v = value.trim().replace(/(\d{1,2})-([A-Za-z]{3})-(\d{2,4})/, (_m, d: string, mon: string, y: string) => {
    const year = y.length === 2 ? (Number(y) >= 70 ? `19${y}` : `20${y}`) : y;
    return `${d} ${mon} ${year}`;
  });
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t);
}

export function checkXRobotsTagValues(
  values: string | string[] | null | undefined,
  now: Date = new Date(),
): Issue[] {
  const directives = parseXRobotsTag(values);
  if (directives.length === 0) return [];

  const issues: Issue[] = [];
  const google = directives.filter(appliesToGoogle);
  const has = (list: XRobotsDirective[], ...names: string[]) => list.some((d) => names.includes(d.name));

  if (has(google, "noindex", "none")) {
    const scoped = google.some((d) => (d.name === "noindex" || d.name === "none") && d.userAgent === "googlebot");
    issues.push({
      code: "HEADER_X_ROBOTS_NOINDEX",
      severity: "high",
      message: scoped
        ? "X-Robots-Tag header applies noindex to googlebot — page is excluded from Google Search results."
        : "X-Robots-Tag header contains noindex — page is excluded from search results.",
      recommendation: "Remove noindex from the X-Robots-Tag response header unless exclusion is intentional.",
    });
  }
  if (has(google, "nofollow", "none")) {
    issues.push({
      code: "HEADER_X_ROBOTS_NOFOLLOW",
      severity: "medium",
      message: "X-Robots-Tag header contains nofollow — links on this page won't pass authority.",
      recommendation: "Remove nofollow from the X-Robots-Tag response header unless intentional.",
    });
  }

  const otherNoindexBots = [
    ...new Set(
      directives
        .filter((d) => !appliesToGoogle(d) && (d.name === "noindex" || d.name === "none"))
        .map((d) => d.userAgent as string),
    ),
  ];
  if (otherNoindexBots.length > 0) {
    issues.push({
      code: "HEADER_X_ROBOTS_NOINDEX_OTHER_BOT",
      severity: "low",
      message: `X-Robots-Tag applies noindex only to specific crawler(s): ${otherNoindexBots.join(", ")}. Google Search is not affected.`,
      recommendation: "Confirm these crawlers are meant to be excluded.",
    });
  }

  // Snippet controls also govern AI Overviews / AI Mode input:
  // https://developers.google.com/search/docs/crawling-indexing/robots-meta-tag (nosnippet, max-snippet)
  // https://developers.google.com/search/docs/appearance/featured-snippets
  const maxSnippets = google
    .filter((d) => d.name === "max-snippet" && d.value !== null)
    .map((d) => Number.parseInt(d.value as string, 10))
    .filter((n) => Number.isFinite(n));
  if (has(google, "nosnippet") || maxSnippets.includes(0)) {
    issues.push({
      code: "SNIPPET_RESTRICTED",
      severity: "medium",
      message:
        "X-Robots-Tag blocks text snippets (nosnippet / max-snippet:0). Google won't show a text snippet or featured snippet for this page, and its content can't be used as direct input for AI Overviews / AI Mode.",
      recommendation:
        "Remove nosnippet / max-snippet:0 unless intentional. To hide only part of a page, use data-nosnippet on specific span/div/section elements.",
    });
  } else {
    const positive = maxSnippets.filter((n) => n > 0);
    if (positive.length > 0) {
      const limit = Math.min(...positive);
      issues.push({
        code: "SNIPPET_LIMITED",
        severity: "low",
        message: `X-Robots-Tag limits snippets to ${limit} characters (max-snippet:${limit}). This also limits how much content Google may use as direct input for AI Overviews / AI Mode, and can reduce featured-snippet eligibility.`,
        recommendation: "Use max-snippet:-1 (no limit) unless a snippet cap is a deliberate policy.",
      });
    }
  }

  if (google.some((d) => d.name === "max-image-preview" && d.value?.toLowerCase() === "none")) {
    issues.push({
      code: "HEADER_X_ROBOTS_IMAGE_PREVIEW_NONE",
      severity: "low",
      message: "X-Robots-Tag sets max-image-preview:none — no image previews in Search results.",
      recommendation: "Use max-image-preview:large unless image previews must be suppressed (large previews also help in Discover).",
    });
  }

  for (const d of google.filter((x) => x.name === "unavailable_after")) {
    const date = d.value ? parseRobotsDate(d.value) : null;
    if (!date) {
      issues.push({
        code: "HEADER_X_ROBOTS_UNAVAILABLE_AFTER_INVALID",
        severity: "low",
        message: `X-Robots-Tag unavailable_after has an unparseable date ("${d.value ?? ""}") — Google ignores the rule.`,
        recommendation: "Use an ISO 8601 (e.g. 2027-01-31) or RFC 822 date, or remove the rule.",
      });
    } else if (date.getTime() <= now.getTime()) {
      issues.push({
        code: "HEADER_X_ROBOTS_UNAVAILABLE_AFTER_PAST",
        severity: "high",
        message: `X-Robots-Tag unavailable_after date (${d.value}) is in the past — Google no longer shows this page in search results.`,
        recommendation: "Remove or update the unavailable_after rule if the page should be indexed.",
      });
    } else {
      issues.push({
        code: "HEADER_X_ROBOTS_UNAVAILABLE_AFTER",
        severity: "low",
        message: `X-Robots-Tag schedules removal from search results after ${d.value}.`,
        recommendation: "Confirm the scheduled removal is intentional.",
      });
    }
  }

  const nonStandard = [
    ...new Set(directives.filter((d) => d.name === "noai" || d.name === "noimageai").map((d) => d.name)),
  ];
  if (nonStandard.length > 0) {
    issues.push({
      code: "HEADER_X_ROBOTS_NONSTANDARD_AI",
      severity: "low",
      message: `X-Robots-Tag uses non-standard ${nonStandard.join("/")} — not in Google's supported rules and not documented as honored by major AI crawlers.`,
      recommendation:
        "To opt out of AI training, use robots.txt user-agent rules (e.g. GPTBot, ClaudeBot, Google-Extended, Applebot-Extended).",
    });
  }

  return issues;
}

export function checkXRobotsTag(headers: Record<string, string>, now: Date = new Date()): Issue[] {
  return checkXRobotsTagValues(headers["x-robots-tag"], now);
}

// ---------------------------------------------------------------------------
// HSTS — RFC 6797; preload list requirements: https://hstspreload.org/
// ---------------------------------------------------------------------------

const HSTS_MIN_RECOMMENDED = 15552000; // 180 days
const HSTS_PRELOAD_MIN = 31536000; // 1 year (hstspreload.org)

export interface ParsedHsts {
  maxAge: number | null;
  includeSubDomains: boolean;
  preload: boolean;
}

export function parseHsts(value: string): ParsedHsts {
  const out: ParsedHsts = { maxAge: null, includeSubDomains: false, preload: false };
  for (const part of value.split(";")) {
    const seg = part.trim();
    if (!seg) continue;
    const eq = seg.indexOf("=");
    const key = (eq < 0 ? seg : seg.slice(0, eq)).trim().toLowerCase();
    if (key === "max-age" && eq >= 0) {
      const raw = seg.slice(eq + 1).trim().replace(/^"|"$/g, "");
      if (/^\d+$/.test(raw)) out.maxAge = Number(raw);
    } else if (key === "includesubdomains") {
      out.includeSubDomains = true;
    } else if (key === "preload") {
      out.preload = true;
    }
  }
  return out;
}

function checkHsts(value: string): Issue[] {
  const hsts = parseHsts(value);
  if (hsts.maxAge === null) {
    return [{
      code: "HEADER_HSTS_INVALID",
      severity: "medium",
      message: "Strict-Transport-Security header has no valid max-age — browsers ignore it.",
      recommendation: "Send Strict-Transport-Security: max-age=31536000; includeSubDomains.",
    }];
  }
  if (hsts.maxAge === 0) {
    return [{
      code: "HEADER_HSTS_DISABLED",
      severity: "medium",
      message: "Strict-Transport-Security max-age=0 tells browsers to drop HSTS for this host.",
      recommendation: "Set max-age to at least 31536000 (1 year) unless HSTS is being rolled back on purpose.",
    }];
  }
  const issues: Issue[] = [];
  if (hsts.maxAge < HSTS_MIN_RECOMMENDED) {
    issues.push({
      code: "HEADER_HSTS_SHORT_MAX_AGE",
      severity: "low",
      message: `Strict-Transport-Security max-age is ${hsts.maxAge}s (under 180 days).`,
      recommendation: "Raise max-age to at least 15552000 (180 days); 31536000 (1 year) is typical.",
    });
  }
  if (hsts.preload && (hsts.maxAge < HSTS_PRELOAD_MIN || !hsts.includeSubDomains)) {
    issues.push({
      code: "HEADER_HSTS_PRELOAD_INELIGIBLE",
      severity: "low",
      message:
        "Strict-Transport-Security declares preload but doesn't meet preload-list requirements (max-age ≥ 31536000 and includeSubDomains).",
      recommendation: "Meet the hstspreload.org requirements or drop the preload token.",
    });
  }
  return issues;
}

export function checkResponseHeaders(
  url: string,
  headers: Record<string, string>,
): Issue[] {
  const issues: Issue[] = [];
  const isHttps = url.startsWith("https://");

  const hstsValue = headers["strict-transport-security"];
  if (isHttps && !hstsValue) {
    issues.push({
      code: "HEADER_HSTS_MISSING",
      severity: "low",
      message: "HTTPS response is missing the Strict-Transport-Security (HSTS) header.",
      recommendation: "Add Strict-Transport-Security: max-age=31536000; includeSubDomains on HTTPS responses.",
    });
  } else if (isHttps && hstsValue) {
    // Browsers ignore HSTS sent over plain HTTP, so only HTTPS responses are checked.
    issues.push(...checkHsts(hstsValue));
  }

  if (!headers["content-type"]) {
    issues.push({
      code: "HEADER_CONTENT_TYPE_MISSING",
      severity: "medium",
      message: "Response has no Content-Type header.",
      recommendation: "Set Content-Type (e.g. text/html; charset=utf-8) so browsers and crawlers parse correctly.",
    });
  }

  const cache = headers["cache-control"]?.toLowerCase() ?? "";
  if (cache.includes("no-store") && cache.includes("no-cache") && cache.includes("max-age=0")) {
    issues.push({
      code: "HEADER_CACHE_CONTROL_AGGRESSIVE_NOCACHE",
      severity: "low",
      message: "Cache-Control combines no-store, no-cache, and max-age=0 — overly defensive for an HTML page.",
      recommendation: "Pick one caching strategy (e.g. public, max-age=3600) unless content is truly uncacheable.",
    });
  }

  return issues;
}

function isHtmlContentType(contentType: string | null | undefined): boolean {
  const normalized = (contentType ?? "").toLowerCase();
  return normalized.includes("text/html") || normalized.includes("application/xhtml+xml");
}

function normalizeUrlForCompare(value: string): string {
  try {
    return new URL(value).toString();
  } catch {
    return value;
  }
}

export function checkLinkCanonicalHeader(
  headers: Record<string, string>,
  htmlCanonical: string | null,
  finalUrl: string,
): Issue[] {
  const links = parseLinkHeader(headers["link"]);
  const canonicalLinks = links.filter((l) => l.rel.includes("canonical"));
  if (canonicalLinks.length === 0) return [];

  const issues: Issue[] = [];

  if (canonicalLinks.length > 1) {
    issues.push({
      code: "HEADER_LINK_CANONICAL_MULTIPLE",
      severity: "medium",
      message: `Response advertises ${canonicalLinks.length} Link rel="canonical" values — search engines will pick one or ignore them all.`,
      recommendation: "Serve exactly one canonical Link header per response.",
    });
  }

  const headerCanonicalRaw = canonicalLinks[0].url;
  let headerCanonical: string;
  try {
    headerCanonical = new URL(headerCanonicalRaw, finalUrl).toString();
  } catch {
    issues.push({
      code: "HEADER_LINK_CANONICAL_INVALID",
      severity: "medium",
      message: `Link rel="canonical" header contains an invalid URL: "${headerCanonicalRaw}".`,
      recommendation: "Serve an absolute, well-formed URL in the Link rel=\"canonical\" header.",
    });
    return issues;
  }

  if (htmlCanonical) {
    const htmlNormalized = normalizeUrlForCompare(htmlCanonical);
    if (htmlNormalized !== headerCanonical) {
      issues.push({
        code: "HEADER_LINK_CANONICAL_HTML_MISMATCH",
        severity: "medium",
        message: `Link rel="canonical" header (${headerCanonical}) disagrees with the HTML canonical (${htmlNormalized}).`,
        recommendation:
          "Make the HTTP Link rel=\"canonical\" header and the HTML <link rel=\"canonical\"> point to the same URL.",
      });
    }
  }

  return issues;
}

export function checkContentEncoding(
  headers: Record<string, string>,
  contentType: string | null,
): Issue[] {
  if (!isHtmlContentType(contentType)) return [];
  const encoding = headers["content-encoding"]?.toLowerCase() ?? "";
  if (encoding && encoding !== "identity") return [];
  return [
    {
      code: "HEADER_CONTENT_ENCODING_MISSING",
      severity: "low",
      message: "HTML response is served without compression (no gzip/br/zstd Content-Encoding).",
      recommendation:
        "Enable gzip or brotli compression on HTML responses to reduce transfer size and improve load time.",
    },
  ];
}

export function checkVaryAcceptEncoding(headers: Record<string, string>): Issue[] {
  const encoding = headers["content-encoding"]?.toLowerCase() ?? "";
  if (!encoding || encoding === "identity") return [];

  const vary = headers["vary"]?.toLowerCase() ?? "";
  const tokens = vary.split(",").map((t) => t.trim());
  if (tokens.includes("*") || tokens.includes("accept-encoding")) return [];

  return [
    {
      code: "HEADER_VARY_ACCEPT_ENCODING_MISSING",
      severity: "low",
      message: "Response is compressed but lacks `Vary: Accept-Encoding` — shared caches may serve the wrong encoding to clients.",
      recommendation:
        "Add `Vary: Accept-Encoding` (or `Vary: *`) to compressed responses so caches key on the request encoding.",
    },
  ];
}
