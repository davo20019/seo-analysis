import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { analyzeSite } from "../src/analyzer.js";
import { parseCommandLine } from "../src/cli/options.js";
import { basicAuthHeader, parseHeader, redactHeaders, resolveRequestHeaders } from "../src/cli/request-headers.js";
import { buildSiteHeaders, fetchText, probeFetch, siteHeadersFor, siteOriginsFor } from "../src/crawl/http.js";
import { runCli } from "./helpers/cli.js";
import { FAST } from "./helpers/site-server.js";

type Seen = Array<{ url: string; headers: IncomingMessage["headers"] }>;

async function server(handler: (req: IncomingMessage, res: ServerResponse, origin: string) => void) {
  let origin = "";
  const seen: Seen = [];
  const s = createServer((req, res) => {
    seen.push({ url: req.url ?? "", headers: req.headers });
    handler(req, res, origin);
  });
  await new Promise<void>((resolve) => s.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  return {
    origin,
    seen,
    close: async () => {
      s.closeAllConnections?.();
      await new Promise<void>((resolve) => s.close(() => resolve()));
    },
  };
}

const SECRET = "s3cr3t-preview-token";
const AUTH = basicAuthHeader("ana:hunter2-pw");

describe("request header parsing", () => {
  it("parses Name: value, lower-cases the name and keeps colons in the value", () => {
    expect(parseHeader("X-Preview-Token: a:b:c")).toEqual(["x-preview-token", "a:b:c"]);
  });

  it("rejects malformed and reserved headers without echoing the value", () => {
    expect(() => parseHeader("no colon here")).toThrow(/Name: value/);
    expect(() => parseHeader("Bad Name: v")).toThrow(/not a valid header name/);
    expect(() => parseHeader("Host: evil")).toThrow(/cannot be overridden/);
    expect(() => parseHeader("User-Agent: x")).toThrow(/--user-agent/);
    try {
      parseHeader(`X-Token: ${SECRET}\nInjected: 1`);
    } catch (e) {
      expect((e as Error).message).not.toContain(SECRET);
    }
  });

  it("encodes basic auth and rejects a value without a colon", () => {
    expect(basicAuthHeader("u:p")).toBe(`Basic ${Buffer.from("u:p").toString("base64")}`);
    expect(() => basicAuthHeader("justuser")).toThrow(/user:password/);
  });

  it("merges env and flags: flags win per name, --basic-auth wins over the env var", () => {
    const h = resolveRequestHeaders(
      { headers: ["X-A: flag"], basicAuth: null },
      { SEO_AUDIT_HEADERS: "X-A: env\nX-B: env-b\n", SEO_AUDIT_BASIC_AUTH: "e:pw" },
    );
    expect(h).toEqual({ "x-a": "flag", "x-b": "env-b", authorization: basicAuthHeader("e:pw") });
    expect(resolveRequestHeaders({ headers: [], basicAuth: "f:pw" }, { SEO_AUDIT_BASIC_AUTH: "e:pw" })).toEqual({ authorization: basicAuthHeader("f:pw") });
    expect(resolveRequestHeaders({ headers: [], basicAuth: null }, {})).toBeNull();
    expect(() => resolveRequestHeaders({ headers: ["Authorization: Bearer x"], basicAuth: "a:b" }, {})).toThrow(/not both/);
    expect(redactHeaders({ "x-b": "1", authorization: "2" })).toEqual(["authorization", "x-b"]);
  });

  it("scopes headers to the start host and its www twin on the same port; https never downgrades", () => {
    expect(siteOriginsFor("https://staging.example.com/x")).toEqual(["https://staging.example.com", "https://www.staging.example.com"]);
    expect(siteOriginsFor("http://127.0.0.1:8080/")).toContain("https://127.0.0.1:8080");
    const site = buildSiteHeaders("https://example.com/", { "X-T": "1" })!;
    expect(siteHeadersFor("https://www.example.com/a", site)).toEqual({ "x-t": "1" });
    expect(siteHeadersFor("http://example.com/a", site)).toEqual({});
    expect(siteHeadersFor("https://cdn.example.com/a", site)).toEqual({});
    expect(siteHeadersFor("https://example.com:8443/a", site)).toEqual({});
    expect(buildSiteHeaders("https://example.com/", {})).toBeUndefined();
  });
});

describe("request header CLI flags", () => {
  it("parses --header (repeatable), --basic-auth and the env vars into requestHeaders", () => {
    const cmd = parseCommandLine(["https://x.test", "--header", "X-A: 1", "--header=X-B: 2", "--basic-auth", "u:p"], {});
    expect(cmd.kind).toBe("audit");
    if (cmd.kind !== "audit") return;
    expect(cmd.options.requestHeaders).toEqual({ "x-a": "1", "x-b": "2", authorization: basicAuthHeader("u:p") });
    const fromEnv = parseCommandLine(["https://x.test"], { SEO_AUDIT_BASIC_AUTH: "u:p" });
    expect(fromEnv.kind === "audit" && fromEnv.options.requestHeaders).toEqual({ authorization: basicAuthHeader("u:p") });
    const none = parseCommandLine(["https://x.test"], {});
    expect(none.kind === "audit" && none.options.requestHeaders).toBeNull();
    const recheck = parseCommandLine(["recheck", "https://x.test", "--header", "X-A: 1"], {});
    expect(recheck.kind === "recheck" && recheck.options.requestHeaders).toEqual({ "x-a": "1" });
  });

  it("rejects credentials in the URL and --lighthouse with headers", () => {
    expect(() => parseCommandLine(["https://u:p@x.test"], {})).toThrow(/--basic-auth/);
    expect(() => parseCommandLine(["https://x.test", "--lighthouse", "--header", "X-A: 1"], {})).toThrow(/--lighthouse cannot be combined/);
    expect(() => parseCommandLine(["https://x.test", "--header", "nope"], {})).toThrow(/Name: value/);
  });
});

describe("request headers on the wire", () => {
  let other: Awaited<ReturnType<typeof server>>;
  let site: Awaited<ReturnType<typeof server>>;

  beforeEach(async () => {
    other = await server((_req, res) => {
      res.setHeader("content-type", "text/html");
      res.end("<html><head><title>Other host page</title></head><body>other</body></html>");
    });
    site = await server((req, res, origin) => {
      if (req.headers.authorization !== AUTH || req.headers["x-preview"] !== SECRET) {
        res.statusCode = 401;
        res.setHeader("www-authenticate", 'Basic realm="staging"');
        res.end("auth required");
        return;
      }
      if (req.url === "/away") {
        res.statusCode = 302;
        res.setHeader("location", `${other.origin}/landing`);
        res.end();
        return;
      }
      res.setHeader("content-type", "text/html; charset=utf-8");
      if (req.url === "/" || req.url === "/about") {
        res.end(
          `<!doctype html><html lang="en"><head><title>Staging page title ${req.url}</title><meta name="description" content="d"></head>` +
            `<body><h1>Hi</h1><a href="/about">About us</a> <a href="/away">Away</a> <a href="${other.origin}/ext">External</a>` +
            `<img src="${other.origin}/pixel.png" alt="p"></body></html>`,
        );
        return;
      }
      res.statusCode = 404;
      res.end("nf");
    });
  });

  afterEach(async () => {
    await site.close();
    await other.close();
  });

  it("probeFetch and fetchText follow redirects without carrying the headers to another origin", async () => {
    const siteHeaders = buildSiteHeaders(site.origin, { authorization: AUTH, "x-preview": SECRET });
    const opts = { retries: 0, timeoutMs: 3000, userAgent: "t", siteHeaders };
    const probe = await probeFetch(`${site.origin}/away`, {}, opts);
    expect(probe.finalUrl).toBe(`${other.origin}/landing`);
    const fetched = await fetchText(`${site.origin}/away`, opts);
    expect(fetched.finalUrl).toBe(`${other.origin}/landing`);
    expect(site.seen.every((r) => r.headers.authorization === AUTH)).toBe(true);
    expect(other.seen.length).toBeGreaterThan(0);
    for (const r of other.seen) {
      expect(r.headers.authorization).toBeUndefined();
      expect(r.headers["x-preview"]).toBeUndefined();
    }
  });

  it("an audit with headers crawls the protected site and never sends them to other hosts", async () => {
    const report = await analyzeSite(`${site.origin}/`, {
      ...FAST,
      maxPages: 5,
      requestHeaders: { authorization: AUTH, "x-preview": SECRET },
    });
    const statuses = report.pages.map((p) => p.status);
    expect(statuses.length).toBeGreaterThanOrEqual(2);
    expect(statuses.every((s) => s === 200)).toBe(true);
    expect(site.seen.filter((r) => r.headers.authorization !== AUTH)).toEqual([]);
    expect(other.seen.length).toBeGreaterThan(0); // the offsite redirect target was requested
    for (const r of other.seen) {
      expect(r.headers.authorization).toBeUndefined();
      expect(r.headers["x-preview"]).toBeUndefined();
    }
    expect(JSON.stringify(report)).not.toContain(SECRET);
  });

  it("without headers the same site answers 401", async () => {
    const report = await analyzeSite(`${site.origin}/`, { ...FAST, maxPages: 1, probes: false });
    expect(report.pages[0].status).toBe(401);
  });

  describe("CLI", () => {
    let dir: string;
    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), "seo-headers-"));
    });
    afterEach(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    it("never prints or saves header values or the password; the options echo lists names only", async () => {
      const crawls = join(dir, "crawls");
      const r = await runCli(
        [`${site.origin}/`, "--max-pages", "2", "--retries", "0", "--no-render", "--header", `X-Preview: ${SECRET}`, "--format", "json", "--debug"],
        { env: { SEO_AUDIT_CRAWLS_DIR: crawls, SEO_AUDIT_BASIC_AUTH: "ana:hunter2-pw" } },
      );
      expect(r.code).toBe(0);
      const json = JSON.parse(r.stdout);
      expect(json[0].pages[0].status).toBe(200);
      expect(json[0].options.requestHeaders).toEqual(["authorization", "x-preview"]);
      const saved = (await readdir(crawls, { recursive: true })).filter((f) => String(f).endsWith(".json"));
      expect(saved.length).toBeGreaterThan(0);
      const savedText = await Promise.all(saved.map((f) => readFile(join(crawls, String(f)), "utf8")));
      for (const text of [r.stdout, r.stderr, ...savedText]) {
        expect(text).not.toContain(SECRET);
        expect(text).not.toContain("hunter2-pw");
        expect(text).not.toContain(AUTH.slice(6));
      }
    }, 30_000);
  });
});

const RUN_BROWSER_TESTS = process.env.RUN_BROWSER_TESTS === "1";

(RUN_BROWSER_TESTS ? describe : describe.skip)("request headers in the renderer (Playwright)", () => {
  it("sends the headers to the site's origin only, including after a redirect to another host", async () => {
    const other = await server((_req, res) => {
      res.setHeader("content-type", "text/html");
      res.end("<html><head><title>Other</title></head><body>other</body></html>");
    });
    const site = await server((req, res) => {
      if (req.headers.authorization !== AUTH) {
        res.statusCode = 401;
        res.end("auth required");
        return;
      }
      if (req.url === "/away") {
        res.statusCode = 302;
        res.setHeader("location", `${other.origin}/landing`);
        res.end();
        return;
      }
      if (req.url === "/old") {
        res.statusCode = 301;
        res.setHeader("location", "/");
        res.end();
        return;
      }
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end(
        `<!doctype html><html lang="en"><head><title>Rendered staging page</title><script src="${other.origin}/lib.js"></script></head>` +
          `<body><h1>Hi</h1><a href="/away">Away</a><img src="${other.origin}/pixel.png" alt="p"></body></html>`,
      );
    });
    try {
      const report = await analyzeSite(`${site.origin}/old`, {
        ...FAST,
        maxPages: 3,
        render: true,
        probes: false,
        requestHeaders: { authorization: AUTH },
      });
      expect(report.pages[0].status).toBe(200);
      expect(report.pages[0].redirectChain).toEqual([{ fromUrl: `${site.origin}/old`, toUrl: `${site.origin}/`, status: 301 }]);
      expect(other.seen.map((r) => r.url)).toContain("/landing");
      expect(other.seen.filter((r) => r.headers.authorization).map((r) => r.url)).toEqual([]);
      expect(site.seen.filter((r) => r.headers.authorization !== AUTH)).toEqual([]);
    } finally {
      await site.close();
      await other.close();
    }
  }, 60_000);
});
