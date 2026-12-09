import { describe, it, expect } from "vitest";
import {
  AI_USER_AGENTS,
  AI_BOTS,
  KNOWN_AI_USER_AGENTS,
  evaluateAiBotPolicy,
  checkAiSearchCrawlersBlocked,
  parseContentSignals,
  parseContentUsage,
  hasUsageAiTrainingGroup,
  checkAiPreferenceConflict,
} from "../../src/checks/agent-readiness-checks.js";
import { parseRobotsTxt } from "../../src/checks/robots-checks.js";

const groupsOf = (text: string) => parseRobotsTxt(text).groups;

describe("AI_USER_AGENTS registry (C1)", () => {
  const find = (t: string) => AI_USER_AGENTS.find((a) => a.token === t);

  it("tags each token with a purpose", () => {
    for (const t of ["GPTBot", "ClaudeBot", "Google-Extended", "Applebot-Extended", "CCBot", "Meta-ExternalAgent", "Amazonbot", "MistralAI-Training", "Bytespider", "cohere-ai", "__usage_ai-training"]) {
      expect(find(t)?.purpose, t).toBe("training");
    }
    for (const t of ["OAI-SearchBot", "Claude-SearchBot", "PerplexityBot", "Bingbot", "Applebot", "DuckAssistBot", "Amzn-SearchBot", "meta-webindexer", "MistralAI-Index"]) {
      expect(find(t)?.purpose, t).toBe("search");
    }
    for (const t of ["ChatGPT-User", "Claude-User", "Perplexity-User", "Meta-ExternalFetcher", "Amzn-User", "MistralAI-User"]) {
      expect(find(t)?.purpose, t).toBe("user");
    }
    for (const t of ["Google-Agent", "Claude-Agent"]) expect(find(t)?.purpose, t).toBe("agent");
    for (const t of ["anthropic-ai", "Claude-Web"]) {
      expect(find(t)?.purpose, t).toBe("legacy");
      expect(find(t)?.note).toMatch(/ineffective; replace with ClaudeBot or Claude-SearchBot/);
    }
    for (const t of ["GoogleOther", "Google-CloudVertexBot", "OAI-AdsBot"]) expect(find(t)?.purpose, t).toBe("info");
  });

  it("has docs URLs and published UA strings for the edge-probe tokens", () => {
    expect(AI_USER_AGENTS.every((a) => /^https:\/\//.test(a.docsUrl))).toBe(true);
    for (const t of ["OAI-SearchBot", "Claude-SearchBot", "PerplexityBot", "ChatGPT-User"]) {
      expect(find(t)?.uaString, t).toContain(`${t}/`);
    }
    expect(find("OAI-SearchBot")?.ipListUrl).toBe("https://openai.com/searchbot.json");
  });

  it("keeps the legacy exports in sync", () => {
    expect(KNOWN_AI_USER_AGENTS).toEqual(AI_USER_AGENTS.map((a) => a.token));
    expect(AI_BOTS.find((b) => b.token === "GPTBot")).toMatchObject({ operator: "OpenAI", category: "training" });
  });
});

describe("evaluateAiBotPolicy (C3)", () => {
  const origin = "https://example.com";
  const get = (policy: ReturnType<typeof evaluateAiBotPolicy>, ua: string) => policy.find((p) => p.userAgent === ua)!;

  it("reports the effective state when only * applies", () => {
    const policy = evaluateAiBotPolicy("User-agent: *\nDisallow: /\n", origin);
    expect(get(policy, "GPTBot")).toMatchObject({ status: "blocked", source: "wildcard", category: "training" });
    expect(get(policy, "OAI-SearchBot")).toMatchObject({ status: "blocked", source: "wildcard" });
  });

  it("never reports unspecified: no group means allowed by default", () => {
    const policy = evaluateAiBotPolicy("", origin);
    expect(policy.every((p) => p.status !== "unspecified")).toBe(true);
    expect(get(policy, "GPTBot")).toMatchObject({ status: "allowed", source: "none" });
  });

  it("accepts parsed groups", () => {
    const policy = evaluateAiBotPolicy(groupsOf("User-agent: GPTBot\nDisallow: /\n"), origin);
    expect(get(policy, "GPTBot")).toMatchObject({ status: "blocked", source: "specific", matchedRule: "User-agent: GPTBot" });
  });

  it("does not let __usage_ai-training inherit *", () => {
    const policy = evaluateAiBotPolicy("User-agent: *\nDisallow: /\n", origin);
    expect(get(policy, "__usage_ai-training")).toMatchObject({ status: "allowed", source: "none" });
  });

  it("no longer applies anthropic-ai rules to ClaudeBot and marks the legacy token", () => {
    const policy = evaluateAiBotPolicy("User-agent: anthropic-ai\nDisallow: /\n", origin);
    expect(get(policy, "ClaudeBot").status).toBe("allowed");
    expect(get(policy, "anthropic-ai")).toMatchObject({ status: "blocked", category: "legacy", source: "specific" });
  });

  it("does not evaluate agents without a robots token", () => {
    const policy = evaluateAiBotPolicy("User-agent: *\nDisallow: /\n", origin);
    const agent = get(policy, "Google-Agent");
    expect(agent).toMatchObject({ status: "allowed", category: "agent", source: "none" });
    expect(agent.note).toMatch(/not controllable by robots\.txt/i);
  });

  it("marks partial when crawled paths are blocked", () => {
    const policy = evaluateAiBotPolicy("User-agent: *\nDisallow: /blog/\n", origin, [
      "https://example.com/blog/a",
      "https://example.com/about",
      "https://other.com/blog/b",
    ]);
    expect(get(policy, "PerplexityBot")).toMatchObject({ status: "partial", source: "wildcard", blockedPaths: ["/blog/a"] });
  });
});

describe("checkAiSearchCrawlersBlocked", () => {
  const run = (text: string, probes: string[] = [], robotsBlocksAll = false) =>
    checkAiSearchCrawlersBlocked(groupsOf(text), probes, { robotsBlocksAll });

  it("is silent when search crawlers are allowed (training opt-out only)", () => {
    expect(run("User-agent: GPTBot\nUser-agent: ClaudeBot\nUser-agent: Google-Extended\nUser-agent: CCBot\nDisallow: /\n\nUser-agent: *\nDisallow: /admin/\n", ["/blog/a"])).toEqual([]);
  });

  it("is silent with no robots rules", () => {
    expect(run("", ["/a"])).toEqual([]);
  });

  it("is high when search bots inherit a * disallow at /", () => {
    const issues = run("User-agent: Googlebot\nAllow: /\n\nUser-agent: *\nDisallow: /\n");
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ code: "AI_SEARCH_CRAWLERS_BLOCKED", severity: "high" });
    expect(issues[0].message).toMatch(/OAI-SearchBot/);
    expect(issues[0].message).toMatch(/User-agent: \*/);
    expect(issues[0].recommendation).toMatch(/GPTBot, ClaudeBot, Google-Extended/);
  });

  it("is medium when a bot's own group blocks it", () => {
    const issues = run("User-agent: PerplexityBot\nDisallow: /\n");
    expect(issues).toHaveLength(1);
    expect(issues[0].severity).toBe("medium");
    expect(issues[0].message).toMatch(/PerplexityBot/);
    expect(issues[0].message).not.toMatch(/OAI-SearchBot/);
  });

  it("is medium when * blocks only some probe paths, and lists up to 3", () => {
    const issues = run("User-agent: *\nDisallow: /blog/\n", ["/blog/a", "/blog/b", "/blog/c", "/blog/d", "/about"]);
    expect(issues[0].severity).toBe("medium");
    expect(issues[0].message).toMatch(/\/blog\/a/);
    expect(issues[0].message).not.toMatch(/\/blog\/d/);
  });

  it("is medium when a named group blocks some probe paths", () => {
    const issues = run("User-agent: OAI-SearchBot\nDisallow: /docs/\n", ["/docs/x"]);
    expect(issues[0].severity).toBe("medium");
    expect(issues[0].message).toMatch(/\/docs\/x/);
  });

  it("is suppressed when robots.txt blocks everything", () => {
    expect(run("User-agent: *\nDisallow: /\n", [], true)).toEqual([]);
  });
});

describe("parseContentSignals (C4)", () => {
  it("reads the * group's signals", () => {
    const s = parseContentSignals("User-agent: *\nContent-Signal: search=yes, ai-train=no, ai-input=yes\nAllow: /\n");
    expect(s).toMatchObject({ search: "yes", aiTrain: "no", aiInput: "yes" });
    expect(s.invalid).toBeUndefined();
  });

  it("returns unspecified with no declarations", () => {
    expect(parseContentSignals("User-agent: *\nDisallow: /private/\n")).toEqual({
      search: "unspecified",
      aiTrain: "unspecified",
      aiInput: "unspecified",
    });
  });

  it("keeps a named group's signals out of the site result", () => {
    const s = parseContentSignals("User-agent: GPTBot\nContent-Signal: ai-train=no\nDisallow: /\n");
    expect(s.aiTrain).toBe("unspecified");
    expect(s.byGroup?.gptbot?.aiTrain).toBe("no");
  });

  it("treats a line before any group as *", () => {
    expect(parseContentSignals("Content-Signal: ai-train=no\nUser-agent: *\nAllow: /\n").aiTrain).toBe("no");
  });

  it("rejects values other than yes/no", () => {
    const s = parseContentSignals("User-agent: *\nContent-Signal: search=allow, ai-train=true, ai-input=no\n");
    expect(s).toMatchObject({ search: "unspecified", aiTrain: "unspecified", aiInput: "no" });
    expect(s.invalid).toEqual(["search=allow", "ai-train=true"]);
  });

  it("lets the HTTP header fill in and override", () => {
    const s = parseContentSignals("User-agent: *\nContent-Signal: search=yes, ai-train=yes\n", ["ai-train=no, ai-input=yes"]);
    expect(s).toMatchObject({ search: "yes", aiTrain: "no", aiInput: "yes" });
  });
});

describe("parseContentUsage", () => {
  it("parses robots.txt lines with and without a path, plus the header", () => {
    const u = parseContentUsage("User-agent: *\nContent-Usage: train-ai=n, search=y\nContent-Usage: /private/ ai-use=n\n", ["train-ai=n"]);
    expect(u.rules).toEqual([
      { path: null, prefs: { "train-ai": "n", search: "y" } },
      { path: "/private/", prefs: { "ai-use": "n" } },
      { path: null, prefs: { "train-ai": "n" } },
    ]);
    expect(u.invalid).toEqual([]);
  });

  it("flags unknown keys (incl. train-genai) and bad values", () => {
    const u = parseContentUsage("Content-Usage: train-genai=n, search=yes, train-ai=n\n");
    expect(u.invalid).toEqual(["train-genai=n", "search=yes"]);
    expect(u.rules).toEqual([{ path: null, prefs: { "train-ai": "n" } }]);
  });

  it("is empty without declarations", () => {
    expect(parseContentUsage("User-agent: *\nAllow: /\n")).toEqual({ rules: [], invalid: [] });
  });
});

describe("hasUsageAiTrainingGroup", () => {
  it("detects the AIPREF training group", () => {
    expect(hasUsageAiTrainingGroup(groupsOf("User-agent: __usage_ai-training\nDisallow: /\n"))).toBe(true);
    expect(hasUsageAiTrainingGroup(groupsOf("User-agent: *\nDisallow: /\n"))).toBe(false);
  });
});

describe("checkAiPreferenceConflict", () => {
  const noSignals = { search: "unspecified", aiTrain: "unspecified", aiInput: "unspecified" } as const;
  const emptyUsage = { rules: [], invalid: [] };

  it("is silent when nothing is declared", () => {
    expect(checkAiPreferenceConflict({ signals: { ...noSignals }, usage: emptyUsage, aiSearchBlocked: true, groups: [] })).toEqual([]);
  });

  it("is silent when ai-train=no is backed by crawler rules", () => {
    const groups = groupsOf("User-agent: GPTBot\nDisallow: /\n");
    expect(checkAiPreferenceConflict({ signals: { ...noSignals, aiTrain: "no" }, usage: emptyUsage, aiSearchBlocked: false, groups })).toEqual([]);
  });

  it("is silent when a __usage_ai-training group exists", () => {
    const groups = groupsOf("User-agent: __usage_ai-training\nDisallow: /\n");
    expect(checkAiPreferenceConflict({ signals: { ...noSignals, aiTrain: "no" }, usage: emptyUsage, aiSearchBlocked: false, groups })).toEqual([]);
  });

  it("(a) flags search=yes while AI search crawlers are blocked", () => {
    const issues = checkAiPreferenceConflict({ signals: { ...noSignals, search: "yes" }, usage: emptyUsage, aiSearchBlocked: true, groups: [] });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ code: "AI_PREFERENCE_CONFLICT", severity: "low" });
    expect(issues[0].message).toMatch(/search=yes/);
  });

  it("(b) flags an unbacked training opt-out, citing Google's stated intent", () => {
    const issues = checkAiPreferenceConflict({
      signals: { ...noSignals },
      usage: { rules: [{ path: null, prefs: { "train-ai": "n" } }], invalid: [] },
      aiSearchBlocked: false,
      groups: groupsOf("User-agent: *\nAllow: /\n"),
    });
    expect(issues).toHaveLength(1);
    expect(issues[0].message).toMatch(/isn't backed by crawler rules/);
    expect(issues[0].message).toMatch(/intends to support/);
    expect(issues[0].message).toMatch(/early 2027/);
  });

  it("(c) flags invalid syntax", () => {
    const issues = checkAiPreferenceConflict({
      signals: { ...noSignals, invalid: ["search=allow"] },
      usage: { rules: [], invalid: ["train-genai=n"] },
      aiSearchBlocked: false,
      groups: [],
    });
    expect(issues).toHaveLength(1);
    expect(issues[0].message).toMatch(/search=allow/);
    expect(issues[0].message).toMatch(/train-genai=n/);
  });
});
