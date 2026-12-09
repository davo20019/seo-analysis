import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runCli, tinySite, withServer } from "./helpers/cli.js";

describe("seo-audit <url> (process, local server)", () => {
  let dir: string;
  let env: Record<string, string>;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "seo-cli-audit-"));
    env = { SEO_AUDIT_CRAWLS_DIR: join(dir, "crawls") };
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const base = ["--max-pages", "2", "--concurrency", "1", "--retries", "0", "--no-sitemap-seed"];

  it("--fail-on writes every output before exiting 1", async () => {
    let broken = false;
    await withServer((req, res) => tinySite({ missingTitle: broken })(req, res), async (origin) => {
      const first = await runCli([origin, ...base, "--json", "--output", join(dir, "first.json")], { env });
      expect(first.code).toBe(0);

      broken = true;
      const out = join(dir, "report.json");
      const html = join(dir, "report.html");
      const r = await runCli(
        [origin, ...base, "--json", "--output", out, "--html-report", html, "--fail-on", "low"],
        { env },
      );
      expect(r.stderr).toMatch(/--fail-on low: .*\d+ new/);
      expect(r.code).toBe(1);
      const json = JSON.parse(await readFile(out, "utf8"));
      expect(json[0].startUrl).toContain("127.0.0.1");
      expect(await readFile(html, "utf8")).toMatch(/^<!doctype html>/i);
    });
  }, 30_000);

  it("--output keeps stdout empty and notes the path on stderr; without it stdout has the report", async () => {
    await withServer(tinySite(), async (origin) => {
      const out = join(dir, "r=1.json");
      const r = await runCli([origin, ...base, "--json", "--no-persist", `--output=${out}`], { env });
      expect(r.code).toBe(0);
      expect(r.stdout).toBe("");
      expect(r.stderr).toContain(`Report written to ${out}`);
      expect(JSON.parse(await readFile(out, "utf8"))).toHaveLength(1);

      const s = await runCli([origin, ...base, "--json", "--no-persist"], { env });
      expect(s.code).toBe(0);
      expect(JSON.parse(s.stdout)).toHaveLength(1);
    });
  }, 30_000);

  it("persists with the scope key and compares only same-scope crawls", async () => {
    await withServer(tinySite(), async (origin) => {
      await runCli([origin, ...base, "--json"], { env });
      await runCli([origin, ...base, "--json", "--exclude-path", "/about"], { env });
      const hostDirs = await readdir(join(dir, "crawls"));
      const files = await readdir(join(dir, "crawls", hostDirs[0]));
      expect(files).toHaveLength(2);
      const keys = new Set(files.map((f) => f.split("__")[1]));
      expect(keys.size).toBe(2);
      const saved = JSON.parse(await readFile(join(dir, "crawls", hostDirs[0], files[0]), "utf8"));
      expect(saved.crawlScope).toMatchObject({ maxPages: 2, seedSitemap: false });
    });
  }, 30_000);

  it("multi-URL --html-report writes one valid HTML document with a section per site", async () => {
    await withServer(tinySite(), async (a) => {
      await withServer(tinySite(), async (b) => {
        const html = join(dir, "multi.html");
        const r = await runCli([a, b, ...base, "--json", "--no-persist", "--html-report", html], { env });
        expect(r.code).toBe(0);
        const doc = await readFile(html, "utf8");
        expect(doc.match(/<!doctype html>/gi)).toHaveLength(1);
        expect(doc.match(/<\/html>/gi)).toHaveLength(1);
        expect(doc).toContain(a);
        expect(doc).toContain(b);
      });
    });
  }, 30_000);
});
