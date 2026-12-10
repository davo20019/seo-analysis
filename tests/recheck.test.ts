import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { analyzeSite } from "../src/analyzer.js";
import { recheckSaved } from "../src/commands/recheck.js";
import { compareRecheck, pickRecheckUrls, recheckable, renderRecheckAgent } from "../src/recheck.js";
import { parseCommandLine } from "../src/cli/options.js";
import type { PageReport, SiteReport } from "../src/types.js";
import { FAST } from "./helpers/site-server.js";

const page = (url: string, codes: string[], status = 200): PageReport =>
  ({ url, finalUrl: url, status, issues: codes.map((code) => ({ code, severity: "low", message: "", recommendation: "" })) }) as unknown as PageReport;
const report = (pages: PageReport[]): SiteReport => ({ startUrl: "https://x.test/", pages }) as unknown as SiteReport;

describe("recheck comparison", () => {
  it("splits codes into fixed, remaining, new and unverified", () => {
    const saved = report([page("https://x.test/a", ["TITLE_MISSING", "IMAGE_ALT_MISSING", "TITLE_DUPLICATE_SITEWIDE", "GSC_NOT_INDEXED"])]);
    const fresh = report([page("https://x.test/a", ["IMAGE_ALT_MISSING", "H1_MISSING"])]);
    const r = compareRecheck(saved, fresh, ["https://x.test/a"]);
    expect(r.pages[0]).toMatchObject({
      fixed: ["TITLE_MISSING"],
      remaining: ["IMAGE_ALT_MISSING"],
      added: ["H1_MISSING"],
      unverified: ["GSC_NOT_INDEXED", "TITLE_DUPLICATE_SITEWIDE"],
    });
    expect(r.totals).toEqual({ fixed: 1, remaining: 1, added: 1, unverified: 2 });
    expect(renderRecheckAgent(r)).toMatch(/PAGE https:\/\/x.test\/a fixed=TITLE_MISSING remaining=IMAGE_ALT_MISSING new=H1_MISSING unverified=/);
  });

  it("never reports a cross-page code as fixed", () => {
    expect(recheckable("TITLE_DUPLICATE_SITEWIDE")).toBe(false);
    expect(recheckable("LH_UNUSED_JAVASCRIPT")).toBe(false);
    expect(recheckable("TITLE_MISSING")).toBe(true);
  });

  it("picks pages by URL, by code, or every page with a recheckable issue", () => {
    const saved = report([
      page("https://x.test/", []),
      page("https://x.test/a", ["TITLE_MISSING"]),
      page("https://x.test/b", ["TITLE_DUPLICATE_SITEWIDE"]),
      page("https://x.test/c", ["H1_MISSING"]),
    ]);
    expect(pickRecheckUrls(saved, { max: 10 })).toEqual(["https://x.test/a", "https://x.test/c"]);
    expect(pickRecheckUrls(saved, { codes: ["H1_MISSING"], max: 10 })).toEqual(["https://x.test/c"]);
    expect(pickRecheckUrls(saved, { urls: ["https://x.test/b"], max: 10 })).toEqual(["https://x.test/b"]);
    expect(pickRecheckUrls(saved, { max: 1 })).toHaveLength(1);
  });

  it("parses `recheck <url>` and its flags", () => {
    const c = parseCommandLine(["recheck", "https://x.test", "--code", "title_missing", "--url", "https://x.test/a", "--format", "agent"]);
    expect(c).toMatchObject({ kind: "recheck", options: { last: "https://x.test", codes: ["TITLE_MISSING"], urls: ["https://x.test/a"], maxPages: 25 } });
  });
});

describe("recheck against a live site", () => {
  it("re-audits only the requested pages and sees the fix", async () => {
    let fixed = false;
    const requested: string[] = [];
    const server = http.createServer((req, res) => {
      requested.push(req.url ?? "");
      res.setHeader("content-type", "text/html");
      if (req.url === "/") {
        res.end('<!doctype html><html lang="en"><head><title>Home page of the test site</title></head><body><h1>Home</h1><a href="/a">a</a><a href="/b">b</a></body></html>');
        return;
      }
      if (req.url === "/a") {
        res.end(`<!doctype html><html lang="en"><head>${fixed ? "<title>Page A has a title now</title>" : ""}</head><body><h1>A</h1></body></html>`);
        return;
      }
      if (req.url === "/b") {
        res.end('<!doctype html><html lang="en"><head><title>Page B of the test site</title></head><body><h1>B</h1></body></html>');
        return;
      }
      res.statusCode = 404;
      res.end("no");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const saved = await analyzeSite(`${origin}/`, { ...FAST, maxPages: 5, seedSitemap: false, probes: false });
      expect(saved.pages.find((p) => p.url.endsWith("/a"))?.issues.map((i) => i.code)).toContain("TITLE_MISSING");
      fixed = true;
      requested.length = 0;
      const r = await recheckSaved({ report: saved, render: false }, { urls: [], codes: ["TITLE_MISSING"], maxPages: 25 }, {
        analyze: (url, o) => analyzeSite(url, { ...FAST, ...o }),
      });
      expect(r.pages.map((p) => p.url)).toEqual([`${origin}/a`]);
      expect(r.pages[0].fixed).toContain("TITLE_MISSING");
      expect(requested).not.toContain("/b");
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});
