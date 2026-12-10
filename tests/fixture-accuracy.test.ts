/**
 * Ground-truth accuracy test: crawl the fixture site (tests/fixtures/site) the
 * way a user would (default options plus --full-sitemap) and compare every
 * reported issue with tests/fixtures/site/expected.json.
 *
 * Fails on any planted issue the tool misses and on any unexpected issue at
 * low or above (and any unexpected info on a clean page). Serve the fixture
 * by hand with `npm run fixture:serve`.
 */
import { readFileSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { collectIssueInstances, htmlPageUrls } from "../src/assess/collect.js";
import type { SiteReport } from "../src/types.js";
import { runCli } from "./helpers/cli.js";
import { FIXTURE_CERT_PATH, startFixtureSite, type FixtureSite } from "./fixtures/site/server.js";

interface ExpectedIssue {
  code: string;
  url: string;
  severity: string;
  planted?: string;
}

interface Expected {
  cleanPages: string[];
  issues: ExpectedIssue[];
}

const EXPECTED: Expected = JSON.parse(
  readFileSync(new URL("./fixtures/site/expected.json", import.meta.url), "utf8"),
);

// A generous request timeout: on a loaded CI runner a 10s timeout can drop a page and make the two crawls differ.
const CRAWL_ARGS = ["--full-sitemap", "--no-persist", "--timeout-ms", "60000"];
const TIMEOUT = 120_000;

let site: FixtureSite;

beforeAll(async () => {
  site = await startFixtureSite();
});

afterAll(async () => {
  await site?.close();
});

function crawl(format: "json" | "agent") {
  return runCli([`${site.origin}/`, ...CRAWL_ARGS, "--format", format], {
    env: { NODE_EXTRA_CA_CERTS: FIXTURE_CERT_PATH },
  });
}

/** stderr minus the informational `--render auto:` note (rendering is on "auto" by default). */
const unexpectedStderr = (stderr: string) =>
  stderr.split("\n").filter((line) => line.trim() !== "" && !line.startsWith("--render auto:")).join("\n");

const key = (issue: { code: string; url: string; severity: string }) =>
  `${issue.code}|${issue.url}|${issue.severity}`;

describe("fixture site accuracy", () => {
  it("expected.json keeps clean pages clean and plants at least 40 codes", () => {
    const clean = new Set(EXPECTED.cleanPages);
    const dirty = EXPECTED.issues.filter((issue) => clean.has(issue.url) && issue.severity !== "info");
    expect(dirty).toEqual([]);
    expect(clean.size).toBeGreaterThanOrEqual(10);
    expect(new Set(EXPECTED.issues.filter((issue) => issue.planted).map((issue) => issue.code)).size)
      .toBeGreaterThanOrEqual(40);
  });

  it("finds every planted issue and nothing unexpected", async () => {
    const result = await crawl("json");
    expect(unexpectedStderr(result.stderr)).toBe("");
    const report = (JSON.parse(result.stdout) as SiteReport[])[0];
    const origin = new URL(report.startUrl).origin;
    const path = (url: string) => (url.startsWith(origin) ? url.slice(origin.length) : url);

    const htmlPages = htmlPageUrls(report).map(path);
    for (const page of EXPECTED.cleanPages) expect(htmlPages, `clean page ${page} not crawled`).toContain(page);
    expect(htmlPages.length).toBeGreaterThanOrEqual(30);

    const expected = new Map<string, ExpectedIssue>();
    for (const issue of EXPECTED.issues) {
      const urls = issue.url === "*" ? htmlPages : [issue.url];
      for (const url of urls) expected.set(key({ ...issue, url }), { ...issue, url });
    }

    const actual = new Map<string, { code: string; url: string; severity: string; message: string }>();
    for (const instance of collectIssueInstances(report)) {
      const issue = {
        code: instance.code,
        url: instance.url ? path(instance.url) : "site",
        severity: instance.severity,
        message: instance.message,
      };
      if (!actual.has(key(issue))) actual.set(key(issue), issue);
    }

    const missing = [...expected.values()].filter((issue) => !actual.has(key(issue)));
    const extra = [...actual.values()].filter((issue) => !expected.has(key(issue)));
    const clean = new Set(EXPECTED.cleanPages);
    const failingExtra = extra.filter((issue) => issue.severity !== "info" || clean.has(issue.url));
    const matched = expected.size - missing.length;

    const recall = matched / expected.size;
    const precision = matched / actual.size;
    console.log(
      `fixture accuracy: recall ${(recall * 100).toFixed(1)}% (${matched}/${expected.size}), ` +
        `precision ${(precision * 100).toFixed(1)}% (${matched}/${actual.size})`,
    );

    if (missing.length > 0 || failingExtra.length > 0) {
      const rows = [
        ...missing.map((issue) => ["MISSING", issue.severity, issue.code, issue.url, issue.planted ?? ""]),
        ...extra.map((issue) => [
          failingExtra.includes(issue) ? "UNEXPECTED" : "extra-info",
          issue.severity,
          issue.code,
          issue.url,
          issue.message.slice(0, 100),
        ]),
      ];
      const widths = [10, 7, 44, 50];
      const table = rows
        .map((row) => row.map((cell, index) => (index < widths.length ? cell.padEnd(widths[index]) : cell)).join(" "))
        .join("\n");
      console.log(`fixture mismatches:\n${table}`);
    }

    expect(missing.map(key), "planted issues the tool missed").toEqual([]);
    expect(failingExtra.map(key), "unexpected issues").toEqual([]);
  }, TIMEOUT);

  it("gives identical --format agent output on two crawls", async () => {
    const first = await crawl("agent");
    const second = await crawl("agent");
    expect(unexpectedStderr(first.stderr)).toBe("");
    expect(first.stdout.length).toBeGreaterThan(1000);
    // Response times are the one documented non-deterministic field.
    const untimed = (s: string) => s.replace(/\b(ttfb_median_ms|ttfb_p90_ms)=\d+/g, "$1=0");
    expect(first.stdout).toMatch(/ttfb_median_ms=\d+/);
    expect(untimed(second.stdout)).toBe(untimed(first.stdout));
  }, TIMEOUT);
});
