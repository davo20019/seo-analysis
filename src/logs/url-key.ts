import { isTrackingParam } from "../enrichment/url-match.js";

/**
 * Join key for matching log URLs against crawled URLs. Deliberately lossy so it
 * is robust to however the crawl happened to normalize its URLs:
 *  - ignores scheme, scheme/host case, default ports, a leading `www.`
 *  - ignores trailing slash on non-root paths
 *  - drops fragments and tracking params (utm_*, gclid, fbclid, …); sorts the rest
 * Path case is preserved (paths are case-sensitive on most servers).
 * Non-URL input is returned trimmed.
 */
export function urlJoinKey(rawUrl: string): string {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return rawUrl.trim();
  }
  let host = u.hostname.toLowerCase();
  if (host.startsWith("www.")) host = host.slice(4);
  const defaultPort =
    u.port === "" ||
    (u.protocol === "http:" && u.port === "80") ||
    (u.protocol === "https:" && u.port === "443");
  const port = defaultPort ? "" : `:${u.port}`;
  let path = u.pathname;
  if (path.length > 1) path = path.replace(/\/+$/, "") || "/";
  const params = [...u.searchParams.entries()]
    .filter(([k]) => !isTrackingParam(k))
    .sort(([a, av], [b, bv]) => (a === b ? av.localeCompare(bv) : a.localeCompare(b)));
  const query = params.length > 0 ? `?${new URLSearchParams(params).toString()}` : "";
  return `${host}${port}${path}${query}`;
}

/** The join key without any query string (for "is the base page crawled?" checks). */
export function urlJoinKeyWithoutQuery(rawUrl: string): string {
  const k = urlJoinKey(rawUrl);
  const q = k.indexOf("?");
  return q === -1 ? k : k.slice(0, q);
}

/**
 * Resolve a log URL (usually a path) against --site for display: absolute URL,
 * fragment and tracking params removed, original path (incl. trailing slash) kept.
 */
export function resolveLogUrl(rawUrl: string, site: string): string {
  let u: URL;
  try {
    u = new URL(rawUrl, site);
  } catch {
    return rawUrl;
  }
  u.hash = "";
  if (u.search) {
    const kept = [...u.searchParams.entries()].filter(([k]) => !isTrackingParam(k));
    u.search = kept.length > 0 ? `?${new URLSearchParams(kept).toString()}` : "";
  }
  return u.toString();
}

const NON_PAGE_EXT = new Set([
  "css", "js", "mjs", "cjs", "map", "json", "xml", "txt", "rss", "atom", "webmanifest",
  "png", "jpg", "jpeg", "gif", "webp", "avif", "svg", "ico", "bmp", "tif", "tiff", "heic",
  "woff", "woff2", "ttf", "otf", "eot",
  "mp4", "webm", "mov", "avi", "m4v", "mkv", "mp3", "wav", "ogg", "m4a", "flac", "aac",
  "pdf", "zip", "gz", "tgz", "rar", "7z", "tar", "bz2", "dmg", "exe", "apk",
  "doc", "docx", "xls", "xlsx", "ppt", "pptx", "csv", "odt", "rtf",
]);

const NON_PAGE_PREFIXES = [
  "/.well-known/", "/wp-json/", "/wp-admin/", "/wp-includes/", "/wp-content/",
  "/api/", "/graphql/", "/cdn-cgi/", "/_next/", "/_nuxt/",
  "/xmlrpc.php/", "/wp-login.php/", "/feed/",
];

/**
 * True for URLs that plausibly serve an HTML page. Excludes robots.txt,
 * sitemaps, static assets, well-known files, WordPress/REST/API endpoints.
 */
export function isPageLikeUrl(rawUrl: string): boolean {
  let path: string;
  try {
    path = new URL(rawUrl, "http://placeholder.invalid").pathname.toLowerCase();
  } catch {
    return false;
  }
  if (path === "/robots.txt" || path === "/favicon.ico" || path === "/ads.txt") return false;
  if (/(^|\/)sitemap[^/]*\.xml(\.gz)?$/.test(path)) return false;
  for (const p of NON_PAGE_PREFIXES) {
    if (path.startsWith(p) || path === p.replace(/\/$/, "")) return false;
  }
  if (path.endsWith("/feed")) return false;
  const last = path.slice(path.lastIndexOf("/") + 1);
  const dot = last.lastIndexOf(".");
  if (dot > 0) {
    const ext = last.slice(dot + 1);
    if (NON_PAGE_EXT.has(ext)) return false;
  }
  return true;
}

/** 2xx response to GET/HEAD (or unknown method): counts as a real page fetch. */
export function isPageHit(method: string, status: number): boolean {
  const m = method.toUpperCase();
  return status >= 200 && status < 300 && (m === "GET" || m === "HEAD" || m === "");
}
