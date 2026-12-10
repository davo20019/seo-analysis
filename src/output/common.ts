import type { Assessment, Finding } from "../assess/index.js";
import { compareStrings } from "../assess/collect.js";
import type { IgnoreSummary } from "../cli/ignore.js";
import type { SiteReport } from "../types.js";

export const SCHEMA_VERSION = "1.0";

export interface ToolInfo {
  name: string;
  version: string;
}

/** Everything a renderer needs besides the reports. Keeps renders deterministic. */
export interface OutputContext {
  tool: ToolInfo;
  /** ISO timestamp; injected so renders are reproducible. */
  generatedAt: string;
  /** Options the run used (echoed in JSON output). */
  options: Record<string, unknown>;
}

/** A rendered site. `ignored` is set when ignore rules were in effect (report and assessment are already filtered). */
export interface OkSiteResult {
  url: string;
  report: SiteReport;
  assessment: Assessment;
  ignored?: IgnoreSummary | null;
}

export type SiteResult = OkSiteResult | { url: string; error: string };

export function isOk(r: SiteResult): r is OkSiteResult {
  return "report" in r;
}

/** Path + query relative to `origin`, or the full URL when it is on another origin. */
export function relativeTo(origin: string, url: string): string {
  try {
    const u = new URL(url);
    if (u.origin === origin) return `${u.pathname}${u.search}`;
  } catch {
    // fall through
  }
  return url;
}

export interface UrlBucket {
  /** Directory prefix ("/blog/") or full origin-less prefix; "" for other-origin URLs. */
  prefix: string;
  /** Remainders after the prefix (or full URLs when prefix is ""). */
  rest: string[];
}

/**
 * Groups URLs by directory so long lists stay compact without dropping any:
 * "/blog/a", "/blog/b" → { prefix: "/blog/", rest: ["a", "b"] }. Every input
 * URL appears exactly once.
 */
export function bucketUrls(origin: string, urls: string[]): UrlBucket[] {
  const map = new Map<string, string[]>();
  for (const url of [...new Set(urls)].sort(compareStrings)) {
    const rel = relativeTo(origin, url);
    let prefix: string;
    let rest: string;
    if (!rel.startsWith("/")) {
      prefix = "";
      rest = rel;
    } else {
      const q = rel.indexOf("?");
      const pathPart = q === -1 ? rel : rel.slice(0, q);
      const cut = pathPart.lastIndexOf("/") + 1;
      prefix = rel.slice(0, cut);
      rest = rel.slice(cut);
    }
    const list = map.get(prefix) ?? [];
    list.push(rest);
    map.set(prefix, list);
  }
  return [...map.entries()]
    .sort((a, b) => compareStrings(a[0], b[0]))
    .map(([prefix, rest]) => ({ prefix, rest }));
}

/** URLs affected by a site-wide finding beyond "all HTML pages minus exceptions". */
export function siteWideExtras(f: Finding, htmlPages: string[]): { otherMessages: Finding["messages"]; nonHtmlUrls: string[] } {
  if (!f.siteWide) return { otherMessages: f.messages, nonHtmlUrls: [] };
  const html = new Set(htmlPages);
  const main = f.messages.find((m) => m.message === f.siteWide!.message);
  const nonHtmlUrls = (main?.urls ?? []).filter((u) => !html.has(u));
  return { otherMessages: f.messages.filter((m) => m.message !== f.siteWide!.message), nonHtmlUrls };
}

export function yesNo(b: boolean): string {
  return b ? "yes" : "no";
}

/** One-line value safe for a `KEY value` line: newlines collapsed. */
export function oneLine(s: string): string {
  return s.replace(/\s*[\r\n]+\s*/g, " ").trim();
}

export function quoted(s: string): string {
  return JSON.stringify(oneLine(s));
}
