import type { PlatformId } from "../issues/catalog.js";

/** Display names for platforms and the hosting/CDN layers in `alsoDetected`. */
const NAMES: Record<string, string> = {
  wordpress: "WordPress", shopify: "Shopify", nextjs: "Next.js", nuxt: "Nuxt", astro: "Astro", gatsby: "Gatsby",
  hugo: "Hugo", jekyll: "Jekyll", drupal: "Drupal", joomla: "Joomla", webflow: "Webflow", squarespace: "Squarespace",
  wix: "Wix", ghost: "Ghost", framer: "Framer", sveltekit: "SvelteKit", remix: "Remix", angular: "Angular", vue: "Vue",
  "react-spa": "a React single-page app", magento: "Magento", bigcommerce: "BigCommerce", woocommerce: "WooCommerce",
  hubspot: "HubSpot CMS", "cloudflare-pages": "Cloudflare Pages", vercel: "Vercel", netlify: "Netlify",
  cloudflare: "Cloudflare", fastly: "Fastly", akamai: "Akamai", cloudfront: "CloudFront", nginx: "nginx", apache: "Apache",
};

export function platformName(id: string): string {
  return NAMES[id.toLowerCase()] ?? id;
}

/** Where response headers are configured, per stack layer. */
const HEADER_PLACES: Record<string, string> = {
  nextjs: "Next.js (`headers()` in next.config.js, or middleware)",
  nuxt: "Nuxt (`routeRules` headers in nuxt.config)",
  sveltekit: "SvelteKit (`setHeaders` in the root layout or the `handle` hook)",
  remix: "Remix (the `headers` export or entry.server)",
  astro: "Astro (the adapter or the host's headers config)",
  gatsby: "Gatsby (the host's headers config)",
  wordpress: "WordPress (the web server config, .htaccess or nginx, or a headers plugin)",
  woocommerce: "WordPress (the web server config, .htaccess or nginx, or a headers plugin)",
  drupal: "Drupal (the web server config or settings.php)",
  shopify: "Shopify (headers are not configurable on the platform; use a CDN in front if you need them)",
  wix: "Wix (headers are not configurable on the platform)",
  squarespace: "Squarespace (headers are not configurable on the platform)",
  webflow: "Webflow (headers are not configurable on the platform; use a CDN in front if you need them)",
  vercel: "Vercel (`headers` in vercel.json)",
  netlify: "Netlify (the `_headers` file or netlify.toml)",
  "cloudflare-pages": "Cloudflare Pages (the `_headers` file)",
  cloudflare: "Cloudflare (a Response Header Transform Rule)",
  nginx: "nginx (`add_header ... always` in the server block)",
  apache: "Apache (`Header always set` in the vhost or .htaccess)",
};

/** Where the shared page template lives, per platform. */
const TEMPLATE_PLACES: Record<string, string> = {
  wordpress: "the WordPress theme templates or the SEO plugin settings (Yoast, Rank Math)",
  woocommerce: "the WordPress theme templates or the SEO plugin settings",
  shopify: "the Shopify theme (theme.liquid and the section templates)",
  nextjs: "the shared Next.js layout (`metadata` in app/layout.tsx, or pages/_app and _document)",
  nuxt: "the Nuxt layout or app.vue (`useHead` / `useSeoMeta`)",
  astro: "the shared Astro layout (src/layouts/*)",
  gatsby: "the shared Gatsby Head/SEO component",
  hugo: "the Hugo base template (layouts/_default/baseof.html or partials/head.html)",
  jekyll: "the Jekyll layout (_layouts/default.html or _includes/head.html)",
  drupal: "the Drupal theme (html.html.twig) or the Metatag module",
  joomla: "the Joomla template",
  ghost: "the Ghost theme (default.hbs)",
  webflow: "Webflow's site and page SEO settings",
  squarespace: "Squarespace's site-wide SEO settings",
  wix: "Wix's SEO settings",
  framer: "Framer's site settings",
  sveltekit: "the root +layout.svelte",
  remix: "the root route's `meta` export",
  angular: "the app shell (index.html) or the Meta/Title services",
  vue: "the app shell (index.html) or the head manager",
  "react-spa": "the app shell (index.html) or the head manager",
  magento: "the Magento theme layout XML",
  bigcommerce: "the BigCommerce theme templates",
  hubspot: "the HubSpot theme templates",
};

export interface StackHint {
  platform: PlatformId | null;
  alsoDetected: string[];
}

function layers(stack: StackHint): string[] {
  const out: string[] = [];
  if (stack.platform) out.push(stack.platform);
  for (const l of stack.alsoDetected) if (!out.includes(l.toLowerCase())) out.push(l.toLowerCase());
  return out;
}

/** "Next.js (...) or Cloudflare (...)", or the generic place. */
export function headerPlace(stack: StackHint): string {
  const places = layers(stack).map((l) => HEADER_PLACES[l]).filter((p): p is string => Boolean(p));
  return places.length > 0 ? places.join(" or ") : "the server, CDN or framework config";
}

export function templatePlace(stack: StackHint): string {
  const place = stack.platform ? TEMPLATE_PLACES[stack.platform] : undefined;
  return place ?? "the shared page template or layout";
}

/** Codes whose cause is a response header (server/CDN/framework config). */
export function isHeaderCode(code: string): boolean {
  return code.startsWith("HEADER_") || code === "PAGE_NOT_HTTPS";
}
