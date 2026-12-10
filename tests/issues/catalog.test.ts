import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { getIssueDefinition, listIssueDefinitions } from "../../src/issues/catalog.js";

// Code-shaped string literals that aren't issue codes.
const NOT_ISSUE_CODES = new Set([
  "ERR_MODULE_NOT_FOUND",
  "ERR_PARSE_ARGS_INVALID_OPTION_VALUE",
  "ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL",
  "ERR_PARSE_ARGS_UNKNOWN_OPTION",
  // `--format agent` block delimiter, not an issue code.
  "END_SITE",
  "MODULE_NOT_FOUND",
  "WEB_DATA_STREAM",
  // GA4 Data API string filter match type.
  "FULL_REGEXP",
]);

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

function emittedCodes(): Map<string, string> {
  const out = new Map<string, string>();
  const literal = /["'`]([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)["'`]/g;
  for (const file of walk("src")) {
    if (!file.endsWith(".ts") || file.includes(join("src", "issues"))) continue;
    for (const match of readFileSync(file, "utf8").matchAll(literal)) {
      if (!NOT_ISSUE_CODES.has(match[1]) && !out.has(match[1])) out.set(match[1], file);
    }
  }
  return out;
}

const PLATFORMS = ["wordpress", "shopify", "nextjs", "webflow", "squarespace", "wix", "drupal"] as const;

describe("issue catalog", () => {
  const defs = listIssueDefinitions();
  const emitted = emittedCodes();

  it("has an entry for every code emitted in src/", () => {
    const missing = [...emitted.keys()].filter((code) => !getIssueDefinition(code));
    expect(missing).toEqual([]);
  });

  it("has no orphan entries", () => {
    const orphans = defs.map((d) => d.code).filter((code) => !emitted.has(code));
    expect(orphans).toEqual([]);
  });

  it("has unique codes", () => {
    const codes = defs.map((d) => d.code);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it("gives every entry a title, why, fix and at least one source unless practitioner", () => {
    for (const d of defs) {
      expect(d.title.length, d.code).toBeGreaterThan(0);
      expect(d.why.length, d.code).toBeGreaterThan(0);
      expect(d.fix.length, d.code).toBeGreaterThan(0);
      if (d.evidence !== "practitioner") expect(d.sources.length, d.code).toBeGreaterThan(0);
      for (const url of d.sources) expect(url, d.code).toMatch(/^https:\/\//);
    }
  });

  it("covers at least 25 codes with fixes for the seven main platforms", () => {
    const full = defs.filter((d) => PLATFORMS.every((p) => d.platformFixes?.[p]));
    expect(full.length).toBeGreaterThanOrEqual(25);
  });

  it("uses default severities that match what the checks emit for key v0.9 changes", () => {
    expect(getIssueDefinition("SCHEMA_DEPRECATED_RICH_RESULT")?.severity).toBe("info");
    expect(getIssueDefinition("URL_REDIRECTS_OFFSITE")?.scope).toBe("site");
    expect(getIssueDefinition("LLMSTXT_MISSING")?.severity).toBe("info");
    expect(getIssueDefinition("ROBOTS_TXT_SERVER_ERROR")?.severity).toBe("high");
  });

  it("avoids hype wording", () => {
    for (const d of defs) {
      const text = `${d.title} ${d.why} ${d.fix}`;
      expect(text, d.code).not.toMatch(/AI ranking|AI SEO score|guaranteed visibility|optimized for ChatGPT/i);
    }
  });
});
