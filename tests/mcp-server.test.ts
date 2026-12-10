import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { tinySite, withServer } from "./helpers/cli.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(ROOT, "src", "cli.ts");

type Msg = Record<string, any>;

class Client {
  private buf = "";
  readonly messages: Msg[] = [];
  private waiters: Array<() => void> = [];
  stderr = "";

  constructor(readonly child: ChildProcessWithoutNullStreams) {
    child.stdout.on("data", (c: Buffer) => {
      this.buf += c.toString();
      let i: number;
      while ((i = this.buf.indexOf("\n")) !== -1) {
        const line = this.buf.slice(0, i);
        this.buf = this.buf.slice(i + 1);
        if (line.trim()) this.messages.push(JSON.parse(line)); // stdout must be JSON-RPC only
        for (const w of this.waiters.splice(0)) w();
      }
    });
    child.stderr.on("data", (c: Buffer) => {
      this.stderr += c.toString();
    });
  }

  send(msg: Msg | string): void {
    this.child.stdin.write(`${typeof msg === "string" ? msg : JSON.stringify(msg)}\n`);
  }

  async waitFor(pred: (m: Msg) => boolean, timeoutMs = 20_000): Promise<Msg> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = this.messages.find(pred);
      if (found) return found;
      if (Date.now() > deadline) throw new Error(`timeout; got ${JSON.stringify(this.messages)}; stderr ${this.stderr}`);
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 200);
        this.waiters.push(() => {
          clearTimeout(t);
          resolve();
        });
      });
    }
  }

  async request(id: number, method: string, params?: Msg): Promise<Msg> {
    this.send({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) });
    return this.waitFor((m) => m.id === id);
  }
}

describe("seo-audit mcp (stdio JSON-RPC)", () => {
  let dir: string;
  let client: Client;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "seo-mcp-"));
    const child = spawn(process.execPath, ["--import", "tsx", CLI, "mcp"], {
      cwd: ROOT,
      env: { ...process.env, SEO_AUDIT_CRAWLS_DIR: join(dir, "crawls"), SEO_AUDIT_NO_PROGRESS: "1" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    client = new Client(child);
  });

  afterEach(async () => {
    client.child.stdin.end();
    await new Promise((r) => client.child.once("close", r));
    await rm(dir, { recursive: true, force: true });
  });

  it("initializes, answers ping, lists tools and returns proper errors", async () => {
    const init = await client.request(1, "initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    expect(init.result.protocolVersion).toBe("2025-11-25");
    expect(init.result.capabilities.tools).toBeDefined();
    expect(init.result.serverInfo.name).toBe("seo-audit");
    client.send({ jsonrpc: "2.0", method: "notifications/initialized" });

    const old = await client.request(2, "initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "1" } });
    expect(old.result.protocolVersion).toBe("2024-11-05");
    const future = await client.request(3, "initialize", { protocolVersion: "2099-01-01", capabilities: {}, clientInfo: { name: "t", version: "1" } });
    expect(future.result.protocolVersion).toBe("2025-11-25");

    expect((await client.request(4, "ping")).result).toEqual({});

    const list = await client.request(5, "tools/list");
    const names = list.result.tools.map((t: Msg) => t.name).sort();
    expect(names).toEqual(["analyze_logs", "audit_site", "diff_crawls", "explain_issue", "get_page", "list_issues", "recheck_pages", "render_report"]);
    for (const t of list.result.tools) expect(t.inputSchema.type).toBe("object");
    const tool = (name: string) => list.result.tools.find((t: { name: string }) => t.name === name);
    const auditTool = tool("audit_site");
    expect(Object.keys(auditTool.inputSchema.properties)).toEqual(
      expect.arrayContaining(["lighthouse", "lighthousePages", "gscInspect", "gscInspectPages", "headers", "ignore", "pageUrls"]),
    );
    expect(auditTool.inputSchema.properties.gscInspectPages).toMatchObject({ type: "integer", minimum: 1, maximum: 2000, default: 20 });
    expect(auditTool.inputSchema.properties.headers).toMatchObject({ type: "object", additionalProperties: { type: "string" } });
    expect(auditTool.inputSchema.properties.ignore).toMatchObject({ type: "array", items: { type: "string" } });
    expect(auditTool.inputSchema.properties.pageUrls).toMatchObject({ type: "array", items: { type: "string" } });
    expect(tool("list_issues").inputSchema.properties.ignore).toMatchObject({ type: "array", items: { type: "string" } });
    expect(tool("list_issues").inputSchema.properties.format.enum).toEqual(expect.arrayContaining(["csv", "sarif"]));
    expect(tool("recheck_pages").inputSchema.properties.headers).toMatchObject({ type: "object" });
    const getPage = tool("get_page");
    expect(getPage.inputSchema.required).toEqual(["pageUrl"]);
    expect(Object.keys(getPage.inputSchema.properties).sort()).toEqual(["format", "pageUrl", "reportPath", "url"]);
    expect(getPage.inputSchema.properties.format.enum).toEqual(["agent", "json"]);
    expect(getPage.annotations).toMatchObject({ readOnlyHint: true });

    expect((await client.request(6, "nope/method")).error.code).toBe(-32601);
    expect((await client.request(7, "tools/call", { name: "no_such_tool", arguments: {} })).error.code).toBe(-32602);
    expect((await client.request(8, "tools/call", { name: "audit_site", arguments: {} })).error.code).toBe(-32602);

    const unknown = await client.request(9, "tools/call", { name: "explain_issue", arguments: { code: "NOT_A_REAL_CODE" } });
    expect(unknown.result.isError).toBe(true);
    expect(unknown.result.content[0].text).toMatch(/Unknown issue code/);

    client.send("{not json");
    const parseErr = await client.waitFor((m) => m.error?.code === -32700);
    expect(parseErr.id).toBeNull();

    const noSaved = await client.request(10, "tools/call", { name: "list_issues", arguments: { url: "https://never-crawled.example" } });
    expect(noSaved.result.isError).toBe(true);
    expect(noSaved.result.content[0].text).toMatch(/No saved crawl/);
  }, 30_000);

  it("audits a local site with progress notifications, then drills down without recrawling", async () => {
    let broken = false;
    await withServer((req, res) => tinySite({ missingTitle: broken })(req, res), async (origin) => {
      await client.request(1, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t", version: "1" } });
      client.send({ jsonrpc: "2.0", method: "notifications/initialized" });

      const audit = await client.request(2, "tools/call", {
        name: "audit_site",
        arguments: { url: origin, maxPages: 2 },
        _meta: { progressToken: "p1" },
      });
      expect(audit.result.isError).toBe(false);
      const text: string = audit.result.content[0].text;
      expect(text).toMatch(/^# seo-audit agent report/);
      expect(text).toContain(`SITE ${origin}`);
      expect(text).toMatch(/SCORE seo \d+\/100/);
      const progress = client.messages.filter((m) => m.method === "notifications/progress");
      expect(progress.length).toBeGreaterThan(0);
      expect(progress.every((p) => p.params.progressToken === "p1")).toBe(true);

      const issues = await client.request(3, "tools/call", { name: "list_issues", arguments: { url: origin, format: "json" } });
      expect(JSON.parse(issues.result.content[0].text).count).toBeTypeOf("number");

      const md = await client.request(4, "tools/call", { name: "render_report", arguments: { url: origin, format: "markdown" } });
      expect(md.result.content[0].text).toMatch(/^# SEO audit: /);

      broken = true;
      await client.request(5, "tools/call", { name: "audit_site", arguments: { url: origin, maxPages: 2, format: "json" } });
      const diff = await client.request(6, "tools/call", { name: "diff_crawls", arguments: { url: origin, format: "json" } });
      const d = JSON.parse(diff.result.content[0].text);
      expect(d.issues.new.some((x: Msg) => x.code === "TITLE_MISSING")).toBe(true);

      // get_page: one page of the saved crawl, by path or absolute URL.
      const pageAgent = await client.request(7, "tools/call", { name: "get_page", arguments: { url: origin, pageUrl: "/about" } });
      expect(pageAgent.result.isError).toBe(false);
      const pt: string = pageAgent.result.content[0].text;
      expect(pt).toMatch(new RegExp(`^PAGE ${origin}/about$`, "m"));
      expect(pt).toMatch(/^ {2}STATUS 200 /m);
      expect(pt).toMatch(/^ {2}TITLE none length=0$/m);
      expect(pt).toMatch(/^ {4}ISSUE TITLE_MISSING severity=high /m);
      expect(pt).toMatch(/^ {2}LINKS internal_out=\d+ external_out=\d+ internal_in=\d+ /m);
      expect(pt.trimEnd()).toMatch(/END$/);
      const pageJson = await client.request(8, "tools/call", { name: "get_page", arguments: { url: origin, pageUrl: `${origin}/about`, format: "json" } });
      const detail = JSON.parse(pageJson.result.content[0].text);
      expect(detail).toMatchObject({ finalUrl: `${origin}/about`, status: 200, title: null });
      expect(detail.issues.find((i: Msg) => i.code === "TITLE_MISSING")).toMatchObject({ severity: "high", title: expect.any(String), fix: expect.any(String) });
      const missing = await client.request(9, "tools/call", { name: "get_page", arguments: { url: origin, pageUrl: "/abou" } });
      expect(missing.result.isError).toBe(true);
      expect(missing.result.content[0].text).toMatch(/not in the saved crawl.*Similar: .*\/about/);

      // ignore: removed from the findings and counted.
      const ignored = await client.request(10, "tools/call", { name: "list_issues", arguments: { url: origin, ignore: ["TITLE_MISSING"] } });
      expect(ignored.result.content[0].text).toMatch(/^IGNORED 1 instance across 1 code \(ignore; 1 rule\): TITLE_MISSING=1$/m);
      expect(ignored.result.content[0].text).not.toMatch(/CODE TITLE_MISSING/);
      const auditIgnored = await client.request(11, "tools/call", {
        name: "audit_site",
        arguments: { url: origin, maxPages: 2, persist: false, ignore: ["TITLE_MISSING@/about$"], render: false },
      });
      expect(auditIgnored.result.content[0].text).toMatch(/^IGNORED 1 instance/m);
      expect(auditIgnored.result.content[0].text).not.toMatch(/^FINDING TITLE_MISSING /m);

      // pageUrls: list mode audits exactly those pages; other origins are refused.
      const list = await client.request(12, "tools/call", {
        name: "audit_site",
        arguments: { url: `${origin}/about`, pageUrls: [`${origin}/about`], format: "json", persist: false, render: false },
      });
      const entry = JSON.parse(list.result.content[0].text)[0];
      expect(entry.pages.map((p: Msg) => p.finalUrl)).toEqual([`${origin}/about`]);
      const cross = await client.request(13, "tools/call", { name: "audit_site", arguments: { url: origin, pageUrls: ["https://elsewhere.example/"] } });
      expect(cross.result.isError).toBe(true);
      expect(cross.result.content[0].text).toMatch(/pageUrls must all be on/);

      // headers: validated, and lighthouse is refused with them.
      const badHeader = await client.request(14, "tools/call", { name: "audit_site", arguments: { url: origin, headers: { "Bad Name": "x" } } });
      expect(badHeader.result.isError).toBe(true);
      const lh = await client.request(15, "tools/call", { name: "audit_site", arguments: { url: origin, headers: { "X-Token": "secret-value-123" }, lighthouse: true } });
      expect(lh.result.isError).toBe(true);
      expect(lh.result.content[0].text).not.toContain("secret-value-123");
    });
  }, 60_000);
});
