import { gzipSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import { fetchText } from "../../src/crawl/http.js";
import { withSite } from "../helpers/site-server.js";

const OPTS = { retries: 0, timeoutMs: 1000, userAgent: "test-bot" };

describe("fetchText redirects", () => {
  it("follows a trailing-slash redirect without reporting a loop", async () => {
    await withSite({
      "/about": { status: 301, headers: { location: "/about/" } },
      "/about/": { body: "<html><body>about</body></html>" },
    }, async (origin) => {
      const result = await fetchText(`${origin}/about`, OPTS);
      expect(result.status).toBe(200);
      expect(result.finalUrl).toBe(`${origin}/about/`);
      expect(result.redirectChain).toEqual([
        { fromUrl: `${origin}/about`, toUrl: `${origin}/about/`, status: 301 },
      ]);
    });
  });

  it("still detects real redirect loops", async () => {
    await withSite({
      "/a": { status: 302, headers: { location: "/b" } },
      "/b": { status: 302, headers: { location: "/a" } },
    }, async (origin) => {
      await expect(fetchText(`${origin}/a`, OPTS)).rejects.toThrow(/loop/i);
    });
  });
});

describe("fetchText timeouts", () => {
  it("applies the timeout to the body read, not just headers", async () => {
    await withSite({
      "/slow": (_req, res) => {
        res.writeHead(200, { "content-type": "text/html" });
        res.write("<html><body>start");
        // never finishes
      },
    }, async (origin) => {
      const started = Date.now();
      await expect(fetchText(`${origin}/slow`, { ...OPTS, timeoutMs: 300 })).rejects.toThrow();
      expect(Date.now() - started).toBeLessThan(2000);
    });
  });
});

describe("fetchText body handling", () => {
  it("does not read the body of non-HTML responses when htmlOnly is set", async () => {
    await withSite({
      "/file": (_req, res) => {
        res.writeHead(200, { "content-type": "application/octet-stream" });
        res.write(Buffer.alloc(1024, 1));
        // never ends: reading the body would time out
      },
    }, async (origin) => {
      const result = await fetchText(`${origin}/file`, { ...OPTS, timeoutMs: 500 }, { htmlOnly: true });
      expect(result.status).toBe(200);
      expect(result.text).toBe("");
      expect(result.bodySkipped).toBe(true);
    });
  });

  it("caps the body at maxBodyBytes", async () => {
    await withSite({
      "/big": { body: "<html><body>" + "x".repeat(50_000) + "</body></html>" },
    }, async (origin) => {
      const result = await fetchText(`${origin}/big`, { ...OPTS, maxBodyBytes: 1000 });
      expect(result.text.length).toBeLessThanOrEqual(1000);
      expect(result.truncated).toBe(true);
    });
  });

  it("gunzips bodies with gzip magic bytes when requested", async () => {
    const xml = "<urlset><url><loc>https://x.com/a</loc></url></urlset>";
    await withSite({
      "/sitemap.xml.gz": { headers: { "content-type": "application/x-gzip" }, body: gzipSync(xml) },
    }, async (origin) => {
      const result = await fetchText(`${origin}/sitemap.xml.gz`, OPTS, { gunzip: true });
      expect(result.text).toBe(xml);
    });
  });
});

describe("fetchText charset decoding", () => {
  const latin1Body = Buffer.from([
    ...Buffer.from("<html><head></head><body>caf"),
    0xe9,
    ...Buffer.from("</body></html>"),
  ]);

  it("uses the Content-Type charset", async () => {
    await withSite({
      "/": { headers: { "content-type": "text/html; charset=windows-1252" }, body: latin1Body },
    }, async (origin) => {
      const result = await fetchText(`${origin}/`, OPTS);
      expect(result.text).toContain("café");
    });
  });

  it("sniffs <meta charset> when the header has none", async () => {
    const body = Buffer.concat([
      Buffer.from('<html><head><meta charset="iso-8859-1"></head><body>caf'),
      Buffer.from([0xe9]),
      Buffer.from("</body></html>"),
    ]);
    await withSite({
      "/": { headers: { "content-type": "text/html" }, body },
    }, async (origin) => {
      const result = await fetchText(`${origin}/`, OPTS);
      expect(result.text).toContain("café");
    });
  });

  it("sniffs http-equiv content-type", async () => {
    const sjis = Buffer.concat([
      Buffer.from('<html><head><meta http-equiv="Content-Type" content="text/html; charset=Shift_JIS"></head><body>'),
      Buffer.from([0x93, 0xfa, 0x96, 0x7b]), // 日本
      Buffer.from("</body></html>"),
    ]);
    await withSite({
      "/": { headers: { "content-type": "text/html" }, body: sjis },
    }, async (origin) => {
      const result = await fetchText(`${origin}/`, OPTS);
      expect(result.text).toContain("日本");
    });
  });

  it("honors a UTF-8 BOM over a conflicting meta", async () => {
    const body = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from('<html><head><meta charset="windows-1252"></head><body>café</body></html>'),
    ]);
    await withSite({
      "/": { headers: { "content-type": "text/html" }, body },
    }, async (origin) => {
      const result = await fetchText(`${origin}/`, OPTS);
      expect(result.text).toContain("café");
    });
  });
});

describe("fetchText raw header lists", () => {
  it("keeps repeated X-Robots-Tag header values separate", async () => {
    await withSite({
      "/": (_req, res) => {
        res.setHeader("content-type", "text/html");
        res.setHeader("x-robots-tag", ["googlebot: nofollow", "noindex"]);
        res.end("<html><body>x</body></html>");
      },
    }, async (origin) => {
      const result = await fetchText(`${origin}/`, OPTS);
      expect(result.headers["x-robots-tag"]).toBe("googlebot: nofollow, noindex");
      expect(result.headerLists?.["x-robots-tag"]).toEqual(["googlebot: nofollow", "noindex"]);
    });
  });
});
