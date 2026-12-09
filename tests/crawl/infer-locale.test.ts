import { describe, expect, it } from "vitest";
import { inferExpectedLocale } from "../../src/crawl/util.js";

describe("inferExpectedLocale", () => {
  it("recognizes real language path prefixes", () => {
    expect(inferExpectedLocale("https://x.com/en/about")).toBe("en");
    expect(inferExpectedLocale("https://x.com/pt-br/")).toBe("pt");
    expect(inferExpectedLocale("https://x.com/it")).toBe("it");
  });

  it("ignores two-letter segments that are not language codes", () => {
    // acento.me/vr is a VR practice page, not a "vr" locale.
    expect(inferExpectedLocale("https://x.com/vr")).toBeNull();
    expect(inferExpectedLocale("https://x.com/qa/page")).toBeNull();
    expect(inferExpectedLocale("https://x.com/ux")).toBeNull();
  });

  it("ignores ambiguous English words unless region-qualified", () => {
    expect(inferExpectedLocale("https://x.com/my/account")).toBeNull();
    expect(inferExpectedLocale("https://x.com/my-mm/")).toBe("my");
  });
});
