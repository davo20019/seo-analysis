import { load } from "cheerio";
import { describe, expect, it } from "vitest";

import {
  bingLegacyDirectives,
  buildBingLegacyIssue,
  checkRobotsDirectives,
  isNoindexFor,
  parseRobotsDirectives,
} from "../../src/checks/robots-directives.js";

const page = (head: string, body = "") => load(`<html><head>${head}</head><body>${body}</body></html>`);
const codes = (issues: { code: string }[]) => issues.map((i) => i.code).sort();

describe("parseRobotsDirectives", () => {
  it("reads robots, googlebot, googlebot-news and bingbot meta tags (case-insensitive, head or body)", () => {
    const $ = page(
      `<meta name="ROBOTS" content="noindex, max-snippet:20"><meta name="bingbot" content="ai-training:disallow, ai-grounding:disallow">`,
      `<meta name="googlebot-news" content="nosnippet"><meta name="googlebot" content="unavailable_after: Friday, 25-Jun-10 15:00:00 PST">`,
    );
    const groups = parseRobotsDirectives($, []);
    const byAgent = Object.fromEntries(groups.map((g) => [g.agent, g.directives]));
    expect(byAgent["*"]).toEqual({ noindex: true, "max-snippet": "20" });
    expect(byAgent.bingbot).toEqual({ "ai-training": "disallow", "ai-grounding": "disallow" });
    expect(byAgent["googlebot-news"]).toEqual({ nosnippet: true });
    expect(byAgent.googlebot).toEqual({ unavailable_after: "Friday, 25-Jun-10 15:00:00 PST" });
  });

  it("reads X-Robots-Tag values with user-agent scoping per header line", () => {
    const groups = parseRobotsDirectives(page(""), ["googlebot: nofollow", "noindex", "bingbot: noarchive"]);
    const header = groups.filter((g) => g.source === "header");
    expect(header).toEqual([
      { agent: "googlebot", source: "header", directives: { nofollow: true } },
      { agent: "*", source: "header", directives: { noindex: true } },
      { agent: "bingbot", source: "header", directives: { noarchive: true } },
    ]);
  });

  it("treats none as noindex", () => {
    const groups = parseRobotsDirectives(page(`<meta name="robots" content="none">`), []);
    expect(isNoindexFor(groups, "*")).toBe(true);
  });
});

describe("checkRobotsDirectives", () => {
  const run = (head: string, headers: string[] = []) => checkRobotsDirectives(parseRobotsDirectives(page(head), headers));

  it("flags bingbot / googlebot-news noindex as ROBOTS_META_BOT_NOINDEX naming the bot", () => {
    const issues = run(`<meta name="bingbot" content="noindex">`);
    expect(codes(issues)).toEqual(["ROBOTS_META_BOT_NOINDEX"]);
    expect(issues[0].severity).toBe("high");
    expect(issues[0].message).toContain("bingbot");
    expect(codes(run(`<meta name="googlebot-news" content="noindex">`))).toEqual(["ROBOTS_META_BOT_NOINDEX"]);
    expect(codes(run("", ["otherbot: noindex"]))).toEqual(["ROBOTS_META_BOT_NOINDEX"]);
  });

  it("does not report a bot-specific noindex when the page is noindex for every crawler", () => {
    expect(codes(run(`<meta name="robots" content="noindex"><meta name="bingbot" content="noindex">`))).toEqual([]);
    // googlebot-scoped header noindex is HEADER_X_ROBOTS_NOINDEX, not this check
    expect(codes(run("", ["googlebot: noindex"]))).toEqual([]);
  });

  it("flags nosnippet and max-snippet:0 (meta or header) as AI_SNIPPET_OPTOUT medium", () => {
    for (const issues of [run(`<meta name="robots" content="nosnippet">`), run("", ["max-snippet:0"]), run(`<meta name="googlebot" content="nosnippet">`)]) {
      expect(codes(issues)).toEqual(["AI_SNIPPET_OPTOUT"]);
      expect(issues[0].severity).toBe("medium");
    }
  });

  it("flags a small max-snippet as low, and ignores >= 50 or -1", () => {
    const low = run(`<meta name="robots" content="max-snippet:20">`);
    expect(low.map((i) => [i.code, i.severity])).toEqual([["AI_SNIPPET_OPTOUT", "low"]]);
    expect(run(`<meta name="robots" content="max-snippet:50">`)).toEqual([]);
    expect(run(`<meta name="robots" content="max-snippet:-1">`)).toEqual([]);
  });

  it("skips snippet opt-outs on noindex pages and for other bots", () => {
    expect(run(`<meta name="robots" content="noindex, nosnippet">`)).toEqual([]);
    expect(run(`<meta name="bingbot" content="nosnippet">`)).toEqual([]);
  });

  it("checks unavailable_after in meta tags", () => {
    const now = new Date("2026-12-08T00:00:00Z");
    const groups = (c: string) => parseRobotsDirectives(page(`<meta name="robots" content="${c}">`), []);
    expect(codes(checkRobotsDirectives(groups("unavailable_after: 2020-01-01"), now))).toEqual(["ROBOTS_META_UNAVAILABLE_AFTER_PAST"]);
    expect(codes(checkRobotsDirectives(groups("unavailable_after: 2030-01-01"), now))).toEqual(["ROBOTS_META_UNAVAILABLE_AFTER"]);
    expect(codes(checkRobotsDirectives(groups("unavailable_after: soonish"), now))).toEqual(["ROBOTS_META_UNAVAILABLE_AFTER_INVALID"]);
  });

  it("is silent for a clean page", () => {
    expect(run(`<meta name="robots" content="index, follow, max-image-preview:large">`)).toEqual([]);
    expect(run("")).toEqual([]);
  });
});

describe("Bing legacy AI directives", () => {
  it("detects noarchive / nocache for * or bingbot", () => {
    const g = (head: string, h: string[] = []) => parseRobotsDirectives(page(head), h);
    expect(bingLegacyDirectives(g(`<meta name="robots" content="noarchive">`))).toEqual(["noarchive"]);
    expect(bingLegacyDirectives(g("", ["bingbot: nocache"]))).toEqual(["nocache"]);
    expect(bingLegacyDirectives(g(`<meta name="googlebot" content="noarchive">`))).toEqual([]);
  });

  it("skips pages that already declare ai-training / ai-grounding", () => {
    const groups = parseRobotsDirectives(page(`<meta name="robots" content="noarchive"><meta name="bingbot" content="ai-training:disallow">`), []);
    expect(bingLegacyDirectives(groups)).toEqual([]);
  });

  it("builds one site-level issue with counts and both Bing dates", () => {
    const issue = buildBingLegacyIssue(new Map([["noarchive", ["https://a/1", "https://a/2"]], ["nocache", ["https://a/3"]]]), new Date("2026-12-08"));
    expect(issue?.code).toBe("BING_LEGACY_AI_DIRECTIVE");
    expect(issue?.severity).toBe("medium");
    expect(issue?.message).toContain("noarchive on 2 page(s)");
    expect(issue?.message).toContain("2027-02-01");
    expect(issue?.message).toContain("2027-03-01");
    expect(issue?.recommendation).toContain('<meta name="bingbot" content="ai-training:disallow">');
  });

  it("switches wording after the 2027-03-01 deadline", () => {
    const issue = buildBingLegacyIssue(new Map([["noarchive", ["https://a/1"]]]), new Date("2027-04-01"));
    expect(issue?.message).toContain("Bing has stopped treating");
  });

  it("returns null with nothing to report", () => {
    expect(buildBingLegacyIssue(new Map(), new Date())).toBeNull();
  });
});
