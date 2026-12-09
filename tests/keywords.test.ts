import { describe, it, expect } from "vitest";
import { countOccurrences, extractTermFrequencies, tokenizeTerms } from "../src/keywords.js";
import type { PageReport } from "../src/types.js";

describe("countOccurrences", () => {
  it("counts non-overlapping case-insensitive matches", () => {
    expect(countOccurrences("SEO seo SEO", "seo")).toBe(3);
  });

  it("returns 0 when keyword is empty", () => {
    expect(countOccurrences("some text", "")).toBe(0);
    expect(countOccurrences("some text", "   ")).toBe(0);
  });

  it("returns 0 when keyword is not present", () => {
    expect(countOccurrences("hello world", "seo")).toBe(0);
  });

  it("matches whole words only", () => {
    expect(countOccurrences("I lost my card and my car", "car")).toBe(1);
    expect(countOccurrences("scar, carpet, car.", "car")).toBe(1);
    expect(countOccurrences("car-free zone", "car")).toBe(1);
  });

  it("uses Unicode word boundaries", () => {
    expect(countOccurrences("La información es útil; informaciones no.", "información")).toBe(1);
    expect(countOccurrences("niño niños", "niño")).toBe(1);
  });

  it("is case-insensitive for non-ASCII letters", () => {
    expect(countOccurrences("ÉCOLE école École", "école")).toBe(3);
  });

  it("is accent-sensitive by default", () => {
    expect(countOccurrences("La información", "informacion")).toBe(0);
  });

  it("normalises to NFC so composed and decomposed forms match", () => {
    expect(countOccurrences("información", "información")).toBe(1);
    expect(countOccurrences("información", "información")).toBe(1);
  });

  it("matches multi-word phrases across whitespace runs", () => {
    expect(countOccurrences("Our SEO   audit tool. seo\naudit", "seo audit")).toBe(2);
  });

  it("escapes regex metacharacters in the keyword", () => {
    expect(countOccurrences("I write c++ and C++ daily", "c++")).toBe(2);
    expect(countOccurrences("price $5.00 or 5x00", "5.00")).toBe(1);
  });
});

describe("tokenizeTerms", () => {
  it("keeps non-ASCII letters intact", () => {
    expect(tokenizeTerms("Información útil sobre Ñandú", "es")).toEqual(["información", "útil", "ñandú"]);
  });

  it("keeps CJK / Cyrillic words", () => {
    expect(tokenizeTerms("Привет мир", null)).toEqual(["привет", "мир"]);
  });

  it("drops language stopwords for the page language", () => {
    expect(tokenizeTerms("para la empresa como siempre", "es-EC")).toEqual(["empresa", "siempre"]);
    expect(tokenizeTerms("pour les entreprises avec nous", "fr")).toEqual(["entreprises"]);
    expect(tokenizeTerms("für die Firma und mehr", "de")).toEqual(["firma"]);
    expect(tokenizeTerms("para uma empresa você", "pt-BR")).toEqual(["empresa"]);
  });

  it("does not apply other languages' stopwords to a known-English page", () => {
    expect(tokenizeTerms("my son will die", "en")).toEqual(["son", "die"]);
  });

  it("keeps hyphenated and apostrophe words together", () => {
    expect(tokenizeTerms("e-commerce o’reilly guide", "en")).toEqual(["e-commerce", "o'reilly", "guide"]);
  });
});

function makePage(url: string, title: string, body: string, htmlLang: string | null): PageReport {
  return {
    url, finalUrl: url, status: 200, contentType: "text/html",
    redirectChain: [], discoveredLinks: [], issues: [],
    checks: {
      title, titleLength: title.length, metaDescription: null, metaDescriptionLength: 0,
      canonical: null, htmlLang, expectedLocale: null, hreflang: [],
      robotsMeta: null, h1s: [], wordCount: 0, imagesTotal: 0, imagesMissingAlt: 0,
      internalLinks: 0, incomingInternalLinks: 0, internalLinksWithoutAnchorText: 0,
      internalLinksWithNonDescriptiveAnchorText: 0, externalLinks: 0, inSitemap: false,
      openGraph: { title: null, description: null, image: null }, schemaTypes: [], bodyText: body,
    },
  };
}

describe("extractTermFrequencies", () => {
  it("counts accented terms whole", () => {
    const terms = extractTermFrequencies(
      [makePage("https://x/a", "Información útil", "La información para la empresa", "es")],
      10,
    );
    const info = terms.find((t) => t.term === "información");
    expect(info?.occurrences).toBe(2);
    expect(terms.find((t) => t.term === "informaci")).toBeUndefined();
    expect(terms.find((t) => t.term === "para")).toBeUndefined();
  });
});
