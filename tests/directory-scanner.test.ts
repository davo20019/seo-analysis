import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { scanDirectory } from "../src/directory-scanner.js";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "seo-scan-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const OPTS = { keywords: [], extractTerms: false, topTermsCount: 10 };

describe("scanDirectory", () => {
  it("uses the file path as page identity, keeping canonical as a field", async () => {
    const page = (n: number) =>
      `<html><head><title>Blog page ${n}</title><link rel="canonical" href="https://x.com/blog/"></head><body><p>Page ${n}</p></body></html>`;
    await mkdir(join(dir, "blog", "page", "2"), { recursive: true });
    await writeFile(join(dir, "blog", "index.html"), page(1));
    await writeFile(join(dir, "blog", "page", "2", "index.html"), page(2));

    const report = await scanDirectory(dir, OPTS);
    const urls = report.pages.map((p) => p.url).sort();
    expect(urls).toEqual(["https://x.com/blog/", "https://x.com/blog/page/2/"]);
    for (const p of report.pages) {
      expect(p.checks.canonical).toBe("https://x.com/blog/");
    }
  });

  it("falls back to a root-relative path when no absolute URL is declared", async () => {
    await writeFile(join(dir, "about.html"), "<html><head><title>About</title></head><body>About us</body></html>");
    const report = await scanDirectory(dir, OPTS);
    expect(report.pages[0].url).toBe("/about.html");
  });

  it("counts only visible words", async () => {
    await writeFile(
      join(dir, "index.html"),
      `<html><body><nav><a href="/a">About</a><a href="/s">Services</a></nav><p>Hello world</p><script>var lots = "of hidden words here";</script></body></html>`,
    );
    const report = await scanDirectory(dir, { ...OPTS, includeBodyText: true });
    expect(report.pages[0].checks.wordCount).toBe(4);
    expect(report.pages[0].checks.bodyText).toBe("About Services Hello world");
  });
});
