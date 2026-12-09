import { load } from "cheerio";
import type { AgentLlmsTxtAnalysis, Issue } from "../types.js";
import { headerValue, mapLimit, safeFetch, type ProbeFetcher } from "./agent-probes.js";

const LINK_PATTERN = /\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;

/** llms.txt structure (spec v2.1: only the H1 is required). */
export function evaluateLlmsTxt(text: string): AgentLlmsTxtAnalysis {
  const byteSize = Buffer.byteLength(text, "utf8");
  const hasH1 = /^\s*#\s+\S/m.test(text);
  const sectionCount = (text.match(/^\s*##\s+\S/gm) ?? []).length;
  const linkCount = (text.match(/\[[^\]]+\]\(([^)]+)\)/g) ?? []).length;
  const hasBlockquoteSummary = /^\s*>\s*\S/m.test(text);
  const base = text.match(/^[\s>*-]*\**Base URL\**\s*:\s*\**\s*<?([^\s>*]+)>?/im);
  return { hasH1, sectionCount, linkCount, byteSize, hasBlockquoteSummary, baseUrl: base ? base[1] : null };
}

/** Absolute http(s) URLs linked from llms.txt, resolved against `Base URL:` or the origin. */
export function extractLlmsTxtLinks(text: string, origin: string, baseUrl?: string | null): string[] {
  let base = origin;
  if (baseUrl) {
    try {
      base = new URL(baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`, origin).href;
    } catch {
      base = origin;
    }
  }
  const out: string[] = [];
  for (const m of text.matchAll(LINK_PATTERN)) {
    try {
      const url = new URL(m[1], base);
      if (url.protocol !== "http:" && url.protocol !== "https:") continue;
      url.hash = "";
      if (!out.includes(url.href)) out.push(url.href);
    } catch {
      // skip malformed links
    }
  }
  return out;
}

const HTML_TYPE = /text\/html|application\/xhtml\+xml/i;
const MARKDOWN_TYPE = /text\/markdown|text\/x-markdown|application\/markdown/i;

function hasNoindexToken(value: string | null): boolean {
  if (!value) return false;
  return value
    .split(",")
    .map((part) => part.replace(/^[^:]*:\s*(?=\w)/, "").trim().toLowerCase())
    .some((d) => d === "noindex" || d === "none");
}

function metaNoindex(html: string): boolean {
  const $ = load(html);
  let found = false;
  $("meta[name]").each((_, el) => {
    const name = ($(el).attr("name") ?? "").toLowerCase();
    if (name === "robots" || name === "googlebot") {
      if (hasNoindexToken($(el).attr("content") ?? "")) found = true;
    }
  });
  return found;
}

function isRoot(u: string): boolean {
  try {
    const url = new URL(u);
    return (url.pathname === "/" || url.pathname === "") && !url.search;
  } catch {
    return false;
  }
}

/** What the crawl already learned about a URL, so llms.txt links to crawled pages cost no requests. */
export interface KnownPage {
  status: number;
  finalUrl: string;
  contentType: string | null;
  noindex: "meta" | "header" | null;
}

function reasonFromKnown(link: string, k: KnownPage): string | null {
  if (k.status >= 400) return `returns ${k.status}`;
  if (k.status < 200 || k.status >= 300) return null;
  if (k.contentType && MARKDOWN_TYPE.test(k.contentType)) return null;
  if (k.finalUrl !== link && isRoot(k.finalUrl) && !isRoot(link)) return `redirects to the homepage (${k.finalUrl})`;
  if (k.noindex === "header") return "is noindex (X-Robots-Tag)";
  if (k.noindex === "meta") return "is noindex (meta robots)";
  return null;
}

async function checkLink(link: string, fetcher: ProbeFetcher, known?: Map<string, KnownPage>): Promise<string | null> {
  const k = known?.get(link);
  if (k) return reasonFromKnown(link, k);
  let res = await safeFetch(fetcher, link, { method: "HEAD" });
  let usedGet = false;
  if (!res || res.status === 405 || res.status === 501) {
    res = await safeFetch(fetcher, link, { method: "GET" });
    usedGet = true;
  }
  if (!res) return null; // network failure or probe budget: unknown, not broken
  if (res.status >= 400) return `returns ${res.status}`;
  if (res.status < 200 || res.status >= 300) return null;

  const ct = headerValue(res.headers, "content-type");
  if (ct && MARKDOWN_TYPE.test(ct)) return null;

  const finalUrl = res.finalUrl ?? link;
  if (finalUrl !== link && isRoot(finalUrl) && !isRoot(link)) return `redirects to the homepage (${finalUrl})`;

  if (hasNoindexToken(headerValue(res.headers, "x-robots-tag"))) return "is noindex (X-Robots-Tag)";
  if (ct && HTML_TYPE.test(ct)) {
    let body = usedGet ? res.text : "";
    if (!usedGet) {
      const page = await safeFetch(fetcher, link, { method: "GET" });
      body = page && page.status >= 200 && page.status < 300 ? page.text : "";
    }
    if (body && metaNoindex(body)) return "is noindex (meta robots)";
  }
  return null;
}

/**
 * AGENT_LLMSTXT_LINKS_BROKEN: checks up to `max` llms.txt links (HEAD, GET
 * fallback) for 4xx/5xx, redirects to the homepage, and noindex targets.
 */
export async function checkLlmsTxtLinks(
  links: string[],
  fetcher: ProbeFetcher,
  max = 10,
  known?: Map<string, KnownPage>,
): Promise<Issue[]> {
  const targets = links.slice(0, max);
  // One link at a time: the fetcher shares a request budget, and checking in
  // parallel would let timing decide which links get checked when it runs low.
  const results = await mapLimit(targets, 1, (link) => checkLink(link, fetcher, known));
  const broken = targets.map((link, i) => ({ link, reason: results[i] })).filter((r) => r.reason !== null);
  if (broken.length === 0) return [];
  const listed = broken.slice(0, 5).map((b) => `${b.link} ${b.reason}`);
  const more = broken.length > 5 ? `; and ${broken.length - 5} more` : "";
  return [{
    code: "AGENT_LLMSTXT_LINKS_BROKEN",
    severity: "low",
    message: `llms.txt links to ${broken.length} broken or non-indexable URL(s) (of ${targets.length} checked): ${listed.join("; ")}${more}.`,
    recommendation: "Fix or remove these links. Agents that use llms.txt will hit dead ends.",
  }];
}
