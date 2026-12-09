import { describe, it, expect } from "vitest";
import {
  evaluateLlmsTxt,
  extractLlmsTxtLinks,
  checkLlmsTxtLinks,
  type ProbeFetcher,
} from "../../src/checks/agent-readiness-checks.js";

type Res = { status: number; headers?: Record<string, string>; text?: string; finalUrl?: string };
type Init = Parameters<ProbeFetcher>[1];

function fetcherFrom(handler: (url: string, init: Init) => Res | null): ProbeFetcher & { calls: Array<{ url: string; method: string }> } {
  const calls: Array<{ url: string; method: string }> = [];
  const f = (async (url: string, init?: Init) => {
    calls.push({ url, method: init?.method ?? "GET" });
    const r = handler(url, init);
    if (!r) throw new Error("network");
    return { status: r.status, headers: r.headers ?? {}, text: r.text ?? "", ...(r.finalUrl ? { finalUrl: r.finalUrl } : {}) };
  }) as ProbeFetcher & { calls: Array<{ url: string; method: string }> };
  f.calls = calls;
  return f;
}

describe("evaluateLlmsTxt (C8)", () => {
  it("detects the v2.1 blockquote summary and Base URL", () => {
    const r = evaluateLlmsTxt("# Example\n\n> Short summary.\n\nBase URL: https://example.com/docs/\n\n## Docs\n- [A](a.md)\n");
    expect(r.hasBlockquoteSummary).toBe(true);
    expect(r.baseUrl).toBe("https://example.com/docs/");
  });

  it("defaults to no summary and null Base URL", () => {
    const r = evaluateLlmsTxt("# Example\n");
    expect(r.hasBlockquoteSummary).toBe(false);
    expect(r.baseUrl).toBeNull();
  });
});

describe("extractLlmsTxtLinks", () => {
  it("resolves relative links against the origin, dedupes, keeps http(s) only", () => {
    const text = "# X\n- [A](/a)\n- [A again](https://example.com/a#top)\n- [B](b.md \"title\")\n- [Mail](mailto:x@y.z)\n- [Ext](https://other.com/x)\n";
    expect(extractLlmsTxtLinks(text, "https://example.com")).toEqual([
      "https://example.com/a",
      "https://example.com/b.md",
      "https://other.com/x",
    ]);
  });

  it("resolves relative links against Base URL", () => {
    expect(extractLlmsTxtLinks("- [A](a.md)\n- [R](/root)", "https://example.com", "https://example.com/docs")).toEqual([
      "https://example.com/docs/a.md",
      "https://example.com/root",
    ]);
  });
});

describe("checkLlmsTxtLinks", () => {
  const html = (body = "<html><head></head><body>ok</body></html>"): Res => ({ status: 200, headers: { "content-type": "text/html" }, text: body });

  it("is silent when links resolve", async () => {
    const f = fetcherFrom((u) => (u.endsWith(".md") ? { status: 200, headers: { "content-type": "text/markdown" } } : html()));
    expect(await checkLlmsTxtLinks(["https://example.com/a.md", "https://example.com/b"], f)).toEqual([]);
  });

  it("judges crawled pages from the crawl and spends requests only on the rest", async () => {
    const requested: string[] = [];
    const f = fetcherFrom((u) => {
      requested.push(u);
      return { status: 404, headers: { "content-type": "application/pdf" } };
    });
    const known = new Map([
      ["https://example.com/a", { status: 200, finalUrl: "https://example.com/a", contentType: "text/html", noindex: null }],
      ["https://example.com/b", { status: 200, finalUrl: "https://example.com/b", contentType: "text/html", noindex: "meta" as const }],
    ]);
    const issues = await checkLlmsTxtLinks(["https://example.com/a", "https://example.com/b", "https://example.com/c.pdf"], f, 10, known);
    expect(requested.every((u) => u === "https://example.com/c.pdf")).toBe(true);
    expect(issues[0]?.message).toMatch(/2 broken or non-indexable URL\(s\) \(of 3 checked\)/);
    expect(issues[0]?.message).toMatch(/b is noindex \(meta robots\)/);
    expect(issues[0]?.message).toMatch(/c\.pdf returns 404/);
  });

  it("uses HEAD first and only GETs HTML targets", async () => {
    const f = fetcherFrom((u) => (u.endsWith(".md") ? { status: 200, headers: { "content-type": "text/markdown" } } : html()));
    await checkLlmsTxtLinks(["https://example.com/a.md", "https://example.com/b"], f);
    expect(f.calls).toEqual([
      { url: "https://example.com/a.md", method: "HEAD" },
      { url: "https://example.com/b", method: "HEAD" },
      { url: "https://example.com/b", method: "GET" },
    ]);
  });

  it("falls back to GET on 405", async () => {
    const f = fetcherFrom((_, init) => (init?.method === "HEAD" ? { status: 405 } : { status: 200, headers: { "content-type": "text/plain" } }));
    expect(await checkLlmsTxtLinks(["https://example.com/a.txt"], f)).toEqual([]);
    expect(f.calls.map((c) => c.method)).toEqual(["HEAD", "GET"]);
  });

  it("flags 4xx/5xx, redirects to the homepage, and noindex", async () => {
    const f = fetcherFrom((u, init) => {
      if (u.endsWith("/gone")) return { status: 404 };
      if (u.endsWith("/err")) return { status: 503 };
      if (u.endsWith("/moved")) return { ...html(), finalUrl: "https://example.com/" };
      if (u.endsWith("/hdr")) return { status: 200, headers: { "content-type": "text/html", "x-robots-tag": "noindex" } };
      if (u.endsWith("/meta")) return init?.method === "HEAD" ? html("") : html('<html><head><meta name="robots" content="noindex, follow"></head></html>');
      return html();
    });
    const issues = await checkLlmsTxtLinks(
      ["https://example.com/gone", "https://example.com/err", "https://example.com/moved", "https://example.com/hdr", "https://example.com/meta", "https://example.com/fine"],
      f,
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ code: "AGENT_LLMSTXT_LINKS_BROKEN", severity: "low" });
    for (const p of ["/gone", "/err", "/moved", "/hdr", "/meta"]) expect(issues[0].message).toContain(`https://example.com${p}`);
    expect(issues[0].message).not.toContain("/fine");
    expect(issues[0].message).toMatch(/5 /);
  });

  it("doesn't flag a link to the homepage itself", async () => {
    const f = fetcherFrom(() => ({ ...html(), finalUrl: "https://example.com/" }));
    expect(await checkLlmsTxtLinks(["https://example.com/"], f)).toEqual([]);
  });

  it("checks at most `max` links and ignores network failures", async () => {
    const f = fetcherFrom(() => null);
    expect(await checkLlmsTxtLinks(["https://example.com/a", "https://example.com/b", "https://example.com/c"], f, 2)).toEqual([]);
    expect(new Set(f.calls.map((c) => c.url)).size).toBe(2);
  });
});
