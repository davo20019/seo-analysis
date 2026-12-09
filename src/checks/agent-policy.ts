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
import { AI_SEARCH_TOKENS, AI_USER_AGENTS } from "./agent-user-agents.js";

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

  return AI_USER_AGENTS.map((bot) => {
    const base: AgentBotPolicy = {
      userAgent: bot.token,
      status: "allowed",
      category: bot.purpose,
      operator: bot.vendor,
      source: "none",
      ...(bot.note ? { note: bot.note } : {}),
    };
    if (bot.purpose === "agent") {
      return { ...base, note: `Not controllable by robots.txt.${bot.note ? ` ${bot.note}` : ""}` };
    }
    const source = robotsGroupKind(groups, bot.token);
    const rootAllowed = isAllowed(groups, bot.token, "/");
    const blockedPaths = probePaths.filter((p) => !isAllowed(groups, bot.token, p)).slice(0, 20);
    return {
      ...base,
      status: !rootAllowed ? "blocked" : blockedPaths.length > 0 ? "partial" : "allowed",
      source,
      ...(source === "specific" ? { matchedRule: `User-agent: ${bot.token}` } : {}),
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
  const wildcardPartial: string[] = [];
  const blockedPaths = new Set<string>();

  for (const token of AI_SEARCH_TOKENS) {
    const kind = robotsGroupKind(groups, token);
    if (kind === "none") continue;
    const rootBlocked = !isAllowed(groups, token, "/");
    const blocked = paths.filter((p) => !isAllowed(groups, token, p));
    if (!rootBlocked && blocked.length === 0) continue;
    if (rootBlocked) blockedPaths.add("/");
    for (const p of blocked) blockedPaths.add(p);
    if (kind === "specific") named.push(token);
    else if (rootBlocked) inherited.push(token);
    else wildcardPartial.push(token);
  }

  if (inherited.length + named.length + wildcardPartial.length === 0) return [];

  const parts: string[] = [];
  if (inherited.length > 0) parts.push(`${inherited.join(", ")} (inherited from the \`User-agent: *\` group)`);
  if (wildcardPartial.length > 0) parts.push(`${wildcardPartial.join(", ")} (on some pages, via \`User-agent: *\`)`);
  if (named.length > 0) parts.push(`${named.join(", ")} (by their own User-agent group)`);
  const examples = [...blockedPaths].slice(0, 3);

  return [{
    code: "AI_SEARCH_CRAWLERS_BLOCKED",
    severity: inherited.length > 0 ? "high" : "medium",
    message: `robots.txt blocks AI search crawlers: ${parts.join("; ")}. Blocked paths include ${examples.join(", ")}. These bots fetch pages for ChatGPT search, Claude, Perplexity, Copilot and others.`,
    recommendation:
      "Blocked sites aren't shown or cited in those AI answers. Allow these bots unless you want out of AI search. To opt out of training only, block GPTBot, ClaudeBot, Google-Extended and similar tokens instead.",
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
}): Issue[] {
  const { signals, usage, aiSearchBlocked, groups } = args;
  const findings: string[] = [];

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
        `A training opt-out is declared (${unbacked.map((u) => u.label).join("; ")}), but GPTBot, ClaudeBot and Google-Extended are all allowed and there is no \`User-agent: __usage_ai-training\` group, so the declared preference isn't backed by crawler rules. Content signals are a policy statement, not enforcement. Google says it intends to support \`__usage_ai-training\` in early 2027.`,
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
      "Your stated AI-usage preferences and your crawler rules disagree. Align them so every vendor gets the same instruction.",
  }];
}
