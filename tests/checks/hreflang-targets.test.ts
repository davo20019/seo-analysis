import { describe, expect, it } from "vitest";

import {
  applyHreflangTargetChecks,
  applyHtmlLangValidity,
  applySitemapHreflang,
  isValidLangTag,
  summarizeFetchedTarget,
  uncrawledHreflangTargets,
} from "../../src/checks/hreflang-targets.js";
import { parseSitemap } from "../../src/checks/sitemap-checks.js";
import { createEmptyChecks, makeIssue } from "../../src/crawl/util.js";
import type { HreflangAlternate, Issue, PageReport } from "../../src/types.js";

function page(path: string, opts: { hreflang?: HreflangAlternate[]; canonical?: string | null; status?: number; issues?: Issue[]; lang?: string | null } = {}): PageReport {
  const url = `https://a.test${path}`;
  return {
    url,
    finalUrl: url,
    status: opts.status ?? 200,
    contentType: "text/html",
    redirectChain: [],
    checks: {
      ...createEmptyChecks(),
      hreflang: opts.hreflang ?? [],
      canonical: opts.canonical === undefined ? url : opts.canonical,
      htmlLang: opts.lang === undefined ? "en" : opts.lang,
    },
    issues: opts.issues ?? [],
    discoveredLinks: [],
  };
}
const codes = (p: PageReport) => p.issues.map((i) => i.code).sort();

describe("isValidLangTag / HTML_LANG_INVALID", () => {
  it("accepts BCP 47 tags with known languages", () => {
    for (const tag of ["en", "en-US", "pt-BR", "zh-Hant-TW", "es-419", "fil", "EN-gb"]) expect(isValidLangTag(tag), tag).toBe(true);
  });
  it("rejects underscores, words and unknown languages", () => {
    for (const tag of ["en_US", "english", "xx", "e", "en-", "123"]) expect(isValidLangTag(tag), tag).toBe(false);
  });
  it("flags only invalid values (missing lang is HTML_LANG_MISSING's job)", () => {
    const bad = page("/a", { lang: "en_US" });
    const ok = page("/b", { lang: "es-MX" });
    const missing = page("/c", { lang: null });
    applyHtmlLangValidity([bad, ok, missing]);
    expect(codes(bad)).toEqual(["HTML_LANG_INVALID"]);
    expect(codes(ok)).toEqual([]);
    expect(codes(missing)).toEqual([]);
  });
});

describe("applyHreflangTargetChecks", () => {
  const alt = (lang: string, path: string) => ({ lang, url: `https://a.test${path}` });

  it("flags broken, noindex and non-canonical targets found in the crawl", () => {
    const source = page("/en/", { hreflang: [alt("en", "/en/"), alt("es", "/es/"), alt("fr", "/fr/"), alt("de", "/de/"), alt("x-default", "/en/")] });
    const es = page("/es/", { status: 404, issues: [makeIssue("HTTP_ERROR", "high", "", "")] });
    const fr = page("/fr/", { issues: [makeIssue("ROBOTS_NOINDEX", "high", "", "")] });
    const de = page("/de/", { canonical: "https://a.test/de/home" });
    applyHreflangTargetChecks([source, es, fr, de]);
    const byCode = Object.fromEntries(source.issues.map((i) => [i.code, i.message]));
    expect(Object.keys(byCode).sort()).toEqual(["HREFLANG_TARGET_BROKEN", "HREFLANG_TARGET_NOINDEX", "HREFLANG_TARGET_NOT_CANONICAL"]);
    expect(byCode.HREFLANG_TARGET_BROKEN).toContain("es: https://a.test/es/ (HTTP 404)");
    expect(byCode.HREFLANG_TARGET_NOT_CANONICAL).toContain("canonical https://a.test/de/home");
  });

  it("does not flag a canonical that only differs by a trailing slash, or uncrawled targets without data", () => {
    const source = page("/en/", { hreflang: [alt("de", "/de"), alt("it", "/it/")] });
    const de = page("/de", { canonical: "https://a.test/de/" });
    applyHreflangTargetChecks([source, de]);
    expect(source.issues).toEqual([]);
  });

  it("uses fetched data for uncrawled same-site targets", () => {
    const source = page("/en/", { hreflang: [alt("it", "/it/"), alt("ja", "/ja/"), { lang: "ko", url: "https://other.test/ko/" }] });
    expect(uncrawledHreflangTargets([source], (u) => u.startsWith("https://a.test"))).toEqual(["https://a.test/it/", "https://a.test/ja/"]);
    const fetched = new Map([
      ["https://a.test/it/", summarizeFetchedTarget({ status: 500, finalUrl: "https://a.test/it/", text: "", headers: {}, contentType: "text/html" })],
      ["https://a.test/ja/", summarizeFetchedTarget({ status: 200, finalUrl: "https://a.test/ja/", text: '<meta name="robots" content="noindex">', headers: {}, contentType: "text/html" })],
    ]);
    applyHreflangTargetChecks([source], fetched);
    expect(codes(source)).toEqual(["HREFLANG_TARGET_BROKEN", "HREFLANG_TARGET_NOINDEX"]);
  });

  it("summarizeFetchedTarget reads X-Robots-Tag and the canonical", () => {
    const info = summarizeFetchedTarget({
      status: 200,
      finalUrl: "https://a.test/pt/",
      text: '<link rel="canonical" href="/pt/inicio">',
      headers: { "x-robots-tag": "noindex" },
      contentType: "text/html; charset=utf-8",
    });
    expect(info).toEqual({ status: 200, finalUrl: "https://a.test/pt/", noindex: true, canonical: "https://a.test/pt/inicio" });
  });
});

describe("sitemap hreflang", () => {
  it("parses xhtml:link alternates per <url>", () => {
    const parsed = parseSitemap(`<?xml version="1.0"?>
      <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
        <url><loc>https://a.test/en/sentences</loc>
          <xhtml:link rel="alternate" hreflang="en" href="https://a.test/en/sentences"/>
          <xhtml:link rel='alternate' hreflang='es-MX' href='https://a.test/es/frases?x=1&amp;y=2' />
        </url>
        <url><loc>https://a.test/plain</loc></url>
      </urlset>`);
    expect(parsed.entries).toEqual([
      {
        url: "https://a.test/en/sentences",
        lastmod: null,
        alternates: [
          { lang: "en", url: "https://a.test/en/sentences" },
          { lang: "es-mx", url: "https://a.test/es/frases?x=1&y=2" },
        ],
      },
      { url: "https://a.test/plain", lastmod: null },
    ]);
  });

  it("drops HREFLANG_SELF_MISSING and HREFLANG_MISSING when the sitemap declares the alternates", () => {
    const selfMissing = page("/en/sentences", { issues: [makeIssue("HREFLANG_SELF_MISSING", "low", "", ""), makeIssue("TITLE_TOO_SHORT", "low", "", "")] });
    const missing = page("/es/frases", { issues: [makeIssue("HREFLANG_MISSING", "low", "", "")] });
    const notInSitemap = page("/fr/phrases", { issues: [makeIssue("HREFLANG_SELF_MISSING", "low", "", "")] });
    const otherOnly = page("/de/saetze", { issues: [makeIssue("HREFLANG_SELF_MISSING", "low", "", "")] });
    const alternates = [
      { lang: "en", url: "https://a.test/en/sentences/" },
      { lang: "es", url: "https://a.test/es/frases" },
    ];
    applySitemapHreflang([selfMissing, missing, notInSitemap, otherOnly], new Map([
      ["https://a.test/en/sentences", alternates],
      ["https://a.test/es/frases", alternates],
      ["https://a.test/de/saetze", [{ lang: "en", url: "https://a.test/en/sentences" }]],
    ]));
    expect(codes(selfMissing)).toEqual(["TITLE_TOO_SHORT"]);
    expect(codes(missing)).toEqual([]);
    expect(codes(notInSitemap)).toEqual(["HREFLANG_SELF_MISSING"]);
    // The sitemap lists alternates for /de/saetze but not /de/saetze itself.
    expect(codes(otherOnly)).toEqual(["HREFLANG_SELF_MISSING"]);
  });
});
