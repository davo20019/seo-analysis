// Catalog entries for findings from Google Search Console URL Inspection
// (`--gsc-inspect`). These are Google's own verdicts for a page, not inferred
// from the crawl, so they cover what the crawl cannot see: how Googlebot
// fetched the page, which canonical Google chose, and whether it is indexed.

import type { IssueDefinition } from "../catalog.js";

const INSPECT_API = "https://developers.google.com/webmaster-tools/v1/urlInspection.index/inspect";
const CANONICAL = "https://developers.google.com/search/docs/crawling-indexing/consolidate-duplicate-urls";
const NOTE = " Reported by Google's URL Inspection API for the Search Console property; the message quotes Google's values.";

export const GSC_INSPECTION_DEFINITIONS: IssueDefinition[] = [
  {
    code: "GSC_CANONICAL_MISMATCH",
    severity: "medium",
    pillar: "seo",
    title: "Google chose a different canonical",
    why: "Google picked a different URL as canonical than the one the page declares, so the declared URL is not the one shown in search and its signals go to Google's choice. The message names both URLs." + NOTE,
    fix: "If the declared canonical is right, make the signals agree with it: internal links, sitemap entries, redirects and hreflang should all point to it, and the duplicate content should differ less from it. If Google's choice is right, declare that URL as canonical instead.",
    evidence: "official",
    sources: [CANONICAL, "https://developers.google.com/search/docs/crawling-indexing/canonicalization", INSPECT_API],
    scope: "page",
  },
  {
    code: "GSC_CRAWLED_AS_DESKTOP",
    severity: "info",
    pillar: "seo",
    title: "Google last crawled the page as desktop",
    why: "Google indexes with the mobile crawler (mobile-first indexing). A page last crawled by the desktop crawler may be on a property or URL Google still treats differently, or was last fetched before the switch." + NOTE,
    fix: "Make sure the mobile version serves the same content, structured data and metadata as desktop, and that nothing blocks Googlebot Smartphone. No action is needed if the next crawl is mobile.",
    evidence: "official",
    sources: ["https://developers.google.com/search/docs/crawling-indexing/mobile/mobile-sites-mobile-first-indexing", INSPECT_API],
    scope: "page",
  },
  {
    code: "GSC_FETCH_FAILED",
    severity: "high",
    pillar: "seo",
    title: "Googlebot could not fetch the page",
    why: "Google's last fetch of this page failed (for example soft 404, access forbidden, server error, redirect error), while this audit's crawl got a normal response. That points to something only Googlebot meets, such as a CDN, firewall or bot manager blocking Google's crawler, or content Google judged to be an error page." + NOTE,
    fix: "Check the CDN/WAF/bot-manager rules and server logs for Googlebot requests to this URL (verify Googlebot by reverse DNS, do not block by IP lists that miss Google's ranges). For a soft 404, make sure the page returns real content, or a 404/410 if it is gone. Then use Live Test in Search Console's URL Inspection to confirm.",
    evidence: "official",
    sources: [
      "https://developers.google.com/crawling/docs/troubleshooting/http-status-codes",
      "https://developers.google.com/crawling/docs/crawlers-fetchers/verify-google-requests",
      INSPECT_API,
    ],
    scope: "page",
  },
  {
    code: "GSC_NOT_CRAWLED_RECENTLY",
    severity: "low",
    pillar: "seo",
    title: "Google has not crawled the page recently",
    why: "Google's last crawl of this page is more than 90 days old, or Google has never crawled it, so changes to it are not reflected in search. Often a sign of weak internal linking or a page missing from the sitemap." + NOTE,
    fix: "Link to the page from crawled, important pages, list it in the XML sitemap with an accurate lastmod, and request indexing in Search Console after significant changes.",
    evidence: "official",
    sources: ["https://developers.google.com/search/docs/crawling-indexing/ask-google-to-recrawl", INSPECT_API],
    scope: "page",
  },
  {
    code: "GSC_NOT_INDEXED",
    severity: "high",
    pillar: "seo",
    title: "Google reports the page is not indexed",
    why: "Google's index status for this page is not \"indexed\", even though the crawl found it indexable (HTTP 200, no noindex, not blocked by robots.txt, self-canonical). The message quotes Google's coverage state, fetch state and last crawl time, which say why (for example \"Crawled - currently not indexed\" or \"Discovered - currently not indexed\")." + NOTE,
    fix: "Act on the coverage state: \"Crawled - currently not indexed\" usually means the content is thin or too similar to other pages, so make it more useful and distinct; \"Discovered - currently not indexed\" and \"URL is unknown to Google\" mean Google has not crawled it yet, so link to it from important pages and list it in the sitemap. Then request indexing in Search Console.",
    evidence: "official",
    sources: [
      "https://developers.google.com/search/docs/crawling-indexing/ask-google-to-recrawl",
      "https://developers.google.com/search/docs/fundamentals/how-search-works",
      INSPECT_API,
    ],
    scope: "page",
  },
  {
    code: "GSC_RICH_RESULT_ERROR",
    severity: "medium",
    pillar: "seo",
    title: "Google found rich result errors",
    why: "Google detected structured data on this page with errors, so the affected items are not eligible for rich results. The message lists the rich result type, the item and Google's error messages." + NOTE,
    fix: "Fix the properties named in the errors, validate with the Rich Results Test, then ask Google to recrawl the page.",
    evidence: "official",
    sources: [
      "https://developers.google.com/search/docs/appearance/structured-data/intro-structured-data",
      "https://developers.google.com/search/docs/appearance/structured-data/sd-policies",
      INSPECT_API,
    ],
    scope: "page",
  },
  {
    code: "GSC_RICH_RESULT_WARNING",
    severity: "low",
    pillar: "seo",
    title: "Google found rich result warnings",
    why: "Google detected structured data on this page with warnings: the items stay eligible for rich results, but missing recommended properties can make them less complete. The message lists the rich result type, the item and Google's warnings." + NOTE,
    fix: "Add the recommended properties named in the warnings where the data exists on the page.",
    evidence: "official",
    sources: ["https://developers.google.com/search/docs/appearance/structured-data/intro-structured-data", INSPECT_API],
    scope: "page",
  },
];
