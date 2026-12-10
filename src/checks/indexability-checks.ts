// Page-level indexability and link checks (v0.9.1): SEO tags outside <head>,
// duplicate canonicals and descriptions, meta refresh redirects, doctype and
// charset declaration, og:url vs canonical, structured data on noindex pages,
// and link hygiene (local URLs, javascript: hrefs, missing fragment targets,
// http:// internal links, rel=nofollow on internal links).

import { load, type CheerioAPI } from "cheerio";

import type { Issue } from "../types.js";
import { makeIssue, normalizeUrl, shouldSkipUrl, stripHash, summarizeValues, truncate } from "../crawl/util.js";

type SeoTagKind = "robots meta" | "canonical" | "hreflang" | "title" | "meta description";

const CRITICAL_KINDS = new Set<SeoTagKind>(["robots meta", "canonical"]);

function relTokens(value: string | undefined): string[] {
  return (value ?? "").toLowerCase().split(/\s+/).filter(Boolean);
}

/** Minimal view of a parsed node (domhandler), with parse5 source offsets. */
interface DomNode {
  type: string;
  startIndex: number | null;
  data?: string;
  tagName?: string;
  children?: DomNode[];
  sourceCodeLocation?: unknown;
}

/** Which head-only SEO tag an element is, if any. */
function seoTagKind(node: ReturnType<CheerioAPI>): SeoTagKind | null {
  if (node.closest("svg, math, template").length > 0) return null;
  const name = String(node.prop("tagName") ?? "").toLowerCase();
  if (name === "title") return "title";
  if (name === "meta") {
    if (node.attr("itemprop") !== undefined) return null;
    const metaName = (node.attr("name") ?? "").trim().toLowerCase();
    if (metaName === "robots" || metaName === "googlebot") return "robots meta";
    if (metaName === "description") return "meta description";
    return null;
  }
  if (name === "link") {
    const rel = relTokens(node.attr("rel"));
    if (rel.includes("canonical")) return "canonical";
    if (rel.includes("alternate") && node.attr("hreflang") !== undefined) return "hreflang";
  }
  return null;
}

function tagsOutsideHead($: CheerioAPI): Array<{ kind: SeoTagKind; element: DomNode }> {
  const out: Array<{ kind: SeoTagKind; element: DomNode }> = [];
  $("title, meta[name], link[rel]").each((_, element) => {
    const node = $(element);
    const kind = seoTagKind(node);
    if (kind && node.closest("head").length === 0) out.push({ kind, element: element as unknown as DomNode });
  });
  return out;
}

function lineAt(source: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < source.length; i += 1) if (source.charCodeAt(i) === 10) line += 1;
  return line;
}

function describeNode(node: DomNode): string {
  if (node.type === "text") return `text "${truncate((node.data ?? "").replace(/\s+/g, " ").trim(), 30)}"`;
  return `<${(node.tagName ?? "").toLowerCase()}>`;
}

function uniqueKinds(kinds: SeoTagKind[]): string {
  return [...new Set(kinds)].join(", ");
}

/**
 * Head-only SEO tags that the HTML parser placed outside <head>: either an
 * element that is invalid in <head> (img, iframe, div, stray text…) closed the
 * head early, or the tags were written in <body>. Google ignores both
 * (valid-page-metadata). `$` must be the parsed raw server HTML.
 */
export function checkHeadPlacement($: CheerioAPI, rawHtml: string): Issue[] {
  if (tagsOutsideHead($).length === 0) return [];

  // Re-parse with source offsets only when something is misplaced (rare).
  const located = load(rawHtml, { sourceCodeLocationInfo: true } as Parameters<typeof load>[1]);
  const misplaced = tagsOutsideHead(located);
  if (misplaced.length === 0) return [];

  const body = located("body").get(0) as unknown as DomNode | undefined;
  let culprit: DomNode | null = null;
  if (body && !body.sourceCodeLocation) {
    // <body> was implied: its first real child is what ended the head.
    culprit = (body.children ?? []).find((child) =>
      child.type === "tag" || child.type === "script" || child.type === "style" ||
      (child.type === "text" && (child.data ?? "").trim().length > 0),
    ) ?? null;
    const offset = culprit?.startIndex ?? null;
    // An explicit </head> before it means the head was closed on purpose.
    if (offset === null || /<\/head\s*>/i.test(rawHtml.slice(0, offset))) culprit = null;
  }

  let pushedOut: SeoTagKind[] = [];
  let inBody: SeoTagKind[] = misplaced.map((m) => m.kind);
  if (culprit && culprit.startIndex !== null) {
    const start = culprit.startIndex;
    const afterCulprit = rawHtml.slice(start);
    const endMatch = afterCulprit.search(/<\/head\s*>|<body[\s>]/i);
    const end = endMatch === -1 ? Number.POSITIVE_INFINITY : start + endMatch;
    pushedOut = misplaced
      .filter((m) => m.element.startIndex !== null && m.element.startIndex > start && m.element.startIndex < end)
      .map((m) => m.kind);
    inBody = misplaced
      .filter((m) => !(m.element.startIndex !== null && m.element.startIndex > start && m.element.startIndex < end))
      .map((m) => m.kind);
  }

  const parts: string[] = [];
  if (culprit && pushedOut.length > 0) {
    parts.push(
      `${describeNode(culprit)} on line ${lineAt(rawHtml, culprit.startIndex ?? 0)} is not allowed in <head> and ends it early, so the ${uniqueKinds(pushedOut)} after it ${pushedOut.length === 1 ? "is" : "are"} outside <head>.`,
    );
  }
  if (inBody.length > 0) {
    parts.push(`The ${uniqueKinds(inBody)} ${inBody.length === 1 ? "is" : "are"} in <body>.`);
  }
  const all = [...pushedOut, ...inBody];
  return [
    makeIssue(
      "SEO_TAGS_OUTSIDE_HEAD",
      all.some((kind) => CRITICAL_KINDS.has(kind)) ? "high" : "medium",
      `${parts.join(" ")} Google reads these tags only in <head> and ignores them here.`,
      culprit && pushedOut.length > 0
        ? `Move ${describeNode(culprit)} into <body> (or below the SEO tags), and keep <head> to title, meta, link, script, style, base, noscript and template.`
        : "Move the tags into <head>.",
    ),
  ];
}

function resolveHref(raw: string | undefined, baseUrl: string): string | null {
  if (!raw?.trim()) return null;
  try {
    return stripHash(new URL(raw.trim(), baseUrl).toString());
  } catch {
    return raw.trim();
  }
}

/** More than one rel=canonical with different URLs. */
export function checkMultipleCanonicals($: CheerioAPI, baseUrl: string): Issue[] {
  const urls = new Set<string>();
  $("link[rel][href]").each((_, element) => {
    if (!relTokens($(element).attr("rel")).includes("canonical")) return;
    if ($(element).closest("svg, template").length > 0) return;
    const url = resolveHref($(element).attr("href"), baseUrl);
    if (url) urls.add(url);
  });
  if (urls.size < 2) return [];
  return [
    makeIssue(
      "CANONICAL_MULTIPLE",
      "medium",
      `The page declares ${urls.size} different canonical URLs: ${summarizeValues(urls)}. Search engines may ignore all of them; this audit uses the first.`,
      "Output exactly one rel=canonical link.",
    ),
  ];
}

/** More than one meta description with different text. */
export function checkMultipleDescriptions($: CheerioAPI): Issue[] {
  const values = new Set<string>();
  $('meta[name="description" i]').each((_, element) => {
    if ($(element).attr("itemprop") !== undefined) return;
    const content = ($(element).attr("content") ?? "").replace(/\s+/g, " ").trim();
    if (content) values.add(content);
  });
  if (values.size < 2) return [];
  return [
    makeIssue(
      "META_DESCRIPTION_MULTIPLE",
      "low",
      `The page has ${values.size} different meta descriptions: ${summarizeValues([...values].map((v) => `"${truncate(v, 40)}"`))}.`,
      "Output one meta description.",
    ),
  ];
}

/** Parses a refresh value ("5; url=/next"). Null when it carries no URL. */
export function parseRefresh(value: string): { delay: number; url: string } | null {
  const match = value.match(/^\s*(\d+(?:\.\d*)?)?\s*[;,]?\s*(?:url\s*=\s*)?(.*)$/i);
  if (!match) return null;
  let url = match[2].trim();
  if ((url.startsWith("'") && url.endsWith("'")) || (url.startsWith('"') && url.endsWith('"'))) url = url.slice(1, -1).trim();
  else url = url.replace(/^['"]/, "");
  if (!url) return null;
  return { delay: match[1] ? Number.parseFloat(match[1]) : 0, url };
}

/** <meta http-equiv=refresh> or a Refresh header that sends the visitor to another URL. */
export function checkMetaRefresh(
  $: CheerioAPI,
  headers: Record<string, string>,
  pageUrl: string,
  baseUrl: string,
): Issue[] {
  const candidates: Array<{ source: string; value: string; base: string }> = [];
  const meta = $('meta[http-equiv="refresh" i][content]').first().attr("content");
  if (meta !== undefined) candidates.push({ source: "<meta http-equiv=refresh>", value: meta, base: baseUrl });
  if (headers.refresh) candidates.push({ source: "Refresh header", value: headers.refresh, base: pageUrl });

  for (const candidate of candidates) {
    const parsed = parseRefresh(candidate.value);
    if (!parsed) continue;
    let target: URL;
    try {
      target = new URL(parsed.url, candidate.base);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(target.protocol)) continue;
    if (stripHash(target.toString()) === stripHash(pageUrl)) continue;
    const delayed = parsed.delay > 0;
    return [
      makeIssue(
        "META_REFRESH_REDIRECT",
        delayed ? "medium" : "low",
        `The page redirects to ${stripHash(target.toString())} with a ${candidate.source}${delayed ? ` after ${parsed.delay} s (Google treats a delayed refresh as a temporary redirect)` : " (instant)"}.`,
        "Use a server-side 301 or 308 redirect instead.",
      ),
    ];
  }
  return [];
}

/** Leading BOM, whitespace, comments and an XML declaration are allowed before the doctype. */
function stripPrologue(rawHtml: string): string {
  let rest = rawHtml.replace(/^﻿/, "");
  for (;;) {
    const next = rest.replace(/^\s+/, "").replace(/^<!--[\s\S]*?-->/, "").replace(/^<\?xml[^>]*\?>/i, "");
    if (next === rest) return rest;
    rest = next;
  }
}

/** No <!doctype html> at the start of the raw HTML (quirks mode). */
export function checkDoctype(rawHtml: string): Issue[] {
  if (!rawHtml.trim()) return [];
  if (/^<!doctype\s+html/i.test(stripPrologue(rawHtml))) return [];
  return [
    makeIssue(
      "HTML_DOCTYPE_MISSING",
      "low",
      "The HTML does not start with <!doctype html>, so browsers render it in quirks mode.",
      "Start the document with <!doctype html>.",
    ),
  ];
}

const META_CHARSET = /<meta\b[^>]*\bcharset\s*=/i;

/**
 * Charset neither in the Content-Type header, nor a BOM, nor a meta declaration
 * within the first 1024 bytes (where the HTML spec says it must be).
 */
export function checkCharsetDeclaration(rawHtml: string, contentType: string | null, hasBom: boolean): Issue[] {
  if (hasBom || !rawHtml.trim()) return [];
  if (/charset\s*=/i.test(contentType ?? "")) return [];
  if (/^\s*<\?xml[^>]*encoding\s*=/i.test(rawHtml)) return [];
  const first1024 = Buffer.from(rawHtml.slice(0, 1024), "utf8").subarray(0, 1024).toString("latin1");
  if (META_CHARSET.test(first1024)) return [];
  const later = META_CHARSET.test(rawHtml.slice(0, 64 * 1024));
  return [
    makeIssue(
      "HTML_CHARSET_LATE",
      "low",
      later
        ? "The Content-Type header has no charset and <meta charset> comes after the first 1024 bytes, where browsers stop looking for it."
        : "The Content-Type header has no charset and the page declares none (<meta charset>).",
      "Send `Content-Type: text/html; charset=utf-8`, or put <meta charset=\"utf-8\"> first in <head>.",
    ),
  ];
}

/** og:url that is a different URL from the canonical (trailing slash ignored). */
export function checkOgUrlCanonical($: CheerioAPI, canonical: string | null, baseUrl: string): Issue[] {
  const raw = $('meta[property="og:url" i]').first().attr("content")?.trim();
  if (!raw || !canonical) return [];
  let og: string;
  let canon: string;
  try {
    og = normalizeUrl(new URL(raw, baseUrl).toString());
    canon = normalizeUrl(canonical);
  } catch {
    return [];
  }
  if (og === canon) return [];
  return [
    makeIssue(
      "OG_URL_CANONICAL_MISMATCH",
      "low",
      `og:url (${truncate(raw)}) differs from the canonical (${truncate(canonical)}).`,
      "Output the same URL in og:url and rel=canonical.",
    ),
  ];
}

/** Schema types that can produce a Google rich result. Site-wide types (Organization, WebSite, BreadcrumbList) are left out. */
const RICH_RESULT_TYPES = new Set([
  "Product", "ProductGroup", "Recipe", "Event", "JobPosting", "FAQPage", "QAPage", "VideoObject", "Review",
  "Course", "SoftwareApplication", "MobileApplication", "WebApplication", "Article", "NewsArticle", "BlogPosting",
  "Dataset", "DiscussionForumPosting", "ProfilePage", "Book", "Movie", "EmployerAggregateRating", "ClaimReview",
]);

/** Rich-result structured data on a page that asks not to be indexed. */
export function checkSchemaOnNoindex(schemaTypes: string[], noindex: boolean): Issue[] {
  if (!noindex) return [];
  const rich = schemaTypes.filter((type) => RICH_RESULT_TYPES.has(type));
  if (rich.length === 0) return [];
  return [
    makeIssue(
      "SCHEMA_ON_NOINDEX_PAGE",
      "info",
      `The page has ${rich.join(", ")} structured data but carries noindex, so it cannot get a rich result.`,
      "Remove noindex if the page should show rich results; otherwise nothing to do.",
    ),
  ];
}

const LOCAL_HOST = /^(?:localhost|.+\.localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1?\])$/i;
const JS_NOOP = /^(?:void\s*\(?\s*0?\s*\)?|undefined|false|true|null|return\s+false|0|)\s*;?\s*$/i;
const JS_NAVIGATION = /location|window\.open|\.href\s*=|navigate|go\s*to|goto|['"](?:\/|https?:)/i;
/** Fragments that are scroll-to-top, hashbang/router state or text fragments, not element ids. */
const NON_ID_FRAGMENT = /^(?:top|!.*|\/.*|.*[=&?].*|:~:.*)$/i;

export interface LinkAnalysis {
  issues: Issue[];
  /** Internal targets linked from this page only with rel=nofollow (or with page-level nofollow). */
  nofollowLinks: string[];
  /** Internal targets linked from this page only with rel=nofollow on the anchor. */
  relNofollowLinks: string[];
}

export interface LinkAnalysisContext {
  pageUrl: string;
  baseUrl: string;
  allowedHosts: Set<string>;
  /** The page's robots meta / X-Robots-Tag carries nofollow (or none) for Google. */
  pageNofollow: boolean;
}

/** Link hygiene and nofollow bookkeeping for one page's `a[href]` elements. */
export function analyzeLinks($: CheerioAPI, context: LinkAnalysisContext): LinkAnalysis {
  const { pageUrl, baseUrl, allowedHosts } = context;
  const pageHttps = pageUrl.startsWith("https:");
  const pageKey = stripHash(pageUrl);
  const local = new Set<string>();
  const jsHrefs = new Set<string>();
  const missingFragments = new Set<string>();
  const httpLinks = new Set<string>();
  const followed = new Set<string>();
  const relNofollow = new Set<string>();
  let ids: Set<string> | null = null;
  const idSet = (): Set<string> => {
    if (!ids) {
      ids = new Set<string>();
      $("[id]").each((_, el) => { ids?.add($(el).attr("id") ?? ""); });
      $("a[name]").each((_, el) => { ids?.add($(el).attr("name") ?? ""); });
    }
    return ids;
  };

  $("a[href]").each((_, element) => {
    const anchor = $(element);
    const raw = (anchor.attr("href") ?? "").trim();
    if (!raw) return;

    if (/^javascript:/i.test(raw)) {
      const code = raw.slice("javascript:".length).trim();
      if (!JS_NOOP.test(code) && JS_NAVIGATION.test(code)) jsHrefs.add(truncate(raw, 60));
      return;
    }

    const inCode = anchor.closest("pre, code").length > 0;
    const text = anchor.text().replace(/\s+/g, " ").trim().toLowerCase();
    if (/^\\\\[^\\]/.test(raw)) {
      if (!inCode && !text.includes("\\")) local.add(truncate(raw, 60));
      return;
    }

    let resolved: URL;
    try {
      resolved = new URL(raw, baseUrl);
    } catch {
      return;
    }

    if (resolved.protocol === "file:") {
      if (!inCode && !text.includes("file:")) local.add(truncate(raw, 60));
      return;
    }
    if (!/^https?:$/.test(resolved.protocol)) return;

    const host = resolved.hostname.toLowerCase();
    const internal = allowedHosts.has(resolved.hostname);
    if (!internal && LOCAL_HOST.test(host)) {
      // Tutorials show local URLs as their own link text; dev leftovers don't.
      if (!inCode && !text.includes(host.replace(/^\[|\]$/g, ""))) local.add(truncate(resolved.toString(), 60));
      return;
    }

    if (resolved.hash.length > 1 && stripHash(resolved.toString()) === pageKey) {
      let fragment = resolved.hash.slice(1);
      try {
        fragment = decodeURIComponent(fragment);
      } catch {
        // keep the raw fragment
      }
      const widget = ["aria-controls", "data-toggle", "data-bs-toggle", "data-target", "data-bs-target", "role"]
        .some((attr) => anchor.attr(attr) !== undefined);
      if (!widget && !NON_ID_FRAGMENT.test(fragment) && !idSet().has(fragment)) missingFragments.add(`#${truncate(fragment, 40)}`);
    }

    if (!internal || shouldSkipUrl(resolved)) return;
    const target = stripHash(resolved.toString());
    if (pageHttps && resolved.protocol === "http:") httpLinks.add(target);
    if (target === pageKey) return;
    if (relTokens(anchor.attr("rel")).includes("nofollow")) relNofollow.add(target);
    else followed.add(target);
  });

  const issues: Issue[] = [];
  if (local.size > 0) {
    issues.push(makeIssue(
      "LINK_LOCAL_URL",
      "medium",
      `${local.size} link(s) point to a local or development address: ${summarizeValues(local)}.`,
      "Replace them with the public URL.",
    ));
  }
  if (jsHrefs.size > 0) {
    issues.push(makeIssue(
      "LINK_JAVASCRIPT_HREF",
      "low",
      `${jsHrefs.size} link(s) navigate with a javascript: href instead of a URL: ${summarizeValues(jsHrefs)}.`,
      "Put the destination URL in href and attach JavaScript with an event listener.",
    ));
  }
  if (missingFragments.size > 0) {
    issues.push(makeIssue(
      "LINK_FRAGMENT_MISSING",
      "low",
      `${missingFragments.size} same-page anchor link(s) point to an id that is not in the HTML: ${summarizeValues(missingFragments)}.`,
      "Add the id to the target element or fix the link (unless JavaScript adds the id after load).",
    ));
  }
  if (httpLinks.size > 0) {
    issues.push(makeIssue(
      "INTERNAL_LINK_HTTP",
      "low",
      `${httpLinks.size} internal link(s) use http:// on this HTTPS page: ${summarizeValues(httpLinks)}.`,
      "Change the links to https:// or relative URLs.",
    ));
  }

  const relNofollowOnly = [...relNofollow].filter((url) => !followed.has(url)).sort();
  const nofollowLinks = context.pageNofollow
    ? [...new Set([...followed, ...relNofollow])].sort()
    : relNofollowOnly;
  return { issues, nofollowLinks, relNofollowLinks: relNofollowOnly };
}
