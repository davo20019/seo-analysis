import type { CheerioAPI } from "cheerio";
import type { Issue } from "../types.js";
import { walkElements, type DomNode } from "./a11y-checks.js";

export function checkImageDimensions($: CheerioAPI): Issue[] {
  const offenders = $("img").toArray().filter((el) => {
    const hasWidth = !!$(el).attr("width");
    const hasHeight = !!$(el).attr("height");
    return !hasWidth && !hasHeight;
  });
  if (offenders.length === 0) return [];
  return [{
    code: "IMAGES_MISSING_DIMENSIONS",
    severity: "low",
    message: `${offenders.length} image(s) are missing explicit width/height attributes.`,
    recommendation: "Add width and height attributes so the browser can reserve layout space and avoid CLS.",
  }];
}

/** Images this early in document order are treated as possibly above the fold. */
const ABOVE_FOLD_IMAGE_COUNT = 3;

/**
 * Flags likely below-the-fold images with no loading attribute. The first 3 images
 * and the likely LCP image (from perf-checks findLikelyLcpImage, passed through as
 * `lcpElement`) are never flagged: lazy-loading them can delay LCP.
 */
export function checkImageLazyLoading($: CheerioAPI, lcpElement?: unknown): Issue[] {
  const images: DomNode[] = [];
  walkElements($, (el) => {
    if (el.name === "img") images.push(el);
  });
  const offenders = images.slice(ABOVE_FOLD_IMAGE_COUNT).filter((el) => {
    if (lcpElement !== undefined && el === lcpElement) return false;
    const a = el.attribs ?? {};
    if ((a.src ?? "").trim().startsWith("data:")) return false;
    return a.loading === undefined || a.loading.trim() === "";
  });
  if (offenders.length === 0) return [];
  return [{
    code: "IMAGES_MISSING_LAZY_LOADING",
    severity: "low",
    message: `${offenders.length} image(s) that are likely below the fold have no loading attribute, so the browser may download them before they're needed.`,
    recommendation: 'Add loading="lazy" to below-the-fold images only. Never lazy-load the LCP image or other above-the-fold images; that delays LCP.',
  }];
}

const LEGACY_IMAGE_EXT = /\.(jpe?g|png|gif)(\?|#|$)/i;
const MODERN_SOURCE_TYPE = /^\s*image\/(avif|webp)\b/i;

function pictureHasModernSource(img: DomNode): boolean {
  const parent = img.parent;
  if (!parent || parent.name !== "picture") return false;
  return (parent.children ?? []).some((c) => c.name === "source" && MODERN_SOURCE_TYPE.test(c.attribs?.type ?? ""));
}

/**
 * Image CDNs that pick avif/webp from the request's Accept header when the URL asks
 * for automatic format, so the file extension in the URL says nothing about the
 * bytes served. (In --render mode the caller may check the response content-type
 * instead; this function only sees the URL.)
 */
function isFormatNegotiatingCdn(src: string): boolean {
  let u: URL;
  try {
    u = new URL(src, "https://placeholder.invalid/");
  } catch {
    return false;
  }
  const host = u.hostname.toLowerCase();
  const path = u.pathname;
  const q = u.searchParams;
  // Shopify always negotiates, on its CDN and on store domains under /cdn/shop/.
  if (host === "cdn.shopify.com" || path.startsWith("/cdn/shop/")) return true;
  // Next.js, Vercel and Netlify image optimizers negotiate by default.
  if (path.startsWith("/_next/image") || path.startsWith("/_vercel/image") || path.startsWith("/.netlify/images")) return true;
  // Cloudinary: f_auto transformation in the path.
  if (/(^|[/,])f_auto([,/]|$)/.test(path)) return true;
  // imgix: auto=format (comma-separated list).
  const auto = q.get("auto");
  if (auto && auto.split(",").some((v) => v.trim().toLowerCase() === "format")) return true;
  // Cloudflare Images: /cdn-cgi/image/<options>/ with format=auto.
  const cf = path.match(/\/cdn-cgi\/image\/([^/]+)\//);
  if (cf && cf[1].split(",").some((o) => o.trim().toLowerCase() === "format=auto")) return true;
  // Generic ?format=auto.
  if ((q.get("format") ?? "").toLowerCase() === "auto") return true;
  return false;
}

export function checkImageFormats($: CheerioAPI): Issue[] {
  const offenders = $("img").toArray().filter((el) => {
    const src = $(el).attr("src")?.trim();
    if (!src || src.startsWith("data:")) return false;
    if (!LEGACY_IMAGE_EXT.test(src)) return false;
    if (pictureHasModernSource(el as unknown as DomNode)) return false;
    return !isFormatNegotiatingCdn(src);
  });
  if (offenders.length === 0) return [];
  return [{
    code: "IMAGES_LEGACY_FORMAT",
    severity: "low",
    message: `${offenders.length} image(s) use legacy formats (jpg/png/gif). Modern formats (webp/avif) reduce page weight.`,
    recommendation: "Serve images in webp or avif with a <picture> fallback for older browsers.",
  }];
}
