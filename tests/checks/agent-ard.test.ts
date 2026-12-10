import { describe, expect, it } from "vitest";

import { ardLocations, checkArd, validateArdManifest } from "../../src/checks/agent-ard.js";
import type { ProbeFetcher } from "../../src/checks/agent-probes.js";
import { probeWellKnownEndpoints } from "../../src/checks/agent-probes.js";
import type { AgentWellKnownProbe } from "../../src/types.js";

const good = {
  entries: [
    {
      identifier: "urn:air:example.com:weather-server",
      displayName: "Weather",
      type: "application/mcp-server-card+json",
      url: "https://example.com/mcp/server-card",
      representativeQueries: ["weather in Quito", "rain tomorrow"],
    },
    {
      identifier: "urn:air:example.com:finance:trading:trader",
      displayName: "Trader",
      type: "application/a2a-agent-card+json",
      data: { name: "Trader" },
      trustManifest: { identity: "did:web:example.com" },
    },
  ],
};

describe("validateArdManifest", () => {
  it("accepts a conforming manifest, including multi-segment identifiers and extension members", () => {
    expect(validateArdManifest(good)).toEqual([]);
    expect(validateArdManifest({ ...good, collections: [], "x:custom": 1 })).toEqual([]);
  });

  it("reports each MUST violation", () => {
    const problems = validateArdManifest({
      entries: [
        { identifier: "weather", displayName: "W", type: "application/json", url: "https://x" },
        { identifier: "urn:air:example.com:a", type: "application/json" },
        { identifier: "urn:air:example.com:b", displayName: "B", type: "t", url: "u", data: {} },
        { identifier: "urn:air:example.com:c", displayName: "C", type: "t", url: "u", trustManifest: {} },
        { identifier: "urn:air:example.com:d", displayName: "D", type: "t", url: "u", representativeQueries: "x" },
        "nope",
      ],
    });
    expect(problems).toEqual([
      "entry weather: identifier isn't urn:air:<publisher>:<name>",
      "entry urn:air:example.com:a lacks displayName",
      "entry urn:air:example.com:a has neither url nor data",
      "entry urn:air:example.com:b has both url and data",
      "entry urn:air:example.com:c: trustManifest has no identity",
      "entry urn:air:example.com:d: representativeQueries isn't an array of strings",
      "entry 6 is not an object",
    ]);
    expect(validateArdManifest({})).toEqual(["no `entries` array"]);
  });
});

describe("ardLocations", () => {
  it("collects Agentmap, <link rel=ard> and Link header locations, resolved and deduplicated", () => {
    expect(ardLocations({
      baseUrl: "https://example.com/en",
      agentmap: ["https://example.com/.well-known/ard.json"],
      linkTags: ["/agents.json", "mailto:x@example.com"],
      linkHeader: [{ href: "/agents.json", rels: ["ard"] }, { href: "/x", rels: ["alternate"] }],
    })).toEqual([
      { url: "https://example.com/.well-known/ard.json", via: "robots.txt Agentmap" },
      { url: "https://example.com/agents.json", via: '<link rel="ard">' },
    ]);
  });
});

function fetcherFrom(routes: Record<string, { status: number; body: string }>): ProbeFetcher & { calls: string[] } {
  const calls: string[] = [];
  const f = (async (url: string) => {
    calls.push(url);
    const r = routes[url] ?? { status: 404, body: "not found" };
    return { status: r.status, headers: { "content-type": "application/json" }, text: r.body };
  }) as ProbeFetcher & { calls: string[] };
  f.calls = calls;
  return f;
}

describe("checkArd (AGENT_ARD_INVALID)", () => {
  const origin = "https://example.com";

  it("is silent when nothing is published or advertised", async () => {
    expect(await checkArd({ origin, wellKnown: undefined, locations: [], fetcher: fetcherFrom({}) })).toEqual([]);
  });

  it("reports spec problems found by the well-known probe", async () => {
    const fetcher = fetcherFrom({ "https://example.com/.well-known/ard.json": { status: 200, body: JSON.stringify({ entries: [{ identifier: "x", displayName: "X", type: "t", url: "u" }] }) } });
    const probes = await probeWellKnownEndpoints(origin, fetcher);
    const ard = probes.find((p) => p.name === "ard");
    expect(ard?.present).toBe(true);
    expect(ard?.specProblems).toEqual(["entry x: identifier isn't urn:air:<publisher>:<name>"]);
    const issues = await checkArd({ origin, wellKnown: ard, locations: [], fetcher });
    expect(issues.map((i) => [i.code, i.severity])).toEqual([["AGENT_ARD_INVALID", "low"]]);
    expect(issues[0].message).toContain("/.well-known/ard.json: entry x");
  });

  it("fetches advertised locations (at most 2) and reports 404s and invalid documents", async () => {
    const fetcher = fetcherFrom({
      "https://example.com/agents.json": { status: 200, body: JSON.stringify({ entries: [{ identifier: "urn:air:example.com:a", displayName: "A", type: "t" }] }) },
    });
    const issues = await checkArd({
      origin,
      wellKnown: undefined,
      locations: [
        { url: "https://example.com/agents.json", via: '<link rel="ard">' },
        { url: "https://example.com/missing.json", via: "robots.txt Agentmap" },
        { url: "https://example.com/third.json", via: "robots.txt Agentmap" },
      ],
      fetcher,
    });
    expect(fetcher.calls).toEqual(["https://example.com/agents.json", "https://example.com/missing.json"]);
    expect(issues[0].message).toContain("agents.json: entry urn:air:example.com:a has neither url nor data");
    expect(issues[0].message).toContain("missing.json (advertised by robots.txt Agentmap) returned 404");
  });

  it("reuses the well-known probe for an advertised well-known URL instead of fetching it again", async () => {
    const wellKnown: AgentWellKnownProbe = { name: "ard", url: `${origin}/.well-known/ard.json`, status: 404, present: false };
    const fetcher = fetcherFrom({});
    const issues = await checkArd({
      origin,
      wellKnown,
      locations: [{ url: `${origin}/.well-known/ard.json`, via: "robots.txt Agentmap" }],
      fetcher,
    });
    expect(fetcher.calls).toEqual([]);
    expect(issues[0].message).toContain("returned 404");
  });

  it("doesn't report a location whose fetch failed (network error or exhausted budget)", async () => {
    const failing: ProbeFetcher = async () => { throw new Error("probe budget exhausted"); };
    expect(await checkArd({ origin, wellKnown: undefined, locations: [{ url: `${origin}/a.json`, via: "x" }], fetcher: failing })).toEqual([]);
  });

  it("never penalizes a valid ai-catalog.json (the MCP location)", async () => {
    const fetcher = fetcherFrom({ "https://example.com/.well-known/ai-catalog.json": { status: 200, body: JSON.stringify({ specVersion: "1.0", entries: [{ identifier: "x", type: "application/mcp-server-card+json", url: "/mcp/server-card" }] }) } });
    const probes = await probeWellKnownEndpoints(origin, fetcher);
    const catalog = probes.find((p) => p.name === "ai-catalog");
    expect(catalog?.present).toBe(true);
    expect(catalog?.specProblems).toBeUndefined();
    expect(await checkArd({ origin, wellKnown: probes.find((p) => p.name === "ard"), locations: [], fetcher })).toEqual([]);
  });
});
