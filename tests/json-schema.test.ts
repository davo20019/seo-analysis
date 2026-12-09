import { describe, expect, it } from "vitest";

import { assessReport } from "../src/assess/index.js";
import { analyzeSite } from "../src/analyzer.js";
import { renderJson, type OutputContext, type SiteResult } from "../src/output/index.js";
import { cannedReport, cleanReport, testCatalog } from "./fixtures/canned-report.js";
import { reportSchemaValidator } from "./helpers/schema.js";
import { FAST, html, withSite } from "./helpers/site-server.js";

const ctx: OutputContext = {
  tool: { name: "@davo20019/seo-audit", version: "0.0.0-test" },
  generatedAt: "2026-12-08T12:00:00.000Z",
  options: {},
};
const validate = reportSchemaValidator();

function entry(report = cannedReport(), catalog = testCatalog()): SiteResult {
  return { url: report.startUrl, report, assessment: assessReport(report, { catalog }) };
}

describe("schema/report.schema.json", () => {
  it("validates canned outputs, clean outputs, uncataloged outputs and error entries", () => {
    const outputs: SiteResult[][] = [
      [entry()],
      [entry(cleanReport())],
      [entry(cannedReport(), () => undefined)],
      [entry(), { url: "https://down.example", error: "ECONNREFUSED" }],
    ];
    for (const r of outputs) expect(validate(JSON.parse(renderJson(r, ctx)))).toBeNull();
  });

  it("rejects malformed output", () => {
    const [bad] = JSON.parse(renderJson([entry()], ctx));
    bad.pages[0].issues[0].severity = "critical";
    expect(validate([bad])).toMatch(/severity/);
    const [noMeta] = JSON.parse(renderJson([entry()], ctx));
    delete noMeta.schemaVersion;
    expect(validate([noMeta])).not.toBeNull();
  });

  it("validates the output of a real crawl of a local site", async () => {
    await withSite(
      {
        "/": { body: html(`<h1>Home</h1><a href="/a">About the team</a>`) },
        "/a": { body: html(`<h1>A</h1><a href="/">Home</a>`, "<title>About page</title>") },
      },
      async (origin) => {
        const report = await analyzeSite(origin, { ...FAST, maxPages: 5, seedSitemap: false });
        const out = JSON.parse(renderJson([{ url: origin, report, assessment: assessReport(report) }], ctx));
        expect(validate(out)).toBeNull();
      },
    );
  });
});
