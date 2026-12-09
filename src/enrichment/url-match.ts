/**
 * Canonicalize a URL for matching crawled pages against external systems
 * (GSC, GA4, etc.) that may report URLs with subtly different formatting.
 *
 * Rules:
 *  - lowercase scheme + host
 *  - drop default ports (80/443)
 *  - drop fragments
 *  - sort query parameters; drop tracking params (utm_*, gclid, fbclid, srsltid, …)
 *  - keep trailing slash exactly as-is on non-root paths (GSC preserves it)
 */
export function canonicalizeForMatch(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return rawUrl.trim();
  }

  parsed.hash = "";
  parsed.protocol = parsed.protocol.toLowerCase();
  parsed.hostname = parsed.hostname.toLowerCase();

  if (
    (parsed.protocol === "http:" && parsed.port === "80") ||
    (parsed.protocol === "https:" && parsed.port === "443")
  ) {
    parsed.port = "";
  }

  if (parsed.search) {
    const params = [...parsed.searchParams.entries()]
      .filter(([key]) => !isTrackingParam(key))
      .sort(([a], [b]) => a.localeCompare(b));
    parsed.search = "";
    for (const [key, value] of params) parsed.searchParams.append(key, value);
  }

  return parsed.toString();
}

const TRACKING_PARAMS = new Set([
  "gclid", "gclsrc", "gbraid", "wbraid", "dclid", // Google Ads
  "srsltid",                                      // Google Shopping / Merchant listings
  "fbclid", "msclkid", "yclid", "twclid", "ttclid", "li_fat_id", "igshid", "epik",
  "mc_cid", "mc_eid",                             // Mailchimp
  "_ga", "_gl",                                   // GA cross-domain linker
  "_hsenc", "_hsmi", "mkt_tok", "oly_anon_id", "oly_enc_id", "vero_id", "rb_clickid",
]);

/**
 * Query parameters that only carry attribution data and never change the page.
 * `ref` is deliberately NOT included: some sites use it for real content.
 */
export function isTrackingParam(key: string): boolean {
  const lower = key.toLowerCase();
  return lower.startsWith("utm_") || TRACKING_PARAMS.has(lower);
}

/**
 * Build a lookup map keyed by canonicalized URL.
 *
 * Rows that collapse to the same canonical URL (tracking params stripped, query
 * sorted) are combined with `merge`. When `merge` is given, `/path` and `/path/`
 * rows are also combined (they are the same page behind a redirect; the crawl may
 * report either form) and the result is stored under both forms. Without `merge`
 * the first row per canonical URL wins, and a slash-toggled alias is only added
 * when no row exists for that exact form, so an exact match is never overwritten.
 */
export function indexByCanonicalUrl<T>(
  rows: Array<[string, T]>,
  merge?: (a: T, b: T) => T,
): Map<string, T> {
  const exact = new Map<string, T>();
  for (const [url, value] of rows) {
    const canonical = canonicalizeForMatch(url);
    const prev = exact.get(canonical);
    exact.set(canonical, prev === undefined ? value : merge ? merge(prev, value) : prev);
  }

  const map = new Map<string, T>();
  if (merge) {
    for (const [canonical, value] of exact) {
      if (map.has(canonical)) continue;
      const toggled = toggleTrailingSlash(canonical);
      const sibling = toggled === null ? undefined : exact.get(toggled);
      const combined = sibling === undefined ? value : merge(value, sibling);
      map.set(canonical, combined);
      if (toggled !== null) map.set(toggled, combined);
    }
    return map;
  }

  for (const [canonical, value] of exact) map.set(canonical, value);
  for (const [canonical, value] of exact) {
    const toggled = toggleTrailingSlash(canonical);
    if (toggled !== null && !map.has(toggled)) map.set(toggled, value);
  }
  return map;
}

export function toggleTrailingSlash(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.pathname === "/") return null;
  parsed.pathname = parsed.pathname.endsWith("/")
    ? parsed.pathname.slice(0, -1)
    : `${parsed.pathname}/`;
  return parsed.toString();
}
