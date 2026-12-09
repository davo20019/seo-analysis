// Mobile/desktop parity. Google indexes the mobile version of a page, so
// anything that only the desktop version has (text, structured data, links,
// metadata) is invisible to Google. A few representative pages are fetched as
// both a phone and a desktop browser and compared.

import { load } from "cheerio";
import type { Issue, PageReport } from "../types.js";
import { DESKTOP_USER_AGENT, MOBILE_USER_AGENT } from "./util.js";

export interface DeviceSnapshot {
  status: number;
  finalUrl: string;
  title: string;
  description: string;
  canonical: string;
  noindex: boolean;
  h1: string;
  schemaTypes: string[];
  words: number;
  internalLinks: number;
  hreflang: number;
  varyUserAgent: boolean;
}

export interface DeviceParityPage {
  url: string;
  differences: string[];
  severity: "high" | "medium" | null;
}

export interface DeviceParityReport {
  /** The device the crawl itself used. */
  crawledAs: "mobile" | "desktop" | "custom";
  pages: DeviceParityPage[];
}

type Fetcher = (url: string, userAgent: string) => Promise<{ status: number; finalUrl: string; text: string; headers: Record<string, string> } | null>;

const norm = (s: string) => s.replace(/\s+/g, " ").trim();

function schemaTypes(json: unknown, out: Set<string>): void {
  if (Array.isArray(json)) {
    for (const x of json) schemaTypes(x, out);
    return;
  }
  if (!json || typeof json !== "object") return;
  const o = json as Record<string, unknown>;
  const t = o["@type"];
  for (const v of Array.isArray(t) ? t : [t]) if (typeof v === "string") out.add(v);
  for (const v of Object.values(o)) if (v && typeof v === "object") schemaTypes(v, out);
}

export function snapshot(status: number, finalUrl: string, html: string, headers: Record<string, string>): DeviceSnapshot {
  const $ = load(html);
  const types = new Set<string>();
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      schemaTypes(JSON.parse($(el).text()), types);
    } catch {
      // Invalid JSON-LD is reported by the structured data checks.
    }
  });
  const robots = $('meta[name="robots" i], meta[name="googlebot" i]')
    .map((_, el) => ($(el).attr("content") ?? "").toLowerCase())
    .get()
    .join(",");
  let host = "";
  try {
    host = new URL(finalUrl).host;
  } catch {
    // keep empty
  }
  let internalLinks = 0;
  $("a[href]").each((_, el) => {
    try {
      if (new URL($(el).attr("href") ?? "", finalUrl).host === host) internalLinks += 1;
    } catch {
      // ignore malformed hrefs
    }
  });
  $("script, style, noscript, template, svg").remove();
  const text = norm($("body").text());
  const canonicalHref = $('link[rel="canonical" i]').attr("href") ?? "";
  let canonical = "";
  try {
    canonical = canonicalHref ? new URL(canonicalHref, finalUrl).href : "";
  } catch {
    canonical = canonicalHref;
  }
  return {
    status,
    finalUrl,
    title: norm($("title").first().text()),
    description: norm($('meta[name="description" i]').attr("content") ?? ""),
    canonical,
    noindex: /\b(noindex|none)\b/.test(robots),
    h1: norm($("h1").first().text()),
    schemaTypes: [...types].sort(),
    words: text ? text.split(" ").length : 0,
    internalLinks,
    hreflang: $('link[rel="alternate" i][hreflang]').length,
    varyUserAgent: /user-agent/i.test(headers["vary"] ?? ""),
  };
}

/** What the mobile version lacks or changes compared with desktop. */
export function compareSnapshots(mobile: DeviceSnapshot, desktop: DeviceSnapshot): { differences: string[]; severity: "high" | "medium" | null } {
  const d: string[] = [];
  let high = false;
  const ok = (s: number) => s >= 200 && s < 300;
  if (ok(desktop.status) && !ok(mobile.status)) {
    d.push(`mobile returns HTTP ${mobile.status}, desktop returns ${desktop.status}`);
    high = true;
  }
  if (!ok(mobile.status) || !ok(desktop.status)) return { differences: d, severity: d.length > 0 ? "high" : null };
  const host = (u: string) => {
    try {
      return new URL(u).host;
    } catch {
      return u;
    }
  };
  if (host(mobile.finalUrl) !== host(desktop.finalUrl)) {
    d.push(`mobile is served from a different host (${host(mobile.finalUrl)}) than desktop (${host(desktop.finalUrl)})`);
  }
  if (mobile.noindex && !desktop.noindex) {
    d.push("mobile has a noindex robots meta tag that desktop doesn't");
    high = true;
  }
  if (mobile.canonical !== desktop.canonical) {
    d.push(`canonical differs (mobile: ${mobile.canonical || "none"}; desktop: ${desktop.canonical || "none"})`);
  }
  if (mobile.title !== desktop.title) d.push(`title differs (mobile: "${mobile.title.slice(0, 80)}"; desktop: "${desktop.title.slice(0, 80)}")`);
  if (desktop.description && mobile.description !== desktop.description) d.push("meta description differs or is missing on mobile");
  if (desktop.h1 && !mobile.h1) d.push(`mobile has no h1 (desktop: "${desktop.h1.slice(0, 80)}")`);
  const missingTypes = desktop.schemaTypes.filter((t) => !mobile.schemaTypes.includes(t));
  if (missingTypes.length > 0) d.push(`mobile is missing structured data: ${missingTypes.join(", ")}`);
  if (desktop.words - mobile.words >= 100 && mobile.words < desktop.words * 0.7) {
    d.push(`mobile has ${mobile.words} words of text vs ${desktop.words} on desktop`);
  }
  if (desktop.internalLinks - mobile.internalLinks >= 10 && mobile.internalLinks < desktop.internalLinks * 0.5) {
    d.push(`mobile has ${mobile.internalLinks} internal links vs ${desktop.internalLinks} on desktop`);
  }
  if (desktop.hreflang > 0 && mobile.hreflang !== desktop.hreflang) {
    d.push(`mobile has ${mobile.hreflang} hreflang links vs ${desktop.hreflang} on desktop`);
  }
  return { differences: d, severity: d.length === 0 ? null : high ? "high" : "medium" };
}

export async function checkDeviceParity(urls: string[], fetcher: Fetcher): Promise<DeviceParityPage[]> {
  const out: DeviceParityPage[] = [];
  for (const url of urls) {
    const [m, dsk] = await Promise.all([fetcher(url, MOBILE_USER_AGENT), fetcher(url, DESKTOP_USER_AGENT)]);
    if (!m || !dsk) continue; // network failure: unknown, not a mismatch
    const result = compareSnapshots(
      snapshot(m.status, m.finalUrl, m.text, m.headers),
      snapshot(dsk.status, dsk.finalUrl, dsk.text, dsk.headers),
    );
    out.push({ url, ...result });
  }
  return out;
}

export function applyDeviceParityIssues(pages: PageReport[], results: DeviceParityPage[]): void {
  for (const r of results) {
    if (!r.severity) continue;
    const page = pages.find((p) => p.finalUrl === r.url);
    if (!page) continue;
    const issue: Issue = {
      code: "MOBILE_DESKTOP_MISMATCH",
      severity: r.severity,
      message: `The mobile and desktop versions of this page differ, and Google indexes the mobile version: ${r.differences.join("; ")}.`,
      recommendation: "Serve the same content, metadata, structured data and links to mobile and desktop.",
    };
    page.issues.push(issue);
  }
}
