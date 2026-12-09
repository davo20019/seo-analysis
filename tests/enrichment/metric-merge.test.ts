import { describe, expect, it } from "vitest";

import { canonicalizeForMatch, indexByCanonicalUrl } from "../../src/enrichment/url-match.js";
import { mergeGscMetrics } from "../../src/enrichment/gsc.js";
import { mergeGa4Metrics } from "../../src/enrichment/ga4.js";
import type { Ga4PageMetrics, GscPageMetrics } from "../../src/types.js";

const gsc = (clicks: number, impressions: number, position: number): GscPageMetrics => ({
  clicks, impressions, ctr: impressions > 0 ? clicks / impressions : 0, position,
});
const ga4 = (sessions: number, views: number, users: number, engagementRate: number): Ga4PageMetrics => ({
  sessions, screenPageViews: views, totalUsers: users, engagementRate,
});

describe("indexByCanonicalUrl with a merge function", () => {
  it("sums GA4 rows that collapse to the same canonical URL (tracking params)", () => {
    const map = indexByCanonicalUrl<Ga4PageMetrics>([
      ["https://example.com/a", ga4(1000, 1500, 900, 0.6)],
      ["https://example.com/a?utm_source=nl", ga4(7, 9, 7, 0.2)],
      ["https://example.com/a?srsltid=AfmBOo123", ga4(3, 3, 3, 1)],
    ], mergeGa4Metrics);
    const m = map.get("https://example.com/a")!;
    expect(m.sessions).toBe(1010);
    expect(m.screenPageViews).toBe(1512);
    expect(m.totalUsers).toBe(910);
    expect(m.engagementRate).toBeCloseTo((1000 * 0.6 + 7 * 0.2 + 3 * 1) / 1010, 6);
  });

  it("merges trailing-slash variants instead of letting one overwrite the other", () => {
    const map = indexByCanonicalUrl<GscPageMetrics>([
      ["https://example.com/b/", gsc(900, 9000, 4)],
      ["https://example.com/b", gsc(3, 1000, 20)],
    ], mergeGscMetrics);
    for (const key of ["https://example.com/b", "https://example.com/b/"]) {
      const m = map.get(key)!;
      expect(m.clicks).toBe(903);
      expect(m.impressions).toBe(10000);
      expect(m.ctr).toBeCloseTo(903 / 10000, 9);
      expect(m.position).toBeCloseTo((4 * 9000 + 20 * 1000) / 10000, 9);
    }
  });

  it("is order-independent", () => {
    const rows: Array<[string, GscPageMetrics]> = [
      ["https://example.com/c", gsc(1, 10, 3)],
      ["https://example.com/c/", gsc(5, 50, 6)],
      ["https://example.com/c?gclid=x", gsc(2, 20, 9)],
    ];
    const a = indexByCanonicalUrl(rows, mergeGscMetrics).get("https://example.com/c");
    const b = indexByCanonicalUrl([...rows].reverse(), mergeGscMetrics).get("https://example.com/c");
    expect(a).toEqual(b);
    expect(a?.clicks).toBe(8);
  });

  it("strips srsltid, msclkid, _gl and friends but keeps ref", () => {
    expect(canonicalizeForMatch("https://example.com/p?srsltid=x&msclkid=y&_gl=z&_ga=w&fbclid=v&mc_cid=1&mc_eid=2"))
      .toBe("https://example.com/p");
    expect(canonicalizeForMatch("https://example.com/p?ref=abc")).toBe("https://example.com/p?ref=abc");
  });
});

describe("merge helpers", () => {
  it("recomputes CTR from summed clicks/impressions and weights position by impressions", () => {
    const m = mergeGscMetrics(gsc(10, 100, 2), gsc(0, 300, 10));
    expect(m).toEqual({ clicks: 10, impressions: 400, ctr: 10 / 400, position: (2 * 100 + 10 * 300) / 400 });
  });

  it("handles zero impressions / sessions without NaN", () => {
    const g = mergeGscMetrics(gsc(0, 0, 0), gsc(0, 0, 0));
    expect(Number.isNaN(g.position)).toBe(false);
    expect(g.ctr).toBe(0);
    const a = mergeGa4Metrics(ga4(0, 1, 0, 0), ga4(0, 2, 0, 0));
    expect(a.engagementRate).toBe(0);
    expect(a.screenPageViews).toBe(3);
  });
});
