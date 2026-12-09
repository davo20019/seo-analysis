import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { SiteReport } from "../src/types.js";
import { runCli } from "./helpers/cli.js";

function report(infraCodes: string[]): SiteReport {
  return {
    startUrl: "https://x.test/",
    infrastructure: {
      robotsTxt: { url: "", present: true, status: 200, sitemaps: [], blocksAllCrawlers: false },
      sitemap: { url: "", present: true, status: 200, urlCount: 0, knownUrls: 0, coverageLimited: false, isIndex: false },
      llmsTxt: { url: "", present: false, status: 404, isEmpty: false },
      issues: infraCodes.map((code) => ({ code, severity: "high" as const, message: "", recommendation: "" })),
    },
    summary: {
      crawledPages: 0,
      issueTotals: { high: infraCodes.length, medium: 0, low: 0 },
      pagesWithNoindex: 0, pagesMissingTitle: 0, pagesMissingDescription: 0,
      internalLinksChecked: 0, pagesWithBrokenInternalLinks: 0, pagesWithRedirectingInternalLinks: 0,
      pagesWithAnchorTextIssues: 0, pagesWithFewIncomingInternalLinks: 0, orphanCandidatePages: 0,
      pagesMissingFromSitemap: 0, pagesWithHreflangIssues: 0,
      topIssues: [], duplicateTitles: [], duplicateMetaDescriptions: [],
    },
    pages: [],
    lighthouse: [],
  };
}

describe("seo-audit diff <old> <new>", () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "seo-diff-")); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it("an infrastructure-only regression is shown and fails --fail-on high with exit 1", async () => {
    await writeFile(join(dir, "old.json"), JSON.stringify(report([])));
    await writeFile(join(dir, "new.json"), JSON.stringify([report(["SITEMAP_MISSING"])]));
    const r = await runCli(["diff", join(dir, "old.json"), join(dir, "new.json"), "--fail-on", "high"]);
    expect(r.code).toBe(1);
    expect(r.stdout).not.toMatch(/equivalent/);
    expect(r.stdout).toContain("SITEMAP_MISSING");
    expect(r.stderr).toMatch(/--fail-on high: 1 new high-severity/);
  });

  it("identical reports are equivalent and pass", async () => {
    await writeFile(join(dir, "a.json"), JSON.stringify(report(["X"])));
    const r = await runCli(["diff", join(dir, "a.json"), join(dir, "a.json"), "--fail-on", "low"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/equivalent/);
  });

  it("--output writes the file and keeps stdout empty", async () => {
    await writeFile(join(dir, "a.json"), JSON.stringify(report([])));
    const out = join(dir, "d=1.json");
    const r = await runCli(["diff", join(dir, "a.json"), join(dir, "a.json"), "--json", `--output=${out}`]);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe("");
    expect(JSON.parse(await readFile(out, "utf8"))).toHaveProperty("bySeverity");
  });
});
