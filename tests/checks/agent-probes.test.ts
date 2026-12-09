import { describe, it, expect } from "vitest";
import {
  probeSoft404,
  checkSoft404Sitewide,
  probeWellKnownEndpoints,
  checkWellKnownValidity,
  checkDiscoveryConformance,
  parseAgentmap,
  extractArdLinks,
  probeMarkdownNegotiation,
  checkMarkdownNegotiation,
  probeEdgeBlocks,
  probeWebBotAuth,
  type ProbeFetcher,
  type Soft404Probe,
} from "../../src/checks/agent-readiness-checks.js";
import type { AgentWellKnownProbe, MarkdownNegotiationResult } from "../../src/types.js";

type Res = { status: number; headers?: Record<string, string>; text?: string; finalUrl?: string };
type Init = Parameters<ProbeFetcher>[1];

function fetcherFrom(handler: (url: string, init: Init) => Res | null): ProbeFetcher & { calls: Array<{ url: string; init: Init }> } {
  const calls: Array<{ url: string; init: Init }> = [];
  const f = (async (url: string, init?: Init) => {
    calls.push({ url, init });
    const r = handler(url, init);
    if (!r) throw new Error("budget exhausted");
    return { status: r.status, headers: r.headers ?? {}, text: r.text ?? "", ...(r.finalUrl ? { finalUrl: r.finalUrl } : {}) };
  }) as ProbeFetcher & { calls: Array<{ url: string; init: Init }> };
  f.calls = calls;
  return f;
}

const HTML_404 = "<!doctype html><html><head><title>Home</title></head><body>Welcome   to our site</body></html>";

describe("probeSoft404 / checkSoft404Sitewide", () => {
  it("probes a random path and is silent on a real 404", async () => {
    const f = fetcherFrom(() => ({ status: 404, headers: { "content-type": "text/html" }, text: "Not found" }));
    const p = await probeSoft404("https://example.com", f, "abcdef123456");
    expect(f.calls[0].url).toBe("https://example.com/seo-audit-404-abcdef123456");
    expect(p).toMatchObject({ status: 404, soft404: false, contentType: "text/html" });
    expect(checkSoft404Sitewide(p)).toEqual([]);
  });

  it("uses a 12-char token derived from the origin by default, stable across runs", async () => {
    const f = fetcherFrom(() => ({ status: 404 }));
    await probeSoft404("https://example.com", f);
    await probeSoft404("https://example.com", f);
    await probeSoft404("https://other.example", f);
    expect(f.calls[0].url).toMatch(/\/seo-audit-404-[a-f0-9]{12}$/);
    expect(f.calls[1].url).toBe(f.calls[0].url);
    expect(f.calls[2].url.split("-404-")[1]).not.toBe(f.calls[0].url.split("-404-")[1]);
  });

  it("flags a 200 HTML response, reporting the final URL", async () => {
    const f = fetcherFrom(() => ({ status: 200, headers: { "content-type": "text/html; charset=utf-8" }, text: HTML_404, finalUrl: "https://example.com/" }));
    const p = await probeSoft404("https://example.com", f, "x");
    expect(p?.soft404).toBe(true);
    expect(p?.bodyHash).toMatch(/^[0-9a-f]+$/);
    const issues = checkSoft404Sitewide(p);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ code: "SOFT_404_SITEWIDE", severity: "high" });
    expect(issues[0].message).toContain("https://example.com/");
  });

  it("treats a redirect to a final 404 as fine", async () => {
    const f = fetcherFrom(() => ({ status: 404, headers: { "content-type": "text/html" }, finalUrl: "https://example.com/404" }));
    const p = await probeSoft404("https://example.com", f, "x");
    expect(p?.soft404).toBe(false);
    expect(p?.finalUrl).toBe("https://example.com/404");
  });

  it("does not flag a 200 non-HTML body", async () => {
    const f = fetcherFrom(() => ({ status: 200, headers: { "content-type": "application/json" }, text: "{}" }));
    expect((await probeSoft404("https://example.com", f, "x"))?.soft404).toBe(false);
  });

  it("returns null when the fetch fails", async () => {
    const f = fetcherFrom(() => null);
    expect(await probeSoft404("https://example.com", f, "x")).toBeNull();
    expect(checkSoft404Sitewide(null)).toEqual([]);
  });

  it("hashes bodies with collapsed whitespace", async () => {
    const a = await probeSoft404("https://e.com", fetcherFrom(() => ({ status: 200, headers: { "content-type": "text/html" }, text: "<html> a  b </html>" })), "x");
    const b = await probeSoft404("https://e.com", fetcherFrom(() => ({ status: 200, headers: { "content-type": "text/html" }, text: "<html>\na b\n</html>" })), "x");
    expect(a?.bodyHash).toBe(b?.bodyHash);
  });
});

describe("probeWellKnownEndpoints (C5)", () => {
  const origin = "https://example.com";
  const json = (body: unknown, ct = "application/json"): Res => ({ status: 200, headers: { "content-type": ct }, text: JSON.stringify(body) });

  it("is all-absent on a site that 404s everything", async () => {
    const probes = await probeWellKnownEndpoints(origin, fetcherFrom(() => ({ status: 404 })));
    const paths = probes.map((p) => new URL(p.url).pathname);
    expect(paths).toEqual([
      "/.well-known/agent-skills/index.json",
      "/.well-known/api-catalog",
      "/.well-known/mcp/server-card.json",
      "/.well-known/ai-catalog.json",
      "/.well-known/ard.json",
      "/.well-known/agent-card.json",
      "/.well-known/agent.json",
      "/.well-known/ucp",
      "/.well-known/acp.json",
      "/.well-known/oauth-authorization-server",
      "/.well-known/oauth-protected-resource",
    ]);
    expect(probes.every((p) => !p.present && p.valid === undefined)).toBe(true);
    expect(probes.find((p) => p.name === "mcp-server-card")?.legacy).toBe(true);
    expect(probes.find((p) => p.name === "agent-json")?.legacy).toBe(true);
    expect(checkWellKnownValidity(probes)).toEqual([]);
  });

  it("validates minimum fields per endpoint", async () => {
    const bodies: Record<string, Res> = {
      "/.well-known/agent-skills/index.json": json({ skills: [] }),
      "/.well-known/api-catalog": json({ linkset: [] }, "application/linkset+json"),
      "/.well-known/mcp/server-card.json": json({ name: "x", version: "1" }),
      "/.well-known/ai-catalog.json": json({ entries: [] }),
      "/.well-known/ard.json": json({ entries: [] }),
      "/.well-known/agent-card.json": json({ name: "a", skills: [] }),
      "/.well-known/agent.json": json({ name: "a", skills: [] }),
      "/.well-known/ucp": json({ ucp: { version: "2026-01-01", services: {} } }),
      "/.well-known/acp.json": json({ protocol: { version: "1" } }),
      "/.well-known/oauth-authorization-server": json({ issuer: "https://example.com" }),
      "/.well-known/oauth-protected-resource": json({ resource: "https://example.com" }),
    };
    const probes = await probeWellKnownEndpoints(origin, fetcherFrom((u) => bodies[new URL(u).pathname]));
    expect(probes.every((p) => p.present && p.valid)).toBe(true);
    expect(checkWellKnownValidity(probes)).toEqual([]);
  });

  it("marks catch-all HTML, bad JSON, missing fields and baseline matches invalid", async () => {
    const baseline: Soft404Probe = { url: "", status: 200, finalUrl: "", contentType: "application/json", bodyHash: null, soft404: false };
    const catchAll = '{"ok":true}';
    const first = await probeSoft404(origin, fetcherFrom(() => ({ status: 200, headers: { "content-type": "application/json" }, text: catchAll })), "x");
    baseline.bodyHash = first!.bodyHash;
    const bodies: Record<string, Res> = {
      "/.well-known/agent-skills/index.json": { status: 200, headers: { "content-type": "text/html" }, text: HTML_404 },
      "/.well-known/api-catalog": { status: 200, headers: { "content-type": "application/json" }, text: "{nope" },
      "/.well-known/agent-card.json": json({ name: "a" }),
      "/.well-known/ucp": { status: 200, headers: { "content-type": "application/json" }, text: catchAll },
    };
    const probes = await probeWellKnownEndpoints(origin, fetcherFrom((u) => bodies[new URL(u).pathname] ?? { status: 404 }), baseline);
    const byName = Object.fromEntries(probes.map((p) => [p.name, p]));
    expect(byName["agent-skills"]).toMatchObject({ present: false, valid: false, status: 200 });
    expect(byName["agent-skills"].invalidReason).toMatch(/HTML/);
    expect(byName["api-catalog"].invalidReason).toMatch(/JSON/);
    expect(byName["agent-card"].invalidReason).toMatch(/skills/);
    expect(byName["ucp"].invalidReason).toMatch(/non-existent URL/);
    const issues = checkWellKnownValidity(probes);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ code: "AGENT_WELLKNOWN_INVALID", severity: "medium" });
    expect(issues[0].message).toContain("/.well-known/agent-skills/index.json");
    expect(issues[0].message).toContain("/.well-known/ucp");
  });

  it("tolerates fetcher rejection and runs at most 3 at a time", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const f: ProbeFetcher = async (url) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 2));
      inFlight -= 1;
      if (url.includes("ucp")) throw new Error("budget");
      return { status: 404, headers: {}, text: "" };
    };
    const probes = await probeWellKnownEndpoints(origin, f);
    expect(maxInFlight).toBeLessThanOrEqual(3);
    expect(probes.find((p) => p.name === "ucp")).toMatchObject({ status: null, present: false });
  });

  it("keeps only content-type and ACAO headers", async () => {
    const probes = await probeWellKnownEndpoints(origin, fetcherFrom(() => ({
      status: 200,
      headers: { "content-type": "application/json", "access-control-allow-origin": "*", "set-cookie": "x" },
      text: JSON.stringify({ issuer: "x", resource: "y" }),
    })));
    const p = probes.find((x) => x.name === "oauth-authorization-server")!;
    expect(p.headers).toEqual({ "content-type": "application/json", "access-control-allow-origin": "*" });
  });
});

describe("checkDiscoveryConformance", () => {
  const probe = (name: string, extra: Partial<AgentWellKnownProbe> = {}): AgentWellKnownProbe => ({
    name,
    url: `https://example.com/.well-known/${name}`,
    status: 200,
    present: true,
    valid: true,
    headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
    ...extra,
  });

  it("is silent when nothing exists", () => {
    expect(checkDiscoveryConformance([{ name: "api-catalog", url: "x", status: 404, present: false }])).toEqual([]);
  });

  it("is silent for conformant endpoints", () => {
    expect(checkDiscoveryConformance([
      probe("api-catalog", { headers: { "content-type": "application/linkset+json", "access-control-allow-origin": "*" } }),
      probe("mcp-server-card", { legacy: true }),
      probe("ai-catalog"),
      probe("agent-card"),
    ])).toEqual([]);
  });

  it("flags legacy-only locations, wrong media type and missing CORS", () => {
    const issues = checkDiscoveryConformance([
      probe("mcp-server-card", { legacy: true, headers: { "content-type": "application/json" } }),
      probe("agent-json", { legacy: true }),
      probe("api-catalog", { headers: { "content-type": "application/json" } }),
    ]);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ code: "AGENT_DISCOVERY_NONCONFORMANT", severity: "low" });
    expect(issues[0].message).toMatch(/server-card\.json/);
    expect(issues[0].message).toMatch(/agent\.json/);
    expect(issues[0].message).toMatch(/application\/linkset\+json/);
    expect(issues[0].message).toMatch(/Access-Control-Allow-Origin/);
  });

  it("accepts headers passed separately", () => {
    const issues = checkDiscoveryConformance(
      [probe("api-catalog", { headers: undefined })],
      { "api-catalog": { "Content-Type": "application/linkset+json; profile=x" } },
    );
    expect(issues).toEqual([]);
  });
});

describe("parseAgentmap / extractArdLinks", () => {
  it("reads Agentmap lines", () => {
    expect(parseAgentmap("User-agent: *\nAgentmap: https://example.com/.well-known/ard.json\nagentmap: /x.json # c\n")).toEqual([
      "https://example.com/.well-known/ard.json",
      "/x.json",
    ]);
    expect(parseAgentmap("User-agent: *\n")).toEqual([]);
  });

  it("reads <link rel=ard>", () => {
    expect(extractArdLinks('<html><head><link rel="ard" href="/.well-known/ard.json"><link rel="alternate" href="/x"></head></html>')).toEqual([
      "/.well-known/ard.json",
    ]);
  });
});

describe("probeMarkdownNegotiation / checkMarkdownNegotiation (C7)", () => {
  const url = "https://example.com/";
  const isMd = (init: Init) => (init?.headers?.Accept ?? init?.headers?.accept ?? "").startsWith("text/markdown");

  it("reports unsupported and stays silent when HTML comes back", async () => {
    const f = fetcherFrom(() => ({ status: 200, headers: { "content-type": "text/html" }, text: HTML_404 }));
    const r = await probeMarkdownNegotiation(url, f);
    expect(r).toMatchObject({ supported: false, alternates: [] });
    expect(r.defaultAcceptGetsMarkdown).toBeUndefined();
    expect(f.calls).toHaveLength(1);
    expect(checkMarkdownNegotiation(r)).toEqual([]);
  });

  it("is silent for correct negotiation with Vary: Accept", async () => {
    const f = fetcherFrom((_, init) =>
      isMd(init)
        ? { status: 200, headers: { "content-type": "text/markdown; charset=utf-8", vary: "Accept-Encoding, Accept", "content-signal": "ai-train=no", "x-markdown-tokens": "120" }, text: "# Hi" }
        : { status: 200, headers: { "content-type": "text/html" }, text: HTML_404 },
    );
    const r = await probeMarkdownNegotiation(url, f);
    expect(r).toMatchObject({ supported: true, vary: "Accept-Encoding, Accept", contentSignal: "ai-train=no", markdownTokens: "120", bodyLooksHtml: false });
    expect(f.calls).toHaveLength(1);
    expect(checkMarkdownNegotiation(r)).toEqual([]);
  });

  it("(a) medium when Vary lacks Accept, and runs (d)", async () => {
    const f = fetcherFrom((_, init) =>
      isMd(init) ? { status: 200, headers: { "content-type": "text/markdown" }, text: "# Hi" } : { status: 200, headers: { "content-type": "text/html" }, text: HTML_404 },
    );
    const r = await probeMarkdownNegotiation(url, f);
    expect(r.defaultAcceptGetsMarkdown).toBe(false);
    expect(f.calls[1].init?.headers?.Accept).toMatch(/^text\/html,application\/xhtml\+xml/);
    const issues = checkMarkdownNegotiation(r);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ code: "AGENT_MARKDOWN_NEGOTIATION_FLAWED", severity: "medium" });
    expect(issues[0].message).toMatch(/Vary/);
  });

  it("(d) high when the default browser Accept gets markdown", async () => {
    const f = fetcherFrom(() => ({ status: 200, headers: { "content-type": "text/markdown" }, text: "# Hi" }));
    const r = await probeMarkdownNegotiation(url, f);
    expect(r.defaultAcceptGetsMarkdown).toBe(true);
    expect(checkMarkdownNegotiation(r)[0].severity).toBe("high");
  });

  it("(b) flags HTML labelled as markdown", async () => {
    const f = fetcherFrom(() => ({ status: 200, headers: { "content-type": "text/markdown", vary: "Accept" }, text: HTML_404 }));
    const r = await probeMarkdownNegotiation(url, f);
    expect(r.bodyLooksHtml).toBe(true);
    expect(checkMarkdownNegotiation(r)[0].message).toMatch(/HTML/);
  });

  it("(c) probes at most 2 advertised alternates, from <link> and the Link header", async () => {
    const f = fetcherFrom((u, init) => {
      if (u === url && isMd(init)) return { status: 200, headers: { "content-type": "text/html", link: '</c.md>; rel="alternate"; type="text/markdown"' }, text: HTML_404 };
      if (u.endsWith("/a.md")) return { status: 200, headers: { "content-type": "text/markdown" }, text: "# A" };
      if (u.endsWith("/b.md")) return { status: 404 };
      return { status: 200, headers: { "content-type": "text/html" }, text: HTML_404 };
    });
    const r = await probeMarkdownNegotiation(url, f, { alternateHrefs: ["/a.md", "https://example.com/b.md", "/c.md"] });
    expect(r.alternates).toEqual([
      { url: "https://example.com/a.md", status: 200, ok: true },
      { url: "https://example.com/b.md", status: 404, ok: false },
    ]);
    const issues = checkMarkdownNegotiation(r);
    expect(issues[0].severity).toBe("medium");
    expect(issues[0].message).toContain("https://example.com/b.md");
  });

  it("never flags alternates that couldn't be fetched (budget)", () => {
    const r: MarkdownNegotiationResult = {
      supported: false, contentType: null, vary: null, contentSignal: null, markdownTokens: null, bodyLooksHtml: false,
      alternates: [{ url: "https://example.com/a.md", status: null, ok: false }],
    };
    expect(checkMarkdownNegotiation(r)).toEqual([]);
  });

  it("tolerates fetcher rejection", async () => {
    const r = await probeMarkdownNegotiation(url, fetcherFrom(() => null));
    expect(r.supported).toBe(false);
  });
});

describe("probeEdgeBlocks", () => {
  const urls = ["https://example.com/", "https://example.com/blog/post"];
  const ok: Res = { status: 200, headers: { "content-type": "text/html" }, text: HTML_404 };

  it("is silent when every UA gets the same response", async () => {
    const f = fetcherFrom(() => ok);
    expect(await probeEdgeBlocks(urls, f, ["OAI-SearchBot", "Claude-SearchBot", "PerplexityBot", "ChatGPT-User"])).toEqual([]);
    expect(f.calls).toHaveLength(10);
  });

  it("only spoofs tokens robots.txt allows", async () => {
    const f = fetcherFrom(() => ok);
    await probeEdgeBlocks(urls.slice(0, 1), f, ["PerplexityBot", "GPTBot"]);
    expect(f.calls).toHaveLength(2);
    expect(f.calls[1].init?.headers?.["user-agent"]).toMatch(/PerplexityBot\//);
  });

  it("flags a 403 for a spoofed UA as probable, medium", async () => {
    const f = fetcherFrom((_, init) => (init?.headers?.["user-agent"]?.includes("OAI-SearchBot") ? { status: 403 } : ok));
    const issues = await probeEdgeBlocks(urls, f, ["OAI-SearchBot", "PerplexityBot"]);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ code: "AGENT_EDGE_BLOCKS_AI_UA", severity: "medium" });
    expect(issues[0].message).toMatch(/[Pp]robable/);
    expect(issues[0].message).toMatch(/OAI-SearchBot/);
    expect(issues[0].message).not.toMatch(/PerplexityBot/);
    expect(issues[0].message).toMatch(/unverified IP/);
    expect(issues[0].message).toMatch(/seo-audit logs/);
    expect(issues[0].recommendation).toMatch(/Cloudflare AI Crawl Control/);
  });

  it("detects challenge pages served with 200", async () => {
    const f = fetcherFrom((_, init) =>
      init?.headers?.["user-agent"]
        ? { status: 200, headers: { "content-type": "text/html" }, text: "<html><head><title>Just a moment...</title></head></html>" }
        : ok,
    );
    const issues = await probeEdgeBlocks(urls.slice(0, 1), f, ["ChatGPT-User"]);
    expect(issues[0].message).toMatch(/challenge/);
  });

  it("is silent when the baseline is blocked too, or requests are rejected", async () => {
    expect(await probeEdgeBlocks(urls, fetcherFrom(() => ({ status: 403 })), ["OAI-SearchBot"])).toEqual([]);
    expect(await probeEdgeBlocks(urls, fetcherFrom((_, init) => (init?.headers?.["user-agent"] ? null : ok)), ["OAI-SearchBot"])).toEqual([]);
  });
});

describe("probeWebBotAuth", () => {
  it("stays informational and tolerant", async () => {
    expect(await probeWebBotAuth("https://example.com", fetcherFrom(() => null))).toBe(false);
    expect(await probeWebBotAuth("https://example.com", fetcherFrom(() => ({ status: 200 })))).toBe(true);
  });
});
