import type { CheerioAPI } from "cheerio";

import { countWords, mainContentRoot } from "../crawl/text.js";
import type { Issue } from "../types.js";
import type { JsonLdNode } from "./schema-checks.js";

/**
 * Page-level content checks for classic SEO and answer-engine readability
 * (spec 2026-12-08 v0.9, sections 2.1 and 2.2). They describe access,
 * eligibility and extractability; none of them predicts citations.
 */

// ---------------------------------------------------------------------------
// HTML_EXCEEDS_GOOGLEBOT_LIMIT
// https://developers.google.com/search/docs/crawling-indexing/googlebot
// ---------------------------------------------------------------------------

export const GOOGLEBOT_HTML_LIMIT = 2 * 1024 * 1024;
const NEAR_LIMIT = 1.5 * 1024 * 1024;

function utf8Offset(html: string, index: number): number {
  return Buffer.byteLength(html.slice(0, index));
}

/** `bytes` = decoded size as read; `truncated` = the read stopped at the body cap. */
export function checkHtmlSize(html: string, bytes: number, truncated: boolean): Issue[] {
  if (!truncated && bytes < NEAR_LIMIT) return [];
  const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (truncated || bytes > GOOGLEBOT_HTML_LIMIT) {
    const late: string[] = [];
    const markers: Array<[string, RegExp]> = [
      ["the canonical link", /<link\b[^>]*rel\s*=\s*["']?canonical/i],
      ["the first JSON-LD block", /<script\b[^>]*type\s*=\s*["']?application\/ld\+json/i],
      ["the end of <main>", /<\/main\s*>/i],
    ];
    for (const [label, re] of markers) {
      const match = re.exec(html);
      if (match && utf8Offset(html, match.index) > GOOGLEBOT_HTML_LIMIT) late.push(label);
    }
    return [{
      code: "HTML_EXCEEDS_GOOGLEBOT_LIMIT",
      severity: "high",
      message: `The HTML is ${truncated ? `over ${mb(bytes)} (read stopped at the cap)` : mb(bytes)} uncompressed. Googlebot reads only the first 2 MB, so anything after that is ignored${late.length > 0 ? `, including ${late.join(", ")}` : ""}.`,
      recommendation:
        "Move inline data (JSON blobs, SVG sprites, base64 images) out of the document, and put canonical, meta and JSON-LD early in <head>.",
    }];
  }
  return [{
    code: "HTML_EXCEEDS_GOOGLEBOT_LIMIT",
    severity: "low",
    message: `The HTML is ${mb(bytes)} uncompressed, close to the 2 MB Googlebot reads.`,
    recommendation:
      "Trim inline data (JSON blobs, SVG sprites, base64 images) and keep canonical, meta and JSON-LD early in <head>.",
  }];
}

// ---------------------------------------------------------------------------
// SOFT_404_CANDIDATE
// https://developers.google.com/crawling/docs/troubleshooting/http-status-codes
// ---------------------------------------------------------------------------

const NOT_FOUND_PATTERN = /\b(?:404|not found|page (?:does not|doesn't|doesn’t) exist|no longer available)\b/i;
const ARTICLE_TYPES = new Set([
  "Article", "BlogPosting", "NewsArticle", "TechArticle", "ScholarlyArticle", "AnalysisNewsArticle",
  "OpinionNewsArticle", "ReportageNewsArticle", "ReviewNewsArticle", "BackgroundNewsArticle", "LiveBlogPosting",
  "SatiricalArticle", "Report",
]);

export function checkSoft404Candidate(args: {
  status: number;
  title: string | null;
  h1s: string[];
  mainWordCount: number;
  schemaTypes: string[];
}): Issue[] {
  if (args.status !== 200) return [];
  if (args.mainWordCount >= 300) return [];
  if (args.schemaTypes.some((t) => ARTICLE_TYPES.has(t))) return [];
  const hit = [args.title ?? "", ...args.h1s].find((t) => NOT_FOUND_PATTERN.test(t));
  if (!hit) return [];
  return [{
    code: "SOFT_404_CANDIDATE",
    severity: "medium",
    message: `This page says "${hit.slice(0, 80)}" but returns HTTP 200. Search engines may classify it as a soft 404.`,
    recommendation: "Return a real 404 or 410 for missing content, or restore the content.",
  }];
}

// ---------------------------------------------------------------------------
// CONTENT_JS_DEPENDENT
// https://developers.google.com/search/docs/crawling-indexing/javascript/javascript-seo-basics
// https://vercel.com/blog/the-rise-of-the-ai-crawler (practitioner: AI crawlers don't run JS)
// ---------------------------------------------------------------------------

const JS_DEPENDENT_RECOMMENDATION =
  "Server-render or pre-render the main content. Google renders JavaScript, but GPTBot, ClaudeBot and PerplexityBot are reported not to, so AI search may not see content that only appears after JS runs.";

const MOUNT_NODES = ["#root", "#app", "#__next", "#__nuxt", "[data-reactroot]", "[ng-version]"];

/** Static (no --render) heuristic. `visibleWords` excludes noscript text. */
export function checkJsDependentStatic($: CheerioAPI, visibleWords: number): Issue[] {
  if (visibleWords >= 50) return [];
  const emptyMount = MOUNT_NODES.find((selector) => {
    const el = $(selector).first();
    return el.length > 0 && countWords(el.text()) < 5;
  });
  const externalScripts = $("script[src]").length;
  if (!emptyMount && externalScripts < 3) return [];
  return [{
    code: "CONTENT_JS_DEPENDENT",
    severity: "medium",
    message: `The server HTML has only ${visibleWords} visible word(s) and ${emptyMount ? `an empty app mount node (${emptyMount})` : `${externalScripts} external scripts`}, so the content probably appears only after JavaScript runs. Rerun with --render to confirm.`,
    recommendation: JS_DEPENDENT_RECOMMENDATION,
  }];
}

export interface ContentSnapshot {
  /** Main-content words (noscript excluded). */
  words: number;
  h1: boolean;
  internalLinks: number;
}

/** --render mode: compare the raw server HTML with the rendered DOM. */
export function checkJsDependentRendered(raw: ContentSnapshot, rendered: ContentSnapshot): Issue[] {
  if (rendered.words < 150) return [];
  const reasons: string[] = [];
  if (raw.words / rendered.words < 0.5) {
    reasons.push(`the server HTML has ${raw.words} of ${rendered.words} rendered words`);
  }
  if (!raw.h1 && rendered.h1) reasons.push("the H1 appears only after rendering");
  if (rendered.internalLinks > 0 && (rendered.internalLinks - raw.internalLinks) / rendered.internalLinks > 0.5) {
    reasons.push(`${rendered.internalLinks - raw.internalLinks} of ${rendered.internalLinks} internal links appear only after rendering`);
  }
  if (reasons.length === 0) return [];
  return [{
    code: "CONTENT_JS_DEPENDENT",
    severity: "high",
    message: `Most of this page's content appears only after JavaScript runs: ${reasons.join("; ")}.`,
    recommendation: JS_DEPENDENT_RECOMMENDATION,
  }];
}

// ---------------------------------------------------------------------------
// RENDER_SEO_TAGS_CHANGED (--render only)
// ---------------------------------------------------------------------------

export interface SeoTagSnapshot {
  title: string | null;
  canonical: string | null;
  robots: string | null;
  lang: string | null;
  hreflangCount: number;
}

export function seoTagSnapshot($: CheerioAPI, baseUrl: string): SeoTagSnapshot {
  const norm = (v: string | undefined | null) => v?.replace(/\s+/g, " ").trim() || null;
  const rawCanonical = $('link[rel="canonical" i]').first().attr("href");
  let canonical: string | null = null;
  if (rawCanonical?.trim()) {
    try {
      const u = new URL(rawCanonical.trim(), baseUrl);
      u.hash = "";
      canonical = u.toString();
    } catch {
      canonical = rawCanonical.trim();
    }
  }
  const robots = $('meta[name="robots" i], meta[name="googlebot" i]')
    .map((_, el) => ($(el).attr("content") ?? "").toLowerCase().split(/[\s,]+/).filter(Boolean))
    .get()
    .filter((d: string) => ["noindex", "nofollow", "none", "index", "follow"].includes(d));
  return {
    title: norm($("title").filter((_, el) => $(el).closest("svg, math").length === 0).first().text()),
    canonical,
    robots: robots.length > 0 ? [...new Set(robots)].sort().join(",") : null,
    lang: norm($("html").attr("lang"))?.toLowerCase() ?? null,
    hreflangCount: $('link[rel~="alternate" i][hreflang]').length,
  };
}

export function checkRenderSeoTagsChanged(raw: SeoTagSnapshot, rendered: SeoTagSnapshot): Issue[] {
  const changed: string[] = [];
  const show = (v: string | number | null) => (v === null ? "(none)" : `"${v}"`);
  let high = false;
  if (raw.robots !== rendered.robots) {
    changed.push(`robots meta ${show(raw.robots)} → ${show(rendered.robots)}`);
    high = true;
  }
  if (raw.canonical !== rendered.canonical) {
    changed.push(`canonical ${show(raw.canonical)} → ${show(rendered.canonical)}`);
    high = true;
  }
  if (raw.title !== rendered.title) changed.push(`title ${show(raw.title)} → ${show(rendered.title)}`);
  if (raw.lang !== rendered.lang) changed.push(`html lang ${show(raw.lang)} → ${show(rendered.lang)}`);
  if (raw.hreflangCount !== rendered.hreflangCount) {
    changed.push(`hreflang links ${raw.hreflangCount} → ${rendered.hreflangCount}`);
  }
  if (changed.length === 0) return [];
  return [{
    code: "RENDER_SEO_TAGS_CHANGED",
    severity: high ? "high" : "medium",
    message: `JavaScript changes SEO tags: ${changed.join("; ")}. Google may skip rendering when the raw HTML says noindex, and advises setting the canonical in HTML. Crawlers that don't render see only the raw value.`,
    recommendation: "Put the final values in the server HTML.",
  }];
}

// ---------------------------------------------------------------------------
// SCHEMA_DATE_INCONSISTENT
// https://developers.google.com/search/docs/appearance/publication-dates
// ---------------------------------------------------------------------------

const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;
const DAY_MS = 24 * 60 * 60 * 1000;

function dateOnly(value: string): number {
  return Date.parse(value.slice(0, 10) + "T00:00:00Z");
}

export function checkSchemaDates(nodes: JsonLdNode[], $: CheerioAPI, now: Date = new Date()): Issue[] {
  const problems: string[] = [];
  let onlyTimezone = true;
  const add = (p: string, tz = false) => {
    problems.push(p);
    if (!tz) onlyTimezone = false;
  };

  const articles = nodes.filter((n) => n.types.some((t) => ARTICLE_TYPES.has(t)));
  if (articles.length === 0) return [];
  const schemaDates: number[] = [];

  for (const { node } of articles) {
    const pub = typeof node.datePublished === "string" ? node.datePublished.trim() : null;
    const mod = typeof node.dateModified === "string" ? node.dateModified.trim() : null;
    const parsed: Record<string, number> = {};
    for (const [key, value] of [["datePublished", pub], ["dateModified", mod]] as const) {
      if (!value) continue;
      const t = Date.parse(value);
      if (Number.isNaN(t)) continue; // SCHEMA_ARTICLE_INVALID_DATE covers unparseable values
      const iso = ISO_DATE.exec(value);
      if (!iso) {
        add(`${key} "${value}" isn't ISO 8601`);
        continue;
      }
      parsed[key] = t;
      schemaDates.push(t);
      if (t - now.getTime() > DAY_MS) add(`${key} ${value} is in the future`);
      if (value.includes("T") && !iso[1]) add(`${key} ${value} has a time but no timezone`, true);
    }
    if (parsed.datePublished !== undefined && parsed.dateModified !== undefined && parsed.dateModified < parsed.datePublished - 60_000) {
      add(`dateModified (${mod}) is earlier than datePublished (${pub})`);
    }
  }

  // (d) the first visible <time datetime> in article/main (not in asides, comments or related lists)
  if (schemaDates.length > 0) {
    const visible = $("article time[datetime], main time[datetime]").filter((_, el) =>
      $(el).closest('aside, [class*="comment" i], [id*="comment" i], [class*="related" i], nav, footer').length === 0,
    ).first().attr("datetime")
      ?? $('meta[property="article:published_time"]').attr("content");
    const v = visible?.trim();
    const vt = v ? Date.parse(v) : NaN;
    if (v && !Number.isNaN(vt)) {
      const vDay = dateOnly(new Date(vt).toISOString());
      const matches = schemaDates.some((d) => Math.abs(dateOnly(new Date(d).toISOString()) - vDay) <= DAY_MS);
      if (!matches) add(`the visible date ${v} differs from the structured-data dates by more than a day`);
    }
  }

  if (problems.length === 0) return [];
  return [{
    code: "SCHEMA_DATE_INCONSISTENT",
    severity: onlyTimezone ? "low" : "medium",
    message: `Article dates are inconsistent: ${problems.slice(0, 3).join("; ")}${problems.length > 3 ? `; +${problems.length - 3} more` : ""}.`,
    recommendation:
      "Make visible and structured dates match, use ISO 8601 with a timezone, and only change dateModified when the content changed significantly.",
  }];
}

// ---------------------------------------------------------------------------
// Article-like pages: CONTENT_BYLINE_MISSING, CONTENT_DATE_MISSING
// https://developers.google.com/search/docs/fundamentals/creating-helpful-content
// ---------------------------------------------------------------------------

export interface ArticleContext {
  $: CheerioAPI;
  url: string;
  nodes: JsonLdNode[];
  /** Main-content text (mainContentText). */
  mainText: string;
}

const ARTICLE_PATH = /\/(?:blog|post|posts|news|article|articles)\/[^/]+/i;
const ARCHIVE_PATH = /\/(?:page\/\d+|tag|tags|category|categories|author|archive)(?:\/|$)/i;
const EVERGREEN_PATH = /^\/(?:about|contact|privacy|terms|legal|docs?|documentation|help|faq|pricing)(?:\/|$)/i;

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return "/";
  }
}

function hasArticleSchema(nodes: JsonLdNode[]): boolean {
  return nodes.some((n) => n.types.some((t) => ARTICLE_TYPES.has(t)));
}

export function isArticleLike(ctx: ArticleContext): boolean {
  if (hasArticleSchema(ctx.nodes)) return true;
  if (ctx.$('meta[property="og:type" i]').attr("content")?.trim().toLowerCase() === "article") return true;
  return ARTICLE_PATH.test(pathOf(ctx.url));
}

function isArchiveLike(ctx: ArticleContext): boolean {
  return ctx.$("article").length >= 5 || ARCHIVE_PATH.test(pathOf(ctx.url));
}

const BYLINE_CLASS = /\b(?:byline|author)\b/i;

export function checkByline(ctx: ArticleContext): Issue[] {
  if (!isArticleLike(ctx) || isArchiveLike(ctx)) return [];
  const { $ } = ctx;
  if (ctx.nodes.some((n) => n.node.author !== undefined && n.node.author !== null && n.node.author !== "")) return [];
  if ($('meta[name="author" i]').attr("content")?.trim()) return [];
  if ($('[rel~="author" i], [itemprop~="author" i]').length > 0) return [];
  const bylineElement = $("[class], [id]").toArray().some((el) => {
    const attribs = (el as unknown as { attribs?: Record<string, string> }).attribs ?? {};
    return BYLINE_CLASS.test(attribs.class ?? "") || BYLINE_CLASS.test(attribs.id ?? "");
  });
  if (bylineElement) return [];
  return [{
    code: "CONTENT_BYLINE_MISSING",
    severity: hasArticleSchema(ctx.nodes) ? "medium" : "low",
    message: "This article-like page has no author information (no visible byline, author meta, rel=author or schema author).",
    recommendation:
      "Add a visible byline that links to an author page. Google encourages accurate authorship information, and readers and AI systems use it to judge who stands behind the content.",
  }];
}

const MONTHS =
  "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?" +
  "|enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre" +
  "|janvier|février|fevrier|mars|avril|mai|juin|juillet|août|aout|septembre|octobre|novembre|décembre|decembre" +
  "|januar|februar|märz|maerz|juni|juli|oktober|dezember" +
  "|janeiro|fevereiro|março|marco|maio|junho|julho|setembro|outubro|novembro|dezembro";
const VISIBLE_DATE_PATTERNS = [
  /\b(?:19|20)\d{2}-\d{1,2}-\d{1,2}\b/,
  /\b\d{1,2}[./]\d{1,2}[./](?:19|20)?\d{2}\b/,
  new RegExp(`\\b(?:${MONTHS})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+(?:19|20)\\d{2}\\b`, "iu"),
  new RegExp(`\\b\\d{1,2}\\.?\\s+(?:de\\s+)?(?:${MONTHS})\\.?\\s+(?:de\\s+)?(?:19|20)\\d{2}\\b`, "iu"),
];

export function checkContentDate(ctx: ArticleContext): Issue[] {
  if (!isArticleLike(ctx) || isArchiveLike(ctx)) return [];
  if (EVERGREEN_PATH.test(pathOf(ctx.url)) && !hasArticleSchema(ctx.nodes)) return [];
  const { $ } = ctx;
  if (ctx.nodes.some((n) => n.node.datePublished || n.node.dateModified)) return [];
  if ($("time").length > 0) return [];
  if ($('meta[property="article:published_time" i], meta[property="article:modified_time" i]').attr("content")?.trim()) return [];
  const head = ctx.mainText.slice(0, Math.max(200, Math.ceil(ctx.mainText.length * 0.3)));
  if (VISIBLE_DATE_PATTERNS.some((re) => re.test(head))) return [];
  // Pages that declare Article/BlogPosting/NewsArticle schema claim to be dated
  // articles; og:type=article or a /blog/ path alone is a weak signal, often
  // set on evergreen lesson or landing pages, so those get low severity.
  return [{
    code: "CONTENT_DATE_MISSING",
    severity: hasArticleSchema(ctx.nodes) ? "medium" : "low",
    message: hasArticleSchema(ctx.nodes)
      ? "This page declares Article schema but shows no published or updated date (none visible near the top, no <time>, no article date meta, no schema date)."
      : "This article-like page (og:type=article or a blog/news URL) shows no published or updated date. Ignore if it is evergreen content.",
    recommendation:
      "Show a visible, labeled published or updated date and mirror it in datePublished and dateModified. Studies report that AI assistants, ChatGPT especially, favor fresher content.",
  }];
}

// ---------------------------------------------------------------------------
// CONTENT_STRUCTURE_FLAT
// ---------------------------------------------------------------------------

const LEGAL_PATH = /\/(?:terms|tos|privacy|legal|cookie|cookies|imprint|impressum|disclaimer)(?:[-_/.]|$)/i;

export function checkStructureFlat($: CheerioAPI, mainWordCount: number, url: string): Issue[] {
  if (mainWordCount < 800) return [];
  if (LEGAL_PATH.test(pathOf(url))) return [];
  const root = mainContentRoot($);
  if (!root) return [];
  const main = $(root as never);
  const subheadings = main.find("h2, h3").length;
  const lists = main.find("ul, ol, table, dl").length;
  if (subheadings >= 2 || lists > 0) return [];
  const codeWords = countWords(main.find("pre, code").text());
  if (codeWords / mainWordCount > 0.5) return [];
  return [{
    code: "CONTENT_STRUCTURE_FLAT",
    severity: "low",
    message: `${mainWordCount} words of main content with ${subheadings} subheading(s) and no lists or tables.`,
    recommendation:
      "Break long text into descriptive sections, with lists or tables where they fit. Microsoft recommends headings, lists and tables so content can be reused in AI answers; Google says no special chunking is needed, so treat this as a readability fix.",
  }];
}

// ---------------------------------------------------------------------------
// AI_DATA_NOSNIPPET_BROAD
// https://developers.google.com/search/docs/fundamentals/gen-ai-controls
// https://developers.google.com/search/docs/crawling-indexing/robots-meta-tag#data-nosnippet-attr
// ---------------------------------------------------------------------------

const NOSNIPPET_ELEMENTS = new Set(["span", "div", "section"]);

export function checkDataNosnippet($: CheerioAPI, mainText: string): Issue[] {
  const marked = $("[data-nosnippet]");
  if (marked.length === 0) return [];
  const problems: string[] = [];
  const unsupported = [...new Set(marked.toArray()
    .map((el) => (el as unknown as { name?: string }).name?.toLowerCase() ?? "")
    .filter((name) => name && !NOSNIPPET_ELEMENTS.has(name)))];
  if (unsupported.length > 0) {
    problems.push(`data-nosnippet is on <${unsupported.join(">, <")}>, but Google supports it only on span, div and section`);
  }
  const mainWords = countWords(mainText);
  if (mainWords >= 100) {
    // Outermost marked elements only, so nested ones aren't counted twice.
    const outer = marked.filter((_, el) => $(el).parents("[data-nosnippet]").length === 0);
    const hidden = countWords(outer.map((_, el) => $(el).text()).get().join(" "));
    if (hidden / mainWords >= 0.5) {
      problems.push(`about ${Math.min(100, Math.round((hidden / mainWords) * 100))}% of the main text is inside data-nosnippet, so it's excluded from snippets and AI answers`);
    }
  }
  if (problems.length === 0) return [];
  return [{
    code: "AI_DATA_NOSNIPPET_BROAD",
    severity: "low",
    message: `${problems.join("; ")}.`,
    recommendation:
      "Limit data-nosnippet to the specific passages you want excluded, and put it on span, div or section elements.",
  }];
}
