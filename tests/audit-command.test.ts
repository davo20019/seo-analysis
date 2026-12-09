import { afterEach, describe, expect, it, vi } from "vitest";

import { parseCommandLine, type AuditOptions } from "../src/cli/options.js";
import { runAudit } from "../src/commands/audit.js";
import type { SiteReport } from "../src/types.js";

function opts(argv: string[]): AuditOptions {
  const cmd = parseCommandLine(argv);
  if (cmd.kind !== "audit") throw new Error("expected audit");
  return cmd.options;
}

function fakeReport(startUrl: string): SiteReport {
  return {
    startUrl,
    infrastructure: {
      robotsTxt: { url: "", present: true, status: 200, sitemaps: [], blocksAllCrawlers: false },
      sitemap: { url: "", present: true, status: 200, urlCount: 0, knownUrls: 0, coverageLimited: false, isIndex: false },
      llmsTxt: { url: "", present: false, status: 404, isEmpty: false },
      issues: [],
    },
    summary: {
      crawledPages: 0,
      issueTotals: { high: 0, medium: 0, low: 0 },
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

describe("runAudit multi-URL error isolation", () => {
  afterEach(() => vi.restoreAllMocks());

  it("keeps successful reports, adds {startUrl, error} for the failed URL, exits non-zero", async () => {
    let stdout = "";
    let stderr = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
      stderr += String(chunk);
      return true;
    });

    const analyze = vi.fn(async (url: string) => {
      if (url.includes("bad")) throw new Error("boom: DNS lookup failed");
      return fakeReport(url);
    });

    const code = await runAudit(
      opts(["https://good-1.test/", "https://bad.test/", "https://good-2.test/", "--json", "--no-persist"]),
      { analyzeSite: analyze as never },
    );

    expect(analyze).toHaveBeenCalledTimes(3);
    expect(code).toBe(3);
    const json = JSON.parse(stdout);
    expect(json.map((e: { startUrl: string }) => e.startUrl)).toEqual([
      "https://good-1.test/",
      "https://bad.test/",
      "https://good-2.test/",
    ]);
    expect(json[1]).toMatchObject({ schemaVersion: "1.0", startUrl: "https://bad.test/", error: "boom: DNS lookup failed" });
    expect(json[1].pages).toBeUndefined();
    expect(stderr).toMatch(/https:\/\/bad\.test\/.*boom/);
  });

  it("text output includes an error block for the failed site", async () => {
    let stdout = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    const code = await runAudit(opts(["https://bad.test/", "https://ok.test/", "--no-persist"]), {
      analyzeSite: (async (url: string) => {
        if (url.includes("bad")) throw new Error("nope");
        return fakeReport(url);
      }) as never,
    });
    expect(code).toBe(3);
    expect(stdout).toContain("Site: https://bad.test/");
    expect(stdout).toContain("Error: nope");
    expect(stdout).toContain("Site: https://ok.test/");
  });
});

describe("runAudit: typed AnalyzeOptions wiring", () => {
  afterEach(() => vi.restoreAllMocks());

  async function captured(argv: string[]) {
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const analyze = vi.fn(async (url: string) => fakeReport(url));
    await runAudit(opts([...argv, "--json", "--no-persist"]), { analyzeSite: analyze as never });
    return analyze.mock.calls[0][1] as import("../src/types.js").AnalyzeOptions;
  }

  it("maps --no-probes, --probe-ai-user-agents, --experimental, caps, body text and --gsc-max-rows", async () => {
    const a = await captured([
      "https://x.test/", "--no-probes", "--experimental", "--hard-max-pages", "500",
      "--max-body-bytes", "2048", "--include-body-text", "--gsc-max-rows", "7",
    ]);
    expect(a).toMatchObject({ probes: false, experimental: true, hardMaxPages: 500, maxBodyBytes: 2048, includeBodyText: true, gscMaxRows: 7 });
    expect(a.probeAiUserAgents).toBeUndefined();

    const b = await captured(["https://x.test/", "--probe-ai-user-agents"]);
    expect(b.probeAiUserAgents).toBe(true);
    expect(b.probes).toBeUndefined();
  });

  it("runs agent readiness by default and never sends AI user agents unless asked", async () => {
    const a = await captured(["https://x.test/"]);
    expect(a.agentReadiness).toBe(true);
    expect(a.probeAiUserAgents).toBeUndefined();
    expect(a.probes).toBeUndefined();
  });
});
