import { describe, it, expect } from "vitest";
import * as cheerio from "cheerio";
import {
  parseJsonLd,
  parseJsonLdScripts,
  normalizeSchemaType,
  validateProduct,
  validateArticle,
  validateFaq,
  validateBreadcrumb,
  validateOrganization,
  validateLocalBusiness,
  checkJsonLdValidation,
  extractMicrodataTypes,
  extractRdfaTypes,
  collectStructuredDataTypes,
  isLocalBusinessType,
} from "../../src/checks/schema-checks.js";

const codes = (scripts: unknown[]) =>
  checkJsonLdValidation(scripts.map((s) => (typeof s === "string" ? s : JSON.stringify(s)))).map((i) => i.code);
const issuesFor = (scripts: unknown[]) =>
  checkJsonLdValidation(scripts.map((s) => (typeof s === "string" ? s : JSON.stringify(s))));

describe("parseJsonLd", () => {
  it("parses a single object script", () => {
    const result = parseJsonLd([`{"@context":"https://schema.org","@type":"Product","name":"X"}`]);
    expect(result).toHaveLength(1);
    expect(result[0]["@type"]).toBe("Product");
  });

  it("parses an array script (multiple objects in one tag)", () => {
    const result = parseJsonLd([`[{"@type":"Product","name":"A"},{"@type":"Article","headline":"B"}]`]);
    expect(result).toHaveLength(2);
    expect(result.map((o) => o["@type"]).sort()).toEqual(["Article", "Product"]);
  });

  it("walks @graph wrappers", () => {
    const result = parseJsonLd([
      `{"@context":"https://schema.org","@graph":[{"@type":"Product","name":"X"},{"@type":"FAQPage"}]}`,
    ]);
    expect(result.map((o) => o["@type"]).sort()).toEqual(["FAQPage", "Product"]);
  });

  it("ignores invalid JSON without throwing", () => {
    expect(parseJsonLd([`{not json`, `{"@type":"Product"}`])).toHaveLength(1);
  });

  it("returns an empty array when no scripts contain valid objects", () => {
    expect(parseJsonLd([])).toEqual([]);
    expect(parseJsonLd(["null", "42"])).toEqual([]);
  });

  it("collects typed nodes nested under mainEntity / itemListElement / offers", () => {
    const result = parseJsonLd([
      JSON.stringify({
        "@type": "ItemList",
        itemListElement: [{ "@type": "ListItem", position: 1, item: { "@type": "Product", name: "P" } }],
      }),
      JSON.stringify({ "@type": "WebPage", mainEntity: { "@type": "Article", headline: "H" } }),
    ]);
    const types = result.map((o) => o["@type"]);
    expect(types).toContain("Product");
    expect(types).toContain("Article");
    expect(types).toContain("ListItem");
  });
});

describe("parseJsonLdScripts", () => {
  it("reports parse errors with the parser message", () => {
    const r = parseJsonLdScripts([`{"@type": "Product" "name": "x"}`]);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0].message.length).toBeGreaterThan(0);
    expect(r.errors[0].recovered).toBe(false);
  });

  it("recovers from trailing commas but still records the error", () => {
    const r = parseJsonLdScripts([`{"@type": "Product", "name": "x", "offers": {"price": "1", "priceCurrency": "USD",},}`]);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0].recovered).toBe(true);
    expect(r.nodes.map((n) => n.types)).toContainEqual(["Product"]);
  });

  it("silently strips HTML comment / CDATA wrappers", () => {
    const r = parseJsonLdScripts([`<!-- {"@type":"Organization","name":"A"} -->`, `/*<![CDATA[*/{"@type":"Person","name":"B"}/*]]>*/`]);
    expect(r.errors).toEqual([]);
    expect(r.nodes.map((n) => n.types[0]).sort()).toEqual(["Organization", "Person"]);
  });

  it("does not break strings containing commas before braces", () => {
    const r = parseJsonLdScripts([`{"@type":"Thing","name":"a ,} b",}`]);
    expect(r.nodes[0].node.name).toBe("a ,} b");
  });

  it("normalises full IRIs and schema: prefixes in @type", () => {
    expect(normalizeSchemaType("http://schema.org/Product")).toBe("Product");
    expect(normalizeSchemaType("https://schema.org/Product")).toBe("Product");
    expect(normalizeSchemaType("schema:Product")).toBe("Product");
    const r = parseJsonLdScripts([`{"@type":["https://schema.org/Product","schema:Car"],"name":"x"}`]);
    expect(r.nodes[0].types).toEqual(["Product", "Car"]);
  });

  it("resolves @id references within the page graph", () => {
    const r = parseJsonLdScripts([
      JSON.stringify({
        "@context": "https://schema.org",
        "@graph": [
          { "@type": "Article", "@id": "#a", author: { "@id": "#p" }, datePublished: "2024-01-01", dateModified: "2024-02-01" },
        ],
      }),
      JSON.stringify({ "@type": "Person", "@id": "#p", name: "Ann", url: "https://x/ann" }),
    ]);
    const article = r.nodes.find((n) => n.types.includes("Article"))!;
    expect(r.resolve(article.node.author)).toMatchObject({ name: "Ann" });
  });
});

describe("JSONLD_PARSE_ERROR", () => {
  it("emits a medium issue including the parse message", () => {
    const issues = checkJsonLdValidation([`{"@type": "Product" "name": "x"}`]);
    const err = issues.find((i) => i.code === "JSONLD_PARSE_ERROR");
    expect(err).toBeDefined();
    expect(err!.severity).toBe("medium");
    expect(err!.message).toMatch(/JSON/);
  });

  it("reports an empty JSON-LD block as low", () => {
    const issues = checkJsonLdValidation(["  ", `{"@type":"Thing","name":"x"}`]);
    const err = issues.find((i) => i.code === "JSONLD_PARSE_ERROR");
    expect(err?.severity).toBe("low");
    expect(err?.message).toMatch(/empty/);
  });

  it("strips HTML comment wrappers and a BOM before parsing", () => {
    const issues = checkJsonLdValidation([`﻿<!-- {"@type":"Thing","name":"x"} -->`]);
    expect(issues.find((i) => i.code === "JSONLD_PARSE_ERROR")).toBeUndefined();
  });
});

describe("validateProduct (product snippet / merchant listing)", () => {
  // https://developers.google.com/search/docs/appearance/structured-data/product-snippet
  it("requires one of offers, review, aggregateRating", () => {
    const issues = validateProduct({ "@type": "Product", name: "X", image: "https://x/img.jpg" });
    expect(issues.map((i) => i.code)).toContain("SCHEMA_PRODUCT_MISSING_OFFER_REVIEW_OR_RATING");
    expect(issues.find((i) => i.code === "SCHEMA_PRODUCT_MISSING_OFFER_REVIEW_OR_RATING")!.severity).toBe("medium");
  });

  it("accepts a review-only product (no offers, no image as medium)", () => {
    const issues = validateProduct({
      "@type": "Product",
      name: "X",
      aggregateRating: { "@type": "AggregateRating", ratingValue: 4.4, reviewCount: 89 },
    });
    expect(issues.filter((i) => i.severity !== "low")).toEqual([]);
    expect(issues.map((i) => i.code)).toEqual(["SCHEMA_PRODUCT_MISSING_IMAGE"]);
  });

  it("flags offers without price/priceCurrency", () => {
    const issues = validateProduct({
      "@type": "Product",
      name: "X",
      image: "https://x/img.jpg",
      offers: { "@type": "Offer" },
    });
    expect(issues.map((i) => i.code)).toContain("SCHEMA_PRODUCT_OFFERS_MISSING_PRICE");
  });

  it("accepts priceSpecification.price and priceSpecification.priceCurrency", () => {
    expect(validateProduct({
      "@type": "Product",
      name: "X",
      image: "https://x/img.jpg",
      offers: { "@type": "Offer", priceSpecification: { "@type": "UnitPriceSpecification", price: 10, priceCurrency: "EUR" } },
    })).toEqual([]);
  });

  it("requires lowPrice + priceCurrency on AggregateOffer", () => {
    const issues = validateProduct({
      "@type": "Product",
      name: "X",
      image: "https://x/img.jpg",
      offers: { "@type": "AggregateOffer", lowPrice: "5" },
    });
    expect(issues.map((i) => i.code)).toEqual(["SCHEMA_PRODUCT_OFFERS_MISSING_CURRENCY"]);
  });

  it("returns empty for a complete Product", () => {
    expect(validateProduct({
      "@type": "Product",
      name: "X",
      image: "https://x/img.jpg",
      offers: { "@type": "Offer", price: "9.99", priceCurrency: "USD" },
    })).toEqual([]);
  });

  it("does not validate a Product that is only the itemReviewed of a Review", () => {
    expect(codes([{
      "@type": "Review",
      author: { "@type": "Person", name: "A" },
      reviewRating: { "@type": "Rating", ratingValue: 4 },
      itemReviewed: { "@type": "Product", name: "Gadget" },
    }])).toEqual([]);
  });
});

describe("validateArticle", () => {
  // https://developers.google.com/search/docs/appearance/structured-data/article — no required properties.
  it("does not flag missing headline or image", () => {
    const issues = validateArticle({
      "@type": "Article",
      datePublished: "2024-01-01T08:00:00+00:00",
      dateModified: "2024-01-02T08:00:00+00:00",
      author: { "@type": "Person", name: "A", url: "https://x/a" },
    });
    expect(issues).toEqual([]);
  });

  it("flags missing datePublished as low", () => {
    const issues = validateArticle({
      "@type": "Article",
      dateModified: "2024-01-01",
      author: { name: "A", url: "https://x/a" },
    });
    const i = issues.find((x) => x.code === "SCHEMA_ARTICLE_MISSING_DATE_PUBLISHED");
    expect(i?.severity).toBe("low");
  });

  it("flags missing dateModified and author as low", () => {
    const issues = validateArticle({ "@type": "Article", datePublished: "2024-01-01" });
    expect(issues.map((i) => i.code).sort()).toEqual([
      "SCHEMA_ARTICLE_MISSING_AUTHOR",
      "SCHEMA_ARTICLE_MISSING_DATE_MODIFIED",
    ]);
    expect(issues.every((i) => i.severity === "low")).toBe(true);
  });

  it("flags an author without name or url", () => {
    const issues = validateArticle({
      "@type": "BlogPosting",
      datePublished: "2024-01-01",
      dateModified: "2024-01-01",
      author: [{ "@type": "Person", name: "A" }],
    });
    expect(issues.map((i) => i.code)).toEqual(["SCHEMA_ARTICLE_AUTHOR_INCOMPLETE"]);
    expect(issues[0].severity).toBe("low");
  });

  it("accepts sameAs in place of author.url", () => {
    expect(validateArticle({
      "@type": "NewsArticle",
      datePublished: "2024-01-01",
      dateModified: "2024-01-01",
      author: { "@type": "Person", name: "A", sameAs: ["https://social/a"] },
    })).toEqual([]);
  });

  it("flags unparseable dates", () => {
    const issues = validateArticle({
      "@type": "Article",
      datePublished: "last tuesday",
      dateModified: "2024-01-01",
      author: { name: "A", url: "https://x/a" },
    });
    expect(issues.map((i) => i.code)).toEqual(["SCHEMA_ARTICLE_INVALID_DATE"]);
  });

  it("resolves an @id author reference through the orchestrator", () => {
    const c = codes([{
      "@graph": [
        { "@type": "Article", author: { "@id": "#p" }, datePublished: "2024-01-01", dateModified: "2024-01-01" },
        { "@type": "Person", "@id": "#p", name: "Ann", url: "https://x/ann" },
      ],
    }]);
    expect(c).toEqual([]);
  });
});

describe("validateFaq", () => {
  it("flags FAQPage with no mainEntity (low — feature retired)", () => {
    const issues = validateFaq({ "@type": "FAQPage" });
    const i = issues.find((x) => x.code === "SCHEMA_FAQ_NO_QUESTIONS");
    expect(i?.severity).toBe("low");
    expect(i?.message).toMatch(/Invalid FAQPage markup/);
    expect(`${i?.message} ${i?.recommendation}`).not.toMatch(/rich[- ]result/i);
  });

  it("flags Q&A entries missing question text or answer", () => {
    const issues = validateFaq({
      "@type": "FAQPage",
      mainEntity: [
        { "@type": "Question", name: "" },
        { "@type": "Question", name: "Q?", acceptedAnswer: { "@type": "Answer", text: "" } },
      ],
    });
    expect(issues.map((i) => i.code)).toContain("SCHEMA_FAQ_QUESTION_INCOMPLETE");
  });

  it("accepts a single Question object and an acceptedAnswer array", () => {
    expect(validateFaq({
      "@type": "FAQPage",
      mainEntity: { "@type": "Question", name: "Q?", acceptedAnswer: [{ "@type": "Answer", text: "A." }] },
    })).toEqual([]);
  });

  it("returns empty for a valid FAQ", () => {
    expect(validateFaq({
      "@type": "FAQPage",
      mainEntity: [
        { "@type": "Question", name: "Q?", acceptedAnswer: { "@type": "Answer", text: "A." } },
      ],
    })).toEqual([]);
  });
});

describe("deprecated / retired rich result types", () => {
  it("notes FAQPage no longer produces rich results", () => {
    const issues = issuesFor([{
      "@type": "FAQPage",
      mainEntity: { "@type": "Question", name: "Q?", acceptedAnswer: { "@type": "Answer", text: "A" } },
    }]);
    const dep = issues.find((i) => i.code === "SCHEMA_DEPRECATED_RICH_RESULT");
    expect(dep?.severity).toBe("info");
    expect(dep?.message).toMatch(/FAQ/);
  });

  it("aggregates several retired types into one issue", () => {
    const issues = issuesFor([
      { "@type": "HowTo", name: "x" },
      { "@type": "SpecialAnnouncement", name: "x" },
      { "@type": "ClaimReview", claimReviewed: "x" },
      { "@type": "Occupation", name: "x" },
    ]);
    const dep = issues.filter((i) => i.code === "SCHEMA_DEPRECATED_RICH_RESULT");
    expect(dep).toHaveLength(1);
    expect(dep[0].message).toMatch(/HowTo/);
    expect(dep[0].message).toMatch(/Special announcement/);
    expect(dep[0].message).toMatch(/Fact check/);
    expect(dep[0].message).toMatch(/Estimated salary/);
  });

  it("flags learning video (VideoObject + LearningResource) but not plain VideoObject", () => {
    const base = { name: "v", thumbnailUrl: "https://x/t.jpg", uploadDate: "2024-01-01T00:00:00Z" };
    expect(codes([{ "@type": "VideoObject", ...base }])).not.toContain("SCHEMA_DEPRECATED_RICH_RESULT");
    expect(codes([{ "@type": ["VideoObject", "LearningResource"], ...base }])).toContain("SCHEMA_DEPRECATED_RICH_RESULT");
  });

  it("flags vehicle listing only when Car is not also a Product", () => {
    expect(codes([{ "@type": "Car", name: "c" }])).toContain("SCHEMA_DEPRECATED_RICH_RESULT");
    expect(codes([{
      "@type": ["Product", "Car"],
      name: "c",
      image: "https://x/i.jpg",
      offers: { "@type": "Offer", price: 1, priceCurrency: "USD" },
    }])).toEqual([]);
  });

  it("treats Flashcard Quiz (Education Q&A) as active, other Quiz as retired practice problems", () => {
    const flash = {
      "@type": "Quiz",
      hasPart: { "@type": "Question", eduQuestionType: "Flashcard", text: "q", acceptedAnswer: { "@type": "Answer", text: "a" } },
    };
    expect(codes([flash])).not.toContain("SCHEMA_DEPRECATED_RICH_RESULT");
    expect(codes([{ "@type": "Quiz", hasPart: { "@type": "Question", eduQuestionType: "Multiple choice" } }])).toContain(
      "SCHEMA_DEPRECATED_RICH_RESULT",
    );
  });

  it("notes the retired sitelinks search box on WebSite", () => {
    const issues = issuesFor([{
      "@type": "WebSite",
      name: "Site",
      url: "https://x/",
      potentialAction: { "@type": "SearchAction", target: "https://x/?q={q}", "query-input": "required name=q" },
    }]);
    expect(issues.map((i) => i.code)).toEqual(["SCHEMA_DEPRECATED_RICH_RESULT"]);
    expect(issues[0].message).toMatch(/[Ss]itelinks search box/);
  });

  it("notes Course info (hasCourseInstance) but not a plain course-list Course", () => {
    expect(codes([{ "@type": "Course", name: "c", description: "d" }])).toEqual([]);
    expect(codes([{ "@type": "Course", name: "c", description: "d", hasCourseInstance: { "@type": "CourseInstance" } }])).toEqual([
      "SCHEMA_DEPRECATED_RICH_RESULT",
    ]);
  });
});

describe("validateBreadcrumb", () => {
  it("flags missing itemListElement", () => {
    const issues = validateBreadcrumb({ "@type": "BreadcrumbList" });
    expect(issues.map((i) => i.code)).toContain("SCHEMA_BREADCRUMB_NO_ITEMS");
  });

  it("flags a non-final item missing item", () => {
    const issues = validateBreadcrumb({
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Home" },
        { "@type": "ListItem", position: 2, name: "Here" },
      ],
    });
    expect(issues.map((i) => i.code)).toContain("SCHEMA_BREADCRUMB_ITEM_INCOMPLETE");
  });

  it("allows the last ListItem to omit item", () => {
    expect(validateBreadcrumb({
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Home", item: "https://x.com/" },
        { "@type": "ListItem", position: 2, name: "Current page" },
      ],
    })).toEqual([]);
  });

  it("accepts name supplied by an item Thing", () => {
    expect(validateBreadcrumb({
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, item: { "@id": "https://x.com/", name: "Home" } },
        { "@type": "ListItem", position: 2, name: "Here" },
      ],
    })).toEqual([]);
  });

  it("accepts a valid breadcrumb", () => {
    expect(validateBreadcrumb({
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Home", item: "https://x.com/" },
        { "@type": "ListItem", position: 2, name: "Products", item: "https://x.com/p" },
      ],
    })).toEqual([]);
  });
});

describe("validateOrganization", () => {
  // https://developers.google.com/search/docs/appearance/structured-data/organization — nothing required.
  it("reports missing recommended properties as one low issue", () => {
    const issues = validateOrganization({ "@type": "Organization", name: "Acme" });
    expect(issues).toHaveLength(1);
    expect(issues[0].code).toBe("SCHEMA_ORG_RECOMMENDED_MISSING");
    expect(issues[0].severity).toBe("low");
    expect(issues[0].message).toMatch(/logo/);
    expect(issues[0].message).toMatch(/url/);
    // sameAs is reported once, by ENTITY_ORG_SAMEAS_MISSING.
    expect(issues[0].message).not.toMatch(/sameAs/);
  });

  it("accepts a complete Organization", () => {
    expect(validateOrganization({
      "@type": "Organization",
      name: "Acme",
      url: "https://acme.com",
      logo: "https://acme.com/logo.png",
      sameAs: ["https://social/acme"],
    })).toEqual([]);
  });

  it("does not validate an Organization nested as publisher", () => {
    expect(codes([{
      "@type": "Article",
      datePublished: "2024-01-01",
      dateModified: "2024-01-01",
      author: { "@type": "Person", name: "A", url: "https://x/a" },
      publisher: { "@type": "Organization", name: "P" },
    }])).toEqual([]);
  });
});

describe("validateLocalBusiness", () => {
  // https://developers.google.com/search/docs/appearance/structured-data/local-business
  it("recognises LocalBusiness subtypes", () => {
    expect(isLocalBusinessType("Restaurant")).toBe(true);
    expect(isLocalBusinessType("Dentist")).toBe(true);
    expect(isLocalBusinessType("HardwareStore")).toBe(true);
    expect(isLocalBusinessType("Organization")).toBe(false);
    expect(isLocalBusinessType("OnlineStore")).toBe(false);
  });

  it("flags missing address (required)", () => {
    const issues = validateLocalBusiness({ "@type": "Restaurant", name: "Diner", telephone: "+1-555" });
    const i = issues.find((x) => x.code === "SCHEMA_LOCALBUSINESS_MISSING_ADDRESS");
    expect(i?.severity).toBe("medium");
  });

  it("flags missing name (required)", () => {
    const issues = validateLocalBusiness({ "@type": "LocalBusiness", address: { streetAddress: "1" } });
    expect(issues.map((i) => i.code)).toContain("SCHEMA_LOCALBUSINESS_MISSING_NAME");
  });

  it("treats telephone as recommended (low)", () => {
    const issues = validateLocalBusiness({
      "@type": "LocalBusiness",
      name: "Diner",
      address: { "@type": "PostalAddress", streetAddress: "1 Main", addressLocality: "Town", addressCountry: "US" },
    });
    expect(issues.every((i) => i.severity === "low")).toBe(true);
    expect(issues.map((i) => i.code)).toEqual(["SCHEMA_LOCALBUSINESS_RECOMMENDED_MISSING"]);
  });

  it("dispatches subtype arrays through the orchestrator", () => {
    expect(codes([{ "@type": ["Electrician", "Plumber"], name: "X" }])).toContain("SCHEMA_LOCALBUSINESS_MISSING_ADDRESS");
  });

  it("accepts a complete LocalBusiness", () => {
    expect(validateLocalBusiness({
      "@type": "LocalBusiness",
      name: "Diner",
      url: "https://d",
      address: { "@type": "PostalAddress", streetAddress: "1 Main", addressLocality: "Town", addressCountry: "US" },
      telephone: "+1-555-1234",
      geo: { "@type": "GeoCoordinates", latitude: 1, longitude: 2 },
      openingHoursSpecification: [{ "@type": "OpeningHoursSpecification" }],
    })).toEqual([]);
  });
});

describe("other rich-result types", () => {
  it("Event: name, startDate, location with address", () => {
    expect(codes([{ "@type": "MusicEvent", name: "Gig", location: { "@type": "Place", name: "Hall" } }]).sort()).toEqual(
      ["SCHEMA_EVENT_LOCATION_MISSING_ADDRESS", "SCHEMA_EVENT_MISSING_START_DATE"].sort(),
    );
    expect(codes([{
      "@type": "Event",
      name: "Gig",
      startDate: "2027-01-01T20:00",
      location: { "@type": "Place", name: "Hall", address: "1 Main St" },
    }])).toEqual([]);
  });

  it("Event: online-only events are not eligible", () => {
    const c = codes([{
      "@type": "Event",
      name: "Webinar",
      startDate: "2027-01-01T20:00",
      location: { "@type": "VirtualLocation", url: "https://x/live" },
    }]);
    expect(c).toEqual(["SCHEMA_EVENT_ONLINE_NOT_ELIGIBLE"]);
  });

  it("Recipe: name and image required", () => {
    expect(codes([{ "@type": "Recipe", name: "Soup" }])).toEqual(["SCHEMA_RECIPE_MISSING_IMAGE"]);
  });

  it("VideoObject: name, thumbnailUrl, uploadDate required; description not required", () => {
    expect(codes([{ "@type": "VideoObject", name: "v", uploadDate: "2024-01-01" }])).toEqual([
      "SCHEMA_VIDEO_MISSING_THUMBNAIL_URL",
    ]);
  });

  it("JobPosting: fully remote jobs may omit jobLocation", () => {
    const base = {
      "@type": "JobPosting",
      title: "Dev",
      description: "<p>Job</p>",
      datePosted: "2026-01-01",
      hiringOrganization: { "@type": "Organization", name: "Acme" },
    };
    expect(codes([base])).toContain("SCHEMA_JOBPOSTING_MISSING_JOB_LOCATION");
    expect(codes([{
      ...base,
      jobLocationType: "TELECOMMUTE",
      applicantLocationRequirements: { "@type": "Country", name: "USA" },
    }])).not.toContain("SCHEMA_JOBPOSTING_MISSING_JOB_LOCATION");
  });

  it("Review: itemReviewed required standalone but not when nested", () => {
    expect(codes([{
      "@type": "Review",
      author: { "@type": "Person", name: "A" },
      reviewRating: { "@type": "Rating", ratingValue: 4 },
    }])).toContain("SCHEMA_REVIEW_MISSING_ITEM_REVIEWED");
    expect(codes([{
      "@type": "Product",
      name: "X",
      image: "https://x/i.jpg",
      review: { "@type": "Review", author: { "@type": "Person", name: "A" }, reviewRating: { "@type": "Rating", ratingValue: 4 } },
    }])).toEqual([]);
  });

  it("AggregateRating: needs ratingValue and ratingCount or reviewCount", () => {
    expect(codes([{
      "@type": "Product",
      name: "X",
      image: "https://x/i.jpg",
      aggregateRating: { "@type": "AggregateRating", ratingValue: 4 },
    }])).toEqual(["SCHEMA_AGGREGATE_RATING_MISSING_COUNT"]);
  });

  it("SoftwareApplication: offers.price and rating/review required", () => {
    expect(codes([{ "@type": "MobileApplication", name: "App", offers: { "@type": "Offer", price: 0 } }])).toEqual([
      "SCHEMA_SOFTWARE_APP_MISSING_RATING_OR_REVIEW",
    ]);
    expect(codes([{
      "@type": "SoftwareApplication",
      name: "App",
      aggregateRating: { "@type": "AggregateRating", ratingValue: 4, ratingCount: 10 },
    }])).toEqual(["SCHEMA_SOFTWARE_APP_MISSING_PRICE"]);
  });

  it("ProfilePage: mainEntity with name or alternateName", () => {
    expect(codes([{ "@type": "ProfilePage", mainEntity: { "@type": "Person" } }])).toEqual(["SCHEMA_PROFILEPAGE_MAIN_ENTITY_MISSING_NAME"]);
    expect(codes([{ "@type": "ProfilePage", mainEntity: { "@type": "Person", alternateName: "@a" } }])).toEqual([]);
    expect(codes([{ "@type": "ProfilePage" }])).toEqual(["SCHEMA_PROFILEPAGE_MISSING_MAIN_ENTITY"]);
  });

  it("Person on its own has no requirements", () => {
    expect(codes([{ "@type": "Person" }])).toEqual([]);
  });

  it("Dataset: name and description (still checked for Dataset Search), flagged as retired from Google Search", () => {
    expect(codes([{ "@type": "Dataset", name: "D" }]).sort()).toEqual(["SCHEMA_DATASET_MISSING_DESCRIPTION", "SCHEMA_DEPRECATED_RICH_RESULT"]);
  });

  it("DiscussionForumPosting: author.name, datePublished, one of text/image/video", () => {
    expect(codes([{ "@type": "DiscussionForumPosting", author: { "@type": "Person", name: "a" }, datePublished: "2024-01-01" }])).toEqual([
      "SCHEMA_FORUM_POST_MISSING_CONTENT",
    ]);
    expect(codes([{ "@type": "DiscussionForumPosting", text: "hi", datePublished: "2024-01-01" }])).toEqual([
      "SCHEMA_FORUM_POST_MISSING_AUTHOR",
    ]);
  });

  it("QAPage: Question needs name, answerCount and an answer", () => {
    expect(codes([{
      "@type": "QAPage",
      mainEntity: { "@type": "Question", name: "Q?", suggestedAnswer: { "@type": "Answer", text: "a" } },
    }])).toEqual(["SCHEMA_QAPAGE_QUESTION_INCOMPLETE"]);
    expect(codes([{
      "@type": "QAPage",
      mainEntity: { "@type": "Question", name: "Q?", answerCount: 1, acceptedAnswer: { "@type": "Answer", text: "a" } },
    }])).toEqual([]);
  });

  it("Course: name and description required", () => {
    expect(codes([{ "@type": "Course", name: "c" }])).toEqual(["SCHEMA_COURSE_MISSING_DESCRIPTION"]);
  });

  it("WebSite: name/url for site names (low)", () => {
    const issues = issuesFor([{ "@type": "WebSite", url: "https://x/" }]);
    expect(issues.map((i) => i.code)).toEqual(["SCHEMA_WEBSITE_MISSING_NAME"]);
    expect(issues[0].severity).toBe("low");
  });
});

describe("checkJsonLdValidation (orchestrator)", () => {
  it("dispatches each object to the right validator", () => {
    const c = codes([`{"@type":"Product","name":"X"}`, `{"@type":"Article","headline":"Y"}`]);
    expect(c).toContain("SCHEMA_PRODUCT_MISSING_OFFER_REVIEW_OR_RATING");
    expect(c).toContain("SCHEMA_ARTICLE_MISSING_AUTHOR");
  });

  it("validates products nested in an ItemList", () => {
    expect(codes([{
      "@type": "ItemList",
      itemListElement: [{ "@type": "ListItem", position: 1, item: { "@type": "Product" } }],
    }])).toContain("SCHEMA_PRODUCT_MISSING_NAME");
  });

  it("emits each code at most once per page", () => {
    const c = codes([{ "@type": "Product", name: "a" }, { "@type": "Product", name: "b" }]);
    expect(c.filter((x) => x === "SCHEMA_PRODUCT_MISSING_OFFER_REVIEW_OR_RATING")).toHaveLength(1);
  });

  it("returns empty when there is no JSON-LD at all", () => {
    expect(checkJsonLdValidation([])).toEqual([]);
  });

  it("ignores @types we do not validate", () => {
    expect(checkJsonLdValidation([`{"@type":"WebPage","name":"X"}`])).toEqual([]);
  });
});

describe("Microdata / RDFa detection", () => {
  const html = `<html><body>
    <div itemscope itemtype="https://schema.org/Product"><span itemprop="name">X</span>
      <div itemprop="offers" itemscope itemtype="http://schema.org/Offer"></div></div>
    <div vocab="https://schema.org/" typeof="BreadcrumbList"></div>
    <div typeof="schema:Person foaf:Person"></div>
  </body></html>`;

  it("extracts Microdata itemtypes", () => {
    expect(extractMicrodataTypes(cheerio.load(html))).toEqual(["Product", "Offer"]);
  });

  it("extracts RDFa typeof values (schema.org only)", () => {
    expect(extractRdfaTypes(cheerio.load(html))).toEqual(["BreadcrumbList", "Person"]);
  });

  it("collects JSON-LD + Microdata + RDFa types without duplicates", () => {
    const types = collectStructuredDataTypes([`{"@type":"Product","name":"X"}`], cheerio.load(html));
    expect(types).toEqual(["Product", "Offer", "BreadcrumbList", "Person"]);
  });
});
