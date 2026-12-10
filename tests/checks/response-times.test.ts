import { describe, expect, it } from "vitest";

import { checkResponseTimes, summarizeResponseTimes } from "../../src/checks/response-times.js";
import { createEmptyChecks } from "../../src/crawl/util.js";
import type { PageReport } from "../../src/types.js";

function page(path: string, ttfbMs: number | null, htmlBytes = 1000, status = 200): PageReport {
  const url = `https://a.test${path}`;
  return {
    url,
    finalUrl: url,
    status,
    contentType: "text/html",
    redirectChain: [],
    checks: { ...createEmptyChecks(), htmlBytes },
    issues: [],
    discoveredLinks: [],
    ...(ttfbMs === null ? {} : { timing: { ttfbMs, totalMs: ttfbMs + 20 } }),
  };
}

describe("summarizeResponseTimes", () => {
  it("computes median, p90 and the slowest and heaviest pages from 2xx HTML pages", () => {
    const pages = [page("/a", 100, 500), page("/b", 300, 9000), page("/c", 200, 700), page("/d", 900, 600), page("/e", 5000, 100, 404)];
    const s = summarizeResponseTimes(pages)!;
    expect(s.pagesMeasured).toBe(4);
    expect(s.ttfbMedianMs).toBe(250);
    expect(s.ttfbP90Ms).toBe(900);
    expect(s.htmlBytesMedian).toBe(650);
    expect(s.slowestPages[0]).toEqual({ url: "https://a.test/d", ttfbMs: 900, htmlBytes: 600 });
    expect(s.heaviestPages[0]).toEqual({ url: "https://a.test/b", htmlBytes: 9000 });
  });

  it("is undefined when no page has a timing (rendered crawl)", () => {
    expect(summarizeResponseTimes([page("/a", null)])).toBeUndefined();
  });
});

describe("checkResponseTimes (SITE_RESPONSE_SLOW)", () => {
  it("fires only on a median over 1 s with at least 5 measured pages", () => {
    const slow = summarizeResponseTimes([1200, 1500, 1100, 1300, 400].map((t, i) => page(`/${i}`, t)));
    const [issue] = checkResponseTimes(slow);
    expect([issue.code, issue.severity]).toEqual(["SITE_RESPONSE_SLOW", "low"]);
    expect(issue.message).toMatch(/median .* 1200 ms/);
    // One very slow page does not move the median.
    expect(checkResponseTimes(summarizeResponseTimes([90, 120, 80, 100, 9000].map((t, i) => page(`/${i}`, t))))).toEqual([]);
    // Too few pages to judge.
    expect(checkResponseTimes(summarizeResponseTimes([3000, 3000].map((t, i) => page(`/${i}`, t))))).toEqual([]);
  });
});
