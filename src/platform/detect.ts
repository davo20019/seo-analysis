/**
 * Stack/platform detection from a handful of crawled pages.
 *
 * Pure and fast: plain string/regex search over headers and (possibly truncated)
 * HTML; no DOM parse. Each matched rule is a piece of evidence with a weight; a
 * platform's confidence combines its weights as independent signals
 * (1 - Π(1 - w)), plus a small bonus when the signal repeats across pages.
 */
import type { DetectedPlatform } from "../types.js";
import type { PlatformId } from "../issues/catalog.js";

export interface PlatformSample {
  url: string;
  /** Lower-cased header names. */
  headers: Record<string, string>;
  html: string;
}

/** Platform ids plus "cloudflare" (CDN only; never reported as the primary id). */
type Candidate = PlatformId | "cloudflare";

const STRONG = 0.9;
const MEDIUM = 0.6;
const WEAK = 0.4;

/** Signal kinds: "asset" signals can be cross-origin references (headless CMS images, etc.). */
type Kind = "generator" | "header" | "asset" | "inline" | "host" | "tracking";

interface Signal {
  id: Candidate;
  weight: number;
  evidence: string;
  kind: Kind;
}

/** CMS / site builders beat frameworks, which beat hosting. */
const TIER: Record<Candidate, number> = {
  wordpress: 3,
  woocommerce: 3,
  shopify: 3,
  drupal: 3,
  joomla: 3,
  webflow: 3,
  squarespace: 3,
  wix: 3,
  ghost: 3,
  framer: 3,
  hubspot: 3,
  magento: 3,
  bigcommerce: 3,
  nextjs: 2,
  nuxt: 2,
  astro: 2,
  gatsby: 2,
  hugo: 2,
  jekyll: 2,
  sveltekit: 2,
  remix: 2,
  angular: 2,
  vue: 2,
  "react-spa": 2,
  vercel: 1,
  netlify: 1,
  "cloudflare-pages": 1,
  cloudflare: 1,
};

/** Generic client-side markers: only meaningful when no other framework is found. */
const FALLBACK_FRAMEWORKS = new Set<Candidate>(["react-spa", "vue"]);

const HOSTING_ONLY_MAX_CONFIDENCE = 0.5;
const MAX_CONFIDENCE = 0.99;
const MAX_EVIDENCE = 8;
const PER_PAGE_BONUS = 0.02;
const MAX_PAGE_BONUS = 0.04;

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

const GENERATOR_RULES: Array<[RegExp, PlatformId]> = [
  [/^woocommerce\b/i, "woocommerce"],
  [/^wordpress\b/i, "wordpress"],
  [/^drupal\b/i, "drupal"],
  [/^joomla\b/i, "joomla"],
  [/^ghost\b/i, "ghost"],
  [/^hugo\b/i, "hugo"],
  [/^jekyll\b/i, "jekyll"],
  [/^gatsby\b/i, "gatsby"],
  [/^astro\b/i, "astro"],
  [/^wix\.com\b/i, "wix"],
  [/^squarespace\b/i, "squarespace"],
  [/^webflow\b/i, "webflow"],
  [/^framer\b/i, "framer"],
  [/^shopify\b/i, "shopify"],
  [/^hubspot\b/i, "hubspot"],
  [/^next\.?js\b/i, "nextjs"],
  [/^nuxt\b/i, "nuxt"],
  [/^sveltekit\b/i, "sveltekit"],
];

/** Patterns tested against attribute values (src/href/content/srcset/...) and CSS url(...). */
const ASSET_RULES: Array<[RegExp, Candidate, number, string]> = [
  [/\/wp-content\/plugins\/woocommerce\//i, "woocommerce", STRONG, "asset path /wp-content/plugins/woocommerce/"],
  [/\/wp-content\//i, "wordpress", MEDIUM, "asset path /wp-content/"],
  [/\/wp-includes\//i, "wordpress", MEDIUM, "asset path /wp-includes/"],
  [/\/_next\/static\//, "nextjs", MEDIUM, "asset path /_next/static/"],
  [/\/_nuxt\//, "nuxt", MEDIUM, "asset path /_nuxt/"],
  [/\bcdn\.shopify\.com\b/i, "shopify", MEDIUM, "asset path cdn.shopify.com"],
  [/\/_astro\//, "astro", MEDIUM, "asset path /_astro/"],
  [/\/sites\/default\/files\//i, "drupal", MEDIUM, "asset path /sites/default/files"],
  [/\bstatic\d*\.squarespace\.com\b/i, "squarespace", MEDIUM, "asset path static.squarespace.com"],
  [/\bsquarespace-cdn\.com\b/i, "squarespace", MEDIUM, "asset path squarespace-cdn.com"],
  [/\bstatic\.wixstatic\.com\b/i, "wix", MEDIUM, "asset path static.wixstatic.com"],
  [/\bparastorage\.com\b/i, "wix", MEDIUM, "asset path parastorage.com"],
  [/\b(?:assets|cdn\.prod|uploads-ssl)\.website-files\.com\b/i, "webflow", MEDIUM, "asset path website-files.com"],
  [/\bframerusercontent\.com\b/i, "framer", MEDIUM, "asset path framerusercontent.com"],
  [/\/media\/jui\//i, "joomla", MEDIUM, "asset path /media/jui/"],
  [/\/media\/system\/js\//i, "joomla", MEDIUM, "asset path /media/system/js/"],
  [/\/static\/version\d+\//i, "magento", MEDIUM, "asset path /static/version*/"],
  [/\/skin\/frontend\//i, "magento", MEDIUM, "asset path /skin/frontend/"],
  [/\bcdn\d*\.bigcommerce\.com\b/i, "bigcommerce", MEDIUM, "asset path cdn.bigcommerce.com"],
  [/\bhs-sites\.com\b/i, "hubspot", MEDIUM, "asset path hs-sites.com"],
];

/** Tracking-only scripts: a platform only when nothing else is found. */
const TRACKING_RULES: Array<[RegExp, Candidate, number, string]> = [
  [/\bjs\.hs-scripts\.com\b/i, "hubspot", WEAK, "script js.hs-scripts.com"],
];

/** Markers searched in the raw HTML (code identifiers / attributes, not prose). */
const INLINE_RULES: Array<[RegExp, Candidate, number, string]> = [
  [/\bid\s*=\s*["']?__NEXT_DATA__\b/, "nextjs", STRONG, "inline __NEXT_DATA__"],
  [/\bself\.__next_f\b/, "nextjs", STRONG, "inline self.__next_f"],
  [/\bid\s*=\s*["']__next["']/, "nextjs", WEAK, 'inline id="__next"'],
  [/\bwindow\.__NUXT__\b|\b__NUXT_DATA__\b/, "nuxt", STRONG, "inline __NUXT__"],
  [/\bid\s*=\s*["']__nuxt["']/, "nuxt", MEDIUM, 'inline id="__nuxt"'],
  [/\bng-version\s*=/, "angular", STRONG, "inline ng-version"],
  [/\bdata-reactroot\b/, "react-spa", WEAK, "inline data-reactroot"],
  [/\bdata-wf-(?:site|page)\s*=/, "webflow", STRONG, "inline data-wf-site"],
  [/\b__sveltekit_\w*|\bdata-sveltekit-[\w-]+/, "sveltekit", STRONG, "inline __sveltekit"],
  [/\b__remix(?:Context|Manifest)\b/, "remix", STRONG, "inline __remixContext"],
  [/\b__reactRouterContext\b/, "remix", MEDIUM, "inline __reactRouterContext"],
  [/\bid\s*=\s*["']___gatsby["']/, "gatsby", STRONG, 'inline id="___gatsby"'],
  [/\bdata-astro-cid-?\w*|<astro-island\b/, "astro", STRONG, "inline astro-island"],
  [/\bShopify\.theme\b|\bwindow\.Shopify\b/, "shopify", 0.8, "inline Shopify.theme"],
  [/\brel\s*=\s*["']https:\/\/api\.w\.org\/["']/, "wordpress", STRONG, "inline api.w.org link"],
  [/\bStatic\.SQUARESPACE_CONTEXT\b/, "squarespace", STRONG, "inline SQUARESPACE_CONTEXT"],
  [/\bdata-drupal-[\w-]+\s*=|\bdrupalSettings\b/, "drupal", MEDIUM, "inline drupalSettings"],
  [/\bjoomla-script-options\b/, "joomla", MEDIUM, "inline joomla-script-options"],
  [/\bdata-framer-[\w-]+/, "framer", MEDIUM, "inline data-framer"],
  [/\btext\/x-magento-init\b/, "magento", STRONG, "inline x-magento-init"],
  [/["']Magento_[A-Z]\w*\//, "magento", MEDIUM, "inline Magento_ module"],
  [/\bdata-v-app\b|\b__VUE__\b/, "vue", WEAK, "inline data-v-app"],
];

const BODY_WOOCOMMERCE = /<body\b[^>]*\bclass\s*=\s*["'][^"']*\bwoocommerce\b/i;
const META_TAG = /<meta\b[^>]*>/gi;
const ATTR_VALUE = /\b(?:src|href|content|srcset|data-src|action|poster)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
const CSS_URL = /\burl\(\s*["']?([^"')\s]+)/gi;

// ---------------------------------------------------------------------------
// Signal extraction
// ---------------------------------------------------------------------------

function attr(tag: string, name: string): string | undefined {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  return m ? (m[1] ?? m[2] ?? m[3]) : undefined;
}

function generatorSignals(html: string, out: Signal[]): void {
  for (const m of html.matchAll(META_TAG)) {
    const tag = m[0];
    if (!/generator/i.test(tag)) continue;
    if (attr(tag, "name")?.toLowerCase() !== "generator") continue;
    const content = attr(tag, "content")?.trim();
    if (!content) continue;
    for (const [re, id] of GENERATOR_RULES) {
      if (re.test(content)) {
        const shown = content.length > 40 ? `${content.slice(0, 40)}…` : content;
        out.push({ id, weight: STRONG, evidence: `meta generator "${shown}"`, kind: "generator" });
        break;
      }
    }
  }
}

function headerSignals(rawHeaders: Record<string, string>, out: Signal[]): void {
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawHeaders)) headers[k.toLowerCase()] = String(v ?? "");
  const names = Object.keys(headers).sort();
  const add = (id: Candidate, weight: number, evidence: string) =>
    out.push({ id, weight, evidence, kind: "header" });

  const shopifyHeader =
    names.find((n) => n.startsWith("x-shopify-")) ?? names.find((n) => n === "x-shopid");
  if (shopifyHeader) add("shopify", STRONG, `header ${shopifyHeader}`);

  const drupalHeader = names.find((n) => n === "x-drupal-cache" || n === "x-drupal-dynamic-cache");
  if (drupalHeader) add("drupal", STRONG, `header ${drupalHeader}`);
  if (/drupal/i.test(headers["x-generator"] ?? "")) add("drupal", STRONG, "header x-generator Drupal");

  if ("x-wix-request-id" in headers) add("wix", STRONG, "header x-wix-request-id");
  if ("x-ghost-cache-status" in headers) add("ghost", STRONG, "header x-ghost-cache-status");
  const magentoHeader = names.find((n) => n.startsWith("x-magento-"));
  if (magentoHeader) add("magento", MEDIUM, `header ${magentoHeader}`);

  if (/xmlrpc\.php/i.test(headers["x-pingback"] ?? "")) add("wordpress", MEDIUM, "header x-pingback xmlrpc.php");
  const link = headers["link"] ?? "";
  if (/wp-json/i.test(link) && /api\.w\.org/i.test(link)) add("wordpress", STRONG, "header link api.w.org");

  const poweredBy = headers["x-powered-by"] ?? "";
  if (/next\.js/i.test(poweredBy)) add("nextjs", MEDIUM, "header x-powered-by Next.js");
  if (/nuxt/i.test(poweredBy)) add("nuxt", MEDIUM, "header x-powered-by Nuxt");
  if (/w3 total cache|wp engine|wordpress/i.test(poweredBy)) {
    add("wordpress", MEDIUM, `header x-powered-by ${poweredBy.split("/")[0]!.trim().slice(0, 30)}`);
  }

  const server = headers["server"] ?? "";
  if (/vercel/i.test(server)) add("vercel", MEDIUM, "header server Vercel");
  if (/netlify/i.test(server)) add("netlify", MEDIUM, "header server Netlify");
  if (/cloudflare/i.test(server)) add("cloudflare", MEDIUM, "header server cloudflare");
  if (/squarespace/i.test(server)) add("squarespace", MEDIUM, "header server Squarespace");

  const vercelHeader = names.find((n) => n === "x-vercel-id" || n === "x-vercel-cache");
  if (vercelHeader) add("vercel", STRONG, `header ${vercelHeader}`);
  if ("x-nf-request-id" in headers) add("netlify", STRONG, "header x-nf-request-id");
  if ("cf-ray" in headers) add("cloudflare", STRONG, "header cf-ray");
}

function assetSignals(html: string, out: Signal[]): void {
  const values: string[] = [];
  for (const m of html.matchAll(ATTR_VALUE)) {
    const v = m[1] ?? m[2];
    if (v && (v.includes("/") || v.includes("."))) values.push(v);
  }
  for (const m of html.matchAll(CSS_URL)) values.push(m[1]!);
  if (values.length === 0) return;
  const joined = values.join("\n");
  for (const [re, id, weight, evidence] of ASSET_RULES) {
    if (re.test(joined)) out.push({ id, weight, evidence, kind: "asset" });
  }
  for (const [re, id, weight, evidence] of TRACKING_RULES) {
    if (re.test(joined)) out.push({ id, weight, evidence, kind: "tracking" });
  }
}

function inlineSignals(html: string, out: Signal[]): void {
  for (const [re, id, weight, evidence] of INLINE_RULES) {
    if (re.test(html)) out.push({ id, weight, evidence, kind: "inline" });
  }
  if (BODY_WOOCOMMERCE.test(html)) {
    out.push({ id: "woocommerce", weight: MEDIUM, evidence: "body class woocommerce", kind: "inline" });
  }
}

function hostSignals(url: string, out: Signal[]): void {
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return;
  }
  if (host.endsWith(".pages.dev")) {
    out.push({ id: "cloudflare-pages", weight: MEDIUM, evidence: "host *.pages.dev", kind: "host" });
  }
}

function sampleSignals(sample: PlatformSample): Signal[] {
  const out: Signal[] = [];
  const html = sample.html ?? "";
  generatorSignals(html, out);
  headerSignals(sample.headers ?? {}, out);
  assetSignals(html, out);
  inlineSignals(html, out);
  hostSignals(sample.url ?? "", out);
  return out;
}

// ---------------------------------------------------------------------------
// Scoring and selection
// ---------------------------------------------------------------------------

interface Aggregate {
  id: Candidate;
  /** Distinct evidence string -> strongest weight seen. */
  signals: Map<string, { weight: number; kind: Kind }>;
  pages: number;
  score: number;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function aggregate(samples: PlatformSample[]): Map<Candidate, Aggregate> {
  const byId = new Map<Candidate, Aggregate>();
  for (const sample of samples) {
    const seenThisPage = new Set<Candidate>();
    for (const s of sampleSignals(sample)) {
      let agg = byId.get(s.id);
      if (!agg) {
        agg = { id: s.id, signals: new Map(), pages: 0, score: 0 };
        byId.set(s.id, agg);
      }
      const prev = agg.signals.get(s.evidence);
      if (!prev || prev.weight < s.weight) agg.signals.set(s.evidence, { weight: s.weight, kind: s.kind });
      if (!seenThisPage.has(s.id)) {
        seenThisPage.add(s.id);
        agg.pages++;
      }
    }
  }
  for (const agg of byId.values()) {
    let miss = 1;
    for (const { weight } of agg.signals.values()) miss *= 1 - weight;
    const bonus = Math.min(MAX_PAGE_BONUS, PER_PAGE_BONUS * (agg.pages - 1));
    agg.score = Math.min(MAX_CONFIDENCE, 1 - miss + bonus);
  }
  return byId;
}

function onlyKinds(agg: Aggregate, kinds: Kind[]): boolean {
  for (const { kind } of agg.signals.values()) if (!kinds.includes(kind)) return false;
  return true;
}

/**
 * Effective tier for choosing the primary platform:
 * - a CMS seen only through asset URLs loses to a framework with a strong signal
 *   (headless setups: Next.js/Gatsby front end pulling images from WordPress/Shopify);
 * - a CMS seen only through a tracking script (HubSpot) ranks just above hosting;
 * - generic React/Vue markers rank below every other framework.
 */
function effectiveTier(agg: Aggregate, strongFramework: boolean): number {
  const tier = TIER[agg.id];
  if (tier === 3) {
    if (onlyKinds(agg, ["tracking"])) return 1.5;
    if (strongFramework && onlyKinds(agg, ["asset", "tracking"])) return 1.9;
  }
  if (FALLBACK_FRAMEWORKS.has(agg.id)) return 1.8;
  return tier;
}

function byEvidenceStrength(
  a: [string, { weight: number }],
  b: [string, { weight: number }],
): number {
  return b[1].weight - a[1].weight || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
}

export function detectPlatform(samples: PlatformSample[]): DetectedPlatform | null {
  if (!samples || samples.length === 0) return null;
  const byId = aggregate(samples);

  const all = [...byId.values()];
  const strongFramework = all.some(
    (a) => TIER[a.id] === 2 && !FALLBACK_FRAMEWORKS.has(a.id) && a.score >= 0.85,
  );
  const hasWoo = byId.has("woocommerce");

  const primaryCandidates = all.filter(
    (a) => a.id !== "cloudflare" && !(hasWoo && a.id === "wordpress"),
  );
  if (primaryCandidates.length === 0) return null;

  primaryCandidates.sort(
    (a, b) =>
      effectiveTier(b, strongFramework) - effectiveTier(a, strongFramework) ||
      b.score - a.score ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  const chosen = primaryCandidates[0]!;
  const chosenTier = effectiveTier(chosen, strongFramework);

  let confidence = chosen.score;
  if (TIER[chosen.id] === 1) confidence = Math.min(confidence, HOSTING_ONLY_MAX_CONFIDENCE);
  confidence = round2(Math.min(MAX_CONFIDENCE, confidence));

  const evidence = [...chosen.signals.entries()]
    .sort(byEvidenceStrength)
    .slice(0, MAX_EVIDENCE)
    .map(([e]) => e);

  const chosenIsRealFramework = chosenTier >= 2;
  const also = all
    .map((a) => a.id)
    .filter((id) => id !== chosen.id)
    // Generic React/Vue markers are noise once a real framework/CMS is chosen.
    .filter((id) => !(FALLBACK_FRAMEWORKS.has(id) && chosenIsRealFramework))
    .sort();

  const result: DetectedPlatform = { id: chosen.id as PlatformId, confidence, evidence };
  if (also.length > 0) result.alsoDetected = also;
  return result;
}
