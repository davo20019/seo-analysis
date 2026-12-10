import type { Issue } from "../types.js";

/**
 * robots.txt syntax lint (RFC 9309 and Google's robots.txt spec):
 * https://developers.google.com/search/docs/crawling-indexing/robots/robots_txt
 * https://www.rfc-editor.org/rfc/rfc9309
 *
 * Parsers ignore invalid lines, so a misspelled field or a rule outside a
 * group silently doesn't apply. A UTF-8 BOM is tolerated (Google and RFC 9309
 * parsers skip it).
 */

/** Fields Google supports. */
const GOOGLE_FIELDS = new Set(["user-agent", "allow", "disallow", "sitemap"]);
/**
 * Other fields in real use that some crawler reads (Bing/Yandex, AIPREF,
 * Content Signals, RSL). Not flagged as unknown.
 */
const OTHER_KNOWN_FIELDS = new Set([
  "crawl-delay",
  "host",
  "clean-param",
  "request-rate",
  "visit-time",
  "content-signal",
  "content-usage",
  "license",
]);
/** Index-control fields Google dropped in 2019. */
const UNSUPPORTED_INDEX_FIELDS = new Set(["noindex", "nofollow", "noarchive"]);
/** Misspellings Google's open-source parser accepts; RFC 9309 parsers don't. */
const GOOGLE_TOLERATED_TYPOS: Record<string, string> = {
  useragent: "User-agent",
  "user agent": "User-agent",
  dissallow: "Disallow",
  dissalow: "Disallow",
  disalow: "Disallow",
  diasllow: "Disallow",
  disallaw: "Disallow",
  "site-map": "Sitemap",
};

const MAX_EXAMPLES = 4;

function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j += 1) dp[0][j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return dp[a.length][b.length];
}

/** The rule field a misspelled key most likely meant, if close enough. */
function nearRuleField(key: string): "Allow" | "Disallow" | "User-agent" | null {
  const compact = key.replace(/[\s_]/g, "-");
  if (editDistance(compact, "disallow") <= 2) return "Disallow";
  if (compact.length >= 4 && editDistance(compact, "allow") <= 1) return "Allow";
  if (editDistance(compact, "user-agent") <= 2) return "User-agent";
  return null;
}

/** True when a body served as robots.txt is an HTML document. */
export function looksLikeHtmlDocument(text: string): boolean {
  const head = text.replace(/^﻿/, "").trimStart().slice(0, 1024).toLowerCase();
  if (!head.startsWith("<")) return false;
  return /^<!doctype\s+html|^<html[\s>]|^<head[\s>]|^<body[\s>]/.test(head) || (/<html[\s>]/.test(head) && /<(head|body|meta|title)[\s>]/.test(head));
}

/** `License:` values (RSL, https://rslstandard.org) declared in robots.txt. */
export function extractRobotsLicenses(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.replace(/^﻿/, "").split(/\r\n|\r|\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const match = /^license\s*:\s*(\S.*)$/i.exec(line);
    if (match && !out.includes(match[1].trim())) out.push(match[1].trim());
  }
  return out;
}

function quote(lineNo: number, line: string): string {
  const shown = line.length > 80 ? `${line.slice(0, 77)}...` : line;
  return `line ${lineNo} \`${shown}\``;
}

/**
 * Lints robots.txt text. `contentType` is the response Content-Type, used only
 * to confirm an HTML body.
 */
export function lintRobotsTxt(text: string, contentType: string | null = null): Issue[] {
  if (looksLikeHtmlDocument(text) || (contentType && /text\/html/i.test(contentType) && /<html[\s>]/i.test(text.slice(0, 4096)))) {
    return [{
      code: "ROBOTS_TXT_NOT_TEXT",
      severity: "medium",
      message: `/robots.txt returns an HTML page${contentType ? ` (${contentType.split(";")[0].trim()})` : ""} instead of plain-text rules, so crawlers find no valid rules or Sitemap lines in it.`,
      recommendation: "Serve a plain-text robots.txt at /robots.txt, or return 404 if you don't want one.",
    }];
  }

  const invalid: string[] = [];
  let lostRule = false;
  const noindexLines: string[] = [];
  const crawlDelayLines: string[] = [];
  let seenUserAgent = false;

  const lines = text.replace(/^﻿/, "").split(/\r\n|\r|\n/);
  lines.forEach((raw, index) => {
    const lineNo = index + 1;
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) return;
    const colon = line.indexOf(":");
    if (colon < 0) {
      const first = line.split(/\s+/)[0].toLowerCase();
      const isRule = first === "allow" || first === "disallow" || nearRuleField(first) === "Disallow" || nearRuleField(first) === "Allow";
      if (isRule) lostRule = true;
      invalid.push(`${quote(lineNo, line)} has no colon`);
      return;
    }
    const key = line.slice(0, colon).trim().toLowerCase();

    if (key === "user-agent") {
      seenUserAgent = true;
      return;
    }
    if (key === "allow" || key === "disallow") {
      if (!seenUserAgent) {
        lostRule = true;
        invalid.push(`${quote(lineNo, line)} comes before any User-agent line`);
      }
      return;
    }
    if (GOOGLE_FIELDS.has(key)) return;
    if (key === "crawl-delay") {
      crawlDelayLines.push(quote(lineNo, line));
      return;
    }
    if (OTHER_KNOWN_FIELDS.has(key)) return;
    if (UNSUPPORTED_INDEX_FIELDS.has(key)) {
      noindexLines.push(quote(lineNo, line));
      return;
    }
    const tolerated = GOOGLE_TOLERATED_TYPOS[key];
    if (tolerated) {
      if (tolerated === "User-agent") seenUserAgent = true;
      invalid.push(`${quote(lineNo, line)} misspells \`${tolerated}\` (Google accepts this spelling; other crawlers ignore the line)`);
      return;
    }
    const near = nearRuleField(key);
    if (near === "Allow" || near === "Disallow") lostRule = true;
    if (near === "User-agent") seenUserAgent = true;
    invalid.push(near ? `${quote(lineNo, line)} looks like a misspelled \`${near}\`` : `${quote(lineNo, line)} has an unknown field \`${key}\``);
  });

  const issues: Issue[] = [];
  if (invalid.length > 0) {
    const shown = invalid.slice(0, MAX_EXAMPLES).join("; ");
    issues.push({
      code: "ROBOTS_TXT_INVALID_LINES",
      severity: lostRule ? "medium" : "low",
      message: `robots.txt has ${invalid.length} invalid line(s) that parsers ignore${lostRule ? ", including Allow/Disallow rules that therefore don't apply" : ""}: ${shown}${invalid.length > MAX_EXAMPLES ? `; +${invalid.length - MAX_EXAMPLES} more` : ""}.`,
      recommendation: "Use `Field: value` lines with the fields User-agent, Allow, Disallow and Sitemap, and put every Allow/Disallow under a User-agent line.",
    });
  }
  if (noindexLines.length > 0) {
    issues.push({
      code: "ROBOTS_TXT_NOINDEX_RULE",
      severity: "low",
      message: `robots.txt uses index-control lines Google stopped supporting in 2019: ${noindexLines.slice(0, MAX_EXAMPLES).join("; ")}${noindexLines.length > MAX_EXAMPLES ? `; +${noindexLines.length - MAX_EXAMPLES} more` : ""}. Those URLs can still be indexed.`,
      recommendation: "Use a robots meta tag or X-Robots-Tag header with noindex on the pages instead, and leave them crawlable so the tag can be seen.",
    });
  }
  if (crawlDelayLines.length > 0) {
    issues.push({
      code: "ROBOTS_TXT_CRAWL_DELAY",
      severity: "info",
      message: `robots.txt sets crawl-delay (${crawlDelayLines.slice(0, 2).join("; ")}${crawlDelayLines.length > 2 ? `; +${crawlDelayLines.length - 2} more` : ""}). Google ignores it; Bing and some other crawlers honor it.`,
      recommendation: "Fine to keep for other crawlers. Googlebot slows down on its own when the server returns 503 or 429.",
    });
  }
  return issues;
}
