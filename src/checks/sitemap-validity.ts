import type { Issue, PageReport } from "../types.js";
import { isAllowed, type RobotsGroup } from "./robots-checks.js";

/**
 * Sitemap checks against the sitemaps protocol and Google's sitemap docs:
 * https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap
 * https://www.sitemaps.org/protocol.html
 */

/** Per-file limits from the sitemaps protocol. */
export const SITEMAP_MAX_URLS = 50_000;
export const SITEMAP_MAX_FILE_BYTES = 50 * 1024 * 1024;

const MAX_EXAMPLES = 3;

// ---------------------------------------------------------------------------
// XML well-formedness (enough to catch what makes a sitemap fail to parse)
// ---------------------------------------------------------------------------

const NAME = "[A-Za-z_:][\\w.:-]*";
const ATTR = `\\s+${NAME}\\s*=\\s*(?:"[^"<]*"|'[^'<]*')`;
const START_TAG = new RegExp(`<(${NAME})((?:${ATTR})*)\\s*(/?)>`, "y");
const END_TAG = new RegExp(`</(${NAME})\\s*>`, "y");
const ENTITY = /^&(?:#[0-9]+|#x[0-9a-fA-F]+|[A-Za-z_][\w.-]*);/;
const PREDEFINED = new Set(["amp", "lt", "gt", "quot", "apos"]);

function lineAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) if (text.charCodeAt(i) === 10) line += 1;
  return line;
}

/** Checks `&` references in text or attribute values. Returns the offset of a bad one, or -1. */
function badAmpersand(segment: string, allowCustomEntities: boolean): number {
  let index = segment.indexOf("&");
  while (index >= 0) {
    const match = ENTITY.exec(segment.slice(index, index + 40));
    if (!match) return index;
    const name = match[0].slice(1, -1);
    if (!name.startsWith("#") && !PREDEFINED.has(name) && !allowCustomEntities) return index;
    index = segment.indexOf("&", index + match[0].length);
  }
  return -1;
}

/**
 * Returns the first well-formedness error ("line N: ...") or null. Covers tag
 * nesting, unclosed elements, a single root, unescaped `&` and `<`, and
 * malformed tags. Namespaces and DTD validation are not checked.
 */
export function xmlWellFormednessError(input: string): string | null {
  const text = input.replace(/^﻿/, "");
  const stack: string[] = [];
  let rootClosed = false;
  let sawRoot = false;
  let customEntities = false;
  let i = 0;
  const fail = (at: number, what: string) => `line ${lineAt(text, at)}: ${what}`;

  while (i < text.length) {
    const lt = text.indexOf("<", i);
    const chunk = text.slice(i, lt < 0 ? text.length : lt);
    if (chunk.length > 0) {
      if (stack.length === 0 && chunk.trim().length > 0) {
        return fail(i + chunk.search(/\S/), "text outside the root element");
      }
      const amp = badAmpersand(chunk, customEntities);
      if (amp >= 0) return fail(i + amp, "unescaped `&` (write `&amp;`)");
      if (chunk.includes("]]>")) return fail(i + chunk.indexOf("]]>"), "`]]>` outside a CDATA section");
    }
    if (lt < 0) break;
    i = lt;
    const rest = text.slice(i, i + 16);

    if (rest.startsWith("<!--")) {
      const end = text.indexOf("-->", i + 4);
      if (end < 0) return fail(i, "unclosed comment");
      i = end + 3;
      continue;
    }
    if (rest.startsWith("<![CDATA[")) {
      if (stack.length === 0) return fail(i, "CDATA outside the root element");
      const end = text.indexOf("]]>", i + 9);
      if (end < 0) return fail(i, "unclosed CDATA section");
      i = end + 3;
      continue;
    }
    if (rest.startsWith("<?")) {
      const end = text.indexOf("?>", i + 2);
      if (end < 0) return fail(i, "unclosed processing instruction");
      if (/^<\?xml[\s?]/i.test(rest) && i > 0 && text.slice(0, i).trim().length > 0) {
        return fail(i, "XML declaration not at the start of the file");
      }
      i = end + 2;
      continue;
    }
    if (/^<!DOCTYPE/i.test(rest)) {
      if (sawRoot) return fail(i, "DOCTYPE after the root element");
      const bracket = text.indexOf("[", i);
      const close = text.indexOf(">", i);
      if (close < 0) return fail(i, "unclosed DOCTYPE");
      if (bracket >= 0 && bracket < close) {
        customEntities = true;
        const end = text.indexOf("]>", bracket);
        if (end < 0) return fail(i, "unclosed DOCTYPE");
        i = end + 2;
      } else {
        i = close + 1;
      }
      continue;
    }
    if (rest.startsWith("</")) {
      END_TAG.lastIndex = i;
      const match = END_TAG.exec(text);
      if (!match) return fail(i, "malformed end tag");
      const open = stack.pop();
      if (open === undefined) return fail(i, `end tag </${match[1]}> without a start tag`);
      if (open !== match[1]) return fail(i, `</${match[1]}> closes <${open}>`);
      if (stack.length === 0) rootClosed = true;
      i += match[0].length;
      continue;
    }
    START_TAG.lastIndex = i;
    const match = START_TAG.exec(text);
    if (!match) return fail(i, "malformed tag or unescaped `<`");
    if (rootClosed && stack.length === 0) return fail(i, "more than one root element");
    const amp = badAmpersand(match[2], customEntities);
    if (amp >= 0) return fail(i, "unescaped `&` in an attribute (write `&amp;`)");
    sawRoot = true;
    if (match[3] === "/") {
      if (stack.length === 0) rootClosed = true;
    } else {
      stack.push(match[1]);
    }
    i += match[0].length;
  }

  if (stack.length > 0) return `unclosed element <${stack[stack.length - 1]}> at the end of the file`;
  if (!sawRoot) return "no root element";
  return null;
}

// ---------------------------------------------------------------------------
// Per-file validity: parse errors, HTML served as a sitemap, size limits
// ---------------------------------------------------------------------------

export interface SitemapFileStat {
  url: string;
  /** Declared in robots.txt or listed in a sitemap index (not just the /sitemap.xml guess). */
  declared: boolean;
  kind: "urlset" | "sitemapindex" | "unknown";
  /** Uncompressed bytes read. */
  bytes: number;
  /** Body cut at the read limit (the file is bigger than that). */
  truncated: boolean;
  /** `<url>` entries (urlset) or `<sitemap>` entries (index) in this file. */
  entryCount: number;
  /** Well-formedness or format problem, when the body was checked. */
  problem: string | null;
}

/** Looks at a fetched 2xx sitemap body and says what (if anything) is wrong with its format. */
export function sitemapFormatProblem(text: string, kind: SitemapFileStat["kind"], truncated: boolean): string | null {
  const body = text.replace(/^﻿/, "").trimStart();
  if (!body.startsWith("<")) return null; // plain-text sitemaps (one URL per line) are valid
  const head = body.slice(0, 2048).toLowerCase();
  if (kind === "unknown") {
    if (/^<!doctype\s+html|<html[\s>]/.test(head)) return "is an HTML page, not an XML sitemap";
    return null; // RSS/Atom feeds are accepted as sitemaps; other XML isn't judged
  }
  if (truncated) return null; // reported as too large instead
  return xmlWellFormednessError(body);
}

export function checkSitemapFiles(files: SitemapFileStat[]): Issue[] {
  const issues: Issue[] = [];
  const invalid = files.filter((f) => f.problem && (f.declared || f.kind !== "unknown"));
  if (invalid.length > 0) {
    const shown = invalid.slice(0, MAX_EXAMPLES).map((f) => `${f.url} (${f.problem})`);
    issues.push({
      code: "SITEMAP_INVALID",
      severity: "medium",
      message: `${invalid.length} sitemap file(s) are not valid XML sitemaps: ${shown.join("; ")}${invalid.length > MAX_EXAMPLES ? `; +${invalid.length - MAX_EXAMPLES} more` : ""}.`,
      recommendation: "Serve well-formed XML: escape `&` as `&amp;`, close every element, and make sure the URL doesn't fall through to an HTML page.",
    });
  }

  const tooLarge = files.filter(
    (f) => f.kind !== "unknown" && (f.entryCount > SITEMAP_MAX_URLS || f.bytes > SITEMAP_MAX_FILE_BYTES || f.truncated),
  );
  if (tooLarge.length > 0) {
    const shown = tooLarge.slice(0, MAX_EXAMPLES).map((f) => {
      const parts: string[] = [];
      if (f.entryCount > SITEMAP_MAX_URLS) parts.push(`${f.entryCount.toLocaleString("en-US")} ${f.kind === "sitemapindex" ? "sitemaps" : "URLs"}`);
      if (f.truncated || f.bytes > SITEMAP_MAX_FILE_BYTES) parts.push(f.truncated ? "over 50 MB uncompressed" : `${(f.bytes / 1024 / 1024).toFixed(1)} MB uncompressed`);
      return `${f.url} (${parts.join(", ")})`;
    });
    issues.push({
      code: "SITEMAP_TOO_LARGE",
      severity: "medium",
      message: `${tooLarge.length} sitemap file(s) exceed the 50,000-URL / 50 MB limit: ${shown.join("; ")}${tooLarge.length > MAX_EXAMPLES ? `; +${tooLarge.length - MAX_EXAMPLES} more` : ""}.`,
      recommendation: "Split large sitemaps into files of at most 50,000 URLs and 50 MB uncompressed, and list them in a sitemap index.",
    });
  }
  return issues;
}

// ---------------------------------------------------------------------------
// Sitemap URLs on another host or protocol
// ---------------------------------------------------------------------------

function isIpOrLocal(host: string): boolean {
  return /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(":") || host === "localhost";
}

/** True when `host` belongs to the site: same host, www twin, or a subdomain of the site's base domain. */
export function isSiteHost(host: string, siteHosts: string[]): boolean {
  const h = host.toLowerCase();
  return siteHosts.some((site) => {
    const base = site.toLowerCase().replace(/^www\./, "");
    if (h === base || h === `www.${base}`) return true;
    return !isIpOrLocal(base) && h.endsWith(`.${base}`);
  });
}

/**
 * SITEMAP_URL_WRONG_HOST: sitemap URLs on an unrelated host, or http:// URLs
 * of the site's own host when the site is served over https.
 */
export function checkSitemapUrlHosts(urls: string[], siteHosts: string[], siteProtocol: string): Issue[] {
  const foreign: string[] = [];
  const insecure: string[] = [];
  for (const raw of urls) {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      continue;
    }
    if (!isSiteHost(url.hostname, siteHosts)) {
      foreign.push(raw);
    } else if (siteProtocol === "https:" && url.protocol === "http:") {
      insecure.push(raw);
    }
  }
  if (foreign.length === 0 && insecure.length === 0) return [];
  const parts: string[] = [];
  if (foreign.length > 0) {
    const hosts = [...new Set(foreign.map((u) => new URL(u).host))];
    parts.push(`${foreign.length} on another host (${hosts.slice(0, MAX_EXAMPLES).join(", ")}${hosts.length > MAX_EXAMPLES ? `, +${hosts.length - MAX_EXAMPLES} more` : ""}; e.g. ${foreign.slice(0, 2).join(", ")})`);
  }
  if (insecure.length > 0) {
    parts.push(`${insecure.length} use http:// on an https site (e.g. ${insecure.slice(0, 2).join(", ")})`);
  }
  return [{
    code: "SITEMAP_URL_WRONG_HOST",
    severity: "low",
    message: `Sitemap URLs that don't belong to this site's origin: ${parts.join("; ")}.`,
    recommendation: "Generate sitemap URLs from the production https origin (check the site URL setting of your CMS or sitemap generator).",
  }];
}

// ---------------------------------------------------------------------------
// Sitemap lists bad URLs (judged from crawled pages)
// ---------------------------------------------------------------------------

export interface SitemapListedArgs {
  pages: PageReport[];
  /** Every page URL declared in the walked sitemaps, exact (fragment removed). */
  sitemapUrls: string[];
  /** Requested URLs that redirected to a page crawled under another URL. */
  redirectSources?: Array<{ url: string; finalUrl: string }>;
  robotsGroups: RobotsGroup[];
  /** Origins whose robots.txt `robotsGroups` is (start URL origin and its final origin). */
  robotsOrigins: string[];
  /** Googlebot can't fetch `/` at all (ROBOTS_BLOCKS_ALL covers that). */
  robotsBlocksAll?: boolean;
  /** Whether a page has noindex (meta or header). */
  hasNoindex: (page: PageReport) => boolean;
}

function listUrls(urls: string[]): string {
  return `${urls.slice(0, MAX_EXAMPLES).join(", ")}${urls.length > MAX_EXAMPLES ? `, +${urls.length - MAX_EXAMPLES} more` : ""}`;
}

/**
 * SITEMAP_URL_ERROR / _REDIRECTS / _NOINDEX from crawled sitemap URLs, and
 * SITEMAP_URL_BLOCKED from robots.txt for every same-origin sitemap URL.
 * Matching is exact: a sitemap URL counts only if the crawl requested that
 * exact URL (or reached it as a final URL).
 */
export function checkSitemapListedUrls(args: SitemapListedArgs): Issue[] {
  const listed = new Set(args.sitemapUrls);
  if (listed.size === 0) return [];
  const judged = new Set<string>();
  const errors: string[] = [];
  const redirects: string[] = [];
  const noindex: string[] = [];

  const add = (bucket: string[], url: string) => {
    if (!bucket.includes(url)) bucket.push(url);
  };

  for (const page of args.pages) {
    const requested = page.url;
    const final = page.finalUrl;
    const failed = page.status === 0 || page.status === 429;
    if (listed.has(requested) && page.redirectChain.length > 0 && final !== requested) {
      judged.add(requested);
      add(redirects, `${requested} -> ${final}`);
    }
    if (listed.has(final) && !failed) {
      judged.add(final);
      if (page.status >= 400) add(errors, `${final} (${page.status})`);
      else if (page.status >= 200 && page.status < 300 && args.hasNoindex(page)) add(noindex, final);
    } else if (listed.has(requested) && page.redirectChain.length === 0 && !failed) {
      judged.add(requested);
    }
  }
  for (const source of args.redirectSources ?? []) {
    if (listed.has(source.url) && source.finalUrl !== source.url) {
      judged.add(source.url);
      add(redirects, `${source.url} -> ${source.finalUrl}`);
    }
  }

  const sampleNote = judged.size < listed.size
    ? ` (${judged.size} of ${listed.size} sitemap URLs were crawled; the rest weren't checked)`
    : "";
  const issues: Issue[] = [];
  if (errors.length > 0) {
    issues.push({
      code: "SITEMAP_URL_ERROR",
      severity: "medium",
      message: `${errors.length} sitemap URL(s) return an error status: ${listUrls(errors)}${sampleNote}.`,
      recommendation: "Remove broken URLs from the sitemap, or restore the pages.",
    });
  }
  if (redirects.length > 0) {
    issues.push({
      code: "SITEMAP_URL_REDIRECTS",
      severity: "low",
      message: `${redirects.length} sitemap URL(s) redirect: ${listUrls(redirects)}${sampleNote}.`,
      recommendation: "List the final URL in the sitemap instead of the redirecting one.",
    });
  }
  if (noindex.length > 0) {
    issues.push({
      code: "SITEMAP_URL_NOINDEX",
      severity: "medium",
      message: `${noindex.length} sitemap URL(s) are noindex: ${listUrls(noindex)}${sampleNote}.`,
      recommendation: "Remove noindex pages from the sitemap, or drop the noindex if they should be indexed.",
    });
  }

  if (args.robotsGroups.length > 0 && !args.robotsBlocksAll) {
    const origins = new Set(args.robotsOrigins);
    const blocked: string[] = [];
    let checked = 0;
    for (const url of listed) {
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        continue;
      }
      if (!origins.has(parsed.origin)) continue;
      checked += 1;
      if (!isAllowed(args.robotsGroups, "Googlebot", `${parsed.pathname}${parsed.search}`)) blocked.push(url);
    }
    if (blocked.length > 0) {
      issues.push({
        code: "SITEMAP_URL_BLOCKED",
        severity: "medium",
        message: `robots.txt disallows ${blocked.length} of ${checked} sitemap URL(s) for Googlebot: ${listUrls(blocked)}.`,
        recommendation: "Allow these URLs in robots.txt, or remove them from the sitemap.",
      });
    }
  }
  return issues;
}
