import { describe, it, expect } from "vitest";
import { parseRobotsTxt, isAllowed, parseRobotsRules, robotsGroupKind } from "../../src/checks/robots-checks.js";

describe("parseRobotsTxt (RFC 9309)", () => {
  it("groups consecutive User-agent lines together", () => {
    const parsed = parseRobotsTxt(`User-agent: Googlebot
User-agent: Bingbot
Disallow: /private/
`);
    expect(parsed.groups).toEqual([
      { userAgents: ["googlebot", "bingbot"], rules: [{ type: "disallow", path: "/private/" }] },
    ]);
    expect(isAllowed(parsed.groups, "Googlebot", "/private/x")).toBe(false);
    expect(isAllowed(parsed.groups, "bingbot", "/private/x")).toBe(false);
  });

  it("does not end a group on blank lines", () => {
    const parsed = parseRobotsTxt(`User-agent: *

Disallow: /
`);
    expect(parsed.groups).toHaveLength(1);
    expect(isAllowed(parsed.groups, "anybot", "/page")).toBe(false);
  });

  it("starts a new group when User-agent follows rules", () => {
    const parsed = parseRobotsTxt(`User-agent: a
Disallow: /a
User-agent: b
Disallow: /b
`);
    expect(parsed.groups).toHaveLength(2);
    expect(isAllowed(parsed.groups, "a", "/b")).toBe(true);
    expect(isAllowed(parsed.groups, "b", "/b")).toBe(false);
  });

  it("collects sitemaps regardless of group, strips BOM and comments", () => {
    const parsed = parseRobotsTxt(`﻿Sitemap: https://x.com/s1.xml
User-agent: * # all
Disallow: /tmp # temp
Sitemap: https://x.com/s2.xml
`);
    expect(parsed.sitemaps).toEqual(["https://x.com/s1.xml", "https://x.com/s2.xml"]);
    expect(parsed.groups[0].rules).toEqual([{ type: "disallow", path: "/tmp" }]);
  });

  it("merges multiple groups for the same agent", () => {
    const parsed = parseRobotsTxt(`User-agent: g
Disallow: /a
User-agent: other
Disallow: /
User-agent: g
Disallow: /b
`);
    expect(isAllowed(parsed.groups, "g", "/a")).toBe(false);
    expect(isAllowed(parsed.groups, "g", "/b")).toBe(false);
    expect(isAllowed(parsed.groups, "g", "/c")).toBe(true);
  });
});

describe("isAllowed (RFC 9309 matching)", () => {
  it("supports * wildcards", () => {
    const { groups } = parseRobotsTxt(`User-agent: *\nDisallow: /*.pdf\n`);
    expect(isAllowed(groups, "x", "/files/a.pdf")).toBe(false);
    expect(isAllowed(groups, "x", "/files/a.pdf?dl=1")).toBe(false);
    expect(isAllowed(groups, "x", "/files/a.html")).toBe(true);
  });

  it("supports $ end anchors", () => {
    const { groups } = parseRobotsTxt(`User-agent: *\nDisallow: /*.pdf$\n`);
    expect(isAllowed(groups, "x", "/a.pdf")).toBe(false);
    expect(isAllowed(groups, "x", "/a.pdf?x=1")).toBe(true);
  });

  it("matches against path + query", () => {
    const { groups } = parseRobotsTxt(`User-agent: *\nDisallow: /search?q=\n`);
    expect(isAllowed(groups, "x", "/search?q=shoes")).toBe(false);
    expect(isAllowed(groups, "x", "/search")).toBe(true);
  });

  it("longest match wins and allow wins ties", () => {
    const { groups } = parseRobotsTxt(`User-agent: *
Disallow: /folder/
Allow: /folder/page
Disallow: /tie
Allow: /tie
`);
    expect(isAllowed(groups, "x", "/folder/page.html")).toBe(true);
    expect(isAllowed(groups, "x", "/folder/other")).toBe(false);
    expect(isAllowed(groups, "x", "/tie")).toBe(true);
  });

  it("normalizes percent-encoding", () => {
    const { groups } = parseRobotsTxt(`User-agent: *\nDisallow: /caf%C3%A9\nDisallow: /%7Euser\n`);
    expect(isAllowed(groups, "x", "/café")).toBe(false);
    expect(isAllowed(groups, "x", "/caf%c3%a9/menu")).toBe(false);
    expect(isAllowed(groups, "x", "/~user/home")).toBe(false);
  });

  it("matches product tokens case-insensitively and ignores * group when a specific group matches", () => {
    const { groups } = parseRobotsTxt(`User-agent: *
Disallow: /

User-agent: GoogleBot
Disallow: /nogoogle
`);
    expect(isAllowed(groups, "googlebot", "/page")).toBe(true);
    expect(isAllowed(groups, "Googlebot/2.1", "/nogoogle")).toBe(false);
    expect(isAllowed(groups, "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)", "/page")).toBe(true);
    expect(isAllowed(groups, "Mozilla/5.0 (Macintosh) Firefox/142.0", "/page")).toBe(false);
  });

  it("always allows /robots.txt and ignores empty Disallow", () => {
    const { groups } = parseRobotsTxt(`User-agent: *\nDisallow:\n`);
    expect(isAllowed(groups, "x", "/anything")).toBe(true);
    const blocked = parseRobotsTxt(`User-agent: *\nDisallow: /\n`).groups;
    expect(isAllowed(blocked, "x", "/robots.txt")).toBe(true);
  });
});

describe("__usage_ai-training (AIPREF training preference token)", () => {
  it("never falls back to the * group", () => {
    const { groups } = parseRobotsTxt(`User-agent: *\nDisallow: /\n`);
    expect(isAllowed(groups, "__usage_ai-training", "/page")).toBe(true);
    expect(robotsGroupKind(groups, "__usage_ai-training")).toBe("none");
  });

  it("obeys its own group", () => {
    const { groups } = parseRobotsTxt(`User-agent: *\nAllow: /\n\nUser-agent: __usage_ai-training\nDisallow: /\n`);
    expect(isAllowed(groups, "__usage_ai-training", "/page")).toBe(false);
    expect(robotsGroupKind(groups, "__usage_ai-training")).toBe("specific");
  });

  it("does not change * fallback for ordinary crawlers", () => {
    const { groups } = parseRobotsTxt(`User-agent: *\nDisallow: /\n`);
    expect(isAllowed(groups, "GPTBot", "/page")).toBe(false);
  });
});

describe("robotsGroupKind", () => {
  it("reports which group decides access for a crawler", () => {
    const { groups } = parseRobotsTxt(`User-agent: *\nDisallow: /x\n\nUser-agent: GPTBot\nDisallow: /\n`);
    expect(robotsGroupKind(groups, "GPTBot")).toBe("specific");
    expect(robotsGroupKind(groups, "ClaudeBot")).toBe("wildcard");
    expect(robotsGroupKind([], "ClaudeBot")).toBe("none");
  });
});

describe("parseRobotsRules (legacy record view)", () => {
  it("keeps rules for every agent in a multi-agent group", () => {
    const rules = parseRobotsRules(`User-agent: a\nUser-agent: b\nDisallow: /x\n`);
    expect(rules["a"]).toEqual([{ type: "disallow", path: "/x" }]);
    expect(rules["b"]).toEqual([{ type: "disallow", path: "/x" }]);
  });
});
