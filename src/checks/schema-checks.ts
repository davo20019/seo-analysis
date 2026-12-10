import type { CheerioAPI } from "cheerio";
import type { Issue } from "../types.js";

/**
 * Structured-data validation against Google Search Central documentation
 * (checked 2026-12). Rich-result requirements only — schema.org itself has no
 * required properties. Doc base: https://developers.google.com/search/docs/appearance/structured-data/
 */

export type JsonLdObject = Record<string, unknown> & { "@type"?: string | string[] };

// ---------------------------------------------------------------------------
// Parsing: tolerant JSON, nested traversal, @id resolution, type normalisation
// ---------------------------------------------------------------------------

export interface JsonLdNode {
  node: JsonLdObject;
  /** Normalised types (`https://schema.org/Product`, `schema:Product` → `Product`). */
  types: string[];
  /** Property this node was found under (null for top-level / @graph nodes). */
  parentProp: string | null;
  /** Normalised types of the enclosing typed node, if any. */
  parentTypes: string[];
}

export interface JsonLdParseError {
  /** Index of the script block (0-based). */
  index: number;
  message: string;
  /** True when a lenient repair (e.g. trailing commas) recovered the data. */
  recovered: boolean;
}

export interface JsonLdParseResult {
  nodes: JsonLdNode[];
  errors: JsonLdParseError[];
  /** Indexes of script blocks that were empty (after stripping wrappers). */
  empty?: number[];
  /** Follow `{ "@id": ... }` references to the node defined elsewhere on the page. */
  resolve: (value: unknown) => unknown;
}

export function normalizeSchemaType(type: string): string {
  return type
    .trim()
    .replace(/^https?:\/\/(?:www\.)?schema\.org\//i, "")
    .replace(/^schema:/i, "");
}

function rawTypes(obj: Record<string, unknown>): string[] {
  const t = obj["@type"];
  if (typeof t === "string") return t.trim() ? [normalizeSchemaType(t)] : [];
  if (Array.isArray(t)) {
    return t.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map(normalizeSchemaType);
  }
  return [];
}

/** Strip wrappers some CMSs put inside the script element. */
function stripWrappers(raw: string): string {
  return raw
    .replace(/^\uFEFF/, "")
    .trim()
    .replace(/^\/\*\s*<!\[CDATA\[\s*\*\//, "")
    .replace(/\/\*\s*\]\]>\s*\*\/$/, "")
    .replace(/^\/\/\s*<!\[CDATA\[/, "")
    .replace(/\/\/\s*\]\]>$/, "")
    .replace(/^<!\[CDATA\[/, "")
    .replace(/\]\]>$/, "")
    .trim()
    .replace(/^<!--/, "")
    .replace(/-->$/, "")
    .trim();
}

/** String-aware repair: drop trailing commas, escape raw control chars inside strings. */
function lenientRepair(src: string): string {
  let out = "";
  let inString = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inString) {
      if (ch === "\\") {
        out += ch + (src[i + 1] ?? "");
        i += 1;
        continue;
      }
      if (ch === '"') inString = false;
      if (ch === "\n") out += "\\n";
      else if (ch === "\r") out += "\\r";
      else if (ch === "\t") out += "\\t";
      else out += ch;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === ",") {
      let j = i + 1;
      while (j < src.length && /\s/.test(src[j])) j += 1;
      if (src[j] === "}" || src[j] === "]") continue;
    }
    out += ch;
  }
  return out;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function isReference(v: Record<string, unknown>): boolean {
  const keys = Object.keys(v);
  return keys.length === 1 && keys[0] === "@id" && typeof v["@id"] === "string";
}

/**
 * Properties whose values are *context* for the enclosing node (who wrote it,
 * who sells it…) rather than a standalone rich-result entity. Typed nodes found
 * only under these aren't validated (e.g. an Organization `publisher`).
 */
const REFERENCE_PROPS = new Set([
  "author", "creator", "publisher", "provider", "organizer", "performer", "hiringOrganization", "brand",
  "manufacturer", "seller", "offeredBy", "itemReviewed", "worksFor", "parentOrganization", "subOrganization",
  "memberOf", "member", "employee", "founder", "sponsor", "funder", "contributor", "editor", "producer",
  "director", "actor", "translator", "copyrightHolder", "accountablePerson", "isPartOf", "sourceOrganization",
  "affiliation", "alumniOf", "location", "contentLocation", "about", "mentions", "citation", "subjectOf",
  "isBasedOn", "itemOffered", "isVariantOf", "isRelatedTo", "isSimilarTo", "owns", "department",
  "containedInPlace", "areaServed", "broker", "mainEntityOfPage", "includedInDataCatalog", "recipient",
]);

export function parseJsonLdScripts(rawScripts: string[]): JsonLdParseResult {
  const roots: unknown[] = [];
  const errors: JsonLdParseError[] = [];
  const empty: number[] = [];

  rawScripts.forEach((script, index) => {
    const cleaned = stripWrappers(script ?? "");
    if (!cleaned) {
      empty.push(index);
      return;
    }
    try {
      roots.push(JSON.parse(cleaned));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      try {
        roots.push(JSON.parse(lenientRepair(cleaned)));
        errors.push({ index, message, recovered: true });
      } catch {
        errors.push({ index, message, recovered: false });
      }
    }
  });

  // Pass 1: index every node definition by @id (merging repeated definitions).
  const byId = new Map<string, JsonLdObject>();
  const seen = new Set<unknown>();
  const indexIds = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(indexIds);
      return;
    }
    if (!isRecord(value) || seen.has(value)) return;
    seen.add(value);
    const id = value["@id"];
    if (typeof id === "string" && !isReference(value)) {
      const prev = byId.get(id);
      byId.set(id, prev ? ({ ...prev, ...value, "@type": prev["@type"] ?? value["@type"] } as JsonLdObject) : (value as JsonLdObject));
    }
    for (const [k, v] of Object.entries(value)) if (k !== "@context") indexIds(v);
  };
  roots.forEach(indexIds);

  // A node with an @id resolves to the (merged) definition of that @id.
  const canonical = (value: Record<string, unknown>): Record<string, unknown> => {
    const id = value["@id"];
    return typeof id === "string" && byId.has(id) ? (byId.get(id) as Record<string, unknown>) : value;
  };
  const resolveOne = (value: unknown): unknown => (isRecord(value) ? canonical(value) : value);

  // Pass 2: breadth-first walk so top-level / @graph nodes are recorded with
  // their top-level context before any nested occurrence.
  const nodes: JsonLdNode[] = [];
  const recorded = new Set<unknown>();
  const walked = new Set<unknown>();
  type QueueItem = { value: unknown; parentProp: string | null; parentTypes: string[] };
  const queue: QueueItem[] = [];
  const enqueueRoot = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(enqueueRoot);
      return;
    }
    if (isRecord(value) && Array.isArray(value["@graph"]) && rawTypes(value).length === 0) {
      (value["@graph"] as unknown[]).forEach(enqueueRoot);
      return;
    }
    queue.push({ value, parentProp: null, parentTypes: [] });
  };
  roots.forEach(enqueueRoot);

  while (queue.length > 0) {
    const { value, parentProp, parentTypes } = queue.shift() as QueueItem;
    if (Array.isArray(value)) {
      for (const v of value) queue.push({ value: v, parentProp, parentTypes });
      continue;
    }
    if (!isRecord(value) || isReference(value)) continue;
    const node = canonical(value);
    if (walked.has(node)) continue;
    walked.add(node);

    const types = rawTypes(node);
    if (types.length > 0 && !recorded.has(node)) {
      recorded.add(node);
      nodes.push({ node: node as JsonLdObject, types, parentProp, parentTypes });
    }
    const childParentTypes = types.length > 0 ? types : parentTypes;
    for (const [k, v] of Object.entries(node)) {
      if (k === "@context" || k === "@type" || k === "@id") continue;
      queue.push({ value: v, parentProp: k === "@graph" ? parentProp : k, parentTypes: childParentTypes });
    }
  }

  return { nodes, errors, empty, resolve: resolveOne };
}

/** All typed JSON-LD nodes on the page (top-level, @graph and nested). */
export function parseJsonLd(rawScripts: string[]): JsonLdObject[] {
  return parseJsonLdScripts(rawScripts).nodes.map((n) => n.node);
}

export function hasType(obj: JsonLdObject, type: string): boolean {
  return rawTypes(obj).includes(type);
}

// ---------------------------------------------------------------------------
// Microdata / RDFa presence + type detection
// ---------------------------------------------------------------------------

const SCHEMA_IRI = /^https?:\/\/(?:www\.)?schema\.org\//i;

export function extractMicrodataTypes($: CheerioAPI): string[] {
  const out: string[] = [];
  $("[itemscope][itemtype]").each((_, el) => {
    const raw = $(el).attr("itemtype") ?? "";
    for (const t of raw.split(/\s+/)) {
      if (SCHEMA_IRI.test(t)) out.push(normalizeSchemaType(t));
    }
  });
  return out;
}

export function extractRdfaTypes($: CheerioAPI): string[] {
  const out: string[] = [];
  $("[typeof]").each((_, el) => {
    const $el = $(el);
    const vocab = $el.closest("[vocab]").attr("vocab") ?? "";
    const schemaVocab = SCHEMA_IRI.test(vocab);
    for (const t of ($el.attr("typeof") ?? "").split(/\s+/)) {
      if (!t) continue;
      if (SCHEMA_IRI.test(t) || /^schema:/i.test(t)) out.push(normalizeSchemaType(t));
      else if (schemaVocab && !t.includes(":")) out.push(t);
    }
  });
  return out;
}

/** Unique schema.org types from JSON-LD, Microdata and RDFa (in that order). */
export function collectStructuredDataTypes(rawScripts: string[], $?: CheerioAPI): string[] {
  const all = parseJsonLdScripts(rawScripts).nodes.flatMap((n) => n.types);
  if ($) all.push(...extractMicrodataTypes($), ...extractRdfaTypes($));
  return [...new Set(all.filter((t) => t.length > 0))];
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type Resolver = (value: unknown) => unknown;
const identity: Resolver = (v) => v;

function makeIssue(code: string, severity: Issue["severity"], message: string, recommendation: string): Issue {
  return { code, severity, message, recommendation };
}

function isPresent(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.some(isPresent);
  if (typeof value === "object") return Object.keys(value as object).length > 0;
  return true;
}

function asList(value: unknown, resolve: Resolver): unknown[] {
  if (value === undefined || value === null) return [];
  return (Array.isArray(value) ? value : [value]).map(resolve);
}

/** Values at a dotted path, following arrays and @id references. */
function getPath(obj: unknown, path: string, resolve: Resolver): unknown[] {
  let current: unknown[] = [resolve(obj)];
  for (const key of path.split(".")) {
    const next: unknown[] = [];
    for (const c of current) {
      if (!isRecord(c)) continue;
      next.push(...asList(c[key], resolve));
    }
    current = next;
  }
  return current;
}

const hasPath = (obj: unknown, path: string, resolve: Resolver) => getPath(obj, path, resolve).some(isPresent);
const hasAny = (obj: unknown, paths: string[], resolve: Resolver) => paths.some((p) => hasPath(obj, p, resolve));

function nodeTypes(value: unknown): string[] {
  return isRecord(value) ? rawTypes(value) : [];
}

const DOCS = "https://developers.google.com/search/docs/appearance/structured-data";

// ---------------------------------------------------------------------------
// Data-driven required-property rules
// ---------------------------------------------------------------------------

interface Requirement {
  code: string;
  /** Satisfied if any of these dotted paths has a value. */
  anyOf: string[];
  message: string;
  recommendation: string;
  severity?: "medium" | "low";
  /** Skip the requirement when this returns false. */
  when?: (node: JsonLdObject, resolve: Resolver) => boolean;
}

interface TypeRule {
  label: string;
  doc: string;
  matches: (types: string[]) => boolean;
  required: Requirement[];
  /** Recommended properties reported together as one low issue. */
  recommended?: { code: string; props: Array<{ label: string; anyOf: string[] }> };
}

const req = (code: string, anyOf: string[], what: string, label: string, extra: Partial<Requirement> = {}): Requirement => ({
  code,
  anyOf,
  message: `${label} structured data is missing ${what}, required by Google for this rich result.`,
  recommendation: `Add ${what} to the ${label} markup.`,
  ...extra,
});

const EVENT_TYPES = new Set([
  "Event", "BusinessEvent", "ChildrensEvent", "ComedyEvent", "DanceEvent", "DeliveryEvent", "EducationEvent",
  "ExhibitionEvent", "Festival", "FoodEvent", "Hackathon", "LiteraryEvent", "MusicEvent", "PublicationEvent",
  "SaleEvent", "ScreeningEvent", "SocialEvent", "SportsEvent", "TheaterEvent", "VisualArtsEvent",
]);

const TYPE_RULES: TypeRule[] = [
  {
    // https://developers.google.com/search/docs/appearance/structured-data/event
    label: "Event",
    doc: `${DOCS}/event`,
    matches: (t) => t.some((x) => EVENT_TYPES.has(x)),
    required: [
      req("SCHEMA_EVENT_MISSING_NAME", ["name"], "`name`", "Event"),
      req("SCHEMA_EVENT_MISSING_START_DATE", ["startDate"], "`startDate` (ISO 8601)", "Event"),
      req("SCHEMA_EVENT_MISSING_LOCATION", ["location"], "`location` (a Place with an address)", "Event"),
    ],
  },
  {
    // https://developers.google.com/search/docs/appearance/structured-data/recipe
    label: "Recipe",
    doc: `${DOCS}/recipe`,
    matches: (t) => t.includes("Recipe"),
    required: [
      req("SCHEMA_RECIPE_MISSING_NAME", ["name"], "`name`", "Recipe"),
      req("SCHEMA_RECIPE_MISSING_IMAGE", ["image"], "`image`", "Recipe"),
    ],
  },
  {
    // https://developers.google.com/search/docs/appearance/structured-data/video (description not required since 2023)
    label: "VideoObject",
    doc: `${DOCS}/video`,
    matches: (t) => t.includes("VideoObject"),
    required: [
      req("SCHEMA_VIDEO_MISSING_NAME", ["name"], "`name`", "VideoObject"),
      req("SCHEMA_VIDEO_MISSING_THUMBNAIL_URL", ["thumbnailUrl"], "`thumbnailUrl`", "VideoObject"),
      req("SCHEMA_VIDEO_MISSING_UPLOAD_DATE", ["uploadDate"], "`uploadDate` (ISO 8601 with timezone)", "VideoObject"),
    ],
  },
  {
    // https://developers.google.com/search/docs/appearance/structured-data/job-posting
    label: "JobPosting",
    doc: `${DOCS}/job-posting`,
    matches: (t) => t.includes("JobPosting"),
    required: [
      req("SCHEMA_JOBPOSTING_MISSING_TITLE", ["title"], "`title`", "JobPosting"),
      req("SCHEMA_JOBPOSTING_MISSING_DESCRIPTION", ["description"], "`description`", "JobPosting"),
      req("SCHEMA_JOBPOSTING_MISSING_DATE_POSTED", ["datePosted"], "`datePosted`", "JobPosting"),
      req("SCHEMA_JOBPOSTING_MISSING_HIRING_ORG", ["hiringOrganization"], "`hiringOrganization`", "JobPosting"),
      req("SCHEMA_JOBPOSTING_MISSING_JOB_LOCATION", ["jobLocation"], "`jobLocation`", "JobPosting", {
        // Fully remote: applicantLocationRequirements + jobLocationType TELECOMMUTE replaces jobLocation.
        when: (n, r) =>
          !(
            hasPath(n, "applicantLocationRequirements", r) &&
            getPath(n, "jobLocationType", r).some((v) => typeof v === "string" && /TELECOMMUTE/i.test(v))
          ),
      }),
    ],
  },
  {
    // https://developers.google.com/search/docs/appearance/structured-data/software-app
    label: "SoftwareApplication",
    doc: `${DOCS}/software-app`,
    matches: (t) => t.some((x) => x === "SoftwareApplication" || x === "MobileApplication" || x === "WebApplication"),
    required: [
      req("SCHEMA_SOFTWARE_APP_MISSING_NAME", ["name"], "`name`", "SoftwareApplication"),
      req("SCHEMA_SOFTWARE_APP_MISSING_PRICE", ["offers.price", "offers.priceSpecification.price"], "`offers.price` (use 0 if free)", "SoftwareApplication"),
      req("SCHEMA_SOFTWARE_APP_MISSING_RATING_OR_REVIEW", ["aggregateRating", "review"], "`aggregateRating` or `review`", "SoftwareApplication"),
    ],
  },
  {
    // https://developers.google.com/search/docs/appearance/structured-data/profile-page
    label: "ProfilePage",
    doc: `${DOCS}/profile-page`,
    matches: (t) => t.includes("ProfilePage"),
    required: [
      req("SCHEMA_PROFILEPAGE_MISSING_MAIN_ENTITY", ["mainEntity"], "`mainEntity` (the Person or Organization)", "ProfilePage"),
      req("SCHEMA_PROFILEPAGE_MAIN_ENTITY_MISSING_NAME", ["mainEntity.name", "mainEntity.alternateName"], "`mainEntity.name` or `mainEntity.alternateName`", "ProfilePage", {
        when: (n, r) => hasPath(n, "mainEntity", r),
      }),
    ],
  },
  {
    // https://developers.google.com/search/docs/appearance/site-names (WebSite name/url, home page only)
    label: "WebSite",
    doc: "https://developers.google.com/search/docs/appearance/site-names",
    matches: (t) => t.includes("WebSite"),
    required: [
      req("SCHEMA_WEBSITE_MISSING_NAME", ["name"], "`name`", "WebSite", {
        severity: "low",
        message: "WebSite structured data is missing `name` — Google's site-name feature reads it from the home page.",
      }),
      req("SCHEMA_WEBSITE_MISSING_URL", ["url"], "`url`", "WebSite", {
        severity: "low",
        message: "WebSite structured data is missing `url` — Google's site-name feature reads it from the home page.",
      }),
    ],
  },
  {
    // https://developers.google.com/search/docs/appearance/structured-data/dataset (Dataset Search only since Nov 2025)
    label: "Dataset",
    doc: `${DOCS}/dataset`,
    matches: (t) => t.includes("Dataset"),
    required: [
      req("SCHEMA_DATASET_MISSING_NAME", ["name"], "`name`", "Dataset"),
      req("SCHEMA_DATASET_MISSING_DESCRIPTION", ["description"], "`description` (50–5000 characters)", "Dataset"),
    ],
  },
  {
    // https://developers.google.com/search/docs/appearance/structured-data/discussion-forum
    label: "DiscussionForumPosting",
    doc: `${DOCS}/discussion-forum`,
    matches: (t) => t.includes("DiscussionForumPosting") || t.includes("SocialMediaPosting"),
    required: [
      req("SCHEMA_FORUM_POST_MISSING_AUTHOR", ["author.name"], "`author` with `author.name`", "DiscussionForumPosting"),
      req("SCHEMA_FORUM_POST_MISSING_DATE_PUBLISHED", ["datePublished"], "`datePublished`", "DiscussionForumPosting"),
      req("SCHEMA_FORUM_POST_MISSING_CONTENT", ["text", "image", "video", "url"], "one of `text`, `image` or `video`", "DiscussionForumPosting"),
    ],
  },
  {
    // https://developers.google.com/search/docs/appearance/structured-data/course (Course list)
    label: "Course",
    doc: `${DOCS}/course`,
    matches: (t) => t.includes("Course"),
    required: [
      req("SCHEMA_COURSE_MISSING_NAME", ["name"], "`name`", "Course"),
      req("SCHEMA_COURSE_MISSING_DESCRIPTION", ["description"], "`description`", "Course"),
    ],
  },
];

function applyTypeRule(rule: TypeRule, node: JsonLdObject, resolve: Resolver): Issue[] {
  const issues: Issue[] = [];
  for (const r of rule.required) {
    if (r.when && !r.when(node, resolve)) continue;
    if (hasAny(node, r.anyOf, resolve)) continue;
    issues.push(makeIssue(r.code, r.severity ?? "medium", r.message, `${r.recommendation} See ${rule.doc}`));
  }
  if (rule.recommended) {
    const missing = rule.recommended.props.filter((p) => !hasAny(node, p.anyOf, resolve)).map((p) => p.label);
    if (missing.length > 0) {
      issues.push(makeIssue(rule.recommended.code, "low",
        `${rule.label} structured data is missing recommended properties: ${missing.join(", ")}.`,
        `Add ${missing.join(", ")} where available. See ${rule.doc}`));
    }
  }
  return issues;
}

// ---------------------------------------------------------------------------
// Type-specific validators
// ---------------------------------------------------------------------------

/**
 * Product snippets: `name` + one of offers / review / aggregateRating.
 * Merchant listings additionally require `image` and `offers` (Offer price + currency).
 * https://developers.google.com/search/docs/appearance/structured-data/product-snippet
 * https://developers.google.com/search/docs/appearance/structured-data/merchant-listing
 */
export function validateProduct(obj: JsonLdObject, resolve: Resolver = identity): Issue[] {
  const issues: Issue[] = [];
  if (!isPresent(obj.name)) {
    issues.push(makeIssue("SCHEMA_PRODUCT_MISSING_NAME", "medium",
      "Product structured data is missing the required `name`.",
      "Add a `name` property to the Product markup."));
  }
  if (!hasAny(obj, ["offers", "review", "aggregateRating"], resolve)) {
    issues.push(makeIssue("SCHEMA_PRODUCT_MISSING_OFFER_REVIEW_OR_RATING", "medium",
      "Product structured data needs at least one of `offers`, `review` or `aggregateRating` to be eligible for product rich results.",
      "Add `offers` (price + priceCurrency) for products you sell, or `review` / `aggregateRating` for product reviews."));
  }
  if (!isPresent(obj.image)) {
    issues.push(makeIssue("SCHEMA_PRODUCT_MISSING_IMAGE", "low",
      "Product structured data has no `image` — required for merchant listings (shopping results), recommended for product snippets.",
      "Add at least one crawlable product `image` URL."));
  }

  for (const o of asList(obj.offers, resolve)) {
    if (!isRecord(o)) continue;
    const isAggregate = nodeTypes(o).includes("AggregateOffer");
    const hasPrice = isAggregate
      ? hasPath(o, "lowPrice", resolve)
      : hasAny(o, ["price", "priceSpecification.price"], resolve);
    if (!hasPrice) {
      issues.push(makeIssue("SCHEMA_PRODUCT_OFFERS_MISSING_PRICE", "medium",
        isAggregate
          ? "Product AggregateOffer is missing `lowPrice`."
          : "Product offer is missing `price` (or `priceSpecification.price`).",
        isAggregate ? "Add `lowPrice` (and `highPrice`) to the AggregateOffer." : "Add a numeric `price` to the Offer."));
      break;
    }
    if (!hasAny(o, ["priceCurrency", "priceSpecification.priceCurrency"], resolve)) {
      issues.push(makeIssue("SCHEMA_PRODUCT_OFFERS_MISSING_CURRENCY", "medium",
        "Product offer is missing `priceCurrency` — required for merchant listings and AggregateOffer.",
        "Add `priceCurrency` (ISO 4217 code, e.g. USD)."));
      break;
    }
  }
  return issues;
}

function isValidDate(value: unknown): boolean {
  return typeof value === "string" && !Number.isNaN(Date.parse(value.trim()));
}

/**
 * Article / NewsArticle / BlogPosting have no required properties; these are
 * the recommended ones that matter most (authorship + dates).
 * https://developers.google.com/search/docs/appearance/structured-data/article
 */
export function validateArticle(obj: JsonLdObject, resolve: Resolver = identity): Issue[] {
  const issues: Issue[] = [];
  const authors = asList(obj.author, resolve);
  if (!authors.some(isPresent)) {
    issues.push(makeIssue("SCHEMA_ARTICLE_MISSING_AUTHOR", "low",
      "Article structured data has no `author` (recommended by Google; helps search engines and AI answers attribute the content).",
      "Add `author` as a Person or Organization with `name` and `url` (link to an author page or profile)."));
  } else {
    const incomplete = authors.some((a) => !isRecord(a) || !isPresent(a.name) || !(isPresent(a.url) || isPresent(a.sameAs)));
    if (incomplete) {
      issues.push(makeIssue("SCHEMA_ARTICLE_AUTHOR_INCOMPLETE", "low",
        "Article `author` should be a Person/Organization with `name` and `url` (or `sameAs`).",
        "Give each author a `name` and a `url` that identifies them (author page or profile)."));
    }
  }
  if (!isPresent(obj.datePublished)) {
    issues.push(makeIssue("SCHEMA_ARTICLE_MISSING_DATE_PUBLISHED", "low",
      "Article structured data has no `datePublished` (recommended).",
      "Add `datePublished` in ISO 8601 format with a timezone."));
  }
  if (!isPresent(obj.dateModified)) {
    issues.push(makeIssue("SCHEMA_ARTICLE_MISSING_DATE_MODIFIED", "low",
      "Article structured data has no `dateModified` (recommended).",
      "Add `dateModified` in ISO 8601 format with a timezone."));
  }
  const badDates = (["datePublished", "dateModified"] as const).filter((k) => isPresent(obj[k]) && !isValidDate(obj[k]));
  if (badDates.length > 0) {
    issues.push(makeIssue("SCHEMA_ARTICLE_INVALID_DATE", "low",
      `Article ${badDates.map((k) => `\`${k}\``).join(" and ")} is not a valid ISO 8601 date.`,
      "Use ISO 8601, e.g. 2026-01-31T08:00:00+00:00."));
  }
  return issues;
}

/**
 * FAQPage structure. FAQ rich results were limited to government/health sites
 * in Aug 2023 and stopped showing entirely on 2026-05-07, so these are low.
 * https://developers.google.com/search/updates (2026-05-08, 2026-06-15)
 */
export function validateFaq(obj: JsonLdObject, resolve: Resolver = identity): Issue[] {
  const questions = asList(obj.mainEntity, resolve).filter(isRecord);
  if (questions.length === 0) {
    return [makeIssue("SCHEMA_FAQ_NO_QUESTIONS", "low",
      "Invalid FAQPage markup: no `mainEntity` Question entries.",
      "Add Question objects in `mainEntity`, each with `name` and `acceptedAnswer.text`.")];
  }
  for (const q of questions) {
    const answers = asList(q.acceptedAnswer, resolve).filter(isRecord);
    if (!isPresent(q.name) || !answers.some((a) => isPresent(a.text))) {
      return [makeIssue("SCHEMA_FAQ_QUESTION_INCOMPLETE", "low",
        "Invalid FAQPage markup: one or more Question entries are missing `name` or `acceptedAnswer.text`.",
        "Each Question needs a non-empty `name` and an `acceptedAnswer` with non-empty `text`.")];
    }
  }
  return [];
}

/**
 * BreadcrumbList: every ListItem needs `position`, `name` (or a named `item`)
 * and `item` — except the last one, where Google uses the page URL.
 * https://developers.google.com/search/docs/appearance/structured-data/breadcrumb
 */
export function validateBreadcrumb(obj: JsonLdObject, resolve: Resolver = identity): Issue[] {
  const items = asList(obj.itemListElement, resolve).filter(isRecord);
  if (items.length === 0) {
    return [makeIssue("SCHEMA_BREADCRUMB_NO_ITEMS", "medium",
      "BreadcrumbList has no `itemListElement` entries.",
      "Add a non-empty `itemListElement` array of ListItem objects.")];
  }
  const positions = items.map((it) => Number(it.position)).filter((n) => Number.isFinite(n));
  const maxPos = positions.length > 0 ? Math.max(...positions) : NaN;
  for (let idx = 0; idx < items.length; idx += 1) {
    const it = items[idx];
    const isLast = Number.isFinite(maxPos) ? Number(it.position) === maxPos : idx === items.length - 1;
    const target = resolve(it.item);
    const hasName = isPresent(it.name) || (isRecord(target) && isPresent(target.name));
    if (!isPresent(it.position) || !hasName || (!isLast && !isPresent(it.item))) {
      return [makeIssue("SCHEMA_BREADCRUMB_ITEM_INCOMPLETE", "medium",
        "One or more breadcrumb items are missing `position`, `name`, or `item` (only the last item may omit `item`).",
        "Give each ListItem a numeric `position`, a `name`, and an `item` URL (optional on the final crumb).")];
    }
  }
  return [];
}

/**
 * Organization: no required properties; logo/url/sameAs (and name) recommended.
 * https://developers.google.com/search/docs/appearance/structured-data/organization
 * sameAs is left to ENTITY_ORG_SAMEAS_MISSING (homepage entity), so one gap isn't counted twice.
 */
export function validateOrganization(obj: JsonLdObject, resolve: Resolver = identity): Issue[] {
  const missing = [
    ["name", ["name"]],
    ["url", ["url"]],
    ["logo", ["logo"]],
  ].filter(([, paths]) => !hasAny(obj, paths as string[], resolve)).map(([label]) => label as string);
  if (missing.length === 0) return [];
  return [makeIssue("SCHEMA_ORG_RECOMMENDED_MISSING", "low",
    `Organization structured data is missing recommended properties: ${missing.join(", ")}.`,
    "Add them where available — they help Google (logo, knowledge panel) and AI systems identify the publisher. See https://developers.google.com/search/docs/appearance/structured-data/organization")];
}

/** schema.org LocalBusiness and its subtypes (Google: use the most specific one). */
const LOCAL_BUSINESS_TYPES = new Set([
  "LocalBusiness", "AnimalShelter", "ArchiveOrganization", "AutomotiveBusiness", "AutoBodyShop", "AutoDealer",
  "AutoPartsStore", "AutoRental", "AutoRepair", "AutoWash", "GasStation", "MotorcycleDealer", "MotorcycleRepair",
  "ChildCare", "Dentist", "DryCleaningOrLaundry", "EmergencyService", "FireStation", "Hospital", "PoliceStation",
  "EmploymentAgency", "EntertainmentBusiness", "AdultEntertainment", "AmusementPark", "ArtGallery", "Casino",
  "ComedyClub", "MovieTheater", "NightClub", "FinancialService", "AccountingService", "AutomatedTeller",
  "BankOrCreditUnion", "InsuranceAgency", "FoodEstablishment", "Bakery", "BarOrPub", "Brewery", "CafeOrCoffeeShop",
  "Distillery", "FastFoodRestaurant", "IceCreamShop", "Restaurant", "Winery", "GovernmentOffice", "PostOffice",
  "HealthAndBeautyBusiness", "BeautySalon", "DaySpa", "HairSalon", "HealthClub", "NailSalon", "TattooParlor",
  "HomeAndConstructionBusiness", "Electrician", "GeneralContractor", "HVACBusiness", "HousePainter", "Locksmith",
  "MovingCompany", "Plumber", "RoofingContractor", "InternetCafe", "LegalService", "Attorney", "Notary", "Library",
  "LodgingBusiness", "BedAndBreakfast", "Campground", "Hostel", "Hotel", "Motel", "Resort", "SkiResort",
  "VacationRental", "MedicalBusiness", "CommunityHealth", "Dermatology", "DietNutrition", "Emergency", "Geriatric",
  "Gynecologic", "MedicalClinic", "CovidTestingFacility", "Midwifery", "Nursing", "Obstetric", "Oncologic",
  "Optician", "Optometric", "Otolaryngologic", "Pediatric", "Pharmacy", "Physician", "IndividualPhysician",
  "PhysiciansOffice", "Physiotherapy", "PlasticSurgery", "Podiatric", "PrimaryCare", "Psychiatric", "PublicHealth",
  "ProfessionalService", "RadioStation", "RealEstateAgent", "RecyclingCenter", "SelfStorage", "ShoppingCenter",
  "SportsActivityLocation", "BowlingAlley", "ExerciseGym", "GolfCourse", "PublicSwimmingPool", "SportsClub",
  "StadiumOrArena", "TennisComplex", "Store", "BikeStore", "BookStore", "ClothingStore", "ComputerStore",
  "ConvenienceStore", "DepartmentStore", "ElectronicsStore", "Florist", "FurnitureStore", "GardenStore",
  "GroceryStore", "HardwareStore", "HobbyShop", "HomeGoodsStore", "JewelryStore", "LiquorStore",
  "MensClothingStore", "MobilePhoneStore", "MovieRentalStore", "MusicStore", "OfficeEquipmentStore", "OutletStore",
  "PawnShop", "PetStore", "ShoeStore", "SportingGoodsStore", "TireShop", "ToyStore", "WholesaleStore",
  "TelevisionStation", "TouristInformationCenter", "TravelAgency",
]);

export function isLocalBusinessType(type: string): boolean {
  return LOCAL_BUSINESS_TYPES.has(normalizeSchemaType(type));
}

/** schema.org Organization subtypes that aren't LocalBusiness (most common ones). */
const ORGANIZATION_TYPES = new Set([
  "Organization", "Corporation", "NGO", "OnlineStore", "OnlineBusiness", "NewsMediaOrganization",
  "EducationalOrganization", "CollegeOrUniversity", "School", "GovernmentOrganization", "MedicalOrganization",
  "NonprofitOrganization", "SportsOrganization", "SportsTeam", "PerformingGroup", "MusicGroup", "Airline",
  "Consortium", "FundingScheme", "LibrarySystem", "ResearchOrganization", "WorkersUnion", "PoliticalParty",
  "Project", "SearchRescueOrganization", "Cooperative",
]);

/**
 * LocalBusiness (and subtypes): `name` + `address` required.
 * https://developers.google.com/search/docs/appearance/structured-data/local-business
 */
export function validateLocalBusiness(obj: JsonLdObject, resolve: Resolver = identity): Issue[] {
  const issues: Issue[] = [];
  if (!isPresent(obj.name)) {
    issues.push(makeIssue("SCHEMA_LOCALBUSINESS_MISSING_NAME", "medium",
      "LocalBusiness structured data is missing the required `name`.",
      "Add the business `name`."));
  }
  if (!hasPath(obj, "address", resolve)) {
    issues.push(makeIssue("SCHEMA_LOCALBUSINESS_MISSING_ADDRESS", "medium",
      "LocalBusiness structured data is missing the required `address`.",
      "Add a PostalAddress with streetAddress, addressLocality, postalCode and addressCountry."));
  }
  const missing = [
    ["telephone", ["telephone"]],
    ["url", ["url"]],
    ["geo", ["geo"]],
    ["openingHoursSpecification", ["openingHoursSpecification", "openingHours"]],
  ].filter(([, paths]) => !hasAny(obj, paths as string[], resolve)).map(([label]) => label as string);
  if (missing.length > 0) {
    issues.push(makeIssue("SCHEMA_LOCALBUSINESS_RECOMMENDED_MISSING", "low",
      `LocalBusiness structured data is missing recommended properties: ${missing.join(", ")}.`,
      "Add them where available. See https://developers.google.com/search/docs/appearance/structured-data/local-business"));
  }
  return issues;
}

/**
 * Review / AggregateRating. When nested in the reviewed item (via `review` /
 * `aggregateRating`), `itemReviewed` must be omitted.
 * https://developers.google.com/search/docs/appearance/structured-data/review-snippet
 */
function validateReview(n: JsonLdNode, resolve: Resolver): Issue[] {
  const obj = n.node;
  const nested = n.parentProp === "review" || n.parentProp === "reviews";
  const issues: Issue[] = [];
  if (!hasPath(obj, "author", resolve)) {
    issues.push(makeIssue("SCHEMA_REVIEW_MISSING_AUTHOR", "medium",
      "Review structured data is missing the required `author`.",
      "Add `author` as a Person or Organization with a `name`."));
  }
  if (!hasPath(obj, "reviewRating.ratingValue", resolve)) {
    issues.push(makeIssue("SCHEMA_REVIEW_MISSING_RATING", "medium",
      "Review structured data is missing `reviewRating.ratingValue`.",
      "Add a `reviewRating` (Rating) with `ratingValue`."));
  }
  if (!nested && !hasPath(obj, "itemReviewed.name", resolve)) {
    issues.push(makeIssue("SCHEMA_REVIEW_MISSING_ITEM_REVIEWED", "medium",
      "Standalone Review structured data is missing `itemReviewed` (with a `name`).",
      "Add `itemReviewed` naming the reviewed item, or nest the Review in that item's `review` property."));
  }
  return issues;
}

function validateAggregateRating(n: JsonLdNode, resolve: Resolver): Issue[] {
  const obj = n.node;
  const nested = n.parentProp === "aggregateRating";
  const issues: Issue[] = [];
  if (!hasPath(obj, "ratingValue", resolve)) {
    issues.push(makeIssue("SCHEMA_AGGREGATE_RATING_MISSING_VALUE", "medium",
      "AggregateRating is missing the required `ratingValue`.",
      "Add `ratingValue`."));
  }
  if (!hasAny(obj, ["ratingCount", "reviewCount"], resolve)) {
    issues.push(makeIssue("SCHEMA_AGGREGATE_RATING_MISSING_COUNT", "medium",
      "AggregateRating needs `ratingCount` or `reviewCount`.",
      "Add `ratingCount` (or `reviewCount`)."));
  }
  const employer = n.types.includes("EmployerAggregateRating");
  if ((!nested || employer) && !hasPath(obj, "itemReviewed.name", resolve)) {
    issues.push(makeIssue("SCHEMA_AGGREGATE_RATING_MISSING_ITEM_REVIEWED", "medium",
      "Standalone AggregateRating is missing `itemReviewed` (with a `name`).",
      "Add `itemReviewed`, or nest the rating in the rated item's `aggregateRating` property."));
  }
  return issues;
}

/**
 * QAPage: mainEntity Question with name, answerCount and an accepted or
 * suggested answer (each Answer with text).
 * https://developers.google.com/search/docs/appearance/structured-data/qapage
 */
function validateQaPage(obj: JsonLdObject, resolve: Resolver): Issue[] {
  const questions = asList(obj.mainEntity, resolve).filter(isRecord);
  if (questions.length === 0) {
    return [makeIssue("SCHEMA_QAPAGE_MISSING_QUESTION", "medium",
      "QAPage structured data has no `mainEntity` Question.",
      "Add the Question as `mainEntity`.")];
  }
  const q = questions[0];
  const answers = [...asList(q.acceptedAnswer, resolve), ...asList(q.suggestedAnswer, resolve)].filter(isRecord);
  if (!isPresent(q.name) || !isPresent(q.answerCount) || answers.length === 0 || answers.some((a) => !isPresent(a.text))) {
    return [makeIssue("SCHEMA_QAPAGE_QUESTION_INCOMPLETE", "medium",
      "QAPage Question is missing `name`, `answerCount`, or an `acceptedAnswer`/`suggestedAnswer` with `text`.",
      "Add the missing properties. See https://developers.google.com/search/docs/appearance/structured-data/qapage")];
  }
  return [];
}

/**
 * Event location must be a physical Place with an address; online-only events
 * aren't eligible since 2025-06-05.
 * https://developers.google.com/search/docs/appearance/structured-data/event
 */
function validateEventLocation(obj: JsonLdObject, resolve: Resolver): Issue[] {
  const locations = asList(obj.location, resolve).filter(isRecord);
  if (locations.length === 0) return [];
  const physical = locations.filter((l) => !nodeTypes(l).includes("VirtualLocation"));
  const onlineMode = getPath(obj, "eventAttendanceMode", resolve).some(
    (v) => typeof v === "string" && /OnlineEventAttendanceMode$/.test(v),
  );
  if (physical.length === 0 || onlineMode) {
    return [makeIssue("SCHEMA_EVENT_ONLINE_NOT_ELIGIBLE", "low",
      "Event is online-only — Google stopped showing event rich results for online events (June 2025).",
      "No action needed unless the event also has a physical venue; then add it as a Place with an address.")];
  }
  if (!physical.some((l) => isPresent(l.address))) {
    return [makeIssue("SCHEMA_EVENT_LOCATION_MISSING_ADDRESS", "medium",
      "Event `location` has no `address` — required by Google.",
      "Add `location.address` (PostalAddress) for the venue.")];
  }
  return [];
}

// ---------------------------------------------------------------------------
// Retired rich-result features (markup is harmless, but no rich result)
// https://developers.google.com/search/blog/2025/06/simplifying-search-results
// https://developers.google.com/search/blog/2025/11/update-on-our-efforts
// https://developers.google.com/search/blog/2024/10/sitelinks-search-box
// https://developers.google.com/search/blog/2023/08/howto-faq-changes
// https://developers.google.com/search/updates
// ---------------------------------------------------------------------------

const VEHICLE_TYPES = new Set(["Vehicle", "Car", "Motorcycle", "BusOrCoach", "MotorizedBicycle"]);

function deprecatedFeature(n: JsonLdNode, resolve: Resolver): string | null {
  const t = n.types;
  const node = n.node;
  if (t.includes("FAQPage")) return "FAQ (FAQPage; no longer shown since May 2026)";
  if (t.includes("HowTo")) return "HowTo (removed Sept 2023)";
  if (t.includes("SpecialAnnouncement")) return "Special announcement (deprecated July 31, 2025)";
  if (t.includes("Dataset")) return "Dataset (phased out of Google Search Nov 2025; still used by Google Dataset Search)";
  if (t.includes("ClaimReview")) return "Fact check (ClaimReview; being phased out of Search, still used by Fact Check Explorer)";
  if (t.includes("Occupation") || t.includes("OccupationAggregationByEmployer")) return "Estimated salary (removed 2025)";
  if (t.includes("VideoObject") && t.includes("LearningResource")) return "Learning video (removed 2025; plain VideoObject still eligible)";
  if (t.some((x) => VEHICLE_TYPES.has(x)) && !t.includes("Product")) return "Vehicle listing (removed 2025)";
  if (t.includes("Course") && hasPath(node, "hasCourseInstance", resolve)) {
    return "Course info (removed 2025; Course list carousel still uses name/description/provider)";
  }
  if (t.includes("Quiz")) {
    const flashcard = getPath(node, "hasPart.eduQuestionType", resolve).some(
      (v) => typeof v === "string" && /flashcard/i.test(v),
    );
    if (!flashcard) return "Practice problems (Quiz; removed Jan 2026 — Flashcard Education Q&A is still supported)";
  }
  if (t.includes("WebSite")) {
    const searchAction = asList(node.potentialAction, resolve).some((a) => nodeTypes(a).includes("SearchAction"));
    if (searchAction) return "Sitelinks search box (WebSite SearchAction; removed Nov 2024 — WebSite name/url still used for site names)";
  }
  return null;
}

// ---------------------------------------------------------------------------
// Orchestrator
// ---------------------------------------------------------------------------

const ARTICLE_TYPES = new Set(["Article", "NewsArticle", "BlogPosting"]);

function validateNode(n: JsonLdNode, resolve: Resolver): Issue[] {
  const t = n.types;
  const node = n.node;
  const issues: Issue[] = [];

  if (t.includes("Review") || t.includes("CriticReview") || t.includes("UserReview")) {
    if (!t.includes("ClaimReview")) issues.push(...validateReview(n, resolve));
  }
  if (t.includes("AggregateRating") || t.includes("EmployerAggregateRating")) {
    issues.push(...validateAggregateRating(n, resolve));
  }
  if ((n.parentProp === "review" || n.parentProp === "aggregateRating") &&
      n.parentTypes.some((x) => LOCAL_BUSINESS_TYPES.has(x) || ORGANIZATION_TYPES.has(x))) {
    issues.push(makeIssue("SCHEMA_REVIEW_SELF_SERVING", "low",
      "Ratings/reviews are attached to a LocalBusiness or Organization — Google doesn't show review stars for businesses that control the reviews about themselves.",
      "Keep the markup only if the reviews are of another business; otherwise don't expect star ratings."));
  }

  // Context nodes (publisher, author, itemReviewed…) aren't standalone rich results.
  if (n.parentProp !== null && REFERENCE_PROPS.has(n.parentProp)) return issues;

  if (t.includes("Product") || t.includes("ProductModel")) {
    // Products listed on category/list pages aren't product-snippet candidates
    // (those are for single-product pages), so only check they're named.
    const inList = n.parentProp === "item" || n.parentProp === "itemListElement";
    const productIssues = validateProduct(node, resolve);
    issues.push(...(inList ? productIssues.filter((i) => i.code === "SCHEMA_PRODUCT_MISSING_NAME") : productIssues));
  }
  if (t.some((x) => ARTICLE_TYPES.has(x))) issues.push(...validateArticle(node, resolve));
  if (t.includes("FAQPage")) issues.push(...validateFaq(node, resolve));
  if (t.includes("QAPage")) issues.push(...validateQaPage(node, resolve));
  if (t.includes("BreadcrumbList")) issues.push(...validateBreadcrumb(node, resolve));
  if (t.some((x) => LOCAL_BUSINESS_TYPES.has(x))) {
    issues.push(...validateLocalBusiness(node, resolve));
  } else if (t.some((x) => ORGANIZATION_TYPES.has(x)) && n.parentProp === null) {
    issues.push(...validateOrganization(node, resolve));
  }
  for (const rule of TYPE_RULES) {
    if (!rule.matches(t)) continue;
    issues.push(...applyTypeRule(rule, node, resolve));
  }
  if (t.some((x) => EVENT_TYPES.has(x))) issues.push(...validateEventLocation(node, resolve));
  if (t.includes("VideoGame") && !t.includes("SoftwareApplication") && !t.includes("MobileApplication") && !t.includes("WebApplication")) {
    issues.push(makeIssue("SCHEMA_SOFTWARE_APP_VIDEOGAME_ONLY", "low",
      "`VideoGame` on its own isn't eligible for software-app rich results.",
      "Co-type it, e.g. \"@type\": [\"VideoGame\", \"MobileApplication\"]."));
  }
  return issues;
}

export interface JsonLdValidationOptions {
  /** Pre-parsed result (avoids parsing twice when the caller also needs types). */
  parsed?: JsonLdParseResult;
}

export function checkJsonLdValidation(rawScripts: string[], options: JsonLdValidationOptions = {}): Issue[] {
  const parsed = options.parsed ?? parseJsonLdScripts(rawScripts);
  const issues: Issue[] = [];

  for (const err of parsed.errors) {
    issues.push(makeIssue("JSONLD_PARSE_ERROR", "medium",
      `JSON-LD block #${err.index + 1} is not valid JSON (${err.message})${
        err.recovered ? " — recovered leniently for this audit, but search engines may ignore the whole block" : " — search engines will ignore it"
      }.`,
      "Fix the JSON syntax (trailing commas, unescaped quotes/newlines, missing commas) and re-test with the Rich Results Test or Schema Markup Validator."));
  }

  if (parsed.errors.length === 0 && (parsed.empty?.length ?? 0) > 0) {
    issues.push(makeIssue("JSONLD_PARSE_ERROR", "low",
      `JSON-LD block #${(parsed.empty as number[])[0] + 1} is empty.`,
      "Remove the empty script element or fill it with valid JSON-LD."));
  }

  const deprecated: string[] = [];
  for (const n of parsed.nodes) {
    issues.push(...validateNode(n, parsed.resolve));
    if (n.parentProp === null || !REFERENCE_PROPS.has(n.parentProp)) {
      const feature = deprecatedFeature(n, parsed.resolve);
      if (feature && !deprecated.includes(feature)) deprecated.push(feature);
    }
  }
  if (deprecated.length > 0) {
    issues.push(makeIssue("SCHEMA_DEPRECATED_RICH_RESULT", "info",
      `Structured data for retired Google rich-result features: ${deprecated.join("; ")}. It won't produce a rich result in Google Search.`,
      "No action required — the markup is harmless and can still help search engines and AI systems understand the page. Don't promise rich results from it."));
  }

  // One issue per code per page (the analyzer de-duplicates by code too).
  const seen = new Set<string>();
  return issues.filter((i) => (seen.has(i.code) ? false : (seen.add(i.code), true)));
}
