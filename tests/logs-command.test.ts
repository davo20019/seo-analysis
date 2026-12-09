import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const htmlToPdf = vi.fn(async (html: string) => Buffer.from(`%PDF-fake ${html.length}`));
vi.mock("../src/report.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/report.js")>();
  return { ...actual, htmlToPdf };
});

const { runLogs } = await import("../src/commands/logs.js");
const { parseCommandLine } = await import("../src/cli/options.js");

const FIXTURE = fileURLToPath(new URL("./fixtures/logs/combined.log", import.meta.url));

function logsOptions(argv: string[]) {
  const cmd = parseCommandLine(["logs", FIXTURE, "--site", "https://example.com", "--no-verify-bots", "--format", "combined", ...argv]);
  if (cmd.kind !== "logs") throw new Error("expected logs");
  return cmd.options;
}

describe("runLogs outputs", () => {
  let dir: string;
  let stdout: string;
  let stderr: string;
  const originalCrawls = process.env.SEO_AUDIT_CRAWLS_DIR;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "seo-logs-"));
    process.env.SEO_AUDIT_CRAWLS_DIR = join(dir, "crawls");
    stdout = "";
    stderr = "";
    vi.spyOn(process.stdout, "write").mockImplementation((c: string | Uint8Array) => { stdout += String(c); return true; });
    vi.spyOn(process.stderr, "write").mockImplementation((c: string | Uint8Array) => { stderr += String(c); return true; });
    htmlToPdf.mockClear();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (originalCrawls === undefined) delete process.env.SEO_AUDIT_CRAWLS_DIR;
    else process.env.SEO_AUDIT_CRAWLS_DIR = originalCrawls;
    await rm(dir, { recursive: true, force: true });
  });

  it("--pdf-report renders the log HTML to PDF and writes the buffer", async () => {
    const pdf = join(dir, "logs.pdf");
    const code = await runLogs(logsOptions(["--pdf-report", pdf]));
    expect(code).toBe(0);
    expect(htmlToPdf).toHaveBeenCalledTimes(1);
    expect(htmlToPdf.mock.calls[0][0]).toMatch(/<h1>Log analysis<\/h1>/);
    expect((await readFile(pdf)).toString()).toMatch(/^%PDF-fake/);
    expect(stderr).toContain(`PDF report written to ${pdf}`);
  });

  it("--output writes JSON and keeps stdout empty", async () => {
    const out = join(dir, "logs.json");
    const code = await runLogs(logsOptions(["--output", out]));
    expect(code).toBe(0);
    expect(stdout).toBe("");
    expect(JSON.parse(await readFile(out, "utf8"))).toHaveProperty("bots");
    expect(stderr).toContain(`Report written to ${out}`);
  });

  it("--fail-on exits 1 (not 2) when a finding is at or above the severity", async () => {
    const code = await runLogs(logsOptions(["--fail-on", "low", "--json"]));
    const report = JSON.parse(stdout);
    expect(code).toBe(report.issues.length > 0 ? 1 : 0);
  });
});
