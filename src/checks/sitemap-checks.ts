import type { Issue } from "../types.js";

export interface SitemapEntry {
  url: string;
  lastmod: string | null;
  /** hreflang alternates declared with <xhtml:link rel="alternate" hreflang href> in this <url>. */
  alternates?: Array<{ lang: string; url: string }>;
}

export interface ParsedSitemap {
  kind: "urlset" | "sitemapindex" | "unknown";
  /** Page entries from `<url>` blocks. */
  entries: SitemapEntry[];
  /** Child sitemap locations from `<sitemap>` blocks. */
  sitemaps: string[];
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

/** Decodes the five XML named entities and numeric character references. */
export function decodeXmlEntities(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (match, body: string) => {
    if (body[0] === "#") {
      const codePoint = body[1] === "x" || body[1] === "X"
        ? parseInt(body.slice(2), 16)
        : parseInt(body.slice(1), 10);
      if (!Number.isFinite(codePoint) || codePoint < 0 || codePoint > 0x10ffff) return match;
      try {
        return String.fromCodePoint(codePoint);
      } catch {
        return match;
      }
    }
    return NAMED_ENTITIES[body] ?? match;
  });
}

/** Element text: CDATA sections are taken verbatim, everything else entity-decoded. */
function elementText(raw: string): string {
  let out = "";
  let lastIndex = 0;
  for (const match of raw.matchAll(/<!\[CDATA\[([\s\S]*?)\]\]>/g)) {
    out += decodeXmlEntities(raw.slice(lastIndex, match.index));
    out += match[1];
    lastIndex = (match.index ?? 0) + match[0].length;
  }
  out += decodeXmlEntities(raw.slice(lastIndex));
  return out.trim();
}

// Optional namespace prefix on sitemap-protocol elements (e.g. <sm:url>).
const PREFIX = "(?:[A-Za-z_][\\w.-]*:)?";
const URL_BLOCK_RE = new RegExp(`<${PREFIX}url\\b[^>]*>([\\s\\S]*?)<\\/${PREFIX}url\\s*>`, "gi");
const SITEMAP_BLOCK_RE = new RegExp(`<${PREFIX}sitemap\\b[^>]*>([\\s\\S]*?)<\\/${PREFIX}sitemap\\s*>`, "gi");
// Extension namespaces whose <x:loc> must not be mistaken for the page loc.
const EXTENSION_PREFIXES = new Set(["image", "video", "news", "xhtml", "mobile"]);
const LOC_RE = new RegExp(`<(${PREFIX})loc\\b[^>]*>([\\s\\S]*?)<\\/${PREFIX}loc\\s*>`, "gi");
const XHTML_LINK_RE = new RegExp(`<${PREFIX}link\\b([^>]*)\\/?>`, "gi");

function attribute(attrs: string, name: string): string | null {
  const match = attrs.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i"));
  if (!match) return null;
  return decodeXmlEntities((match[1] ?? match[2] ?? match[3] ?? "").trim());
}

/** hreflang alternates (`<xhtml:link rel="alternate" hreflang=".." href="..">`) in one <url> block. */
function findAlternates(block: string): Array<{ lang: string; url: string }> {
  const out: Array<{ lang: string; url: string }> = [];
  for (const match of block.matchAll(XHTML_LINK_RE)) {
    const attrs = match[1] ?? "";
    const rel = (attribute(attrs, "rel") ?? "").toLowerCase().split(/\s+/);
    const lang = attribute(attrs, "hreflang");
    const href = attribute(attrs, "href");
    if (!rel.includes("alternate") || !lang || !href) continue;
    out.push({ lang: lang.toLowerCase(), url: href });
  }
  return out;
}

const LASTMOD_RE = new RegExp(`<${PREFIX}lastmod\\b[^>]*>([\\s\\S]*?)<\\/${PREFIX}lastmod\\s*>`, "i");

function findLoc(block: string): string | null {
  for (const match of block.matchAll(LOC_RE)) {
    const prefix = (match[1] ?? "").replace(/:$/, "").toLowerCase();
    if (prefix && EXTENSION_PREFIXES.has(prefix)) continue;
    const value = elementText(match[2] ?? "");
    if (value) return value;
  }
  return null;
}

/**
 * The one sitemap parser: urlset and sitemapindex documents, with entity
 * decoding, CDATA, attributes and namespace prefixes on elements, and XML
 * comments ignored.
 */
export function parseSitemap(xml: string): ParsedSitemap {
  const result: ParsedSitemap = { kind: "unknown", entries: [], sitemaps: [] };
  if (!xml) return result;

  const text = xml.replace(/<!--[\s\S]*?-->/g, "");

  if (new RegExp(`<${PREFIX}sitemapindex[\\s>]`, "i").test(text)) {
    result.kind = "sitemapindex";
  } else if (new RegExp(`<${PREFIX}urlset[\\s>]`, "i").test(text)) {
    result.kind = "urlset";
  }

  for (const match of text.matchAll(URL_BLOCK_RE)) {
    const block = match[1];
    const loc = findLoc(block);
    if (!loc) continue;
    const lastmodRaw = block.match(LASTMOD_RE)?.[1];
    const lastmod = lastmodRaw !== undefined ? elementText(lastmodRaw) || null : null;
    const alternates = findAlternates(block);
    result.entries.push(alternates.length > 0 ? { url: loc, lastmod, alternates } : { url: loc, lastmod });
  }

  for (const match of text.matchAll(SITEMAP_BLOCK_RE)) {
    const loc = findLoc(match[1]);
    if (loc) result.sitemaps.push(loc);
  }

  return result;
}

export function parseSitemapXml(xml: string): SitemapEntry[] {
  return parseSitemap(xml).entries;
}

export function parseSitemapIndex(xml: string): string[] {
  return parseSitemap(xml).sitemaps;
}

const STALE_THRESHOLD_MS = 365 * 24 * 60 * 60 * 1000;

export function checkSitemapLastmod(entries: SitemapEntry[], now: Date = new Date()): Issue[] {
  let staleCount = 0;
  for (const entry of entries) {
    if (!entry.lastmod) continue;
    const ts = Date.parse(entry.lastmod);
    if (Number.isNaN(ts)) continue;
    if (now.getTime() - ts > STALE_THRESHOLD_MS) staleCount++;
  }
  if (staleCount === 0) return [];
  return [{
    code: "SITEMAP_LASTMOD_STALE",
    severity: "low",
    message: `${staleCount} URL(s) in the sitemap have a lastmod older than 12 months — search engines may treat them as low-priority.`,
    recommendation: "Refresh lastmod values for URLs whose content has changed, or remove URLs that are no longer relevant.",
  }];
}
