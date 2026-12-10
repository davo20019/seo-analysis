import type { CheerioAPI } from "cheerio";
import type { Issue } from "../types.js";
import { describeElement, isElementNode, rootNode, walkElements, type DomNode } from "./a11y-checks.js";

// Static performance root-cause checks (spec v0.9 §2.5).

export interface LikelyLcpImage {
  /** The cheerio/domhandler element; compare by identity with $("img").toArray() entries. */
  element: unknown;
  selector: string;
  inCarousel: boolean;
  /** Words of visible body text (outside header/nav/footer) before the image in document order. */
  wordsBefore: number;
}

const CAROUSEL = /carousel|slider|swiper|slick|splide|glide/i;

function resolveUrl(raw: string, base: string): string | null {
  try {
    return new URL(raw, base).href;
  } catch {
    return null;
  }
}

function declaredSize(v: string | undefined): number | null {
  if (v === undefined) return null;
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : null;
}

interface ImgCandidate {
  el: DomNode;
  inMain: boolean;
  inCarousel: boolean;
  wordsBefore: number;
}

function isEligible(el: DomNode, inChrome: boolean): boolean {
  const a = el.attribs ?? {};
  const src = (a.src ?? "").trim();
  const srcset = (a.srcset ?? "").trim();
  if (!src && !srcset) return false;
  if (src.startsWith("data:") || (!src && srcset.startsWith("data:"))) return false;
  const w = declaredSize(a.width);
  const h = declaredSize(a.height);
  if ((w !== null && w <= 1) || (h !== null && h <= 1)) return false;
  // An image declared under 100px on a side is an icon or avatar, not the LCP element.
  if ((w !== null && w < 100) || (h !== null && h < 100)) return false;
  if (inChrome) {
    // Logos and icons in the site header, nav or footer are rarely the LCP element.
    const hint = `${a.class ?? ""} ${a.id ?? ""} ${a.alt ?? ""} ${src}`;
    if (/logo|icon/i.test(hint)) return false;
  }
  return true;
}

/**
 * Static guess at the LCP image: the img whose src resolves to og:image, else the
 * first eligible img in main ([role=main]), else the first eligible img in body.
 */
export function findLikelyLcpImage($: CheerioAPI, ogImage: string | null, baseUrl: string): LikelyLcpImage | null {
  const ogResolved = ogImage ? resolveUrl(ogImage.trim(), baseUrl) : null;
  const candidates: ImgCandidate[] = [];
  let ogMatch: ImgCandidate | null = null;

  // Custom walk: we need header/nav/main/carousel ancestry, which the generic walker doesn't track.
  type Frame = [DomNode, boolean, boolean, boolean, boolean]; // node, inChrome (header/nav/footer), inMain, inCarousel, hidden
  const stack: Frame[] = [];
  const push = (n: DomNode, hn: boolean, m: boolean, c: boolean, hid: boolean) => {
    const kids = n.children;
    if (!kids) return;
    for (let i = kids.length - 1; i >= 0; i--) {
      if (isElementNode(kids[i]) || kids[i].type === "text") stack.push([kids[i], hn, m, c, hid]);
    }
  };
  let wordsBefore = 0;
  push(rootNode($), false, false, false, false);
  while (stack.length > 0) {
    const [el, hn0, m0, c0, hid0] = stack.pop()!;
    if (el.type === "text") {
      // Document-order text count: a rough stand-in for "how far down the page".
      if (!hn0 && !hid0) wordsBefore += (el.data ?? "").split(/\s+/).filter(Boolean).length;
      continue;
    }
    const name = el.name;
    if (name === "script" || name === "style") continue;
    // Blocks take vertical space beyond their words (margins, line boxes, button height).
    if (!hn0 && !hid0 && name && BLOCK_SPACE.has(name)) wordsBefore += BLOCK_WORDS;
    if (name === "template" || name === "head" || name === "noscript") continue;
    const a = el.attribs ?? {};
    const hidden = hid0 || a.hidden !== undefined || (a.style !== undefined && /display\s*:\s*none/i.test(a.style));
    const hn = hn0 || name === "header" || name === "nav" || name === "footer";
    const m = m0 || name === "main" || (a.role ?? "").trim().toLowerCase() === "main";
    const c = c0 || CAROUSEL.test(a.class ?? "") || CAROUSEL.test(a.id ?? "");
    if (name === "img" && !hidden) {
      if (ogResolved && !ogMatch) {
        const src = (a.src ?? "").trim();
        if (src && !src.startsWith("data:") && resolveUrl(src, baseUrl) === ogResolved) {
          ogMatch = { el, inMain: m, inCarousel: c, wordsBefore };
        }
      }
      if (isEligible(el, hn)) candidates.push({ el, inMain: m, inCarousel: c, wordsBefore });
    }
    push(el, hn, m, c, hidden);
  }

  const pick = ogMatch ?? candidates.find((x) => x.inMain) ?? candidates[0] ?? null;
  if (!pick) return null;
  return { element: pick.el, selector: describeElement(pick.el), inCarousel: pick.inCarousel, wordsBefore: pick.wordsBefore };
}

/** About one phone screen of text (412x915 viewport at body text size). */
export const ABOVE_FOLD_WORDS = 120;
/** Word-equivalents of vertical space per block element. */
const BLOCK_WORDS = 8;
const BLOCK_SPACE = new Set(["h1", "h2", "h3", "h4", "h5", "h6", "p", "li", "button", "dt", "dd", "tr", "figure", "blockquote", "pre", "form", "input", "select", "textarea", "audio", "video", "iframe"]);
/** Thumbnails served by video hosts (often proxied through an image optimizer, so the src is URL-encoded). */
const VIDEO_THUMB = /ytimg\.com|img\.youtube\.com|vimeocdn\.com|vumbnail\.com|wistia\.(com|net)/i;

export function checkLcpImageLazy($: CheerioAPI, ogImage: string | null, baseUrl: string): Issue[] {
  const lcp = findLikelyLcpImage($, ogImage, baseUrl);
  if (!lcp) return [];
  const el = lcp.element as DomNode;
  if ((el.attribs?.loading ?? "").trim().toLowerCase() !== "lazy") return [];
  // An image after a screenful of text is below the fold on a phone, so it isn't the
  // LCP element and lazy-loading it is correct.
  if (lcp.wordsBefore > ABOVE_FOLD_WORDS) return [];
  // A lazy video thumbnail is the facade pattern Lighthouse recommends for embeds;
  // only the very top of the page makes it a likely LCP element.
  const a = el.attribs ?? {};
  const src = `${a.src ?? ""} ${a.srcset ?? ""}`;
  let decoded = src;
  try {
    decoded = decodeURIComponent(src);
  } catch {
    // keep the raw value
  }
  const video = VIDEO_THUMB.test(decoded);
  if (video && lcp.wordsBefore > 20) return [];
  const where = lcp.inCarousel ? " It sits in a carousel, so it may not always be the LCP element." : "";
  return [{
    code: "PERF_LCP_IMAGE_LAZY",
    severity: lcp.inCarousel ? "low" : "medium",
    message: `The likely LCP image (${lcp.selector}${el.attribs?.src ? `, src ${el.attribs.src.slice(0, 120)}` : ""}) has loading="lazy", which may delay Largest Contentful Paint.${where}`,
    recommendation: 'Don\'t lazy-load the LCP image. Remove loading="lazy" and add fetchpriority="high". Lazy-loading it delays LCP.',
  }];
}

const DOM_LOW = 1400;
const DOM_MEDIUM = 3000;
const DEPTH_LIMIT = 32;

/**
 * Counts every element node in the parsed document (html, head and body included,
 * text and comment nodes excluded, <template> content excluded). Lighthouse counts
 * elements under body, so our count can run a few elements higher. Depth is
 * measured with <html> at depth 1. One iterative traversal.
 */
export function checkDomSize($: CheerioAPI): Issue[] {
  let count = 0;
  let maxDepth = 0;
  const stack: Array<[DomNode, number]> = [[rootNode($), 0]];
  while (stack.length > 0) {
    const [n, depth] = stack.pop()!;
    const kids = n.children;
    if (!kids) continue;
    for (let i = 0; i < kids.length; i++) {
      const k = kids[i];
      if (!isElementNode(k)) continue;
      count++;
      const d = depth + 1;
      if (d > maxDepth) maxDepth = d;
      if (k.name !== "template") stack.push([k, d]);
    }
  }
  const tooMany = count > DOM_LOW;
  const tooDeep = maxDepth > DEPTH_LIMIT;
  if (!tooMany && !tooDeep) return [];
  const parts: string[] = [];
  if (tooMany) parts.push(`${count.toLocaleString("en-US")} elements (Lighthouse warns above ${DOM_LOW.toLocaleString("en-US")})`);
  if (tooDeep) parts.push(`a maximum nesting depth of ${maxDepth} (Lighthouse warns above ${DEPTH_LIMIT})`);
  return [{
    code: "PERF_DOM_SIZE_EXCESSIVE",
    severity: count > DOM_MEDIUM ? "medium" : "low",
    message: `The page's DOM has ${parts.join(" and ")}. Large or deep DOMs may slow style recalculation and interactions.`,
    recommendation: "Large DOMs slow style recalculation and interactions, which hurts INP. Virtualize long lists and remove hidden duplicate markup, such as separate mobile and desktop menus.",
  }];
}

// Consent managers must load synchronously to block trackers before they run.
const CONSENT_MANAGER_HOSTS = [
  "cookielaw.org", "onetrust.com", "cookiebot.com", "consent.cookiebot.com", "usercentrics.eu",
  "didomi.io", "trustarc.com", "quantcast.mgr.consensu.org", "consentmanager.net", "iubenda.com",
  "termly.io", "osano.com",
];

const JS_TYPES = new Set([
  "", "text/javascript", "application/javascript", "application/ecmascript", "text/ecmascript",
  "application/x-javascript", "text/x-javascript", "text/jscript", "text/livescript", "text/javascript1.0",
  "text/javascript1.1", "text/javascript1.2", "text/javascript1.3", "text/javascript1.4", "text/javascript1.5",
]);

function isConsentManager(src: string): boolean {
  let host: string;
  try {
    host = new URL(src, "https://placeholder.invalid/").hostname.toLowerCase();
  } catch {
    return false;
  }
  return CONSENT_MANAGER_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

/** P2: the caller runs this only with --experimental. */
export function checkRenderBlockingHeadScripts($: CheerioAPI): Issue[] {
  const blocking: string[] = [];
  $("head script[src]").each((_, node) => {
    const a = (node as unknown as DomNode).attribs ?? {};
    const src = (a.src ?? "").trim();
    if (!src) return;
    if (a.async !== undefined || a.defer !== undefined) return;
    const type = (a.type ?? "").trim().toLowerCase().split(";")[0].trim();
    // module scripts are deferred by default; non-JS types (ld+json, importmap, templates) never execute.
    if (!JS_TYPES.has(type)) return;
    if (isConsentManager(src)) return;
    blocking.push(src);
  });
  if (blocking.length < 3) return [];
  const samples = blocking.slice(0, 3).map((s) => (s.length > 80 ? `${s.slice(0, 79)}…` : s)).join(", ");
  return [{
    code: "PERF_RENDER_BLOCKING_HEAD_SCRIPTS",
    severity: "low",
    message: `${blocking.length} scripts in <head> load without async or defer (e.g. ${samples}). They block rendering until each one downloads and runs.`,
    recommendation: "Defer non-critical scripts so they don't delay first render and LCP.",
  }];
}
