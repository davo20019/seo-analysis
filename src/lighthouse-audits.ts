// Lighthouse audit id → seo-audit issue code, with the catalog text for each.
// Failing performance audits with an entry here get their own code (so the
// same problem groups across pages and carries a stack-specific fix); any
// other failing audit falls back to one code per Lighthouse category.

import type { PlatformId } from "./issues/catalog.js";

export type LighthouseCategory = "performance" | "accessibility" | "best-practices" | "seo";

export interface LighthouseAuditMapping {
  audit: string;
  code: string;
  title: string;
  why: string;
  fix: string;
  platformFixes?: Partial<Record<PlatformId, string>>;
  source: string;
}

const LH = "https://developer.chrome.com/docs/lighthouse/performance";
const OPTIMIZE_LCP = "https://web.dev/articles/optimize-lcp";

export const LIGHTHOUSE_PERF_AUDITS: LighthouseAuditMapping[] = [
  {
    audit: "render-blocking-resources",
    code: "LH_RENDER_BLOCKING_RESOURCES",
    title: "Render-blocking CSS or scripts delay first paint",
    why: "Stylesheets and synchronous scripts in the head must load before the browser paints anything, which delays First Contentful Paint and LCP.",
    fix: "Inline critical CSS, defer or async non-critical scripts, and load the rest of the CSS without blocking render.",
    platformFixes: {
      nextjs: "Use next/font instead of a Google Fonts <link>, load third-party scripts with next/script strategy=\"afterInteractive\" or \"lazyOnload\", and avoid global CSS imports that aren't needed above the fold.",
      wordpress: "Use a performance plugin (e.g. WP Rocket, Perfmatters, LiteSpeed Cache) to defer JavaScript and generate critical CSS; dequeue plugin assets on pages that don't use them.",
      shopify: "Load app scripts with defer, move non-critical theme CSS out of the head, and remove unused app embeds in Theme settings → App embeds.",
    },
    source: `${LH}/render-blocking-resources`,
  },
  {
    audit: "unused-javascript",
    code: "LH_UNUSED_JAVASCRIPT",
    title: "Large amounts of unused JavaScript",
    why: "JavaScript that downloads but never runs on the page costs bandwidth and parse time, delaying LCP and interactivity.",
    fix: "Split bundles by route, lazy-load components below the fold, and drop or delay third-party tags the page doesn't need.",
    platformFixes: {
      nextjs: "Use dynamic imports (next/dynamic) for heavy components, check @next/bundle-analyzer for large shared chunks, and load analytics with next/script strategy=\"lazyOnload\".",
      wordpress: "Disable plugin scripts on pages that don't use them (Perfmatters Script Manager, Asset CleanUp) and delay third-party tags until interaction.",
      shopify: "Remove unused apps (their scripts often remain), and audit App embeds; delay chat and review widgets until interaction.",
    },
    source: `${LH}/unused-javascript`,
  },
  {
    audit: "unused-css-rules",
    code: "LH_UNUSED_CSS",
    title: "Large amounts of unused CSS",
    why: "Unused CSS still has to download and be parsed before render.",
    fix: "Remove unused rules (e.g. with a purge step in the build) and split CSS per page or component.",
    platformFixes: {
      nextjs: "Prefer CSS Modules or Tailwind (which purges unused classes) over large global stylesheets.",
      wordpress: "Enable 'Remove unused CSS' in your performance plugin, or dequeue plugin stylesheets per page.",
    },
    source: `${LH}/unused-css-rules`,
  },
  {
    audit: "uses-responsive-images",
    code: "LH_IMAGES_NOT_RESPONSIVE",
    title: "Images are larger than their displayed size",
    why: "Serving images bigger than they are shown wastes bytes, especially on mobile, and slows LCP when the hero image is affected.",
    fix: "Serve sized variants with srcset and sizes so each device downloads an image close to its displayed size.",
    platformFixes: {
      nextjs: "Use next/image with an accurate `sizes` prop for responsive images.",
      wordpress: "WordPress adds srcset automatically for media-library images; make sure themes don't output full-size images and that `sizes` matches the layout.",
      shopify: "Use image_url with width plus image_tag (which emits srcset), instead of hard-coded full-size image URLs.",
    },
    source: `${LH}/uses-responsive-images`,
  },
  {
    audit: "offscreen-images",
    code: "LH_OFFSCREEN_IMAGES_NOT_DEFERRED",
    title: "Offscreen images load immediately",
    why: "Images below the fold that load with the page compete with above-the-fold content for bandwidth.",
    fix: "Add loading=\"lazy\" to images below the fold (never to the LCP image).",
    source: `${LH}/offscreen-images`,
  },
  {
    audit: "modern-image-formats",
    code: "LH_IMAGES_NOT_MODERN_FORMAT",
    title: "Images could use WebP or AVIF",
    why: "WebP and AVIF are usually much smaller than JPEG or PNG at the same quality.",
    fix: "Serve WebP or AVIF, with a fallback where needed (an image CDN or the framework's image component can do this).",
    platformFixes: {
      nextjs: "next/image serves WebP (and AVIF if enabled in images.formats) automatically; replace plain <img> tags.",
      wordpress: "Enable WebP/AVIF conversion in an image plugin or your host's image CDN.",
    },
    source: `${LH}/uses-webp-images`,
  },
  {
    audit: "uses-optimized-images",
    code: "LH_IMAGES_UNOPTIMIZED",
    title: "Images are not efficiently encoded",
    why: "Images saved at very high quality are larger than they need to be.",
    fix: "Compress images (quality around 75–85 is usually indistinguishable) as part of the build or via an image CDN.",
    source: `${LH}/uses-optimized-images`,
  },
  {
    audit: "uses-text-compression",
    code: "LH_TEXT_COMPRESSION_MISSING",
    title: "Text resources are served without compression",
    why: "HTML, CSS and JavaScript compress very well; serving them uncompressed multiplies transfer size.",
    fix: "Enable gzip or Brotli at the server or CDN for text content types.",
    source: `${LH}/uses-text-compression`,
  },
  {
    audit: "server-response-time",
    code: "LH_SERVER_RESPONSE_SLOW",
    title: "Slow server response for the HTML document",
    why: "Every other metric waits for the first byte of HTML; a slow response delays FCP and LCP directly.",
    fix: "Cache rendered HTML at the CDN or edge, reduce server-side work per request, and check slow database or API calls.",
    platformFixes: {
      nextjs: "Prefer static generation or ISR (revalidate) for pages that don't need per-request data; check for slow data fetches in server components.",
      wordpress: "Use full-page caching (host cache or a caching plugin) and an object cache; check slow plugins with Query Monitor.",
    },
    source: `${LH}/server-response-time`,
  },
  {
    audit: "redirects",
    code: "LH_PAGE_REDIRECTS",
    title: "The page is reached through redirects",
    why: "Each redirect adds a round trip before the page can start loading.",
    fix: "Link to and promote the final URL directly.",
    source: `${LH}/redirects`,
  },
  {
    audit: "uses-long-cache-ttl",
    code: "LH_CACHE_TTL_SHORT",
    title: "Static assets have a short cache lifetime",
    why: "Short cache lifetimes make repeat visitors download the same files again.",
    fix: "Serve fingerprinted static assets with a long Cache-Control max-age (e.g. one year, immutable).",
    source: `${LH}/uses-long-cache-ttl`,
  },
  {
    audit: "total-byte-weight",
    code: "LH_PAGE_WEIGHT_HIGH",
    title: "The page downloads a large amount of data",
    why: "Large pages are slow on mobile networks and cost users data.",
    fix: "Start with the largest resources listed: compress or resize images, remove unused JavaScript, and delay non-essential third parties.",
    source: `${LH}/total-byte-weight`,
  },
  {
    audit: "bootup-time",
    code: "LH_JS_EXECUTION_SLOW",
    title: "JavaScript takes long to execute",
    why: "Long script evaluation blocks the main thread, hurting Total Blocking Time and interaction responsiveness (INP).",
    fix: "Ship less JavaScript, split it by route, and delay third-party scripts; the listed scripts are the biggest costs.",
    source: `${LH}/bootup-time`,
  },
  {
    audit: "mainthread-work-breakdown",
    code: "LH_MAIN_THREAD_BUSY",
    title: "Heavy main-thread work",
    why: "A busy main thread delays rendering and makes the page slow to respond to input.",
    fix: "Reduce script evaluation, style recalculation and layout work; break long tasks up.",
    source: `${LH}/mainthread-work-breakdown`,
  },
  {
    audit: "third-party-summary",
    code: "LH_THIRD_PARTY_BLOCKING",
    title: "Third-party code blocks the main thread",
    why: "Tags, widgets and embeds from other domains can dominate main-thread time.",
    fix: "Remove tags you don't use, and load the rest after the page is interactive.",
    source: `${LH}/third-party-summary`,
  },
  {
    audit: "third-party-facades",
    code: "LH_THIRD_PARTY_FACADES",
    title: "Heavy embeds could load behind a facade",
    why: "Video players and chat widgets load large amounts of code before anyone uses them.",
    fix: "Show a lightweight placeholder (facade) and load the embed on click.",
    source: `${LH}/third-party-facades`,
  },
  {
    audit: "font-display",
    code: "LH_FONT_DISPLAY",
    title: "Text is invisible while web fonts load",
    why: "Without font-display, text can stay hidden until the font downloads.",
    fix: "Set font-display: swap (or optional) on @font-face rules.",
    platformFixes: { nextjs: "Use next/font, which sets font-display and self-hosts the font." },
    source: `${LH}/font-display`,
  },
  {
    audit: "unminified-javascript",
    code: "LH_UNMINIFIED_JAVASCRIPT",
    title: "JavaScript is not minified",
    why: "Unminified scripts are larger than necessary.",
    fix: "Minify JavaScript in the production build.",
    source: `${LH}/unminified-javascript`,
  },
  {
    audit: "unminified-css",
    code: "LH_UNMINIFIED_CSS",
    title: "CSS is not minified",
    why: "Unminified stylesheets are larger than necessary.",
    fix: "Minify CSS in the production build.",
    source: `${LH}/unminified-css`,
  },
  {
    audit: "uses-rel-preconnect",
    code: "LH_PRECONNECT_MISSING",
    title: "Important third-party origins are not preconnected",
    why: "Connecting to a new origin costs DNS, TCP and TLS round trips before the first request.",
    fix: "Add <link rel=\"preconnect\"> for the few origins the page needs early (at most 2–4).",
    source: `${LH}/uses-rel-preconnect`,
  },
  {
    audit: "efficient-animated-content",
    code: "LH_ANIMATED_GIF",
    title: "Animated GIFs could be video",
    why: "Animated GIFs are far larger than the same animation as MP4 or WebM.",
    fix: "Convert animated GIFs to looping, muted <video> elements.",
    source: `${LH}/efficient-animated-content`,
  },
  {
    audit: "prioritize-lcp-image",
    code: "LH_LCP_IMAGE_NOT_PRELOADED",
    title: "The LCP image is discovered late",
    why: "When the LCP image is only found after CSS or JavaScript runs, it starts downloading late.",
    fix: "Reference the LCP image directly in the HTML, or preload it with fetchpriority=\"high\".",
    platformFixes: { nextjs: "Set `priority` (or `preload` in newer versions) on the hero <Image>." },
    source: OPTIMIZE_LCP,
  },
  {
    audit: "legacy-javascript",
    code: "LH_LEGACY_JAVASCRIPT",
    title: "Modern browsers get legacy JavaScript",
    why: "Polyfills and transpiled code for old browsers add bytes that modern browsers don't need.",
    fix: "Update the build's browserslist target and stop shipping polyfills modern browsers don't need.",
    source: OPTIMIZE_LCP,
  },
  {
    audit: "duplicated-javascript",
    code: "LH_DUPLICATED_JAVASCRIPT",
    title: "The same JavaScript module is bundled more than once",
    why: "Duplicate modules across bundles add bytes and parse time.",
    fix: "Deduplicate dependencies (one version per package) and share common modules between chunks.",
    source: OPTIMIZE_LCP,
  },
];

/** Codes for Lighthouse's lab metrics and per-category fallbacks. */
export const LIGHTHOUSE_METRIC_CODES = {
  lcp: "LH_LAB_LCP_SLOW",
  fcp: "LH_LAB_FCP_SLOW",
  tbt: "LH_LAB_TBT_HIGH",
  cls: "LH_LAB_CLS_HIGH",
} as const;

export const LIGHTHOUSE_FALLBACK_CODES: Record<LighthouseCategory, string> = {
  performance: "LH_PERF_AUDIT_FAILED",
  accessibility: "LH_A11Y_AUDIT_FAILED",
  "best-practices": "LH_BEST_PRACTICES_AUDIT_FAILED",
  seo: "LH_SEO_AUDIT_FAILED",
};

/** Audits that are reported inside other findings or are informational only. */
export const LIGHTHOUSE_SKIPPED_AUDITS = new Set([
  "first-contentful-paint",
  "largest-contentful-paint",
  "total-blocking-time",
  "cumulative-layout-shift",
  "speed-index",
  "interactive",
  "max-potential-fid",
  "first-meaningful-paint",
  "largest-contentful-paint-element",
  "layout-shifts",
  "critical-request-chains",
  "user-timings",
  "diagnostics",
  "metrics",
  "network-requests",
  "resource-summary",
]);

export const LIGHTHOUSE_PERF_AUDIT_BY_ID = new Map(LIGHTHOUSE_PERF_AUDITS.map((m) => [m.audit, m]));
