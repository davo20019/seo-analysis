import type { EntityFacts, TrustPageKind } from "../crawl/page-facts.js";
import type { Issue, OffsiteRedirect } from "../types.js";

/**
 * Site-level v0.9 checks (spec 2026-12-08, section 2). Pure functions; the
 * analyzer gathers their inputs after the crawl.
 */

// ---------------------------------------------------------------------------
// SITEMAP_LASTMOD_UNRELIABLE
// https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap
// ---------------------------------------------------------------------------

// W3C Datetime: YYYY, YYYY-MM, YYYY-MM-DD, or a date with hh:mm[:ss[.s]] and a TZD.
const W3C_DATETIME = /^\d{4}(?:-\d{2}(?:-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?)?)?$/;
const DAY_MS = 24 * 60 * 60 * 1000;

export function checkSitemapLastmodReliability(
  entries: Array<{ url: string; lastmod?: string | null }>,
  now: Date = new Date(),
): Issue[] {
  const invalid: string[] = [];
  const noTimezone: string[] = [];
  const future: string[] = [];
  const counts = new Map<string, number>();
  let withLastmod = 0;

  for (const entry of entries) {
    const value = entry.lastmod?.trim();
    if (!value) continue;
    withLastmod += 1;
    counts.set(value, (counts.get(value) ?? 0) + 1);
    const match = W3C_DATETIME.exec(value);
    if (!match) {
      invalid.push(entry.url);
      continue;
    }
    if (value.includes("T") && !match[1]) noTimezone.push(entry.url);
    const parsed = Date.parse(value.includes("T") && !match[1] ? `${value}Z` : value);
    if (!Number.isNaN(parsed) && parsed - now.getTime() > DAY_MS) future.push(entry.url);
  }

  const parts: string[] = [];
  const examples: string[] = [];
  const note = (label: string, urls: string[]) => {
    if (urls.length === 0) return;
    parts.push(`${urls.length} ${label}`);
    examples.push(...urls.slice(0, 3 - Math.min(3, examples.length)));
  };
  note("aren't W3C Datetime", invalid);
  note("have a time but no timezone", noTimezone);
  note("are in the future", future);

  if (withLastmod >= 50) {
    let top: [string, number] | null = null;
    for (const entry of counts) if (!top || entry[1] > top[1]) top = entry;
    if (top && top[1] / withLastmod >= 0.95) {
      parts.push(`${top[1]} of ${withLastmod} share the same lastmod (${top[0]}), which looks like a build timestamp`);
    }
  }

  if (parts.length === 0) return [];
  return [{
    code: "SITEMAP_LASTMOD_UNRELIABLE",
    severity: "medium",
    message: `Sitemap lastmod values look unreliable: ${parts.join("; ")}.${examples.length > 0 ? ` Examples: ${examples.slice(0, 3).join(", ")}.` : ""}`,
    recommendation:
      "Google uses lastmod only when it is consistently and verifiably accurate. Emit the real last significant change per URL. priority and changefreq are ignored.",
  }];
}

// ---------------------------------------------------------------------------
// SITE_TRUST_PAGES_MISSING
// ---------------------------------------------------------------------------

const TRUST_LABELS: Record<TrustPageKind, string> = { about: "About", contact: "Contact", privacy: "Privacy" };

export function checkTrustPages(crawledPages: number, linked: Set<TrustPageKind>): Issue[] {
  if (crawledPages < 5) return [];
  const missing = (Object.keys(TRUST_LABELS) as TrustPageKind[]).filter((kind) => !linked.has(kind));
  if (missing.length === 0) return [];
  return [{
    code: "SITE_TRUST_PAGES_MISSING",
    severity: "low",
    message: `No crawled page links to ${missing.length === 1 ? "the" : "these"} ${missing.length === 1 ? `${TRUST_LABELS[missing[0]]} page` : `pages: ${missing.map((k) => TRUST_LABELS[k]).join(", ")}`}.`,
    recommendation:
      "Link About, Contact and Privacy pages from your global navigation or footer. They answer \"who is behind this site\", which matters to readers, quality raters and AI systems.",
  }];
}

// ---------------------------------------------------------------------------
// ENTITY_ORG_SAMEAS_MISSING
// https://developers.google.com/search/docs/appearance/structured-data/organization
// ---------------------------------------------------------------------------

export function checkOrgSameAs(entity: EntityFacts | null): Issue[] {
  if (!entity || entity.sameAs.length > 0) return [];
  return [{
    code: "ENTITY_ORG_SAMEAS_MISSING",
    severity: "low",
    message: `The homepage ${entity.type} structured data has no sameAs links to official profiles.`,
    recommendation:
      "Add sameAs links to your official profiles (Wikipedia or Wikidata, LinkedIn, Crunchbase, GitHub, social accounts) so search engines and AI systems can resolve your brand to one entity.",
  }];
}

// ---------------------------------------------------------------------------
// SCHEMA_PRODUCT_POLICY_MISSING
// https://developers.google.com/search/docs/appearance/structured-data/merchant-listing
// ---------------------------------------------------------------------------

export function checkProductPolicy(args: { productPages: number; offersWithPolicy: number; orgHasPolicy: boolean }): Issue[] {
  if (args.productPages < 3 || args.offersWithPolicy > 0 || args.orgHasPolicy) return [];
  return [{
    code: "SCHEMA_PRODUCT_POLICY_MISSING",
    severity: "low",
    message: `${args.productPages} pages carry Product offers, but no offer has shippingDetails or hasMerchantReturnPolicy and the homepage Organization declares no return or shipping policy.`,
    recommendation:
      "Add return and shipping policies, either per offer or once at Organization level. Google uses them for merchant listings, and shopping agents need the same facts.",
  }];
}

// ---------------------------------------------------------------------------
// URL_REDIRECTS_OFFSITE (site level)
// ---------------------------------------------------------------------------

const MAX_LISTED = 10;

export function buildOffsiteRedirectIssue(redirects: OffsiteRedirect[]): Issue[] {
  if (redirects.length === 0) return [];
  const temporaryFromSitemap = redirects.some((r) => r.inSitemap && (r.firstHopStatus === 302 || r.firstHopStatus === 307));
  const listed = redirects.slice(0, MAX_LISTED).map((r) => {
    const sources = r.sourcePages.length > 0
      ? ` (linked from ${r.sourcePages.slice(0, 3).join(", ")}${r.sourcePages.length > 3 ? `, +${r.sourcePages.length - 3} more` : ""})`
      : r.inSitemap ? " (in the sitemap)" : "";
    return `${r.url} → ${r.finalUrl}${sources}`;
  });
  return [{
    code: "URL_REDIRECTS_OFFSITE",
    severity: temporaryFromSitemap ? "low" : "info",
    message: `${redirects.length} internal URL(s) redirect to another site and were not crawled: ${listed.join("; ")}${redirects.length > MAX_LISTED ? `; +${redirects.length - MAX_LISTED} more` : ""}.`,
    recommendation: temporaryFromSitemap
      ? "Remove off-site redirects from the sitemap, or link directly to the external destination."
      : "This is usually intentional (affiliate or short links). Link directly to the destination if the redirect isn't needed.",
  }];
}
