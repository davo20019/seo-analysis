import http from "node:http";
import type { AddressInfo } from "node:net";

import { describe, expect, it } from "vitest";

import { analyzeSite } from "../../src/analyzer.js";
import type { PageReport } from "../../src/types.js";
import { FAST, html, withSite } from "../helpers/site-server.js";

const codes = (page: PageReport | undefined): string[] => page?.issues.map((i) => i.code) ?? [];

async function single(body: string, head = "<title>Single test page title</title>", headers: Record<string, string> = {}): Promise<PageReport> {
  let page: PageReport | undefined;
  await withSite({ "/": { body: html(body, head), headers } }, async (origin) => {
    const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 1, seedSitemap: false });
    page = report.pages[0];
  });
  return page as PageReport;
}

describe("v0.9 page analysis wiring", () => {
  it("does not report SCHEMA_MISSING for Microdata-only or RDFa-only pages", async () => {
    const micro = await single(`<div itemscope itemtype="https://schema.org/Product"><span itemprop="name">X</span></div>`);
    expect(codes(micro)).not.toContain("SCHEMA_MISSING");
    expect(micro.checks.schemaTypes).toContain("Product");
    const rdfa = await single(`<div vocab="https://schema.org/" typeof="Organization"><span property="name">X</span></div>`);
    expect(codes(rdfa)).not.toContain("SCHEMA_MISSING");
  });

  it("lets a 63-character narrow title pass and flags a wide one with a pixel estimate", async () => {
    const narrow = "illicit little lists, i.e. tiny titles fit fine in little lines";
    expect(narrow.length).toBeGreaterThanOrEqual(60);
    expect(codes(await single("<p>x</p>", `<title>${narrow}</title>`))).not.toContain("TITLE_TOO_LONG");
    const wide = await single("<p>x</p>", "<title>WWWWWWWWWW MMMMMMMMMM WWWWWWWWWW MMMMMMMMMM</title>");
    const issue = wide.issues.find((i) => i.code === "TITLE_TOO_LONG");
    expect(issue?.message).toMatch(/\d+px/);
  });

  it("parses googlebot meta noindex as noindex and other bots' noindex as ROBOTS_META_BOT_NOINDEX", async () => {
    const g = await single("<p>x</p>", `<title>Single test page title</title><meta name="googlebot" content="noindex">`);
    expect(codes(g)).toContain("ROBOTS_NOINDEX");
    const b = await single("<p>x</p>", `<title>Single test page title</title><meta name="bingbot" content="noindex">`);
    expect(codes(b)).toContain("ROBOTS_META_BOT_NOINDEX");
    expect(codes(b)).not.toContain("ROBOTS_NOINDEX");
  });

  it("reports nosnippet in meta as AI_SNIPPET_OPTOUT", async () => {
    const p = await single("<p>x</p>", `<title>Single test page title</title><meta name="robots" content="nosnippet">`);
    expect(p.issues.find((i) => i.code === "AI_SNIPPET_OPTOUT")?.severity).toBe("medium");
  });

  it("keeps repeated X-Robots-Tag header lines separate", async () => {
    const server = http.createServer((_req, res) => {
      res.setHeader("content-type", "text/html");
      res.setHeader("x-robots-tag", ["googlebot: nofollow", "noindex"]);
      res.end(html("<p>x</p>", "<title>Single test page title</title>"));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const report = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 1, seedSitemap: false });
      const noindex = report.pages[0].issues.find((i) => i.code === "HEADER_X_ROBOTS_NOINDEX");
      expect(noindex).toBeDefined();
      expect(noindex?.message).not.toMatch(/googlebot/);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  it("is quiet on a clean, well-formed page", async () => {
    const p = await single(
      `<header><nav><a href="/">Home</a></nav></header><main><h1>Hello world</h1><p>Plain content.</p><img src="/a.png" alt="A" width="10" height="10"></main>`,
      `<title>Single test page title</title><meta name="description" content="A description of this page that is long enough to pass the check, I hope so.">`,
    );
    const newCodes = ["CONTENT_JS_DEPENDENT", "SOFT_404_CANDIDATE", "HTML_EXCEEDS_GOOGLEBOT_LIMIT", "AI_SNIPPET_OPTOUT",
      "ROBOTS_META_BOT_NOINDEX", "CONTENT_BYLINE_MISSING", "CONTENT_DATE_MISSING", "CONTENT_STRUCTURE_FLAT",
      "AI_DATA_NOSNIPPET_BROAD", "A11Y_CONTROL_NO_NAME", "A11Y_FORM_FIELD_UNLABELED", "SEC_MIXED_CONTENT",
      "PERF_LCP_IMAGE_LAZY", "PERF_DOM_SIZE_EXCESSIVE", "SCHEMA_DATE_INCONSISTENT"];
    expect(codes(p).filter((c) => newCodes.includes(c))).toEqual([]);
  });
});
