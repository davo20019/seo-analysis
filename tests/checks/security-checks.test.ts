import { describe, it, expect } from "vitest";
import { load } from "cheerio";
import {
  checkMixedContent,
  missingSecurityHeaders,
  buildSecurityBaselineIssue,
} from "../../src/checks/security-checks.js";

const HTTPS = "https://example.com/page";

describe("checkMixedContent", () => {
  it("stays silent on a clean HTTPS page", () => {
    const $ = load(`<html><head>
      <script src="/app.js"></script><link rel="stylesheet" href="//cdn.example.com/a.css">
      <link rel="alternate" href="http://example.com/feed">
    </head><body>
      <a href="http://other.com/">plain link</a>
      <img src="https://example.com/a.jpg" srcset="/a.jpg 1x, /a2.jpg 2x">
      <script src="http://localhost:3000/dev.js"></script>
      <img src="http://127.0.0.1/x.png">
      <form action="/search"></form>
    </body></html>`);
    expect(checkMixedContent($, HTTPS, HTTPS)).toEqual([]);
  });

  it("does nothing on an http page", () => {
    const $ = load(`<script src="http://cdn.example.com/a.js"></script>`);
    expect(checkMixedContent($, "http://example.com/", "http://example.com/")).toEqual([]);
  });

  it("reports active mixed content as high with counts and samples", () => {
    const $ = load(`<html><head>
      <script src="http://cdn.example.com/jquery.js"></script>
      <link rel="preload stylesheet" href="http://cdn.example.com/site.css">
    </head><body>
      <iframe src="http://video.example.com/embed/1"></iframe>
      <form action="http://example.com/subscribe"></form>
      <img src="http://img.example.com/a.jpg">
    </body></html>`);
    const issues = checkMixedContent($, HTTPS, HTTPS);
    expect(issues).toHaveLength(1);
    expect(issues[0].code).toBe("SEC_MIXED_CONTENT");
    expect(issues[0].severity).toBe("high");
    expect(issues[0].message).toContain("1 script");
    expect(issues[0].message).toContain("1 stylesheet");
    expect(issues[0].message).toContain("1 iframe");
    expect(issues[0].message).toContain("1 form action");
    expect(issues[0].message).toContain("1 image/media");
    expect(issues[0].message).toContain("http://cdn.example.com/jquery.js");
  });

  it("reports passive-only mixed content as medium, including srcset and poster", () => {
    const $ = load(`<body>
      <img src="/ok.jpg" srcset="/ok.jpg 1x, http://img.example.com/b@2x.jpg 2x">
      <picture><source srcset="http://img.example.com/c.webp" type="image/webp"><img src="/c.jpg"></picture>
      <video poster="http://img.example.com/poster.jpg"><source src="https://v.example.com/v.mp4"></video>
      <audio src="http://a.example.com/a.mp3"></audio>
    </body>`);
    const issues = checkMixedContent($, HTTPS, HTTPS);
    expect(issues).toHaveLength(1);
    expect(issues[0].severity).toBe("medium");
    expect(issues[0].message).toContain("4 image/media");
  });

  it("resolves relative URLs against an http base", () => {
    const $ = load(`<img src="/a.jpg">`);
    expect(checkMixedContent($, HTTPS, "http://example.com/")[0].severity).toBe("medium");
  });

  it("truncates long sample URLs", () => {
    const long = `http://img.example.com/${"x".repeat(200)}.jpg`;
    const $ = load(`<img src="${long}">`);
    const msg = checkMixedContent($, HTTPS, HTTPS)[0].message;
    expect(msg).not.toContain(long);
    expect(msg).toContain("…");
  });
});

describe("missingSecurityHeaders", () => {
  it("returns nothing when all baseline headers are present", () => {
    expect(missingSecurityHeaders({
      "x-content-type-options": "nosniff",
      "x-frame-options": "SAMEORIGIN",
      "referrer-policy": "strict-origin-when-cross-origin",
    })).toEqual([]);
    expect(missingSecurityHeaders({
      "x-content-type-options": " NoSniff ",
      "content-security-policy": "default-src 'self'; frame-ancestors 'none'",
      "referrer-policy": "no-referrer",
    })).toEqual([]);
  });

  it("lists missing or wrong headers", () => {
    expect(missingSecurityHeaders({
      "x-content-type-options": "sniff",
      "content-security-policy": "default-src 'self'",
    })).toEqual([
      "X-Content-Type-Options",
      "Content-Security-Policy frame-ancestors or X-Frame-Options",
      "Referrer-Policy",
    ]);
  });
});

describe("buildSecurityBaselineIssue", () => {
  const pages = (n: number, missing: string[]) =>
    new Map(Array.from({ length: n }, (_, i) => [`https://example.com/${i}`, missing] as [string, string[]]));

  it("returns null when fewer than 80% of pages share a gap", () => {
    const m = pages(7, ["Referrer-Policy"]);
    for (let i = 7; i < 10; i++) m.set(`https://example.com/${i}`, []);
    expect(buildSecurityBaselineIssue(m, 10)).toBeNull();
    expect(buildSecurityBaselineIssue(new Map(), 0)).toBeNull();
  });

  it("emits one low issue listing headers missing on at least 80% of pages", () => {
    const m = pages(8, ["Referrer-Policy", "X-Content-Type-Options"]);
    m.set("https://example.com/8", ["Referrer-Policy"]);
    m.set("https://example.com/9", []);
    const issue = buildSecurityBaselineIssue(m, 10);
    expect(issue?.code).toBe("HEADER_SECURITY_BASELINE_MISSING");
    expect(issue?.severity).toBe("low");
    expect(issue?.message).toContain("Referrer-Policy (9 of 10 pages)");
    expect(issue?.message).toContain("X-Content-Type-Options (8 of 10 pages)");
  });
});
