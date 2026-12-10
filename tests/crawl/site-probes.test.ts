import { readFileSync } from "node:fs";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { createServer as createTlsServer } from "node:tls";

import { describe, expect, it } from "vitest";

import { parseRobotsTxt } from "../../src/checks/robots-checks.js";
import {
  declaredIcons,
  imageDimensions,
  inspectTlsCertificate,
  runSiteProbes,
  type BytesProbeResult,
  type HtmlProbeResult,
  type SiteProbeArgs,
  type SiteProbeDeps,
} from "../../src/crawl/site-probes.js";
import type { TlsCertificateInfo } from "../../src/types.js";

const NOW = new Date("2026-12-09T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

function png(width: number, height: number): Uint8Array {
  const b = Buffer.alloc(33);
  b.writeUInt32BE(0x89504e47, 0);
  b.writeUInt32BE(0x0d0a1a0a, 4);
  b.writeUInt32BE(13, 8);
  b.writeUInt32BE(0x49484452, 12);
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
}

function ico(sizes: Array<[number, number]>): Uint8Array {
  const b = Buffer.alloc(6 + 16 * sizes.length);
  b.writeUInt16LE(0, 0);
  b.writeUInt16LE(1, 2);
  b.writeUInt16LE(sizes.length, 4);
  sizes.forEach(([w, h], i) => {
    b[6 + 16 * i] = w === 256 ? 0 : w;
    b[6 + 16 * i + 1] = h === 256 ? 0 : h;
  });
  return b;
}

function cert(over: Partial<TlsCertificateInfo> = {}): TlsCertificateInfo {
  return {
    host: "example.com",
    port: 443,
    protocol: "TLSv1.3",
    validFrom: new Date(NOW.getTime() - 300 * DAY).toISOString(),
    validTo: new Date(NOW.getTime() + 65 * DAY).toISOString(),
    daysLeft: 65,
    issuer: "Test CA",
    hostnameMatches: true,
    ...over,
  };
}

interface FakeSite {
  html?: Record<string, HtmlProbeResult | null>;
  bytes?: Record<string, BytesProbeResult | null>;
  tls?: TlsCertificateInfo | ((legacy: boolean) => TlsCertificateInfo);
}

function fakeDeps(site: FakeSite): SiteProbeDeps & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    html: async (url) => {
      calls.push(url);
      return site.html?.[url] ?? null;
    },
    bytes: async (url) => {
      calls.push(url);
      return site.bytes?.[url] ?? null;
    },
    tls: async (host, port, legacy) => {
      calls.push(`tls:${host}:${port}${legacy ? ":legacy" : ""}`);
      const t = site.tls ?? cert({ host, port });
      return typeof t === "function" ? t(legacy) : t;
    },
    now: NOW,
  };
}

const HOME = "<html><head><link rel=\"icon\" href=\"/icon.png\"></head><body></body></html>";

function args(over: Partial<SiteProbeArgs> = {}, startPage: Partial<SiteProbeArgs["startPage"]> = {}): SiteProbeArgs {
  return {
    startUrl: "https://example.com/",
    startPage: { finalUrl: "https://example.com/", status: 200, html: HOME, canonical: null, ...startPage },
    robotsGroups: [],
    robotsOrigins: ["https://example.com"],
    ...over,
  };
}

const page = (finalUrl: string, extra: Partial<HtmlProbeResult> = {}): HtmlProbeResult => ({
  status: 200, finalUrl, contentType: "text/html", text: "<html><head></head></html>", linkHeader: null, ...extra,
});
const image = (bytes: Uint8Array, contentType = "image/png"): BytesProbeResult => ({ status: 200, finalUrl: "x", contentType, bytes });
const codes = (r: Awaited<ReturnType<typeof runSiteProbes>>) => r.issues.map((i) => `${i.code}:${i.severity}`).sort();

describe("runSiteProbes: host canonicalization", () => {
  it("passes when http and www redirect to the start host", async () => {
    const deps = fakeDeps({
      html: {
        "http://example.com/": page("https://example.com/"),
        "https://www.example.com/": page("https://example.com/"),
      },
      bytes: { "https://example.com/icon.png": image(png(48, 48)) },
    });
    const result = await runSiteProbes(args(), deps);
    expect(result.issues).toEqual([]);
    expect(result.report.requests).toBe(4);
    expect(result.report.hostVariants.map((v) => v.url).sort()).toEqual(["http://example.com/", "https://www.example.com/"]);
  });

  it("flags http answering 200 without a redirect or https canonical", async () => {
    const deps = fakeDeps({ html: { "http://example.com/": page("http://example.com/") }, bytes: { "https://example.com/icon.png": image(png(48, 48)) } });
    const result = await runSiteProbes(args(), deps);
    expect(codes(result)).toEqual(["HOST_HTTP_NOT_REDIRECTED:medium"]);
    // A canonical to https consolidates search signals: still reported, as low.
    const withCanonical = fakeDeps({
      html: { "http://example.com/": page("http://example.com/", { text: '<link rel="canonical" href="https://example.com/">' }) },
      bytes: { "https://example.com/icon.png": image(png(48, 48)) },
    });
    expect(codes(await runSiteProbes(args(), withCanonical))).toEqual(["HOST_HTTP_NOT_REDIRECTED:low"]);
  });

  it("doesn't probe http when the start URL already redirected from http", async () => {
    const deps = fakeDeps({ bytes: { "https://example.com/icon.png": image(png(48, 48)) } });
    await runSiteProbes(args({ startUrl: "http://example.com/" }), deps);
    expect(deps.calls).not.toContain("http://example.com/");
  });

  it("flags an http site when https works, but not an http-only site", async () => {
    const httpStart = args({ startUrl: "http://example.com/", robotsOrigins: ["http://example.com"] }, { finalUrl: "http://example.com/", html: null });
    const works = fakeDeps({ html: { "https://example.com/": page("https://example.com/") } });
    expect(codes(await runSiteProbes(httpStart, works))).toEqual(["HOST_HTTP_NOT_REDIRECTED:medium"]);
    const httpOnly = fakeDeps({});
    const result = await runSiteProbes(httpStart, httpOnly);
    expect(result.issues).toEqual([]);
    expect(result.report.tls).toBeNull();
    expect(httpOnly.calls.some((c) => c.startsWith("tls:"))).toBe(false);
  });

  it("flags www and apex both serving 200 unless their canonicals agree", async () => {
    const both = fakeDeps({
      html: { "http://example.com/": page("https://example.com/"), "https://www.example.com/": page("https://www.example.com/") },
      bytes: { "https://example.com/icon.png": image(png(48, 48)) },
    });
    expect(codes(await runSiteProbes(args(), both))).toEqual(["HOST_WWW_NOT_CONSOLIDATED:low"]);

    const agreed = fakeDeps({
      html: {
        "http://example.com/": page("https://example.com/"),
        "https://www.example.com/": page("https://www.example.com/", { text: '<link rel="canonical" href="https://example.com/">' }),
      },
      bytes: { "https://example.com/icon.png": image(png(48, 48)) },
    });
    expect((await runSiteProbes(args(), agreed)).issues).toEqual([]);

    // Both canonicalize to www: consolidated too.
    const toWww = fakeDeps({
      html: { "http://example.com/": page("https://example.com/"), "https://www.example.com/": page("https://www.example.com/") },
      bytes: { "https://example.com/icon.png": image(png(48, 48)) },
    });
    expect((await runSiteProbes(args({}, { canonical: "https://www.example.com/" }), toWww)).issues).toEqual([]);
  });

  it("treats a twin with no DNS (fetch fails) as fine and skips IPs and localhost", async () => {
    const noDns = fakeDeps({ html: { "http://example.com/": page("https://example.com/") }, bytes: { "https://example.com/icon.png": image(png(32, 32)) } });
    expect((await runSiteProbes(args(), noDns)).issues).toEqual([]);
    const local = fakeDeps({});
    await runSiteProbes(args({ startUrl: "http://127.0.0.1:8080/" }, { finalUrl: "http://127.0.0.1:8080/", html: null }), local);
    expect(local.calls).toEqual(["https://127.0.0.1:8080/"]);
  });
});

describe("runSiteProbes: TLS", () => {
  const ok = { "http://example.com/": page("https://example.com/") };
  const icon = { "https://example.com/icon.png": image(png(48, 48)) };
  const run = (tls: FakeSite["tls"]) => runSiteProbes(args(), fakeDeps({ html: ok, bytes: icon, tls }));

  it("is quiet for a healthy certificate", async () => {
    expect((await run(cert())).issues).toEqual([]);
  });

  it("flags expired and hostname-mismatched certificates as high", async () => {
    expect(codes(await run(cert({ validTo: new Date(NOW.getTime() - DAY).toISOString() })))).toEqual(["TLS_CERT_EXPIRED:high"]);
    expect(codes(await run(cert({ hostnameMatches: false })))).toEqual(["TLS_CERT_HOSTNAME_MISMATCH:high"]);
  });

  it("flags expiry within 14 days (medium) or 30 days (low) only late in the certificate's life", async () => {
    const yearCert = (daysLeft: number) => cert({ validFrom: new Date(NOW.getTime() - (365 - daysLeft) * DAY).toISOString(), validTo: new Date(NOW.getTime() + daysLeft * DAY + 3600_000).toISOString() });
    expect(codes(await run(yearCert(10)))).toEqual(["TLS_CERT_EXPIRING:medium"]);
    expect(codes(await run(yearCert(25)))).toEqual(["TLS_CERT_EXPIRING:low"]);
    expect(codes(await run(yearCert(40)))).toEqual([]);
    // A 90-day certificate with 25 days left is inside its normal renewal window (renewed at 30 days left).
    const shortCert = cert({ validFrom: new Date(NOW.getTime() - 65 * DAY).toISOString(), validTo: new Date(NOW.getTime() + 25 * DAY).toISOString() });
    expect((await run(shortCert)).issues).toEqual([]);
    // A 6-day certificate with 3 days left is healthy.
    const sixDay = cert({ validFrom: new Date(NOW.getTime() - 3 * DAY).toISOString(), validTo: new Date(NOW.getTime() + 3 * DAY).toISOString() });
    expect((await run(sixDay)).issues).toEqual([]);
  });

  it("confirms an outdated protocol with a second, legacy handshake", async () => {
    const tls = (legacy: boolean) => (legacy ? cert({ protocol: "TLSv1" }) : cert({ protocol: null, error: "ERR_SSL_UNSUPPORTED_PROTOCOL", validTo: null, validFrom: null }));
    expect(codes(await run(tls))).toEqual(["TLS_PROTOCOL_OUTDATED:high"]);
    // A plain connection failure isn't a protocol finding.
    expect((await run(cert({ error: "ECONNREFUSED", validTo: null, validFrom: null }))).issues).toEqual([]);
  });
});

describe("runSiteProbes: favicon", () => {
  const hosts = { "http://example.com/": page("https://example.com/") };
  const run = (a: SiteProbeArgs, bytes: FakeSite["bytes"]) => runSiteProbes(a, fakeDeps({ html: hosts, bytes }));

  it("accepts a declared square icon and reads its size", async () => {
    const result = await run(args(), { "https://example.com/icon.png": image(png(96, 96)) });
    expect(result.issues).toEqual([]);
    expect(result.report.favicon).toMatchObject({ url: "https://example.com/icon.png", declared: true, status: 200, width: 96, height: 96 });
  });

  it("falls back to /favicon.ico before reporting a missing favicon", async () => {
    const noLink = args({}, { html: "<html><head></head></html>" });
    expect((await run(noLink, { "https://example.com/favicon.ico": image(ico([[16, 16], [48, 48]]), "image/x-icon") })).issues).toEqual([]);
    expect(codes(await run(noLink, { "https://example.com/favicon.ico": { status: 404, finalUrl: "x", contentType: "text/plain", bytes: new Uint8Array() } }))).toEqual(["FAVICON_MISSING:low"]);
    expect(codes(await run(noLink, { "https://example.com/favicon.ico": { status: 200, finalUrl: "x", contentType: "text/html", bytes: Buffer.from("<!doctype html><html>") } }))).toEqual(["FAVICON_MISSING:low"]);
    // A network failure is not evidence of anything.
    expect((await run(noLink, {})).issues).toEqual([]);
  });

  it("flags a broken declared icon, a non-square one and one robots.txt blocks", async () => {
    expect(codes(await run(args(), { "https://example.com/icon.png": { status: 404, finalUrl: "x", contentType: "text/html", bytes: new Uint8Array() } }))).toEqual(["FAVICON_BROKEN:low"]);
    expect(codes(await run(args(), { "https://example.com/icon.png": image(png(64, 32)) }))).toEqual(["FAVICON_NOT_SQUARE:low"]);
    const { groups } = parseRobotsTxt("User-agent: Googlebot\nDisallow: /icon.png\n");
    expect(codes(await run(args({ robotsGroups: groups }), {}))).toEqual(["FAVICON_BLOCKED:low"]);
    // A Googlebot-Image group takes precedence.
    const imageGroup = parseRobotsTxt("User-agent: Googlebot\nDisallow: /icon.png\nUser-agent: Googlebot-Image\nAllow: /\n").groups;
    expect((await run(args({ robotsGroups: imageGroup }), { "https://example.com/icon.png": image(png(32, 32)) })).issues).toEqual([]);
  });

  it("only judges the home page", async () => {
    const deps = fakeDeps({ html: hosts });
    const result = await runSiteProbes(args({ startUrl: "https://example.com/blog/" }, { finalUrl: "https://example.com/blog/" }), deps);
    expect(result.report.favicon).toBeNull();
    // A root start URL that redirects (/ -> /en) still lands on the home page.
    const redirected = await runSiteProbes(args({}, { finalUrl: "https://example.com/en" }), fakeDeps({ html: hosts, bytes: { "https://example.com/icon.png": image(png(32, 32)) } }));
    expect(redirected.report.favicon?.declared).toBe(true);
    expect(result.report.favicon).toBeNull();
    expect(deps.calls.some((c) => c.includes("favicon") || c.includes("icon.png"))).toBe(false);
  });

  it("reads icon links and image headers", () => {
    expect(declaredIcons('<link rel="apple-touch-icon" href="/a.png"><link rel="shortcut icon" href="/f.ico"><link rel="ICON" href="//cdn.example.com/i.svg">', "https://example.com/")).toEqual([
      "https://example.com/f.ico",
      "https://cdn.example.com/i.svg",
      "https://example.com/a.png",
    ]);
    expect(imageDimensions(png(48, 48))).toEqual({ width: 48, height: 48 });
    expect(imageDimensions(ico([[16, 16], [256, 256]]))).toEqual({ width: 256, height: 256 });
    expect(imageDimensions(Buffer.from("GIF89a\x10\x00\x20\x00", "latin1"))).toEqual({ width: 16, height: 32 });
    expect(imageDimensions(Buffer.from("<svg></svg>"))).toBeNull();
  });
});

describe("inspectTlsCertificate", () => {
  it("reads the certificate and protocol from a real handshake", async () => {
    const certs = new URL("../fixtures/site/certs/", import.meta.url);
    const server = createTlsServer({ key: readFileSync(new URL("key.pem", certs)), cert: readFileSync(new URL("cert.pem", certs)) }, (socket) => socket.end());
    const raw = new Set<import("node:net").Socket>();
    server.on("connection", (socket) => raw.add(socket));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const info = await inspectTlsCertificate("127.0.0.1", port, 5000);
      expect(info.error).toBeUndefined();
      expect(info.protocol).toMatch(/^TLSv1\.[23]$/);
      expect(info.hostnameMatches).toBe(true);
      expect(info.issuer).toBe("seo-audit fixture site");
      expect(info.validTo?.startsWith("2126-")).toBe(true);
    } finally {
      for (const s of raw) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("returns an error instead of hanging or throwing", async () => {
    // A TCP server that never answers the handshake.
    const sockets = new Set<import("node:net").Socket>();
    const silent = createNetServer((socket) => sockets.add(socket));
    await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
    const { port } = silent.address() as AddressInfo;
    try {
      const info = await inspectTlsCertificate("127.0.0.1", port, 200);
      expect(info.error).toBe("timeout");
    } finally {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => silent.close(() => resolve()));
    }
    const refused = await inspectTlsCertificate("127.0.0.1", 1, 2000);
    expect(refused.error).toBeTruthy();
  });
});

describe("runSiteProbes: www twin scope", () => {
  it("probes the www twin of a bare domain only, not of a subdomain", async () => {
    const sub = fakeDeps({});
    await runSiteProbes(args({ startUrl: "https://blog.example.com/" }, { finalUrl: "https://blog.example.com/", html: null }), sub);
    expect(sub.calls.filter((c) => c.includes("www."))).toEqual([]);
    const cc = fakeDeps({});
    await runSiteProbes(args({ startUrl: "https://example.co.uk/" }, { finalUrl: "https://example.co.uk/", html: null }), cc);
    expect(cc.calls).toContain("https://www.example.co.uk/");
  });
});
