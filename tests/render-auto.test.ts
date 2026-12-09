import { describe, expect, it } from "vitest";

import { decideRenderAuto, findSpaMarkerUrls, spaMarkers } from "../src/commands/render-auto.js";
import { cannedReport, ORIGIN } from "./fixtures/canned-report.js";

describe("--render auto", () => {
  it("recognizes SPA markers", () => {
    expect(spaMarkers(`<body><div id="root"></div><script src="/app.js"></script></body>`)).toContain("empty app root element");
    expect(spaMarkers(`<script id="__NEXT_DATA__" type="application/json">{}</script>`)).toContain("__NEXT_DATA__");
    expect(spaMarkers(`<app-root></app-root>`)).toContain("empty <app-root>");
    expect(spaMarkers(`<main><h1>Server rendered</h1><p>Lots of text</p></main>`)).toEqual([]);
  });

  it("fetches only thin pages and keeps those with markers", async () => {
    const r = cannedReport();
    r.platform = null;
    for (const p of r.pages.slice(0, 2)) p.checks.wordCount = 3;
    const fetched: string[] = [];
    const urls = await findSpaMarkerUrls(r, async (u) => {
      fetched.push(u);
      return u === `${ORIGIN}/` ? `<div id="root"></div>` : "<p>plain</p>";
    });
    expect(urls).toEqual([`${ORIGIN}/`]);
    expect(fetched.every((u) => r.pages.find((p) => p.finalUrl === u)!.checks.wordCount < 50)).toBe(true);
  });

  it("re-renders when the start page or most pages look client-rendered; otherwise suggests", () => {
    const r = cannedReport();
    r.platform = null;
    r.pages[0].checks.wordCount = 3;
    expect(decideRenderAuto(r, [`${ORIGIN}/`]).rerender).toBe(true);
    const s = cannedReport();
    s.platform = null;
    s.pages[5].checks.wordCount = 3;
    const d = decideRenderAuto(s, [s.pages[5].finalUrl]);
    expect(d.rerender).toBe(false);
    expect(d.candidates).toEqual([s.pages[5].finalUrl]);
    expect(decideRenderAuto(cannedReport(), []).candidates).toEqual([]);
  });
});
