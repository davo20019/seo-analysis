import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { analyzeSite } from "../../src/analyzer.js";
import { parseRetryAfter, resetOriginPauses } from "../../src/crawl/http.js";
import { FAST } from "../helpers/site-server.js";

const html = (body: string) =>
  `<!doctype html><html lang="en"><head><title>Rate limit test page</title></head><body><h1>Hi</h1>${body}</body></html>`;

async function withServer(handler: http.RequestListener, fn: (origin: string) => Promise<void>) {
  const server = http.createServer(handler);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

afterEach(() => resetOriginPauses());

describe("parseRetryAfter", () => {
  it("reads seconds and HTTP dates", () => {
    expect(parseRetryAfter("3")).toBe(3000);
    expect(parseRetryAfter(new Date(10_000).toUTCString(), 4_000)).toBe(6000);
    expect(parseRetryAfter("soon")).toBeNull();
    expect(parseRetryAfter(undefined)).toBeNull();
  });
});

describe("rate limiting", () => {
  it("honors Retry-After and then checks the page", async () => {
    let throttled = 0;
    await withServer((req, res) => {
      res.setHeader("content-type", "text/html");
      if (req.url === "/" && throttled === 0) {
        throttled += 1;
        res.statusCode = 429;
        res.setHeader("retry-after", "1");
        res.end("slow down");
        return;
      }
      res.end(html("<p>ok</p>"));
    }, async (origin) => {
      const started = Date.now();
      const report = await analyzeSite(`${origin}/`, { ...FAST, retries: 2, maxPages: 1, seedSitemap: false, probes: false });
      expect(Date.now() - started).toBeGreaterThanOrEqual(950);
      expect(report.pages[0].status).toBe(200);
      expect(report.pages[0].issues.map((i) => i.code)).not.toContain("HTTP_ERROR");
    });
  });

  it("reports a page that stays throttled as not checked, not broken", async () => {
    await withServer((req, res) => {
      res.setHeader("content-type", "text/html");
      if (req.url === "/") {
        res.end(html('<a href="/busy">busy</a>'));
        return;
      }
      if (req.url !== "/busy") {
        res.statusCode = 404;
        res.end("nope");
        return;
      }
      res.statusCode = 429;
      res.setHeader("retry-after", "3600");
      res.end("slow down");
    }, async (origin) => {
      const started = Date.now();
      const report = await analyzeSite(`${origin}/`, { ...FAST, retries: 2, maxPages: 2, seedSitemap: false, probes: false });
      // A Retry-After beyond the cap is not waited out.
      expect(Date.now() - started).toBeLessThan(8000);
      const busy = report.pages.find((p) => p.url.endsWith("/busy"));
      const codes = busy?.issues.map((i) => i.code) ?? [];
      expect(codes).toContain("CRAWL_RATE_LIMITED");
      expect(codes).not.toContain("HTTP_ERROR");
    });
  }, 60_000);
});
