import type {
  AgentBotPolicy,
  AgentContentSignals,
  AgentContentSignalValue,
  AgentContentUsage,
  Issue,
} from "../types.js";
import {
  isAllowed,
  parseRobotsTxt,
  robotsGroupKind,
  type RobotsGroup,
  type RobotsRules,
} from "./robots-checks.js";
import { AI_SEARCH_TOKENS, AI_USER_AGENTS, aiUserAgent } from "./agent-user-agents.js";

export function toRobotsGroups(robots: string | RobotsGroup[] | RobotsRules): RobotsGroup[] {
  if (typeof robots === "string") return parseRobotsTxt(robots).groups;
  if (Array.isArray(robots)) return robots;
  return Object.entries(robots).map(([ua, rules]) => ({ userAgents: [ua.toLowerCase()], rules: rules ?? [] }));
}

function sameOriginPaths(origin: string, urls: string[]): string[] {
  const out: string[] = [];
  for (const u of urls) {
    try {
      const url = new URL(u, origin);
      if (url.origin !== origin) continue;
      const p = url.pathname + url.search;
      if (p !== "/" && !out.includes(p)) out.push(p);
    } catch {
      // skip malformed URLs
    }
  }
  return out;
}

/**
 * The robots.txt group that decides access for `token`: its own group, else
 * the group of the vendor-documented fallback token (Applebot follows
 * Googlebot when it isn't named, per Apple), else `*`.
 * https://support.apple.com/en-us/119829
 */
export function resolveRobotsAgent(
  groups: RobotsGroup[],
  token: string,
): { token: string; kind: "specific" | "fallback" | "wildcard" | "none" } {
  const own = robotsGroupKind(groups, token);
  if (own === "specific") return { token, kind: own };
  const fallback = aiUserAgent(token)?.fallbackToken;
  if (fallback && robotsGroupKind(groups, fallback) === "specific") return { token: fallback, kind: "fallback" };
  return { token, kind: own };
}

/**
 * AI bots named by more than one robots.txt group whose rules disagree at `/`
 * on their own. RFC 9309 merges such groups (and the less restrictive rule
 * wins a tie), which often hides a block the owner thinks is in force, e.g. a
 * CDN-managed `Disallow: /` group cancelled by a later `Allow: /` group.
 */
export function mergedAiGroupConflicts(groups: RobotsGroup[]): Array<{ token: string; groups: number; allowed: boolean }> {
  const out: Array<{ token: string; groups: number; allowed: boolean }> = [];
  for (const bot of AI_USER_AGENTS) {
    if (bot.purpose === "agent") continue;
    const want = bot.token.toLowerCase();
    const own = groups.filter((g) => g.userAgents.some((ua) => ua !== "*" && (ua.match(/^[a-z0-9_-]+/)?.[0] ?? ua) === want));
    if (own.length < 2) continue;
    const verdicts = new Set(own.map((g) => isAllowed([g], bot.token, "/")));
    if (verdicts.size < 2) continue;
    out.push({ token: bot.token, groups: own.length, allowed: isAllowed(groups, bot.token, "/") });
  }
  return out;
}

/** AI_ROBOTS_GROUPS_MERGED (info): see mergedAiGroupConflicts. */
export function checkMergedAiGroups(groups: RobotsGroup[]): Issue[] {
  const conflicts = mergedAiGroupConflicts(groups);
  if (conflicts.length === 0) return [];
  const allowed = conflicts.filter((c) => c.allowed).map((c) => c.token);
  const blocked = conflicts.filter((c) => !c.allowed).map((c) => c.token);
  const outcome = [
    allowed.length > 0 ? `${allowed.join(", ")} end up allowed at /` : null,
    blocked.length > 0 ? `${blocked.join(", ")} end up blocked at /` : null,
  ].filter(Boolean).join("; ");
  return [{
    code: "AI_ROBOTS_GROUPS_MERGED",
    severity: "info",
    message: `robots.txt names ${conflicts.map((c) => c.token).join(", ")} in more than one User-agent group, and those groups disagree (one disallows / while another allows it). Crawlers merge every group naming them, so ${outcome}. This often happens when a CDN-managed block (for example Cloudflare's managed robots.txt) is followed by your own group for the same bots.`,
    recommendation: "Keep one group per crawler so robots.txt says what you mean: remove the group you don't want, or the conflicting rule in it.",
  }];
}

/**
 * Search bots whose vendor says that, when unnamed, they follow "other search
 * bots" without saying which (Amazon), so `*` may not decide them.
 */
const UNCLEAR_WHEN_UNNAMED = new Set(["Amzn-SearchBot"]);

/**
 * Effective robots.txt state per AI user agent (RFC 9309 group selection via
 * the shared parser). A bot's own group overrides `*`; with no applicable
 * group it is allowed by default. Agents without a robots token are listed but
 * not evaluated.
 */
export function evaluateAiBotPolicy(
  robots: string | RobotsGroup[] | RobotsRules,
  origin: string,
  probeUrls: string[] = [],
): AgentBotPolicy[] {
  const groups = toRobotsGroups(robots);
  const probePaths = sameOriginPaths(origin, probeUrls);
  const merged = new Map(mergedAiGroupConflicts(groups).map((c) => [c.token, c]));

  return AI_USER_AGENTS.map((bot) => {
    const conflict = merged.get(bot.token);
    const mergeNote = conflict
      ? `${conflict.groups} robots.txt groups name it and disagree at /; they merge, so it is ${conflict.allowed ? "allowed" : "blocked"}.`
      : null;
    const note = [mergeNote, bot.note].filter(Boolean).join(" ");
    const base: AgentBotPolicy = {
      userAgent: bot.token,
      status: "allowed",
      category: bot.purpose,
      operator: bot.vendor,
      source: "none",
      ...(note ? { note } : {}),
    };
    if (bot.purpose === "agent") {
      return { ...base, note: `Not controllable by robots.txt.${bot.note ? ` ${bot.note}` : ""}` };
    }
    const { token, kind: source } = resolveRobotsAgent(groups, bot.token);
    const rootAllowed = isAllowed(groups, token, "/");
    const blockedPaths = probePaths.filter((p) => !isAllowed(groups, token, p)).slice(0, 20);
    return {
      ...base,
      status: !rootAllowed ? "blocked" : blockedPaths.length > 0 ? "partial" : "allowed",
      source,
      ...(source === "specific" || source === "fallback" ? { matchedRule: `User-agent: ${token}` } : {}),
      ...(source === "wildcard" ? { matchedRule: "User-agent: *" } : {}),
      ...(blockedPaths.length > 0 ? { blockedPaths } : {}),
    };
  });
}

/**
 * AI_SEARCH_CRAWLERS_BLOCKED: robots.txt keeps AI search/answer crawlers out.
 * High when a bot inherits a `User-agent: *` block at `/` (usually an
 * accident); medium when its own group blocks it (likely intentional) or `*`
 * blocks only some of the probed pages. Training tokens are never flagged.
 */
export function checkAiSearchCrawlersBlocked(
  groups: RobotsGroup[],
  probePaths: string[],
  opts: { robotsBlocksAll: boolean },
): Issue[] {
  if (opts.robotsBlocksAll || groups.length === 0) return [];
  const paths = [...new Set(probePaths.filter((p) => p && p !== "/"))];

  const inherited: string[] = [];
  const named: string[] = [];
  const viaFallback: string[] = [];
  const wildcardPartial: string[] = [];
  const blockedPaths = new Set<string>();

  for (const bot of AI_SEARCH_TOKENS) {
    const { token, kind } = resolveRobotsAgent(groups, bot);
    if (kind === "none") continue;
    // Amazon doesn't say which group an unnamed Amzn-SearchBot follows: don't guess.
    if (kind === "wildcard" && UNCLEAR_WHEN_UNNAMED.has(bot)) continue;
    const rootBlocked = !isAllowed(groups, token, "/");
    const blocked = paths.filter((p) => !isAllowed(groups, token, p));
    if (!rootBlocked && blocked.length === 0) continue;
    if (rootBlocked) blockedPaths.add("/");
    for (const p of blocked) blockedPaths.add(p);
    if (kind === "specific") named.push(bot);
    else if (kind === "fallback") viaFallback.push(`${bot} (it follows the \`User-agent: ${token}\` group when it has none of its own)`);
    else if (rootBlocked) inherited.push(bot);
    else wildcardPartial.push(bot);
  }

  if (inherited.length + named.length + viaFallback.length + wildcardPartial.length === 0) return [];

  const parts: string[] = [];
  if (inherited.length > 0) parts.push(`${inherited.join(", ")} (inherited from the \`User-agent: *\` group)`);
  if (wildcardPartial.length > 0) parts.push(`${wildcardPartial.join(", ")} (on some pages, via \`User-agent: *\`)`);
  if (named.length > 0) parts.push(`${named.join(", ")} (by their own User-agent group)`);
  parts.push(...viaFallback);
  const examples = [...blockedPaths].slice(0, 3);

  return [{
    code: "AI_SEARCH_CRAWLERS_BLOCKED",
    severity: inherited.length > 0 ? "high" : "medium",
    message: `robots.txt blocks AI search crawlers: ${parts.join("; ")}. Blocked paths include ${examples.join(", ")}. These bots fetch pages for ChatGPT search, Claude, Perplexity, Copilot and others.`,
    recommendation:
      "Blocked pages aren't shown or cited in those AI answers (OpenAI notes a blocked site can still appear as a navigational link in ChatGPT). Allow these bots unless you want out of AI search. To opt out of training only, block GPTBot, ClaudeBot, Google-Extended and similar tokens instead.",
  }];
}

// ---------------------------------------------------------------------------
// Content-Signal (Cloudflare Content Signals Policy) and Content-Usage (AIPREF)
// ---------------------------------------------------------------------------

type SignalSet = { search: AgentContentSignalValue; aiTrain: AgentContentSignalValue; aiInput: AgentContentSignalValue };

const SIGNAL_KEYS: Record<string, keyof SignalSet> = { search: "search", "ai-train": "aiTrain", "ai-input": "aiInput" };

function emptySignals(): SignalSet {
  return { search: "unspecified", aiTrain: "unspecified", aiInput: "unspecified" };
}

/** Applies `key=value, ...` Content-Signal entries; collects invalid values. */
function applySignalEntries(value: string, target: SignalSet, invalid: string[]): void {
  for (const rawPart of value.split(",")) {
    const part = rawPart.trim();
    if (!part) continue;
    const eq = part.indexOf("=");
    const name = (eq < 0 ? part : part.slice(0, eq)).trim().toLowerCase();
    const field = SIGNAL_KEYS[name];
    if (!field) continue; // unknown keys may be future extensions; ignore
    const raw = eq < 0 ? "" : part.slice(eq + 1).trim().toLowerCase();
    if (raw === "yes" || raw === "no") target[field] = raw;
    else invalid.push(part);
  }
}

interface RobotsLine {
  key: string;
  value: string;
  /** Lower-cased user agents of the group the line belongs to; ["*"] before any group. */
  agents: string[];
}

/** Walks robots.txt lines, attaching each to the User-agent group it appears in. */
function robotsLines(text: string): RobotsLine[] {
  const out: RobotsLine[] = [];
  let agents: string[] = ["*"];
  let inGroup = false;
  let collectingAgents = false;
  for (const rawLine of text.replace(/^﻿/, "").split(/\r\n|\r|\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === "user-agent") {
      if (!collectingAgents) {
        agents = [];
        collectingAgents = true;
        inGroup = true;
      }
      const ua = value.toLowerCase();
      if (ua && !agents.includes(ua)) agents.push(ua);
      continue;
    }
    collectingAgents = false;
    if (key === "sitemap") continue;
    out.push({ key, value, agents: inGroup ? agents : ["*"] });
  }
  return out;
}

/**
 * Content-Signal declarations. robots.txt lines belong to the User-agent group
 * they appear in; the site-level result is the `*` group's (a line before any
 * group counts as `*`). Values in the HTTP `Content-Signal` header fill in or
 * override it. Only `yes` and `no` are valid values.
 */
export function parseContentSignals(robotsText: string, headerValues?: string[]): AgentContentSignals {
  const byGroup: Record<string, SignalSet> = {};
  const invalid: string[] = [];
  for (const line of robotsLines(robotsText)) {
    if (line.key !== "content-signal" && line.key !== "content-signals") continue;
    const parsed = emptySignals();
    applySignalEntries(line.value, parsed, invalid);
    for (const agent of line.agents) {
      const target = (byGroup[agent] ??= emptySignals());
      for (const k of Object.keys(parsed) as Array<keyof SignalSet>) {
        if (parsed[k] !== "unspecified") target[k] = parsed[k];
      }
    }
  }

  const site: SignalSet = { ...(byGroup["*"] ?? emptySignals()) };
  for (const header of headerValues ?? []) applySignalEntries(header, site, invalid);

  const result: AgentContentSignals = { ...site };
  if (invalid.length > 0) result.invalid = invalid;
  if (Object.keys(byGroup).length > 0) result.byGroup = byGroup;
  return result;
}

const USAGE_KEYS = new Set(["train-ai", "ai-use", "search"]);

function parseUsagePrefs(value: string, invalid: string[]): Record<string, "y" | "n"> {
  const prefs: Record<string, "y" | "n"> = {};
  for (const rawPart of value.split(",")) {
    const part = rawPart.trim();
    if (!part) continue;
    const eq = part.indexOf("=");
    const key = (eq < 0 ? part : part.slice(0, eq)).trim().toLowerCase();
    const val = eq < 0 ? "" : part.slice(eq + 1).trim().toLowerCase();
    if (USAGE_KEYS.has(key) && (val === "y" || val === "n")) prefs[key] = val;
    else invalid.push(part);
  }
  return prefs;
}

/**
 * IETF AIPREF `Content-Usage` preferences: robots.txt lines
 * (`Content-Usage: [path] train-ai=n, search=y`) and the HTTP header. Valid
 * keys are train-ai, ai-use and search; values y or n (`train-genai` was
 * dropped in vocab draft -08).
 */
export function parseContentUsage(robotsText: string, headerValues?: string[]): AgentContentUsage {
  const rules: AgentContentUsage["rules"] = [];
  const invalid: string[] = [];
  const add = (path: string | null, value: string) => {
    const prefs = parseUsagePrefs(value, invalid);
    if (Object.keys(prefs).length > 0) rules.push({ path, prefs });
  };
  for (const line of robotsLines(robotsText)) {
    if (line.key !== "content-usage") continue;
    const m = line.value.match(/^(\/\S*)\s+(.*)$/);
    if (m) add(m[1], m[2]);
    else add(null, line.value);
  }
  for (const header of headerValues ?? []) add(null, header);
  return { rules, invalid };
}

/** Whether robots.txt has a `User-agent: __usage_ai-training` group. */
export function hasUsageAiTrainingGroup(groups: RobotsGroup[]): boolean {
  return groups.some((g) => g.userAgents.includes("__usage_ai-training"));
}

const TRAINING_ENFORCERS = ["GPTBot", "ClaudeBot", "Google-Extended"];

/**
 * AI_PREFERENCE_CONFLICT: stated AI-usage preferences disagree with crawler
 * rules, or are written in invalid syntax.
 */
export function checkAiPreferenceConflict(args: {
  signals: AgentContentSignals;
  usage: AgentContentUsage;
  aiSearchBlocked: boolean;
  groups: RobotsGroup[];
  /**
   * `Content-Signal` header of the start page's markdown response (Accept:
   * text/markdown), when one was served. Cloudflare Markdown for Agents adds
   * `ai-train=yes, search=yes, ai-input=yes` unless the origin sends its own.
   */
  markdownContentSignal?: string | null;
}): Issue[] {
  const { signals, usage, aiSearchBlocked, groups } = args;
  const findings: string[] = [];

  // (d) the markdown variant states different signals than robots.txt / the HTML response
  if (args.markdownContentSignal) {
    const md = emptySignals();
    applySignalEntries(args.markdownContentSignal, md, []);
    const labels: Record<keyof SignalSet, string> = { search: "search", aiTrain: "ai-train", aiInput: "ai-input" };
    const differ = (Object.keys(labels) as Array<keyof SignalSet>).filter(
      (k) => md[k] !== "unspecified" && signals[k] !== "unspecified" && md[k] !== signals[k],
    );
    if (differ.length > 0) {
      findings.push(
        `The markdown version of the start page (Accept: text/markdown) is served with \`Content-Signal: ${args.markdownContentSignal.trim()}\`, which contradicts the site's declared ${differ.map((k) => `${labels[k]}=${signals[k]}`).join(", ")}. Cloudflare Markdown for Agents adds \`ai-train=yes, search=yes, ai-input=yes\` to converted responses unless the origin sends its own Content-Signal header.`,
      );
    }
  }

  // (a) search allowed in words, blocked in robots.txt
  if (aiSearchBlocked) {
    const said = [
      signals.search === "yes" ? "search=yes" : null,
      signals.aiInput === "yes" ? "ai-input=yes" : null,
    ].filter(Boolean);
    if (said.length > 0) {
      findings.push(`Content-Signal says ${said.join(" and ")}, but robots.txt blocks AI search crawlers.`);
    }
  }

  // (b) training opt-out declared but not backed by crawler rules
  if (!hasUsageAiTrainingGroup(groups)) {
    const optOutPaths: Array<{ label: string; path: string }> = [];
    if (signals.aiTrain === "no") optOutPaths.push({ label: "Content-Signal ai-train=no", path: "/" });
    for (const rule of usage.rules) {
      if (rule.prefs["train-ai"] === "n") {
        optOutPaths.push({ label: `Content-Usage train-ai=n${rule.path ? ` for ${rule.path}` : ""}`, path: rule.path ?? "/" });
      }
    }
    const unbacked = optOutPaths.filter(({ path }) => TRAINING_ENFORCERS.every((t) => isAllowed(groups, t, path)));
    if (unbacked.length > 0) {
      findings.push(
        `A training opt-out is declared (${unbacked.map((u) => u.label).join("; ")}), but GPTBot, ClaudeBot and Google-Extended are all allowed and there is no \`User-agent: __usage_ai-training\` group, so the declared preference isn't backed by crawler rules. Content signals are a policy statement, not enforcement. Support for machine-readable training signals is still arriving: Anthropic says it has recognized an aipref-based no-training signal since 2026-10-30 (rolling out gradually), Bing honors \`User-agent: __usage_ai-training\` from 2027-02-01, and Google intends to support it in early 2027.`,
      );
    }
  }

  // (c) invalid syntax
  const badSignals = signals.invalid ?? [];
  if (badSignals.length > 0) {
    findings.push(`Invalid Content-Signal entries (only yes or no is defined): ${badSignals.slice(0, 5).join(", ")}.`);
  }
  if (usage.invalid.length > 0) {
    findings.push(
      `Invalid Content-Usage entries (keys train-ai, ai-use or search; values y or n): ${usage.invalid.slice(0, 5).join(", ")}.`,
    );
  }

  if (findings.length === 0) return [];
  return [{
    code: "AI_PREFERENCE_CONFLICT",
    severity: "low",
    message: findings.join(" "),
    recommendation:
      "Your stated AI-usage preferences and your crawler rules disagree. Align them so every vendor gets the same instruction." +
      (findings.some((f) => f.startsWith("The markdown version"))
        ? " For markdown responses, send your own Content-Signal header from the origin (or set the signal in the CDN) so it matches robots.txt."
        : ""),
  }];
}
