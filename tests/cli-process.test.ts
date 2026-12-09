import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { runCli } from "./helpers/cli.js";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };

describe("cli process: help, version, exit codes", () => {
  it("--version and -v print the package version", async () => {
    for (const flag of ["--version", "-v"]) {
      const r = await runCli([flag]);
      expect(r.code).toBe(0);
      expect(r.stdout.trim()).toBe(pkg.version);
    }
  });

  it("-h prints help (not treated as a URL) and shows seo-audit usage", async () => {
    const r = await runCli(["-h"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("seo-audit <url>");
    expect(r.stdout).not.toContain("npm run dev");
    expect(r.stdout).toMatch(/Exit codes:/);
  });

  it("usage errors exit 2 with one actionable line", async () => {
    const r = await runCli(["https://x.test", "--max-pages", "5abc"]);
    expect(r.code).toBe(2);
    expect(r.stdout).toBe("");
    expect(r.stderr.trim().split("\n")).toHaveLength(1);
    expect(r.stderr).toMatch(/--max-pages must be an integer.*See --help\./);
  });

  it("logs --site --json is a usage error (exit 2)", async () => {
    const r = await runCli(["logs", "access.log", "--site", "--json"]);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/Missing value for --site/);
  });

  it("--gsc-setup fails fast when not attached to a TTY", async () => {
    const r = await runCli(["--gsc-setup"]);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/needs a terminal/);
  });
});
