import { afterEach, describe, expect, it, vi } from "vitest";

import { analyzeSite } from "../src/analyzer.js";
import { GscEnrichmentSource } from "../src/enrichment/gsc.js";
import { FAST, html, withSite } from "./helpers/site-server.js";

describe("analyzeSite: gscMaxRows", () => {
  afterEach(() => vi.restoreAllMocks());

  it("passes gscMaxRows to the GSC source and reports truncation", async () => {
    let seenMaxRows: number | undefined;
    vi.spyOn(GscEnrichmentSource.prototype, "fetch").mockImplementation(async function (this: GscEnrichmentSource) {
      seenMaxRows = (this as unknown as { opts: { maxRows?: number } }).opts.maxRows;
      this.lastResult = { property: "sc-domain:x.test", startDate: "2026-01-01", endDate: "2026-02-01", totalRows: 7, truncated: true, maxRows: 7, metrics: new Map() };
      return new Map();
    });
    await withSite({ "/": { body: html("<p>x</p>") } }, async (origin) => {
      const report = await analyzeSite(`${origin}/`, {
        ...FAST,
        maxPages: 1,
        seedSitemap: false,
        probes: false,
        gsc: true,
        gscMaxRows: 7,
        gscServiceAccountKey: JSON.stringify({ client_email: "a@b.test", private_key: "x" }),
      });
      expect(seenMaxRows).toBe(7);
      expect(report.gsc?.truncated).toBe(true);
      expect(report.gsc?.error).toBeNull();
    });
  });
});
