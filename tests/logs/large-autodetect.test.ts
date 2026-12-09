import { describe, it, expect, beforeEach } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { analyzeLogs } from "../../src/logs/index.js";

describe("analyzeLogs auto-detect on large files", () => {
  beforeEach(() => {
    process.env.SEO_AUDIT_CRAWLS_DIR = mkdtempSync(join(tmpdir(), "seoaudit-logs-"));
  });

  it("parses a >3 MB combined log with format=auto without AbortError", async () => {
    const dir = mkdtempSync(join(tmpdir(), "seoaudit-biglog-"));
    const path = join(dir, "access.log");
    const line = (i: number) =>
      `10.0.${(i >> 8) & 255}.${i & 255} - - [25/Apr/2026:10:15:23 +0000] "GET /page-${i} HTTP/1.1" 200 1234 "-" "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"`;
    const lines: string[] = [];
    for (let i = 0; i < 20_000; i++) lines.push(line(i));
    const body = lines.join("\n") + "\n";
    expect(body.length).toBeGreaterThan(3 * 1024 * 1024);
    writeFileSync(path, body);

    const r = await analyzeLogs(path, { site: "https://example.com/", verifyBots: false });
    expect(r.format).toBe("combined");
    expect(r.totalLines).toBe(20_000);
    expect(r.parseErrors).toBe(0);
  });
});
