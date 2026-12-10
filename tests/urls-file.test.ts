import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { HELP_TEXT } from "../src/cli/help.js";
import { parseCommandLine } from "../src/cli/options.js";
import { parseUrlList } from "../src/commands/audit.js";
import { runCli, withServer } from "./helpers/cli.js";

describe("--help", () => {
  it("documents the new agent / CI flags and env vars", () => {
    for (const s of ["--urls-file", "--header", "--basic-auth", "SEO_AUDIT_BASIC_AUTH", "SEO_AUDIT_HEADERS", "--ignore", "--config", "--no-ignore", ".seo-audit.json", "sarif", "csv"]) {
      expect(HELP_TEXT, s).toContain(s);
    }
  });
});

describe("--urls-file parsing", () => {
  it("skips blank lines and comments, drops duplicates and keeps order", () => {
    expect(parseUrlList("# changed pages\nhttps://x.test/a\n\n https://x.test/b \nhttps://x.test/a\r\n")).toEqual(["https://x.test/a", "https://x.test/b"]);
  });

  it("rejects other origins, non-URLs, credentials and empty lists", () => {
    expect(() => parseUrlList("https://x.test/a\nhttps://y.test/b\nhttp://x.test/c")).toThrow(/every URL must be on https:\/\/x\.test.*2 are not: https:\/\/y\.test\/b http:\/\/x\.test\/c/);
    expect(() => parseUrlList("https://x.test/a\n/relative")).toThrow(/line 2: not an http\(s\) URL/);
    expect(() => parseUrlList("https://u:p@x.test/a")).toThrow(/--basic-auth/);
    expect(() => parseUrlList("# nothing\n\n")).toThrow(/has no URLs/);
  });

  it("is exclusive with URL arguments, --from-directory and sitemap modes", () => {
    const ok = parseCommandLine(["--urls-file", "list.txt"], {});
    expect(ok.kind === "audit" && ok.options.urlsFile).toBe("list.txt");
    expect(ok.kind === "audit" && ok.options.urls).toEqual([]);
    expect(() => parseCommandLine(["https://x.test", "--urls-file", "l.txt"], {})).toThrow(/not both/);
    expect(() => parseCommandLine(["--urls-file", "l.txt", "--full-sitemap"], {})).toThrow(/exactly the listed URLs/);
    expect(() => parseCommandLine(["--urls-file", "l.txt", "--sample-sitemap"], {})).toThrow(/exactly the listed URLs/);
  });
});

describe("--urls-file audits (CLI, local server)", () => {
  let dir: string;
  let env: Record<string, string>;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "seo-urls-file-"));
    env = { SEO_AUDIT_CRAWLS_DIR: join(dir, "crawls") };
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const site = (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => {
    const pages = ["/", "/a", "/b", "/c", "/d"];
    if (!pages.includes(req.url ?? "")) {
      res.statusCode = 404;
      res.end("nf");
      return;
    }
    res.setHeader("content-type", "text/html; charset=utf-8");
    const links = pages.map((p) => `<a href="${p}">Page ${p}</a>`).join(" ");
    res.end(`<!doctype html><html lang="en"><head><title>Page ${req.url} of the test site</title></head><body><h1>${req.url}</h1>${links}</body></html>`);
  };

  it("audits exactly the listed URLs (no link following) from a file or stdin, and saves a list-scoped crawl", async () => {
    await withServer(site, async (origin) => {
      const list = join(dir, "urls.txt");
      await writeFile(list, `${origin}/a\n# skip\n${origin}/c\n${origin}/d\n`);
      const r = await runCli(["--urls-file", list, "--format", "json", "--no-render", "--retries", "0"], { env });
      expect(r.code).toBe(0);
      const entry = JSON.parse(r.stdout)[0];
      expect(entry.startUrl).toBe(`${origin}/a`);
      expect(entry.pages.map((p: { finalUrl: string }) => p.finalUrl).sort()).toEqual([`${origin}/a`, `${origin}/c`, `${origin}/d`]);
      expect(entry.options.urlList).toBe(3);
      expect(entry.assessment.coverage.capReached).toBe(false);
      const files = (await readdir(join(dir, "crawls"), { recursive: true })).filter((f) => String(f).endsWith(".json"));
      const saved = JSON.parse(await readFile(join(dir, "crawls", String(files[0])), "utf8"));
      expect(saved.crawlScope.urlList).toEqual([`${origin}/a`, `${origin}/c`, `${origin}/d`]);

      const piped = await runCli(["--urls-file", "-", "--format", "json", "--no-render", "--retries", "0", "--no-persist"], {
        env,
        stdin: `${origin}/b\n${origin}/\n`,
      });
      expect(piped.code).toBe(0);
      const p = JSON.parse(piped.stdout)[0];
      expect(p.pages.map((x: { finalUrl: string }) => x.finalUrl).sort()).toEqual([`${origin}/`, `${origin}/b`]);
    });
  }, 60_000);

  it("a URL on another origin is a usage error before anything is crawled", async () => {
    const list = join(dir, "urls.txt");
    await writeFile(list, "https://a.test/\nhttps://b.test/\n");
    const r = await runCli(["--urls-file", list], { env });
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/every URL must be on https:\/\/a\.test/);
  });
});
