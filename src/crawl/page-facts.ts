import type { PageReport } from "../types.js";

/**
 * Per-page facts that site-level checks need but that don't belong in the
 * JSON report (they'd bloat it). Kept in a WeakMap keyed by the PageReport,
 * so they disappear with the report and never serialize.
 */
export type TrustPageKind = "about" | "contact" | "privacy";

export interface EntityFacts {
  /** Schema type that matched (Organization, LocalBusiness subtype, Person…). */
  type: string;
  /** Absolute http(s) sameAs URLs. */
  sameAs: string[];
  hasMerchantPolicy: boolean;
}

export interface PageFacts {
  /** Trust-page kinds this page links to internally (by path or anchor text). */
  trustLinks: TrustPageKind[];
  /** Top-level Organization / LocalBusiness / Person JSON-LD node, if any. */
  entity: EntityFacts | null;
  /** Product nodes with offers (Service / SoftwareApplication offers excluded). */
  productOffers: number;
  /** Offers carrying shippingDetails or hasMerchantReturnPolicy. */
  offersWithPolicy: number;
  /** Baseline security headers this HTML response lacks. */
  missingSecurityHeaders: string[];
  /** Pages with snippet opt-outs, Bing preferences etc. are read from checks.robotsDirectives. */
  /** Headers + leading HTML for platform detection; dropped once consumed. */
  platformSample?: { url: string; headers: Record<string, string>; html: string };
  /** Internal targets this page links to only with nofollow (rel=nofollow or page-level robots nofollow). */
  nofollowLinks?: string[];
  /** Internal targets this page links to only with rel=nofollow on the anchor. */
  relNofollowLinks?: string[];
  /** Set when the URL's redirect chain left the site; the page is not a crawled page. */
  offsite?: { finalUrl: string; status: number; firstHopStatus: number };
  /** Internal CSS, JS and <img> URLs the page loads (checked after the crawl). */
  resources?: { css: string[]; js: string[]; image: string[] };
}

const facts = new WeakMap<PageReport, PageFacts>();

export function setPageFacts(page: PageReport, value: PageFacts): void {
  facts.set(page, value);
}

export function getPageFacts(page: PageReport): PageFacts | undefined {
  return facts.get(page);
}

export function emptyFacts(): PageFacts {
  return { trustLinks: [], entity: null, productOffers: 0, offersWithPolicy: 0, missingSecurityHeaders: [] };
}
