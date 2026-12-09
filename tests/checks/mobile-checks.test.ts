import { describe, it, expect } from "vitest";
import { load } from "cheerio";
import { checkViewportMeta } from "../../src/checks/mobile-checks.js";

describe("checkViewportMeta", () => {
  it("flags pages with no viewport meta", () => {
    const $ = load(`<html><head></head></html>`);
    const issues = checkViewportMeta($);
    expect(issues).toHaveLength(1);
    expect(issues[0].code).toBe("MOBILE_VIEWPORT_MISSING");
    expect(issues[0].severity).toBe("medium");
  });

  it("flags viewport meta without width=device-width", () => {
    const $ = load(`<meta name="viewport" content="initial-scale=1">`);
    const issues = checkViewportMeta($);
    expect(issues).toHaveLength(1);
    expect(issues[0].code).toBe("MOBILE_VIEWPORT_WEAK");
  });

  it("flags viewport that locks user-scalable", () => {
    const $ = load(`<meta name="viewport" content="width=device-width, initial-scale=1, user-scalable=no">`);
    const issues = checkViewportMeta($);
    expect(issues).toHaveLength(1);
    expect(issues[0].code).toBe("MOBILE_VIEWPORT_LOCKS_ZOOM");
    expect(issues[0].severity).toBe("medium");
  });

  it("cites WCAG 1.4.4 and Lighthouse when zoom is locked", () => {
    const $ = load(`<meta name="viewport" content="width=device-width, user-scalable=no">`);
    const msg = checkViewportMeta($)[0].message;
    expect(msg).toContain("WCAG 1.4.4");
    expect(msg).toContain("Lighthouse");
  });

  it.each([
    "width=device-width, initial-scale=1, maximum-scale=1",
    "width=device-width, maximum-scale=2",
    "width=device-width, maximum-scale=1.0",
    "width=device-width; user-scalable=0",
    "WIDTH = device-width ,  User-Scalable = NO",
    "width=device-width,maximum-scale=4.9",
  ])("flags locked zoom: %s", (content) => {
    const $ = load(`<meta name="viewport" content="${content}">`);
    const codes = checkViewportMeta($).map((i) => i.code);
    expect(codes).toEqual(["MOBILE_VIEWPORT_LOCKS_ZOOM"]);
  });

  it.each([
    "width=device-width, initial-scale=1, maximum-scale=10",
    "width=device-width, initial-scale=1, maximum-scale=5",
    "width=device-width, initial-scale=1, user-scalable=yes",
    "width=device-width, initial-scale=1, minimum-scale=1",
    "width=device-width; initial-scale=1.0",
  ])("allows zoom: %s", (content) => {
    const $ = load(`<meta name="viewport" content="${content}">`);
    expect(checkViewportMeta($)).toEqual([]);
  });

  it("does not treat width=device-width-ish values as device-width", () => {
    const $ = load(`<meta name="viewport" content="width=1024">`);
    expect(checkViewportMeta($).map((i) => i.code)).toEqual(["MOBILE_VIEWPORT_WEAK"]);
  });

  it("accepts a standard responsive viewport", () => {
    const $ = load(`<meta name="viewport" content="width=device-width, initial-scale=1">`);
    expect(checkViewportMeta($)).toEqual([]);
  });
});
