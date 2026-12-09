import { describe, expect, it } from "vitest";
import { Readable } from "node:stream";

import { detectLogFormat, parseLine, parseLogLines } from "../../src/logs/parse.js";

const GB = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";

async function collect<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const v of it) out.push(v);
  return out;
}

describe("parseLine — combined variants", () => {
  it("handles Apache-escaped quotes in referrer and UA", () => {
    const line = `1.2.3.4 - - [25/Apr/2026:10:15:23 +0000] "GET /a HTTP/1.1" 200 12 "https://x.com/?q=\\"hi\\"" "Mozilla/5.0 \\"quoted\\" Googlebot/2.1"`;
    const e = parseLine(line, "combined");
    expect(e).not.toBeNull();
    expect(e!.url).toBe("/a");
    expect(e!.userAgent).toBe(`Mozilla/5.0 "quoted" Googlebot/2.1`);
  });

  it("accepts trailing nginx fields (x_forwarded_for, request_time)", () => {
    const line = `1.2.3.4 - - [25/Apr/2026:10:15:23 +0000] "GET /a HTTP/2.0" 200 12 "-" "${GB}" "203.0.113.9, 10.0.0.1" 0.012`;
    const e = parseLine(line, "combined");
    expect(e).toMatchObject({ url: "/a", status: 200, userAgent: GB });
  });

  it("accepts Common Log Format without referrer/UA", () => {
    const line = `1.2.3.4 - frank [25/Apr/2026:10:15:23 -0700] "GET /apache_pb.gif HTTP/1.0" 200 2326`;
    const e = parseLine(line, "combined");
    expect(e).toMatchObject({ ip: "1.2.3.4", url: "/apache_pb.gif", status: 200, userAgent: "" });
  });

  it("parses '-' request lines (408) as no-URL entries rather than failures", () => {
    const line = `1.2.3.4 - - [25/Apr/2026:10:15:23 +0000] "-" 408 0 "-" "-"`;
    const e = parseLine(line, "combined");
    expect(e).not.toBeNull();
    expect(e!.status).toBe(408);
    expect(e!.url).toBe("");
    expect(e!.method).toBe("-");
  });

  it("keeps IPv6 clients, HTTP/2 and \\x22-escaped UAs working", () => {
    const line = `2001:db8::1 - - [25/Apr/2026:10:15:23 +0000] "GET /b HTTP/2" 301 0 "-" "Mozilla \\x22x\\x22 ${GB}"`;
    const e = parseLine(line, "combined");
    expect(e).toMatchObject({ ip: "2001:db8::1", url: "/b", status: 301 });
    expect(e!.userAgent).toContain("Googlebot");
  });
});

describe("parseLogLines", () => {
  it("reports unparseable lines instead of silently dropping them", async () => {
    const src =
      "garbage line\n" +
      `1.2.3.4 - - [25/Apr/2026:10:15:23 +0000] "GET /a HTTP/1.1" 200 1 "-" "x"\n` +
      "\n" +
      "{not json\n";
    const out = await collect(parseLogLines(Readable.from(src), "combined"));
    expect(out).toHaveLength(3);
    expect(out.filter((r) => r.ok)).toHaveLength(1);
    expect(out.filter((r) => !r.ok).map((r) => (r as { line: string }).line)).toEqual(["garbage line", "{not json"]);
  });
});

describe("detectLogFormat — majority rule", () => {
  it("detects combined when most (not all) sample lines match", () => {
    const ok = `1.2.3.4 - - [25/Apr/2026:10:15:23 +0000] "GET /a HTTP/1.1" 200 1 "-" "x"`;
    const sample = ["junk header line", ok, ok, ok, "another bad line", ok, ok, ok, ok, ok];
    expect(detectLogFormat(sample)).toBe("combined");
  });

  it("detects combined for nginx lines with trailing fields", () => {
    const l = `1.2.3.4 - - [25/Apr/2026:10:15:23 +0000] "GET /a HTTP/1.1" 200 1 "-" "x" "-" 0.003`;
    expect(detectLogFormat([l, l, l, l, l])).toBe("combined");
  });
});

describe("timestamps — Cloudflare / Fastly", () => {
  const base = { ClientIP: "1.2.3.4", ClientRequestMethod: "GET", ClientRequestURI: "/a", EdgeResponseStatus: 200, ClientRequestUserAgent: GB };

  it("accepts unixnano numbers (Logpush default)", () => {
    const e = parseLine(JSON.stringify({ ...base, EdgeStartTimestamp: 1777112123000000000 }), "cloudflare");
    expect(e!.timestamp).toBe("2026-04-25T10:15:23.000Z");
  });

  it("accepts unix seconds and numeric strings", () => {
    expect(parseLine(JSON.stringify({ ...base, EdgeStartTimestamp: 1777112123 }), "cloudflare")!.timestamp)
      .toBe("2026-04-25T10:15:23.000Z");
    expect(parseLine(JSON.stringify({ ...base, EdgeStartTimestamp: "1777112123000000000" }), "cloudflare")!.timestamp)
      .toBe("2026-04-25T10:15:23.000Z");
  });

  it("keeps rfc3339 strings", () => {
    expect(parseLine(JSON.stringify({ ...base, EdgeStartTimestamp: "2026-04-25T10:15:23Z" }), "cloudflare")!.timestamp)
      .toBe("2026-04-25T10:15:23Z");
  });

  it("detects cloudflare by EdgeStartTimestamp even when numeric", () => {
    const l = JSON.stringify({ ...base, EdgeStartTimestamp: 1777112123000000000 });
    expect(detectLogFormat([l, l, l])).toBe("cloudflare");
  });

  it("accepts Fastly epoch and strftime-style timestamps", () => {
    const f = { client_ip: "1.2.3.4", request_method: "GET", url: "/a", status: "200", user_agent: GB, fastly_id: "x" };
    expect(parseLine(JSON.stringify({ ...f, timestamp: 1777112123 }), "fastly")!.timestamp).toBe("2026-04-25T10:15:23.000Z");
    expect(Date.parse(parseLine(JSON.stringify({ ...f, timestamp: "2026-04-25T10:15:23+0000" }), "fastly")!.timestamp))
      .toBe(Date.parse("2026-04-25T10:15:23Z"));
    expect(parseLine(JSON.stringify({ ...f, timestamp: 1777112123 }), "fastly")!.status).toBe(200);
  });
});
