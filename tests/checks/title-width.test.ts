import { describe, it, expect } from "vitest";
import { estimateTitleWidthPx, TITLE_MAX_WIDTH_PX } from "../../src/checks/title-width.js";

describe("estimateTitleWidthPx", () => {
  it("exports the 600px desktop limit", () => {
    expect(TITLE_MAX_WIDTH_PX).toBe(600);
  });

  it("fits a 63-character title made of narrow letters", () => {
    const title = "Little illicit lilies fill tiny jail cells, little italic lilts";
    expect(title.length).toBe(63);
    expect(estimateTitleWidthPx(title)).toBeLessThan(TITLE_MAX_WIDTH_PX);
  });

  it("overflows with a 55-character all-caps W/M-heavy title", () => {
    const title = "WWW MMM WOMBAT MEMO WWW MMM WOMBAT MEMO WWW MMM WOMBATW";
    expect(title.length).toBe(55);
    expect(estimateTitleWidthPx(title)).toBeGreaterThan(TITLE_MAX_WIDTH_PX);
  });

  it("puts a normal 50-character mixed-case title between 400 and 600px", () => {
    const title = "How to Plan a Budget Trip to Portugal in Two Weeks";
    expect(title.length).toBe(50);
    const w = estimateTitleWidthPx(title);
    expect(w).toBeGreaterThan(400);
    expect(w).toBeLessThan(600);
  });

  it("uses Arial advance widths for known glyphs", () => {
    // Arial: i = 0.222em, W = 0.944em, digits = 0.556em, at 20px.
    expect(estimateTitleWidthPx("i")).toBeCloseTo(4.44, 1);
    expect(estimateTitleWidthPx("W")).toBeCloseTo(18.88, 1);
    expect(estimateTitleWidthPx("0123456789")).toBeCloseTo(111.2, 0);
  });

  it("treats CJK as full width and accented Latin like its base letter", () => {
    expect(estimateTitleWidthPx("日本語")).toBeCloseTo(60, 0);
    expect(estimateTitleWidthPx("é")).toBeCloseTo(estimateTitleWidthPx("e"), 5);
    expect(estimateTitleWidthPx("")).toBe(0);
  });
});
