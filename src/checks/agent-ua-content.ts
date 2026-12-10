import { load } from "cheerio";
import type { Issue } from "../types.js";

/**
 * AGENT_UA_CONTENT_DIFFERS: reuses the opt-in `--probe-ai-user-agents`
 * responses (no extra requests). A page served to an AI crawler user agent
 * that loses most of the text, has different text, a different title or a
 * different canonical than the same URL requested normally. Pages whose normal
 * response has under MIN_WORDS words are skipped, so a prerendered snapshot
 * served to bots in place of a client-rendered shell is never flagged.
 */

interface ProbeLikeResponse {
  status: number;
  headers: Record<string, string>;
  text: string;
  finalUrl?: string;
}

export interface UaResponsePair {
  token: string;
  url: string;
  baseline: ProbeLikeResponse;
  bot: ProbeLikeResponse;
}

const MIN_WORDS = 100;
/** The AI-UA response has less than this share of the normal response's words. */
const TEXT_LOSS_RATIO = 0.5;
/** Word-set Jaccard similarity below this counts as different text. */
const MIN_SIMILARITY = 0.5;

interface Snapshot {
  title: string;
  canonical: string | null;
  words: string[];
}

function contentType(r: ProbeLikeResponse): string {
  for (const [k, v] of Object.entries(r.headers)) if (k.toLowerCase() === "content-type") return v;
  return "";
}

function isHtml(r: ProbeLikeResponse): boolean {
  const ct = contentType(r);
  if (ct) return /text\/html|application\/xhtml\+xml/i.test(ct);
  return /<html[\s>]|<!doctype html/i.test(r.text.slice(0, 2000));
}

function snapshot(r: ProbeLikeResponse, url: string): Snapshot {
  const $ = load(r.text);
  const title = $("head title").first().text().replace(/\s+/g, " ").trim().toLowerCase();
  let canonical: string | null = null;
  const href = $('link[rel~="canonical" i][href]').first().attr("href");
  if (href) {
    try {
      const u = new URL(href.trim(), r.finalUrl ?? url);
      u.hash = "";
      canonical = u.href.replace(/\/$/, "");
    } catch {
      canonical = null;
    }
  }
  $("script, style, noscript, template, svg, head").remove();
  const root = $("main").first().length > 0 ? $("main").first() : $("body");
  const words = root.text().toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 0).slice(0, 5000);
  return { title, canonical, words };
}

function jaccard(a: string[], b: string[]): number {
  const sa = new Set(a);
  const sb = new Set(b);
  let inter = 0;
  for (const w of sa) if (sb.has(w)) inter += 1;
  const union = sa.size + sb.size - inter;
  return union === 0 ? 1 : inter / union;
}

/** Differences between the normal and the AI-UA response for one URL, or [] when they match. */
export function compareUaResponses(pair: UaResponsePair): string[] {
  if (!isHtml(pair.baseline) || !isHtml(pair.bot)) return [];
  const base = snapshot(pair.baseline, pair.url);
  if (base.words.length < MIN_WORDS) return [];
  const bot = snapshot(pair.bot, pair.url);
  const diffs: string[] = [];
  if (bot.words.length < base.words.length * TEXT_LOSS_RATIO) {
    diffs.push(`${base.words.length} words normally, ${bot.words.length} for the AI user agent`);
  } else if (jaccard(base.words, bot.words) < MIN_SIMILARITY) {
    diffs.push("the main text is mostly different");
  }
  if (base.title && bot.title && base.title !== bot.title) {
    diffs.push(`title "${bot.title.slice(0, 80)}" instead of "${base.title.slice(0, 80)}"`);
  }
  if (base.canonical && bot.canonical && base.canonical !== bot.canonical) {
    diffs.push(`canonical ${bot.canonical} instead of ${base.canonical}`);
  }
  return diffs;
}

export function checkUaContentDiffers(pairs: UaResponsePair[]): Issue[] {
  const hits: Array<{ token: string; url: string; diffs: string[] }> = [];
  for (const pair of pairs) {
    const diffs = compareUaResponses(pair);
    if (diffs.length > 0) hits.push({ token: pair.token, url: pair.url, diffs });
  }
  if (hits.length === 0) return [];
  const bots = [...new Set(hits.map((h) => h.token))];
  const examples = hits.slice(0, 4).map((h) => `${h.token} on ${h.url}: ${h.diffs.join("; ")}`);
  return [{
    code: "AGENT_UA_CONTENT_DIFFERS",
    severity: "medium",
    message: `Probable: requests sent with AI crawler user agents (${bots.join(", ")}) got different content than a normal request for the same URL: ${examples.join(". ")}. These requests came from an unverified IP and were compared with one normal request made with the crawl's user agent, so check whether verified bot traffic sees the same.`,
    recommendation:
      "Serve AI crawlers the same main content, title and canonical that users get. If the difference is a bot-protection or paywall page, allow verified AI crawlers or mark paywalled content with structured data instead of swapping it out.",
  }];
}
