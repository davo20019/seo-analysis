import type { CheerioAPI } from "cheerio";
import type { Issue } from "../types.js";
import { walkElements } from "./a11y-checks.js";

// Security / trust checks (spec v0.9 §2.6).

type MixedKind = "script" | "stylesheet" | "iframe" | "form action" | "image/media";
const ACTIVE_KINDS: MixedKind[] = ["script", "stylesheet", "iframe", "form action"];
const KIND_ORDER: MixedKind[] = [...ACTIVE_KINDS, "image/media"];

/** Parses the URLs out of a srcset attribute (HTML spec candidate parsing, simplified). */
export function parseSrcset(srcset: string): string[] {
  const urls: string[] = [];
  let i = 0;
  const s = srcset;
  while (i < s.length) {
    while (i < s.length && (s[i] === "," || /\s/.test(s[i]))) i++;
    if (i >= s.length) break;
    const start = i;
    while (i < s.length && !/\s/.test(s[i])) i++;
    let url = s.slice(start, i);
    if (url.endsWith(",")) {
      url = url.replace(/,+$/, "");
    } else {
      // Skip descriptors up to the next comma.
      while (i < s.length && s[i] !== ",") i++;
    }
    if (url) urls.push(url);
  }
  return urls;
}

function isLocalHost(host: string): boolean {
  return host === "localhost" || host.endsWith(".localhost") || host === "127.0.0.1" || host === "[::1]";
}

function insecureUrl(raw: string | undefined, base: string): string | null {
  if (raw === undefined) return null;
  const v = raw.trim();
  if (!v || v.startsWith("data:") || v.startsWith("blob:") || v.startsWith("#")) return null;
  let u: URL;
  try {
    u = new URL(v, base);
  } catch {
    return null;
  }
  if (u.protocol !== "http:") return null;
  if (isLocalHost(u.hostname)) return null;
  return u.href;
}

function truncate(s: string, max = 80): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** SEC_MIXED_CONTENT: subresources loaded over http:// on an https page. */
export function checkMixedContent($: CheerioAPI, pageUrl: string, baseUrl: string): Issue[] {
  let pageProtocol: string;
  try {
    pageProtocol = new URL(pageUrl).protocol;
  } catch {
    return [];
  }
  if (pageProtocol !== "https:") return [];

  const counts = new Map<MixedKind, number>();
  const samples: Array<{ kind: MixedKind; url: string }> = [];
  const add = (kind: MixedKind, raw: string | undefined) => {
    const url = insecureUrl(raw, baseUrl);
    if (!url) return;
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
    samples.push({ kind, url });
  };

  walkElements($, (el) => {
    const a = el.attribs ?? {};
    switch (el.name) {
      case "script":
        add("script", a.src);
        break;
      case "link": {
        const rel = (a.rel ?? "").toLowerCase().split(/\s+/);
        if (rel.includes("stylesheet")) add("stylesheet", a.href);
        break;
      }
      case "iframe":
        add("iframe", a.src);
        break;
      case "form":
        add("form action", a.action);
        break;
      case "img":
      case "source":
      case "video":
      case "audio":
        add("image/media", a.src);
        if (a.srcset) for (const u of parseSrcset(a.srcset)) add("image/media", u);
        if (el.name === "video") add("image/media", a.poster);
        break;
      default:
        break;
    }
  });

  if (samples.length === 0) return [];
  const hasActive = ACTIVE_KINDS.some((k) => (counts.get(k) ?? 0) > 0);
  const breakdown = KIND_ORDER.filter((k) => counts.has(k)).map((k) => `${counts.get(k)} ${k}`).join(", ");
  // Active samples first: they matter most.
  const ordered = [...samples].sort((x, y) => KIND_ORDER.indexOf(x.kind) - KIND_ORDER.indexOf(y.kind));
  const sampleText = ordered.slice(0, 3).map((s) => truncate(s.url)).join(", ");
  const effect = hasActive
    ? "Browsers block active mixed content, so these resources may not load at all."
    : "Browsers may upgrade or block these requests and mark the page as not fully secure.";
  return [{
    code: "SEC_MIXED_CONTENT",
    severity: hasActive ? "high" : "medium",
    message: `${samples.length} resource(s) on this HTTPS page load over http:// (${breakdown}), e.g. ${sampleText}. ${effect}`,
    recommendation: "Load every resource over HTTPS. Browsers block active mixed content, which breaks the page for users and agents.",
  }];
}

export const SECURITY_HEADER_NOSNIFF = "X-Content-Type-Options";
export const SECURITY_HEADER_FRAME = "Content-Security-Policy frame-ancestors or X-Frame-Options";
export const SECURITY_HEADER_REFERRER = "Referrer-Policy";

/** Which baseline security headers an HTML response lacks. `headers` must have lower-cased keys. */
export function missingSecurityHeaders(headers: Record<string, string>): string[] {
  const missing: string[] = [];
  if ((headers["x-content-type-options"] ?? "").trim().toLowerCase() !== "nosniff") {
    missing.push(SECURITY_HEADER_NOSNIFF);
  }
  const xfo = (headers["x-frame-options"] ?? "").trim();
  const csp = (headers["content-security-policy"] ?? "").toLowerCase();
  if (!xfo && !/(^|;)\s*frame-ancestors\b/.test(csp)) missing.push(SECURITY_HEADER_FRAME);
  if (!(headers["referrer-policy"] ?? "").trim()) missing.push(SECURITY_HEADER_REFERRER);
  return missing;
}

const SITEWIDE_SHARE = 0.8;

/**
 * HEADER_SECURITY_BASELINE_MISSING, aggregated per site: one issue listing every
 * header that is missing on at least 80% of HTML pages. P2; the caller gates it.
 */
export function buildSecurityBaselineIssue(missingByPage: Map<string, string[]>, totalHtmlPages: number): Issue | null {
  if (totalHtmlPages <= 0) return null;
  const counts = new Map<string, number>();
  for (const missing of missingByPage.values()) {
    for (const h of new Set(missing)) counts.set(h, (counts.get(h) ?? 0) + 1);
  }
  const widespread = [...counts.entries()]
    .filter(([, n]) => n / totalHtmlPages >= SITEWIDE_SHARE)
    .sort((a, b) => b[1] - a[1]);
  if (widespread.length === 0) return null;
  const list = widespread.map(([h, n]) => `${h} (${n} of ${totalHtmlPages} pages)`).join(", ");
  return {
    code: "HEADER_SECURITY_BASELINE_MISSING",
    severity: "low",
    message: `Most HTML pages are missing baseline security headers: ${list}.`,
    recommendation: "Add baseline security headers. They're cheap trust and hardening signals.",
  };
}
