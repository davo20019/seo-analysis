import { describe, expect, it } from "vitest";

import { compareUaResponses } from "../../src/checks/agent-ua-content.js";
import { probeEdgeBlocks, type ProbeFetcher } from "../../src/checks/agent-probes.js";

const words = (n: number, seed = "word") => Array.from({ length: n }, (_, i) => `${seed}${i}`).join(" ");
const doc = (title: string, body: string, canonical?: string) =>
  `<!doctype html><html><head><title>${title}</title>${canonical ? `<link rel="canonical" href="${canonical}">` : ""}</head><body><main><p>${body}</p></main><script>var x = "${words(50, "js")}";</script></body></html>`;
const res = (text: string, status = 200) => ({ status, headers: { "content-type": "text/html" }, text });
const URL_ = "https://example.com/post";

describe("compareUaResponses", () => {
  it("is silent when both responses match", () => {
    expect(compareUaResponses({ token: "OAI-SearchBot", url: URL_, baseline: res(doc("Post", words(300))), bot: res(doc("Post", words(300))) })).toEqual([]);
  });

  it("reports text loss, different text, a different title and a different canonical", () => {
    expect(compareUaResponses({ token: "t", url: URL_, baseline: res(doc("Post", words(300))), bot: res(doc("Post", words(40))) })[0]).toMatch(/300 words normally, 40 for the AI user agent/);
    expect(compareUaResponses({ token: "t", url: URL_, baseline: res(doc("Post", words(300))), bot: res(doc("Post", words(300, "other"))) })).toEqual(["the main text is mostly different"]);
    expect(compareUaResponses({ token: "t", url: URL_, baseline: res(doc("Post", words(300))), bot: res(doc("Buy now", words(300))) })[0]).toMatch(/title "buy now" instead of "post"/);
    expect(compareUaResponses({ token: "t", url: URL_, baseline: res(doc("Post", words(300), "/post")), bot: res(doc("Post", words(300), "/other")) })[0]).toMatch(/canonical https:\/\/example.com\/other/);
  });

  it("skips thin client-rendered shells (prerendering for bots is not cloaking) and non-HTML", () => {
    expect(compareUaResponses({ token: "t", url: URL_, baseline: res(doc("App", words(20))), bot: res(doc("Real title", words(600))) })).toEqual([]);
    expect(compareUaResponses({ token: "t", url: URL_, baseline: { status: 200, headers: { "content-type": "application/json" }, text: "{}" }, bot: res(doc("x", "y")) })).toEqual([]);
  });
});

describe("AGENT_UA_CONTENT_DIFFERS via probeEdgeBlocks", () => {
  it("reuses the edge-probe responses and makes no extra requests", async () => {
    const calls: string[] = [];
    const fetcher: ProbeFetcher = async (url, init) => {
      const ua = init?.headers?.["user-agent"] ?? "";
      calls.push(ua);
      return /PerplexityBot/.test(ua) ? res(doc("Post", words(30))) : res(doc("Post", words(300)));
    };
    const issues = await probeEdgeBlocks([URL_], fetcher, ["OAI-SearchBot", "PerplexityBot"]);
    expect(calls).toHaveLength(3); // baseline + 2 bots
    expect(issues.map((i) => [i.code, i.severity])).toEqual([["AGENT_UA_CONTENT_DIFFERS", "medium"]]);
    expect(issues[0].message).toContain("PerplexityBot on https://example.com/post");
    expect(issues[0].message).not.toContain("OAI-SearchBot on");
  });

  it("reports a block and a content difference together", async () => {
    const fetcher: ProbeFetcher = async (_url, init) => {
      const ua = init?.headers?.["user-agent"] ?? "";
      if (/OAI-SearchBot/.test(ua)) return res("denied", 403);
      return /PerplexityBot/.test(ua) ? res(doc("Blocked", words(300, "zz"))) : res(doc("Post", words(300)));
    };
    const codes = (await probeEdgeBlocks([URL_], fetcher, ["OAI-SearchBot", "PerplexityBot"])).map((i) => i.code);
    expect(codes).toEqual(["AGENT_EDGE_BLOCKS_AI_UA", "AGENT_UA_CONTENT_DIFFERS"]);
  });
});
