import type { CheerioAPI } from "cheerio";

import type { Issue, RobotsDirectiveGroup } from "../types.js";
import { parseRobotsDate, parseXRobotsTag } from "./header-checks.js";

/**
 * Page-level robots directives from `<meta name="robots|googlebot|googlebot-news|bingbot">`
 * (head or body; Google honors robots meta in the body) and every
 * X-Robots-Tag header line, including UA-prefixed values (`googlebot: noindex`).
 * https://developers.google.com/search/docs/crawling-indexing/robots-meta-tag
 * Bing ai-training / ai-grounding:
 * https://blogs.bing.com/search/2026/10/your-content-your-choice-clearer-preferences-for-training-and-grounding/
 */

export const META_ROBOTS_NAMES = ["robots", "googlebot", "googlebot-news", "bingbot"] as const;

function agentForMeta(name: string): string {
  return name === "robots" ? "*" : name;
}

function addDirective(group: RobotsDirectiveGroup, name: string, value: string | null): void {
  const key = name.trim().toLowerCase();
  if (!key) return;
  // Conflicting values: keep the more restrictive (smaller) max-snippet.
  if (key === "max-snippet" && value !== null && typeof group.directives[key] === "string") {
    const prev = Number.parseInt(group.directives[key] as string, 10);
    const next = Number.parseInt(value, 10);
    if (Number.isFinite(prev) && Number.isFinite(next) && (prev === -1 || (next !== -1 && next >= prev))) return;
  }
  group.directives[key] = value === null ? true : value.trim();
}

export function parseRobotsDirectives($: CheerioAPI, headerValues: string[] = []): RobotsDirectiveGroup[] {
  const groups: RobotsDirectiveGroup[] = [];
  const metaGroups = new Map<string, RobotsDirectiveGroup>();

  $("meta[name][content]").each((_, element) => {
    const name = ($(element).attr("name") ?? "").trim().toLowerCase();
    if (!(META_ROBOTS_NAMES as readonly string[]).includes(name)) return;
    const agent = agentForMeta(name);
    let group = metaGroups.get(agent);
    if (!group) {
      group = { agent, source: "meta", directives: {} };
      metaGroups.set(agent, group);
      groups.push(group);
    }
    // Meta content has no UA prefix; a stray `x:` scope is ignored.
    for (const d of parseXRobotsTag($(element).attr("content") ?? "")) addDirective(group, d.name, d.value);
  });

  const headerGroups = new Map<string, RobotsDirectiveGroup>();
  for (const d of parseXRobotsTag(headerValues)) {
    const agent = d.userAgent ?? "*";
    let group = headerGroups.get(agent);
    if (!group) {
      group = { agent, source: "header", directives: {} };
      headerGroups.set(agent, group);
      groups.push(group);
    }
    addDirective(group, d.name, d.value);
  }

  return groups;
}

const hasNoindex = (g: RobotsDirectiveGroup): boolean => "noindex" in g.directives || "none" in g.directives;

/** True when any group for `agent` (meta or header) carries noindex / none. */
export function isNoindexFor(groups: RobotsDirectiveGroup[], agent: string): boolean {
  return groups.some((g) => g.agent === agent && hasNoindex(g));
}

/** Groups that apply to Google Search: unscoped and googlebot. */
function googleGroups(groups: RobotsDirectiveGroup[]): RobotsDirectiveGroup[] {
  return groups.filter((g) => g.agent === "*" || g.agent === "googlebot");
}

export function checkRobotsDirectives(groups: RobotsDirectiveGroup[], now: Date = new Date()): Issue[] {
  const issues: Issue[] = [];
  const google = googleGroups(groups);
  const noindexForAll = isNoindexFor(groups, "*");
  const noindexForGoogle = google.some(hasNoindex);

  // Bot-specific noindex (bingbot, googlebot-news, UA-prefixed header lines).
  if (!noindexForAll) {
    const bots = new Map<string, Set<string>>();
    for (const g of groups) {
      if (g.agent === "*" || g.agent === "googlebot" || !hasNoindex(g)) continue;
      const sources = bots.get(g.agent) ?? new Set<string>();
      sources.add(g.source === "meta" ? `<meta name="${g.agent}">` : "X-Robots-Tag");
      bots.set(g.agent, sources);
    }
    if (bots.size > 0) {
      const list = [...bots.entries()].map(([bot, src]) => `${bot} (${[...src].join(", ")})`).join(", ");
      issues.push({
        code: "ROBOTS_META_BOT_NOINDEX",
        severity: "high",
        message: `This page is noindex for specific crawler(s): ${list}. That removes it from those engines, including their AI features (for example Bing results and Copilot answers).`,
        recommendation: "Remove the bot-specific noindex unless excluding the page from that engine is intentional.",
      });
    }
  }

  // Snippet opt-outs also limit use as direct input to Google AI Overviews / AI Mode.
  if (!noindexForGoogle) {
    const nosnippet = google.some((g) => "nosnippet" in g.directives);
    const limits = google
      .map((g) => g.directives["max-snippet"])
      .filter((v): v is string => typeof v === "string")
      .map((v) => Number.parseInt(v, 10))
      .filter((n) => Number.isFinite(n) && n >= 0);
    const limit = limits.length > 0 ? Math.min(...limits) : null;
    const where = [...new Set(google.filter((g) => "nosnippet" in g.directives || "max-snippet" in g.directives)
      .map((g) => (g.source === "meta" ? "robots meta tag" : "X-Robots-Tag header")))].join(" and ");
    if (nosnippet || limit === 0) {
      issues.push({
        code: "AI_SNIPPET_OPTOUT",
        severity: "medium",
        message: `The ${where} sets ${nosnippet ? "nosnippet" : "max-snippet:0"}. Google shows no text snippet for this page and doesn't use it as a direct input to AI Overviews and AI Mode; Apple uses nosnippet to keep pages out of Siri and Spotlight answers.`,
        recommendation:
          "Remove nosnippet / max-snippet:0 if you want AI search visibility, or use data-nosnippet on specific passages instead. If the goal is only to keep the site out of Google's AI features, Search Console's \"Search generative AI\" control does that without removing text snippets from classic results. If the opt-out is intentional, no change is needed.",
      });
    } else if (limit !== null && limit > 0 && limit < 50) {
      issues.push({
        code: "AI_SNIPPET_OPTOUT",
        severity: "low",
        message: `The ${where} limits snippets to ${limit} characters (max-snippet:${limit}). That also limits how much of the page Google may use as a direct input to AI Overviews and AI Mode.`,
        recommendation: "Use max-snippet:-1 (no limit) unless the cap is a deliberate policy.",
      });
    }
  }

  // unavailable_after in meta tags (the header form is handled by checkXRobotsTag).
  for (const g of google.filter((x) => x.source === "meta")) {
    const raw = g.directives.unavailable_after;
    if (raw === undefined) continue;
    const value = raw === true ? "" : raw;
    const date = value ? parseRobotsDate(value) : null;
    if (!date) {
      issues.push({
        code: "ROBOTS_META_UNAVAILABLE_AFTER_INVALID",
        severity: "low",
        message: `The robots meta tag's unavailable_after date ("${value}") can't be parsed, so Google ignores the rule.`,
        recommendation: "Use an ISO 8601 (e.g. 2027-01-31) or RFC 822 date, or remove the rule.",
      });
    } else if (date.getTime() <= now.getTime()) {
      issues.push({
        code: "ROBOTS_META_UNAVAILABLE_AFTER_PAST",
        severity: "high",
        message: `The robots meta tag's unavailable_after date (${value}) has passed. Google no longer shows this page in search results.`,
        recommendation: "Remove or update the unavailable_after rule if the page should be indexed.",
      });
    } else {
      issues.push({
        code: "ROBOTS_META_UNAVAILABLE_AFTER",
        severity: "info",
        message: `The robots meta tag schedules removal from Google results after ${value}.`,
        recommendation: "Confirm the scheduled removal is intentional.",
      });
    }
    break;
  }

  return issues;
}

/**
 * Bing AI-preference values (`ai-training`, `ai-grounding`) scoped to bingbot:
 * `<meta name="bingbot">` or `X-Robots-Tag: bingbot: ...`, the only forms
 * Bing's announcement shows. Unscoped values are reported by
 * `genericAiPreferenceDirectives` instead.
 */
export function bingAiPreferences(groups: RobotsDirectiveGroup[]): { aiTraining?: string; aiGrounding?: string } {
  const out: { aiTraining?: string; aiGrounding?: string } = {};
  for (const g of groups) {
    if (g.agent !== "bingbot") continue;
    const t = g.directives["ai-training"];
    const r = g.directives["ai-grounding"];
    if (typeof t === "string") out.aiTraining = t.toLowerCase();
    if (typeof r === "string") out.aiGrounding = r.toLowerCase();
  }
  return out;
}

/**
 * `ai-training` / `ai-grounding` in an unscoped robots meta tag or
 * X-Robots-Tag. Bing documents only the bingbot-scoped form, so whether Bing
 * reads these is unconfirmed.
 */
export function genericAiPreferenceDirectives(groups: RobotsDirectiveGroup[]): string[] {
  const found = new Set<string>();
  for (const g of groups) {
    if (g.agent !== "*") continue;
    for (const name of ["ai-training", "ai-grounding"]) if (name in g.directives) found.add(name);
  }
  return [...found].sort();
}

/**
 * Legacy `noarchive` / `nocache` for `*` or bingbot. Skipped when the page
 * already declares the new ai-training / ai-grounding values for bingbot.
 */
export function bingLegacyDirectives(groups: RobotsDirectiveGroup[]): string[] {
  const prefs = bingAiPreferences(groups);
  if (prefs.aiTraining || prefs.aiGrounding) return [];
  const found = new Set<string>();
  for (const g of groups) {
    if (g.agent !== "*" && g.agent !== "bingbot") continue;
    for (const name of ["noarchive", "nocache"]) if (name in g.directives) found.add(name);
  }
  return [...found].sort();
}

const BING_EFFECTIVE = "2027-02-01";
const BING_DEADLINE = "2027-03-01";
const BWT_TRANSITION_OPENS = "2026-12-15";
const BWT_TRANSITION_EXPIRES = "2027-09-30";

/**
 * One site-level issue: directive → affected page URLs. `genericPrefPages`
 * counts those pages that declare ai-training / ai-grounding only in an
 * unscoped robots tag (not documented by Bing).
 */
export function buildBingLegacyIssue(
  byDirective: Map<string, string[]>,
  now: Date = new Date(),
  genericPrefPages = 0,
): Issue | null {
  const entries = [...byDirective.entries()].filter(([, urls]) => urls.length > 0).sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) return null;
  const counts = entries.map(([d, urls]) => `${d} on ${urls.length} page(s)`).join(", ");
  const pastDeadline = now.getTime() >= Date.parse(`${BING_DEADLINE}T00:00:00Z`);
  let message = pastDeadline
    ? `Pages use legacy ${counts}. Bing has stopped treating noarchive / nocache as AI training or grounding preferences (since ${BING_DEADLINE}); Google ignores them too.`
    : `Pages use legacy ${counts}. Google ignores these. Bing's new ai-training / ai-grounding preferences take effect on ${BING_EFFECTIVE}, and after ${BING_DEADLINE} Bing stops reading noarchive / nocache as AI training or grounding opt-outs. Sites still using them can record a temporary grounding preference in Bing Webmaster Tools between ${BWT_TRANSITION_OPENS} and ${BING_DEADLINE}; it lasts until ${BWT_TRANSITION_EXPIRES} or the page's next crawl.`;
  if (genericPrefPages > 0) {
    message += ` ${genericPrefPages} of these page(s) set ai-training / ai-grounding in a generic robots meta tag or X-Robots-Tag; Bing's announcement only shows the bingbot-scoped form, so it's unconfirmed that Bing reads them.`;
  }
  const noarchive = entries.some(([d]) => d === "noarchive");
  return {
    code: "BING_LEGACY_AI_DIRECTIVE",
    severity: "medium",
    message,
    recommendation:
      'If you want the opt-out, add <meta name="bingbot" content="ai-training:disallow"> and/or ai-grounding:disallow (or X-Robots-Tag: bingbot: ai-training:disallow). If you don\'t, remove the old tags so the pages aren\'t excluded from Copilot answers.' +
      (noarchive ? " Amazon still reads noarchive as its \"don't use for model training\" signal for Amazonbot, so keep it if you rely on that." : ""),
  };
}
