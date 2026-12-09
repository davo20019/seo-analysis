import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const action = require("../scripts/action/run-audit.cjs") as {
  splitPatterns(raw: string): string[];
  validateInputs(env: Record<string, string>): string[];
  buildCliArgs(env: Record<string, string>, keyFiles?: { gsc?: string; ga4?: string }): string[];
  countAtOrAbove(totals: Record<string, number>, severity: string): number;
};

describe("GitHub Action driver", () => {
  it("splits include/exclude paths on newlines so regex quantifiers survive", () => {
    expect(action.splitPatterns("^/blog/\\d{1,3}$\n/tag/\n\n")).toEqual(["^/blog/\\d{1,3}$", "/tag/"]);
    expect(action.splitPatterns("^/a,^/b")).toEqual(["^/a", "^/b"]);
    expect(action.splitPatterns("")).toEqual([]);
  });

  it("validates fail-on and fail-on-regression before crawling", () => {
    expect(action.validateInputs({ SEO_INPUT_URL: "https://x.test", SEO_INPUT_FAIL_ON: "critical" }).join(" ")).toMatch(/fail-on must be one of/);
    expect(action.validateInputs({ SEO_INPUT_URL: "https://x.test", SEO_INPUT_FAIL_ON_REGRESSION: "x" }).join(" ")).toMatch(/fail-on-regression/);
    expect(action.validateInputs({ SEO_INPUT_URL: "https://x.test", SEO_INPUT_INCLUDE_PATHS: "(" }).join(" ")).toMatch(/invalid regex/);
    expect(action.validateInputs({ SEO_INPUT_URL: "https://x.test", SEO_INPUT_FAIL_ON: "medium" })).toEqual([]);
    expect(action.validateInputs({})).toEqual(["url is required."]);
    expect(action.validateInputs({ SEO_INPUT_URL: "https://x.test", SEO_INPUT_DEVICE: "tablet", SEO_INPUT_GSC_INSPECT_PAGES: "x" })).toHaveLength(2);
  });

  it("passes --gsc-inspect, its page count and --device", () => {
    const args = action.buildCliArgs(
      { SEO_INPUT_URL: "https://x.test", SEO_INPUT_GSC_INSPECT: "true", SEO_INPUT_GSC_INSPECT_PAGES: "50", SEO_INPUT_DEVICE: "desktop" },
      { gsc: "/tmp/k.json" },
    ).join(" ");
    expect(args).toContain("--gsc-inspect --gsc-inspect-pages 50 --gsc-service-account-key-file /tmp/k.json");
    expect(args).toContain("--device desktop");
  });

  it("builds CLI args with --flag=value patterns, key files and the regression gate", () => {
    const args = action.buildCliArgs(
      {
        SEO_INPUT_URL: "https://x.test",
        SEO_INPUT_MAX_PAGES: "50",
        SEO_INPUT_RENDER: "true",
        SEO_INPUT_GSC: "true",
        SEO_INPUT_OUTPUT_JSON: "out.json",
        SEO_INPUT_OUTPUT_PDF: "r.pdf",
        SEO_INPUT_FAIL_ON_REGRESSION: "high",
        SEO_INPUT_EXCLUDE_PATHS: "-draft\n[?&]sort=",
      },
      { gsc: "/tmp/k.json" },
    );
    expect(args.slice(0, 4)).toEqual(["https://x.test", "--json", "--output", "out.json"]);
    expect(args).toContain("--render");
    expect(args.join(" ")).toContain("--gsc-service-account-key-file /tmp/k.json");
    expect(args.join(" ")).toContain("--pdf-report r.pdf");
    expect(args.join(" ")).toContain("--fail-on high");
    expect(args).toContain("--exclude-path=-draft");
    expect(args).toContain("--exclude-path=[?&]sort=");
  });

  it("fail-on counts issues at or above the severity", () => {
    const totals = { high: 1, medium: 2, low: 4 };
    expect(action.countAtOrAbove(totals, "high")).toBe(1);
    expect(action.countAtOrAbove(totals, "medium")).toBe(3);
    expect(action.countAtOrAbove(totals, "low")).toBe(7);
  });

  it("fail-on never counts info totals", () => {
    const totals = { high: 0, medium: 0, low: 0, info: 9 };
    expect(action.countAtOrAbove(totals, "low")).toBe(0);
    expect(action.countAtOrAbove(totals, "info")).toBe(0);
    expect(action.validateInputs({ SEO_INPUT_URL: "https://x.test", SEO_INPUT_FAIL_ON: "info" }).join(" ")).toMatch(/fail-on must be one of/);
  });
});

describe("action.yml", () => {
  const yml = readFileSync(new URL("../action.yml", import.meta.url), "utf8").replace(/\r\n/g, "\n");

  it("never interpolates inputs inside run: blocks", () => {
    const runBlocks = yml.split(/\n\s+- name:/).map((step) => step.split(/\n\s+run: \|?/)[1] ?? "");
    for (const block of runBlocks) expect(block).not.toMatch(/\$\{\{\s*inputs\./);
  });

  it("uses a current Node by default, caches npm and installs Chromium only when needed", () => {
    expect(yml).toMatch(/node-version:\s*\$\{\{\s*inputs\.node-version\s*\}\}/);
    expect(yml).toMatch(/node-version:\n\s+description:[^\n]*\n\s+required: false\n\s+default: "22"/);
    expect(yml).toMatch(/cache: npm/);
    expect(yml).toMatch(/if: \$\{\{ inputs\.render == 'true' \|\| inputs\.output-pdf != '' \}\}/);
    expect(yml).toContain("npx playwright install --with-deps chromium");
    expect(yml).toContain("fail-on-regression:");
  });
});
