import { load } from "cheerio";

import {
  checkImageDimensions,
  checkImageLazyLoading,
  checkImageFormats,
} from "../checks/image-checks.js";
import { checkViewportMeta } from "../checks/mobile-checks.js";
import {
  checkContentEncoding,
  checkLinkCanonicalHeader,
  checkResponseHeaders,
  checkVaryAcceptEncoding,
  checkXRobotsTag,
} from "../checks/header-checks.js";
import { checkUrlAgainstRobots, type RobotsGroup, type RobotsRules } from "../checks/robots-checks.js";
import {
  checkJsonLdValidation,
  extractMicrodataTypes,
  extractRdfaTypes,
  isLocalBusinessType,
  parseJsonLdScripts,
  type JsonLdNode,
} from "../checks/schema-checks.js";
import { checkRobotsDirectives, isNoindexFor, parseRobotsDirectives } from "../checks/robots-directives.js";
import {
  checkByline,
  checkContentDate,
  checkDataNosnippet,
  checkHtmlSize,
  checkJsDependentRendered,
  checkJsDependentStatic,
  checkRenderSeoTagsChanged,
  checkSchemaDates,
  checkSoft404Candidate,
  checkStructureFlat,
  seoTagSnapshot,
} from "../checks/content-checks.js";
import {
  checkAriaHiddenFocusable,
  checkAutocomplete,
  checkClickableNonSemantic,
  checkControlNames,
  checkFormFieldLabels,
} from "../checks/a11y-checks.js";
import {
  checkDomSize,
  checkLcpImageLazy,
  checkRenderBlockingHeadScripts,
  findLikelyLcpImage,
} from "../checks/perf-checks.js";
import { checkMixedContent, missingSecurityHeaders } from "../checks/security-checks.js";
import {
  analyzeLinks,
  checkCharsetDeclaration,
  checkDoctype,
  checkHeadPlacement,
  checkMetaRefresh,
  checkMultipleCanonicals,
  checkMultipleDescriptions,
  checkOgUrlCanonical,
  checkSchemaOnNoindex,
} from "../checks/indexability-checks.js";
import { checkWebMcp } from "../checks/webmcp-checks.js";
import { checkJsonLdEscaping, checkPlaceholderContent } from "../checks/hygiene-checks.js";
import { extractPageResources } from "../checks/resource-checks.js";
import { checkAiPageIntegrity } from "../checks/ai-page-integrity.js";
import { TITLE_MAX_WIDTH_PX, estimateTitleWidthPx } from "../checks/title-width.js";
import { runExtractions } from "../extract.js";
import type { ExtractionRule, HreflangAlternate, Issue, PageReport, RobotsDirectiveGroup } from "../types.js";
import { fetchTextWithRetry, type FetchOptions, type FetchResult } from "./http.js";
import { countWords, extractVisibleText, mainContentText } from "./text.js";
import { emptyFacts, setPageFacts, type EntityFacts, type PageFacts, type TrustPageKind } from "./page-facts.js";
import {
  DEFAULT_USER_AGENT,
  robotsEvaluationAgent,
  HREFLANG_PATTERN,
  createEmptyChecks,
  getPrimaryLangTag,
  hasSuspiciousMetadataValue,
  inferExpectedLocale,
  isHtmlContentType,
  isNonDescriptiveAnchorText,
  isTrailingSlashRedirect,
  makeIssue,
  normalizeLangTag,
  hostVariants,
  stripHash,
  pushIssue,
  shouldSkipUrl,
  summarizeValues,
  type HreflangExtractionResult,
} from "./util.js";

export function extractSchemaTypes(rawScripts: string[]): string[] {
  const types = new Set<string>();

  const visitNode = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(visitNode);
      return;
    }

    if (!value || typeof value !== "object") {
      return;
    }

    const record = value as Record<string, unknown>;
    const typeValue = record["@type"];

    if (typeof typeValue === "string" && typeValue.trim()) {
      types.add(typeValue.trim());
    }

    if (Array.isArray(typeValue)) {
      typeValue
        .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        .forEach((item) => types.add(item.trim()));
    }

    if (record["@graph"]) {
      visitNode(record["@graph"]);
    }
  };

  for (const rawScript of rawScripts) {
    try {
      visitNode(JSON.parse(rawScript));
    } catch {
      continue;
    }
  }

  return [...types];
}

export function resolveCanonical(rawCanonical: string | undefined, baseUrl: string): string | null {
  if (!rawCanonical?.trim()) {
    return null;
  }

  try {
    return stripHash(new URL(rawCanonical.trim(), baseUrl).toString());
  } catch {
    return rawCanonical.trim();
  }
}

export function textLength(value: string | null): number {
  return value ? value.length : 0;
}

export function extractHreflangData($: ReturnType<typeof load>, baseUrl: string): HreflangExtractionResult {
  const links: HreflangAlternate[] = [];
  const invalidEntries: string[] = [];
  const langCounts = new Map<string, number>();

  $("link[hreflang][href]").each((_, element) => {
    const rel = $(element).attr("rel")?.toLowerCase() ?? "";

    if (!rel.split(/\s+/).includes("alternate")) {
      return;
    }

    const rawLang = normalizeLangTag($(element).attr("hreflang"));
    const rawHref = $(element).attr("href")?.trim();

    if (!rawLang || !rawHref || !HREFLANG_PATTERN.test(rawLang)) {
      invalidEntries.push(`${rawLang ?? "(missing)"} -> ${rawHref ?? "(missing)"}`);
      return;
    }

    try {
      const url = stripHash(new URL(rawHref, baseUrl).toString());
      links.push({ lang: rawLang, url });
      langCounts.set(rawLang, (langCounts.get(rawLang) ?? 0) + 1);
    } catch {
      invalidEntries.push(`${rawLang} -> ${rawHref}`);
    }
  });

  return {
    duplicateLangs: [...langCounts.entries()]
      .filter(([, count]) => count > 1)
      .map(([lang]) => lang)
      .sort((left, right) => left.localeCompare(right)),
    invalidEntries,
    links
  };
}

/** Base URL for relative references: `<base href>` resolved against the page URL. */
export function resolveDocumentBase($: ReturnType<typeof load>, pageUrl: string): string {
  const rawBase = $("base[href]").first().attr("href")?.trim();

  if (!rawBase) {
    return pageUrl;
  }

  try {
    const base = new URL(rawBase, pageUrl);
    return ["http:", "https:"].includes(base.protocol) ? base.toString() : pageUrl;
  } catch {
    return pageUrl;
  }
}

/**
 * Combined robots meta directives. `robots` applies to all crawlers and
 * `googlebot` to Google; either one carrying `noindex` (or `none`) makes the
 * page non-indexable for Google. Parsed with the same directive parser as
 * X-Robots-Tag (see robots-directives.ts).
 */
export function extractRobotsDirectives(
  $: ReturnType<typeof load>,
  groups: RobotsDirectiveGroup[] = parseRobotsDirectives($, []),
): { content: string | null; noindex: boolean } {
  const collect = (name: string): string[] =>
    $(`meta[name="${name}" i]`)
      .map((_, element) => $(element).attr("content")?.trim() ?? "")
      .get()
      .filter(Boolean);
  const robots = collect("robots");
  const googlebot = collect("googlebot");
  const content = robots.length > 0 ? robots.join(", ") : googlebot.length > 0 ? googlebot.join(", ") : null;
  const meta = groups.filter((g) => g.source === "meta");

  return {
    content,
    noindex: isNoindexFor(meta, "*") || isNoindexFor(meta, "googlebot")
  };
}

const TRUST_PATTERNS: Array<[TrustPageKind, RegExp]> = [
  ["about", /(?:^|[^a-z])(?:about|nosotros|acerca|quienes[-_ ]somos|quiénes somos|über[-_ ]uns|ueber[-_ ]uns|a[-_ ]propos|à propos|chi[-_ ]siamo|sobre[-_ ]n[oó]s|mentions[-_ ]legales)(?:[^a-z]|$)/i],
  ["contact", /(?:^|[^a-z])(?:contact|contacto|contactanos|contáctanos|kontakt|contatti|contato|impressum)(?:[^a-z]|$)/i],
  ["privacy", /(?:^|[^a-z])(?:privacy|privacidad|privacidade|datenschutz|confidentialité|confidentialite|privacité)(?:[^a-z]|$)/i],
];

function decodePathSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function trustKinds(path: string, anchor: string): TrustPageKind[] {
  const haystack = `${decodePathSafe(path)} ${anchor}`;
  return TRUST_PATTERNS.filter(([, re]) => re.test(haystack)).map(([kind]) => kind);
}

const ENTITY_TYPES = new Set([
  "Organization", "Corporation", "NGO", "OnlineStore", "OnlineBusiness", "NewsMediaOrganization",
  "EducationalOrganization", "GovernmentOrganization", "NonprofitOrganization", "Person",
]);

function asArray(value: unknown): unknown[] {
  return value === undefined || value === null ? [] : Array.isArray(value) ? value : [value];
}

function absoluteHttpUrls(value: unknown): string[] {
  return asArray(value)
    .filter((v): v is string => typeof v === "string" && /^https?:\/\/[^/\s]+/i.test(v.trim()))
    .map((v) => v.trim());
}

/** Entity, product-offer and policy facts from the parsed JSON-LD nodes. */
function schemaFacts(
  nodes: JsonLdNode[],
  resolve: (v: unknown) => unknown,
): Pick<PageFacts, "entity" | "productOffers" | "offersWithPolicy"> {
  let entity: EntityFacts | null = null;
  let productOffers = 0;
  let offersWithPolicy = 0;
  for (const n of nodes) {
    if (n.parentProp !== null || entity) continue;
    if (n.types.some((t) => ENTITY_TYPES.has(t) || isLocalBusinessType(t))) {
      entity = {
        type: n.types[0],
        sameAs: absoluteHttpUrls(n.node.sameAs),
        hasMerchantPolicy: n.node.hasMerchantReturnPolicy !== undefined || n.node.hasShippingService !== undefined,
      };
    }
  }
  for (const n of nodes) {
    if (!n.types.includes("Product") && !n.types.includes("ProductGroup")) continue;
    for (const raw of asArray(n.node.offers)) {
      const offer = resolve(raw);
      if (!offer || typeof offer !== "object") continue;
      const record = offer as Record<string, unknown>;
      const offered = resolve(record.itemOffered) as Record<string, unknown> | undefined;
      const offeredTypes = asArray(offered?.["@type"]).map(String);
      if (offeredTypes.some((t) => /Service|SoftwareApplication/.test(t))) continue;
      productOffers += 1;
      if (record.shippingDetails !== undefined || record.hasMerchantReturnPolicy !== undefined) offersWithPolicy += 1;
    }
  }
  return { entity, productOffers, offersWithPolicy };
}

export interface AnalyzeHtmlOptions {
  /** Run P2 / experimental checks. */
  experimental?: boolean;
  /** --render: the raw server response for the same URL (compared with the rendered DOM). */
  rawResponse?: FetchResult | null;
  now?: Date;
}

/** Links whose only content is images with alt="" and no other accessible name. */
export function countImageLinksWithoutText($: ReturnType<typeof load>): number {
  return $("a[href]")
    .toArray()
    .filter((element) => {
      const link = $(element);
      if (link.text().trim()) return false;
      if (link.attr("aria-label")?.trim() || link.attr("aria-labelledby")?.trim() || link.attr("title")?.trim()) {
        return false;
      }
      const images = link.find("img");
      if (images.length === 0) return false;
      return images.toArray().every((image) => {
        const alt = $(image).attr("alt");
        return alt !== undefined && alt.trim() === "";
      });
    }).length;
}

export function analyzeHtml(
  requestedUrl: string,
  response: FetchResult,
  html: string,
  allowedHosts: Set<string>,
  robotsRules: RobotsRules | RobotsGroup[],
  userAgent: string,
  extractionRules: Record<string, ExtractionRule> = {},
  extractionFailedRules: Set<string> = new Set(),
  analyzeOptions: AnalyzeHtmlOptions = {}
): PageReport {
  const $ = load(html);
  const now = analyzeOptions.now ?? new Date();
  const extracted = Object.keys(extractionRules).length > 0
    ? runExtractions($, extractionRules, extractionFailedRules)
    : null;
  const issues: Issue[] = [];
  const finalUrl = stripHash(response.finalUrl);
  const effectiveHosts = allowedHosts;

  // Relative URLs resolve against <base href> when present.
  const documentBaseUrl = resolveDocumentBase($, finalUrl);
  // <title> inside inline SVG/MathML is an accessible name, not the page title.
  const titleElements = $("title").filter((_, element) => $(element).closest("svg, math").length === 0);
  const title = titleElements.first().text().replace(/\s+/g, " ").trim() || null;
  const titleCount = titleElements.length;
  const metaDescription =
    $('meta[name="description" i]').attr("content")?.replace(/\s+/g, " ").trim() || null;
  const canonical = resolveCanonical($('link[rel="canonical" i]').attr("href"), documentBaseUrl);
  const htmlLang = $("html").attr("lang")?.trim() || null;
  const expectedLocale = inferExpectedLocale(finalUrl);
  const hreflang = extractHreflangData($, documentBaseUrl);
  const xRobotsValues = response.headerLists?.["x-robots-tag"]
    ?? (response.headers["x-robots-tag"] ? [response.headers["x-robots-tag"]] : []);
  const robotsGroups = parseRobotsDirectives($, xRobotsValues);
  const robotsDirectives = extractRobotsDirectives($, robotsGroups);
  const robotsMeta = robotsDirectives.content;
  const h1s = $("h1")
    .map((_, element) => $(element).text().replace(/\s+/g, " ").trim())
    .get()
    .filter(Boolean);
  const images = $("img");
  // Only a missing alt attribute is "missing": alt="" marks a decorative image.
  const imagesMissingAlt = images
    .toArray()
    .filter((element) => $(element).attr("alt") === undefined).length;
  const imageLinksWithoutText = countImageLinksWithoutText($);
  const openGraph = {
    title: $('meta[property="og:title"]').attr("content")?.trim() || null,
    description: $('meta[property="og:description"]').attr("content")?.trim() || null,
    image: $('meta[property="og:image"]').attr("content")?.trim() || null
  };
  const suspiciousMetadataFields = [
    ["title", title],
    ["meta description", metaDescription],
    ["canonical", canonical],
    ["og:title", openGraph.title],
    ["og:description", openGraph.description],
    ["og:image", openGraph.image]
  ]
    .filter(([, value]) => hasSuspiciousMetadataValue(value))
    .map(([field]) => field);
  const ldScripts: string[] = $('script[type="application/ld+json"]')
    .map((_, element) => $(element).html() ?? "")
    .get();
  // Parse JSON-LD once: types, validation and content checks share it.
  const parsedJsonLd = parseJsonLdScripts(ldScripts);
  const schemaTypes = [...new Set([
    ...parsedJsonLd.nodes.flatMap((n) => n.types),
    ...extractMicrodataTypes($),
    ...extractRdfaTypes($),
  ].filter((t) => t.length > 0))];
  const bodyText = extractVisibleText($);
  const wordCount = countWords(bodyText);
  const mainText = mainContentText($);
  const mainWordCount = countWords(mainText);
  const trustLinks = new Set<TrustPageKind>();

  let internalLinks = 0;
  let internalLinksWithoutAnchorText = 0;
  let internalLinksWithNonDescriptiveAnchorText = 0;
  let externalLinks = 0;
  const discoveredLinks = new Set<string>();
  const genericInternalAnchorTexts = new Set<string>();

  $('a[href]').each((_, element) => {
    const rawHref = $(element).attr("href");

    if (!rawHref) {
      return;
    }

    try {
      const resolved = new URL(rawHref, documentBaseUrl);

      if (shouldSkipUrl(resolved)) {
        return;
      }

      const linkUrl = stripHash(resolved.toString());

      if (effectiveHosts.has(resolved.hostname)) {
        internalLinks += 1;
        discoveredLinks.add(linkUrl);

        const anchorText =
          $(element).text().replace(/\s+/g, " ").trim() ||
          $(element).attr("aria-label")?.replace(/\s+/g, " ").trim() ||
          $(element)
            .find("img[alt]")
            .map((_, image) => $(image).attr("alt")?.replace(/\s+/g, " ").trim() ?? "")
            .get()
            .join(" ")
            .replace(/\s+/g, " ")
            .trim() ||
          $(element).attr("title")?.replace(/\s+/g, " ").trim() ||
          "";

        for (const kind of trustKinds(resolved.pathname, anchorText)) trustLinks.add(kind);

        if (!anchorText) {
          internalLinksWithoutAnchorText += 1;
        } else if (isNonDescriptiveAnchorText(anchorText)) {
          internalLinksWithNonDescriptiveAnchorText += 1;
          genericInternalAnchorTexts.add(anchorText);
        }
      } else {
        externalLinks += 1;
      }
    } catch {
      return;
    }
  });

  if (new URL(finalUrl).protocol !== "https:") {
    pushIssue(
      issues,
      makeIssue(
        "PAGE_NOT_HTTPS",
        "high",
        "The page is served over HTTP instead of HTTPS.",
        "Serve the canonical public URL over HTTPS to avoid trust and ranking issues."
      )
    );
  }

  if (response.redirectChain.length === 1 && !isTrailingSlashRedirect(response.redirectChain)) {
    pushIssue(
      issues,
      makeIssue(
        "URL_REDIRECTED",
        "low",
        "The requested URL redirects to a different final URL.",
        "Use the final canonical URL consistently in internal links and sitemap entries."
      )
    );
  } else if (response.redirectChain.length > 1) {
    pushIssue(
      issues,
      makeIssue(
        "URL_REDIRECT_CHAIN",
        "medium",
        `The requested URL passes through ${response.redirectChain.length} redirects before the final page: ${[...response.redirectChain.map((h) => `${h.fromUrl} (${h.status})`), response.finalUrl].join(" -> ")}.`,
        "Update links and sitemap entries to point directly to the final URL and remove redirect chains."
      )
    );
  }

  if (!title) {
    pushIssue(
      issues,
      makeIssue(
        "TITLE_MISSING",
        "high",
        "The page is missing a title tag.",
        "Add a unique title tag that targets the page's primary keyword and intent."
      )
    );
  } else {
    if (titleCount > 1) {
      pushIssue(
        issues,
        makeIssue(
          "TITLE_MULTIPLE",
          "medium",
          "The page contains multiple title tags.",
          "Render exactly one title tag in the document head."
        )
      );
    }

    if (title.length < 20) {
      pushIssue(
        issues,
        makeIssue(
          "TITLE_TOO_SHORT",
          "low",
          "The title tag is shorter than 20 characters.",
          "Expand the title so it communicates the page topic more clearly in search results."
        )
      );
    } else {
      const widthPx = estimateTitleWidthPx(title);
      if (widthPx > TITLE_MAX_WIDTH_PX) {
        pushIssue(
          issues,
          makeIssue(
            "TITLE_TOO_LONG",
            "low",
            `The title is about ${Math.round(widthPx)}px wide (${title.length} characters). Google truncates title links at roughly ${TITLE_MAX_WIDTH_PX}px on desktop.`,
            "Shorten the title or move the most important words to the front so they survive truncation."
          )
        );
      }
    }
  }

  if (!metaDescription) {
    pushIssue(
      issues,
      makeIssue(
        "META_DESCRIPTION_MISSING",
        "medium",
        "The page is missing a meta description.",
        "Add a concise meta description that summarizes the page value proposition."
      )
    );
  } else if (metaDescription.length < 70 || metaDescription.length > 160) {
    pushIssue(
      issues,
      makeIssue(
        "META_DESCRIPTION_LENGTH",
        "low",
        `The meta description is ${metaDescription.length} characters, outside the typical 70-160 range: "${metaDescription.length > 200 ? `${metaDescription.slice(0, 197)}…` : metaDescription}".`,
        "Rewrite the description so it is descriptive without being truncated."
      )
    );
  }

  if (!htmlLang) {
    pushIssue(
      issues,
      makeIssue(
        "HTML_LANG_MISSING",
        "low",
        "The root html element is missing a lang attribute.",
        "Set the document language to improve accessibility and international SEO signals."
      )
    );
  } else if (expectedLocale && getPrimaryLangTag(htmlLang) !== expectedLocale) {
    pushIssue(
      issues,
      makeIssue(
        "HTML_LANG_LOCALE_MISMATCH",
        "medium",
        `The html lang attribute "${htmlLang}" does not match the URL locale "${expectedLocale}".`,
        "Ensure each localized route renders the correct document language."
      )
    );
  }

  if (hreflang.invalidEntries.length > 0) {
    pushIssue(
      issues,
      makeIssue(
        "HREFLANG_INVALID",
        "medium",
        `Invalid hreflang entries were detected: ${summarizeValues(hreflang.invalidEntries)}.`,
        "Use valid hreflang codes and absolute or resolvable alternate URLs."
      )
    );
  }

  if (hreflang.duplicateLangs.length > 0) {
    pushIssue(
      issues,
      makeIssue(
        "HREFLANG_DUPLICATE",
        "medium",
        `Duplicate hreflang entries were found for: ${hreflang.duplicateLangs.join(", ")}.`,
        "Keep one alternate link per hreflang value."
      )
    );
  }

  if (expectedLocale && hreflang.links.length === 0) {
    pushIssue(
      issues,
      makeIssue(
        "HREFLANG_MISSING",
        "low",
        "No hreflang alternate links were found on this localized page.",
        "Add hreflang links so search engines can map equivalent localized pages."
      )
    );
  }

  if (hreflang.links.length > 0) {
    const hasXDefault = hreflang.links.some((entry) => entry.lang === "x-default");
    const hasSelfReference =
      expectedLocale === null ||
      hreflang.links.some(
        (entry) => getPrimaryLangTag(entry.lang) === expectedLocale && entry.url === finalUrl
      );

    if (!hasXDefault) {
      pushIssue(
        issues,
        makeIssue(
          "HREFLANG_X_DEFAULT_MISSING",
          "low",
          "The page has hreflang links but no x-default entry.",
          "Add an x-default hreflang target when the page participates in a multilingual cluster."
        )
      );
    }

    if (!hasSelfReference) {
      pushIssue(
        issues,
        makeIssue(
          "HREFLANG_SELF_MISSING",
          "low",
          "The page is missing a self-referencing hreflang link.",
          "Include a hreflang entry for the page's own locale and final URL."
        )
      );
    }
  }

  if (!canonical) {
    pushIssue(
      issues,
      makeIssue(
        "CANONICAL_MISSING",
        "medium",
        "The page is missing a canonical tag.",
        "Add a self-referencing canonical URL unless a different canonical target is intentional."
      )
    );
  } else {
    try {
      const canonicalUrl = new URL(canonical);

      if (canonicalUrl.hostname !== new URL(finalUrl).hostname) {
        pushIssue(
          issues,
          makeIssue(
            "CANONICAL_CROSS_HOST",
            "medium",
            "The canonical points to a different hostname.",
            "Confirm that the cross-domain canonical is deliberate and not masking the page."
          )
        );
      } else if (canonical !== finalUrl) {
        pushIssue(
          issues,
          makeIssue(
            "CANONICAL_DIFFERS",
            "low",
            `The canonical (${canonical}) does not match the crawled URL (${finalUrl}).`,
            "Confirm that the canonical target reflects the preferred public version of the page."
          )
        );
      }
    } catch {
      pushIssue(
        issues,
        makeIssue(
          "CANONICAL_INVALID",
          "medium",
          "The canonical tag could not be resolved to a valid URL.",
          "Ensure the canonical contains a valid absolute or relative URL."
        )
      );
    }
  }

  if (h1s.length === 0) {
    pushIssue(
      issues,
      makeIssue(
        "H1_MISSING",
        "medium",
        "The page does not contain an H1 heading.",
        "Add a clear H1 that matches the page topic and search intent."
      )
    );
  } else if (h1s.length > 1) {
    pushIssue(
      issues,
      makeIssue(
        "H1_MULTIPLE",
        "low",
        "The page contains multiple H1 headings.",
        "Use one primary H1 so the page structure is easier to interpret."
      )
    );
  }

  if (robotsDirectives.noindex) {
    pushIssue(
      issues,
      makeIssue(
        "ROBOTS_NOINDEX",
        "high",
        "The page includes a noindex directive.",
        "Remove noindex if this page should appear in search results."
      )
    );
  }

  if (images.length > 0 && imagesMissingAlt > 0) {
    pushIssue(
      issues,
      makeIssue(
        "IMAGES_MISSING_ALT",
        "medium",
        `${imagesMissingAlt} image(s) are missing alt text.`,
        "Add descriptive alt text for meaningful images."
      )
    );
  }

  if (imageLinksWithoutText > 0) {
    pushIssue(
      issues,
      makeIssue(
        "IMAGE_LINK_EMPTY_ALT",
        "low",
        `${imageLinksWithoutText} link(s) contain only images with empty alt text, so the link has no accessible name.`,
        "Give the image a descriptive alt (it acts as the link text) or add an aria-label to the link."
      )
    );
  }

  if (!openGraph.title) {
    pushIssue(
      issues,
      makeIssue(
        "OG_TITLE_MISSING",
        "low",
        "The page is missing `og:title`.",
        "Add an Open Graph title so shared links have a clear social preview headline."
      )
    );
  }

  if (!openGraph.description) {
    pushIssue(
      issues,
      makeIssue(
        "OG_DESCRIPTION_MISSING",
        "low",
        "The page is missing `og:description`.",
        "Add an Open Graph description so shared links include meaningful preview text."
      )
    );
  }

  if (!openGraph.image) {
    pushIssue(
      issues,
      makeIssue(
        "OG_IMAGE_MISSING",
        "low",
        "The page is missing `og:image`.",
        "Add an Open Graph image so shared links render with a preview image."
      )
    );
  }

  if (suspiciousMetadataFields.length > 0) {
    pushIssue(
      issues,
      makeIssue(
        "METADATA_SUSPICIOUS_VALUE",
        "medium",
        `Suspicious metadata values were detected in ${suspiciousMetadataFields.join(", ")}.`,
        "Check metadata serialization and templating so all SEO fields render plain strings."
      )
    );
  }

  if (schemaTypes.length === 0) {
    pushIssue(
      issues,
      makeIssue(
        "SCHEMA_MISSING",
        "low",
        "No structured data (JSON-LD, Microdata or RDFa) was detected.",
        "Add schema markup where it supports the page type and business goals."
      )
    );
  }

  if (wordCount < 200) {
    pushIssue(
      issues,
      makeIssue(
        "LOW_WORD_COUNT",
        "low",
        "The page contains fewer than 200 words of body text.",
        "Confirm that the page has enough unique content to satisfy search intent."
      )
    );
  }

  if (internalLinks === 0) {
    pushIssue(
      issues,
      makeIssue(
        "NO_INTERNAL_LINKS",
        "low",
        "No crawlable internal links were found on the page.",
        "Add relevant internal links to improve discoverability and context."
      )
    );
  }

  if (internalLinksWithoutAnchorText > 0) {
    pushIssue(
      issues,
      makeIssue(
        "INTERNAL_LINK_ANCHOR_EMPTY",
        "medium",
        `${internalLinksWithoutAnchorText} internal link(s) have no accessible anchor text.`,
        "Add visible text, aria-labels, or meaningful image alt text so internal links provide context."
      )
    );
  }

  if (internalLinksWithNonDescriptiveAnchorText > 0) {
    pushIssue(
      issues,
      makeIssue(
        "INTERNAL_LINK_ANCHOR_GENERIC",
        "low",
        `${internalLinksWithNonDescriptiveAnchorText} internal link(s) use generic anchor text: ${summarizeValues(genericInternalAnchorTexts)}.`,
        "Use descriptive anchor text that explains the destination instead of phrases like `read more` or `click here`."
      )
    );
  }

  const lcpImage = findLikelyLcpImage($, openGraph.image, documentBaseUrl);
  const isInternalHref = (href: string): boolean => {
    try {
      return effectiveHosts.has(new URL(href, documentBaseUrl).hostname);
    } catch {
      return false;
    }
  };
  const articleContext = { $, url: finalUrl, nodes: parsedJsonLd.nodes, mainText };
  const headerGroups = robotsGroups.filter((g) => g.source === "header");
  const pageNoindex = robotsDirectives.noindex || isNoindexFor(headerGroups, "*") || isNoindexFor(headerGroups, "googlebot");
  const rawResponse = analyzeOptions.rawResponse ?? null;
  const rawHtmlBytes = response.bodyBytes ?? Buffer.byteLength(html);

  for (const issue of checkImageDimensions($)) pushIssue(issues, issue);
  for (const issue of checkLcpImageLazy($, openGraph.image, documentBaseUrl)) pushIssue(issues, issue);
  for (const issue of checkImageLazyLoading($, lcpImage?.element)) pushIssue(issues, issue);
  for (const issue of checkImageFormats($)) pushIssue(issues, issue);
  for (const issue of checkViewportMeta($)) pushIssue(issues, issue);
  for (const issue of checkXRobotsTag(response.headers, now, response.headerLists?.["x-robots-tag"])) pushIssue(issues, issue);
  for (const issue of checkRobotsDirectives(robotsGroups, now)) pushIssue(issues, issue);
  if (rawResponse) {
    const rawBytes = rawResponse.bodyBytes ?? Buffer.byteLength(rawResponse.text);
    for (const issue of checkHtmlSize(rawResponse.text, rawBytes, rawResponse.truncated === true)) pushIssue(issues, issue);
  } else {
    for (const issue of checkHtmlSize(html, rawHtmlBytes, response.truncated === true)) pushIssue(issues, issue);
  }
  for (const issue of checkSoft404Candidate({ status: response.status, title, h1s, mainWordCount, schemaTypes })) pushIssue(issues, issue);
  if (rawResponse && isHtmlContentType(rawResponse.contentType) && rawResponse.status < 300) {
    // --render: compare the raw server HTML with the rendered DOM.
    const raw$ = load(rawResponse.text);
    const countInternal = (doc: ReturnType<typeof load>): number =>
      doc("a[href]").toArray().filter((el) => isInternalHref(doc(el).attr("href") ?? "")).length;
    for (const issue of checkJsDependentRendered(
      { words: countWords(mainContentText(raw$)), h1: raw$("h1").length > 0, internalLinks: countInternal(raw$) },
      { words: mainWordCount, h1: h1s.length > 0, internalLinks: countInternal($) },
    )) pushIssue(issues, issue);
    for (const issue of checkRenderSeoTagsChanged(seoTagSnapshot(raw$, finalUrl), seoTagSnapshot($, finalUrl))) {
      pushIssue(issues, issue);
    }
  } else if (!rawResponse) {
    for (const issue of checkJsDependentStatic($, wordCount)) pushIssue(issues, issue);
  }
  for (const issue of checkSchemaDates(parsedJsonLd.nodes, $, now)) pushIssue(issues, issue);
  for (const issue of checkByline(articleContext)) pushIssue(issues, issue);
  for (const issue of checkContentDate(articleContext)) pushIssue(issues, issue);
  if (!pageNoindex) {
    for (const issue of checkStructureFlat($, mainWordCount, finalUrl)) pushIssue(issues, issue);
  }
  for (const issue of checkDataNosnippet($, mainText)) pushIssue(issues, issue);
  for (const issue of checkControlNames($, isInternalHref)) pushIssue(issues, issue);
  for (const issue of checkFormFieldLabels($)) pushIssue(issues, issue);
  for (const issue of checkClickableNonSemantic($)) pushIssue(issues, issue);
  for (const issue of checkAriaHiddenFocusable($)) pushIssue(issues, issue);
  for (const issue of checkDomSize($)) pushIssue(issues, issue);
  for (const issue of checkMixedContent($, finalUrl, documentBaseUrl)) pushIssue(issues, issue);
  // Head structure, doctype and refresh are judged on the raw server HTML (with --render too).
  const rawSource = rawResponse
    ? (isHtmlContentType(rawResponse.contentType) && rawResponse.status < 300 ? rawResponse.text : null)
    : html;
  if (rawSource !== null) {
    const raw$ = rawResponse ? load(rawSource) : $;
    for (const issue of checkHeadPlacement(raw$, rawSource)) pushIssue(issues, issue);
    for (const issue of checkMetaRefresh(raw$, response.headers, finalUrl, documentBaseUrl)) pushIssue(issues, issue);
    for (const issue of checkDoctype(rawSource)) pushIssue(issues, issue);
  }
  if (!rawResponse) {
    // --render loses the raw bytes (BOM), so the charset check runs on static crawls only.
    for (const issue of checkCharsetDeclaration(html, response.contentType, response.bom === true)) pushIssue(issues, issue);
  }
  for (const issue of checkMultipleCanonicals($, documentBaseUrl)) pushIssue(issues, issue);
  for (const issue of checkMultipleDescriptions($)) pushIssue(issues, issue);
  for (const issue of checkOgUrlCanonical($, canonical, documentBaseUrl)) pushIssue(issues, issue);
  for (const issue of checkSchemaOnNoindex(schemaTypes, pageNoindex)) pushIssue(issues, issue);
  const pageNofollow = robotsGroups.some(
    (g) => (g.agent === "*" || g.agent === "googlebot") && ("nofollow" in g.directives || "none" in g.directives),
  );
  const linkAnalysis = analyzeLinks($, { pageUrl: finalUrl, baseUrl: documentBaseUrl, allowedHosts: effectiveHosts, pageNofollow });
  for (const issue of linkAnalysis.issues) pushIssue(issues, issue);
  for (const issue of checkAiPageIntegrity($)) pushIssue(issues, issue);
  if (analyzeOptions.experimental) {
    for (const issue of checkAutocomplete($)) pushIssue(issues, issue);
    for (const issue of checkRenderBlockingHeadScripts(rawResponse ? load(rawResponse.text) : $)) pushIssue(issues, issue);
    for (const issue of checkWebMcp($)) pushIssue(issues, issue);
  }

  for (const issue of checkResponseHeaders(response.finalUrl, response.headers)) pushIssue(issues, issue);
  for (const issue of checkLinkCanonicalHeader(response.headers, canonical, finalUrl)) pushIssue(issues, issue);
  for (const issue of checkContentEncoding(response.headers, response.contentType)) pushIssue(issues, issue);
  for (const issue of checkVaryAcceptEncoding(response.headers)) pushIssue(issues, issue);
  for (const issue of checkUrlAgainstRobots(response.finalUrl, robotsEvaluationAgent(userAgent), robotsRules)) pushIssue(issues, issue);
  for (const issue of checkJsonLdValidation(ldScripts, { parsed: parsedJsonLd })) pushIssue(issues, issue);
  for (const issue of checkJsonLdEscaping(ldScripts)) pushIssue(issues, issue);
  for (const issue of checkPlaceholderContent($, parsedJsonLd.nodes, title, h1s)) pushIssue(issues, issue);

  if (extracted) {
    for (const name of extracted.missingRequired) {
      const rule = extractionRules[name];
      pushIssue(issues, {
        code: "EXTRACTION_MISSING_REQUIRED",
        severity: "low",
        message: `Required extraction "${name}" returned no match for selector "${rule.selector}"`,
        recommendation: `Confirm the selector is correct or remove "required" from the rule "${name}".`
      });
    }
  }

  const report: PageReport = {
    url: stripHash(requestedUrl),
    finalUrl,
    status: response.status,
    contentType: response.contentType,
    redirectChain: response.redirectChain,
    checks: {
      title,
      titleLength: textLength(title),
      metaDescription,
      metaDescriptionLength: textLength(metaDescription),
      canonical,
      htmlLang,
      expectedLocale,
      hreflang: hreflang.links,
      robotsMeta,
      h1s,
      wordCount,
      imagesTotal: images.length,
      imagesMissingAlt,
      internalLinks,
      incomingInternalLinks: 0,
      internalLinksWithoutAnchorText,
      internalLinksWithNonDescriptiveAnchorText,
      externalLinks,
      inSitemap: false,
      openGraph,
      schemaTypes,
      bodyText: bodyText || null,
      mainWordCount,
      robotsDirectives: robotsGroups,
      htmlBytes: rawHtmlBytes
    },
    issues,
    discoveredLinks: [...discoveredLinks],
    ...(extracted ? { extracted: extracted.result } : {}),
  };
  setPageFacts(report, {
    ...emptyFacts(),
    trustLinks: [...trustLinks].sort(),
    ...schemaFacts(parsedJsonLd.nodes, parsedJsonLd.resolve),
    missingSecurityHeaders: missingSecurityHeaders(response.headers),
    nofollowLinks: linkAnalysis.nofollowLinks,
    relNofollowLinks: linkAnalysis.relNofollowLinks,
    platformSample: { url: finalUrl, headers: response.headers, html: html.slice(0, 200_000) },
    resources: extractPageResources($, documentBaseUrl, effectiveHosts),
  });
  if (response.timing) report.timing = response.timing;
  return report;
}

export interface AnalyzePageScope {
  /**
   * Treat the final host as in scope (and add it plus its www twin to
   * `allowedHosts`). Only used for the start URL.
   */
  trustFinalHost?: boolean;
}

function emptyPage(
  url: string,
  finalUrl: string,
  response: Pick<FetchResult, "status" | "contentType" | "redirectChain">,
  issue: Issue
): PageReport {
  return {
    url: stripHash(url),
    finalUrl: stripHash(finalUrl),
    status: response.status,
    contentType: response.contentType,
    redirectChain: response.redirectChain,
    checks: createEmptyChecks(),
    issues: [issue],
    discoveredLinks: []
  };
}

export async function analyzePage(
  url: string,
  allowedHosts: Set<string>,
  options: FetchOptions,
  robotsRules: RobotsRules | RobotsGroup[] = [],
  renderBrowser: import("playwright").Browser | null = null,
  extractionRules: Record<string, ExtractionRule> = {},
  extractionFailedRules: Set<string> = new Set(),
  scope: AnalyzePageScope = {},
  pageOptions: AnalyzeHtmlOptions = {}
): Promise<PageReport> {
  try {
    let response: FetchResult;
    if (renderBrowser) {
      const { renderPageWithRetry } = await import("../render.js");
      const renderUa = options.userAgent ?? DEFAULT_USER_AGENT;
      // Emulate a phone when crawling as one, so responsive layouts render their mobile version.
      const context = await renderBrowser.newContext(
        /\bMobile\b/.test(renderUa)
          ? { userAgent: renderUa, viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2.625 }
          : { userAgent: renderUa, viewport: { width: 1350, height: 940 } },
      );
      try {
        response = await renderPageWithRetry(
          url,
          {
            timeoutMs: options.timeoutMs ?? 30000,
            userAgent: options.userAgent ?? DEFAULT_USER_AGENT,
            ...(options.siteHeaders ? { siteHeaders: options.siteHeaders } : {}),
          },
          context,
          options.retries ?? 0,
        );
      } finally {
        await context.close();
      }
    } else {
      response = await fetchTextWithRetry(url, options, { htmlOnly: true });
    }

    const finalHost = new URL(response.finalUrl).hostname;

    if (scope.trustFinalHost) {
      for (const host of hostVariants(finalHost)) {
        allowedHosts.add(host);
      }
    } else if (!allowedHosts.has(finalHost)) {
      // Not a crawled page: the analyzer records it once as a site-level
      // redirect outcome (URL_REDIRECTS_OFFSITE) and drops it from pages[].
      const offsite = emptyPage(
        url,
        response.finalUrl,
        response,
        makeIssue(
          "URL_REDIRECTS_OFFSITE",
          "info",
          `The URL redirects to another host (${finalHost}); the target was recorded but not crawled.`,
          "Link directly to external destinations, or fix the redirect if the page should stay on this site."
        )
      );
      setPageFacts(offsite, {
        ...emptyFacts(),
        offsite: {
          finalUrl: stripHash(response.finalUrl),
          status: response.status,
          firstHopStatus: response.redirectChain[0]?.status ?? response.status,
        },
      });
      return offsite;
    }

    if (response.status === 429) {
      // The site throttled this crawler. That says nothing about what Googlebot gets.
      return emptyPage(
        url,
        response.finalUrl,
        response,
        makeIssue(
          "CRAWL_RATE_LIMITED",
          "info",
          `The site answered HTTP 429 (Too Many Requests) to the crawler${response.headers["retry-after"] ? ` with Retry-After: ${response.headers["retry-after"]}` : ""}, even after retries, so this page was not checked.`,
          "Re-run with a lower --concurrency, or allow the crawler's IP. If Googlebot also gets 429s (check Search Console's crawl stats or --gsc-inspect), raise the rate limit."
        )
      );
    }

    if (response.status >= 400) {
      return emptyPage(
        url,
        response.finalUrl,
        response,
        makeIssue(
          "HTTP_ERROR",
          "high",
          `The page returned HTTP ${response.status}.`,
          "Fix the error response or remove the URL from internal links and sitemaps."
        )
      );
    }

    if (!isHtmlContentType(response.contentType)) {
      return emptyPage(
        url,
        response.finalUrl,
        response,
        makeIssue(
          "NON_HTML_CONTENT",
          "low",
          "The URL does not return an HTML document.",
          "Keep crawl seeds focused on canonical HTML pages intended for search traffic."
        )
      );
    }

    const rawResponse = response.rawHtml !== undefined
      ? { ...response, text: response.rawHtml, bodyBytes: Buffer.byteLength(response.rawHtml) }
      : null;
    return analyzeHtml(url, response, response.text, allowedHosts, robotsRules, options.userAgent, extractionRules, extractionFailedRules, {
      ...pageOptions,
      ...(rawResponse ? { rawResponse } : {}),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown fetch error";

    return emptyPage(
      url,
      url,
      { status: 0, contentType: null, redirectChain: [] },
      makeIssue(
        "FETCH_FAILED",
        "high",
        `The page could not be fetched after ${options.retries + 1} attempt(s): ${message}.`,
        "Verify that the site is reachable and increase the timeout or retry count if the server is slow."
      )
    );
  }
}
