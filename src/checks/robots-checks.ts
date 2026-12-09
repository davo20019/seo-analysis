import type { Issue } from "../types.js";

export type RobotsRule = { type: "allow" | "disallow"; path: string };

/** Legacy flattened view: lower-cased user-agent token -> merged rules. */
export type RobotsRules = Record<string, RobotsRule[]>;

export interface RobotsGroup {
  /** Lower-cased user-agent values as written in the file (e.g. "googlebot", "*"). */
  userAgents: string[];
  rules: RobotsRule[];
}

export interface ParsedRobotsTxt {
  groups: RobotsGroup[];
  sitemaps: string[];
}

/**
 * RFC 9309 robots.txt parser.
 *
 * - Consecutive `User-agent` lines share one group.
 * - A `User-agent` line that follows rules starts a new group.
 * - Blank lines and comments do not end a group.
 * - `Sitemap` lines are global and collected separately.
 */
export function parseRobotsTxt(text: string): ParsedRobotsTxt {
  const groups: RobotsGroup[] = [];
  const sitemaps: string[] = [];
  let current: RobotsGroup | null = null;
  let currentHasRules = false;

  const lines = text.replace(/^﻿/, "").split(/\r\n|\r|\n/);
  for (const rawLine of lines) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    if (key === "user-agent") {
      const ua = value.toLowerCase();
      if (!current || currentHasRules) {
        current = { userAgents: [], rules: [] };
        groups.push(current);
        currentHasRules = false;
      }
      if (ua && !current.userAgents.includes(ua)) current.userAgents.push(ua);
      continue;
    }

    if (key === "allow" || key === "disallow") {
      if (!current) continue;
      current.rules.push({ type: key, path: value });
      currentHasRules = true;
      continue;
    }

    if (key === "sitemap" && value) {
      if (!sitemaps.includes(value)) sitemaps.push(value);
    }
  }

  return { groups, sitemaps };
}

/** Builds the legacy record view (agent -> merged rules) from parsed groups. */
export function groupsToRules(groups: RobotsGroup[]): RobotsRules {
  const rules: RobotsRules = {};
  for (const group of groups) {
    for (const ua of group.userAgents) {
      if (!rules[ua]) rules[ua] = [];
      rules[ua].push(...group.rules);
    }
  }
  return rules;
}

function rulesToGroups(rules: RobotsRules): RobotsGroup[] {
  return Object.entries(rules).map(([ua, list]) => ({
    userAgents: [ua.toLowerCase()],
    rules: list ?? [],
  }));
}

export function parseRobotsRules(text: string): RobotsRules {
  return groupsToRules(parseRobotsTxt(text).groups);
}

const GENERIC_BROWSER_TOKENS = new Set([
  "mozilla",
  "applewebkit",
  "chrome",
  "chromium",
  "safari",
  "gecko",
  "firefox",
  "version",
  "khtml",
  "edg",
  "edge",
  "opr",
  "mobile",
]);

function productToken(value: string): string {
  const match = value.trim().toLowerCase().match(/^[a-z0-9_-]+/);
  return match ? match[0] : value.trim().toLowerCase();
}

/**
 * Product tokens a crawler identifies with. A bare token ("Googlebot") or a
 * token/version pair maps to itself; a full browser-style UA string yields its
 * non-generic product tokens (e.g. "Googlebot" out of a compatible string).
 */
function crawlerTokens(userAgent: string): string[] {
  const ua = userAgent.trim().toLowerCase();
  if (!ua) return [];
  if (/^[a-z0-9_-]+(?:\/\S*)?$/.test(ua)) return [productToken(ua)];
  const tokens = new Set<string>();
  for (const match of ua.matchAll(/([a-z][a-z0-9_-]*)\/[\w.]+/g)) {
    if (!GENERIC_BROWSER_TOKENS.has(match[1])) tokens.add(match[1]);
  }
  return [...tokens];
}

/**
 * AIPREF training-preference token. It only obeys a group naming it and never
 * inherits `User-agent: *` (draft-kelley-aipref-training-preference-signal).
 */
const NO_WILDCARD_FALLBACK_TOKENS = new Set(["__usage_ai-training"]);

function selectGroups(
  groups: RobotsGroup[],
  userAgent: string,
): { kind: "specific" | "wildcard" | "none"; groups: RobotsGroup[] } {
  const tokens = new Set(crawlerTokens(userAgent));
  const specific = groups.filter((group) =>
    group.userAgents.some((ua) => ua !== "*" && tokens.has(productToken(ua)))
  );
  if (specific.length > 0) return { kind: "specific", groups: specific };
  if ([...tokens].some((t) => NO_WILDCARD_FALLBACK_TOKENS.has(t))) return { kind: "none", groups: [] };
  const wildcard = groups.filter((group) => group.userAgents.includes("*"));
  return wildcard.length > 0 ? { kind: "wildcard", groups: wildcard } : { kind: "none", groups: [] };
}

function selectRules(groups: RobotsGroup[], userAgent: string): RobotsRule[] | null {
  const chosen = selectGroups(groups, userAgent);
  if (chosen.kind === "none") return null;
  return chosen.groups.flatMap((group) => group.rules);
}

/** Which group decides access for a crawler: its own named group, `*`, or none. */
export function robotsGroupKind(groups: RobotsGroup[], userAgent: string): "specific" | "wildcard" | "none" {
  return selectGroups(groups, userAgent).kind;
}

const UNRESERVED = /[A-Za-z0-9\-._~]/;

/** Percent-encoding normalization: decode unreserved, upper-case hex, encode non-ASCII. */
export function normalizeRobotsPath(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const char = value[i];
    if (char === "%" && /^[0-9a-fA-F]{2}$/.test(value.slice(i + 1, i + 3))) {
      const byte = parseInt(value.slice(i + 1, i + 3), 16);
      const decoded = String.fromCharCode(byte);
      out += byte < 0x80 && UNRESERVED.test(decoded)
        ? decoded
        : `%${value.slice(i + 1, i + 3).toUpperCase()}`;
      i += 2;
      continue;
    }
    const code = char.charCodeAt(0);
    if (code > 0x7e || code < 0x21) {
      // Handle surrogate pairs as a single code point.
      const codePoint = value.codePointAt(i) ?? code;
      const encoded = encodeURIComponent(String.fromCodePoint(codePoint));
      out += encoded;
      if (codePoint > 0xffff) i += 1;
      continue;
    }
    out += char;
  }
  return out;
}

const patternCache = new Map<string, RegExp>();

function compilePattern(pattern: string): RegExp {
  const cached = patternCache.get(pattern);
  if (cached) return cached;
  const anchored = pattern.endsWith("$");
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const source = body
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  const regex = new RegExp(`^${source}${anchored ? "$" : ""}`);
  if (patternCache.size > 2000) patternCache.clear();
  patternCache.set(pattern, regex);
  return regex;
}

/**
 * RFC 9309 access check. `urlPathAndQuery` is the path plus optional query
 * (e.g. "/search?q=x"); full URLs are accepted too.
 */
export function isAllowed(groups: RobotsGroup[], userAgent: string, urlPathAndQuery: string): boolean {
  let target = urlPathAndQuery;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(target)) {
    const parsed = new URL(target);
    target = `${parsed.pathname}${parsed.search}`;
  }
  if (!target.startsWith("/")) target = `/${target}`;
  const path = normalizeRobotsPath(target);
  if (path === "/robots.txt") return true;

  const rules = selectRules(groups, userAgent);
  if (!rules) return true;

  let best: { type: RobotsRule["type"]; length: number } | null = null;
  for (const rule of rules) {
    if (!rule.path) continue;
    const pattern = normalizeRobotsPath(rule.path);
    if (!compilePattern(pattern).test(path)) continue;
    const length = pattern.length;
    if (
      !best ||
      length > best.length ||
      (length === best.length && rule.type === "allow" && best.type === "disallow")
    ) {
      best = { type: rule.type, length };
    }
  }
  return !best || best.type === "allow";
}

/** Legacy API over the flattened record view. */
export function isUrlAllowed(
  url: string,
  userAgent: string,
  rules: RobotsRules,
): boolean {
  return isAllowed(rulesToGroups(rules), userAgent, url);
}

export function checkUrlAgainstRobots(
  url: string,
  userAgent: string,
  rules: RobotsRules | RobotsGroup[],
): Issue[] {
  const groups = Array.isArray(rules) ? rules : rulesToGroups(rules);
  if (groups.length === 0) return [];
  if (isAllowed(groups, userAgent, url)) return [];
  return [{
    code: "ROBOTS_DISALLOWS_URL",
    severity: "high",
    message: `robots.txt disallows this URL for user-agent "${userAgent}" — it will not be crawled by compliant bots.`,
    recommendation: "If the page should be indexed, update robots.txt to allow this path.",
  }];
}
