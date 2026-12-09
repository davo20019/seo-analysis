import { describe, it, expect } from "vitest";
import { detectPlatform, type PlatformSample } from "../../src/platform/detect.js";

function page(
  body: string,
  headers: Record<string, string> = {},
  url = "https://example.com/",
): PlatformSample {
  return { url, headers, html: `<!doctype html><html>${body}</html>` };
}

function detect(...samples: PlatformSample[]) {
  return detectPlatform(samples);
}

describe("detectPlatform: CMS and site builders", () => {
  it("detects WordPress from the meta generator (any attribute order)", () => {
    const r = detect(page(`<head><meta name="generator" content="WordPress 6.7"></head>`));
    expect(r?.id).toBe("wordpress");
    expect(r!.confidence).toBeGreaterThanOrEqual(0.9);
    expect(r!.evidence).toContain('meta generator "WordPress 6.7"');

    const reversed = detect(page(`<head><meta content="WordPress 6.4.2" name="generator" /></head>`));
    expect(reversed?.id).toBe("wordpress");
    expect(reversed!.evidence).toContain('meta generator "WordPress 6.4.2"');
  });

  it("detects WordPress from a wp-content asset alone with medium confidence", () => {
    const r = detect(page(`<head><link rel="stylesheet" href="/wp-content/themes/x/style.css"></head>`));
    expect(r?.id).toBe("wordpress");
    expect(r!.confidence).toBeGreaterThanOrEqual(0.4);
    expect(r!.confidence).toBeLessThan(0.8);
    expect(r!.evidence).toContain("asset path /wp-content/");
  });

  it("detects WordPress from the REST API link header", () => {
    const r = detect(
      page("<body>hi</body>", { link: '<https://example.com/wp-json/>; rel="https://api.w.org/"' }),
    );
    expect(r?.id).toBe("wordpress");
    expect(r!.confidence).toBeGreaterThanOrEqual(0.9);
  });

  it("reports WooCommerce over WordPress and lists wordpress in alsoDetected", () => {
    const r = detect(
      page(
        `<head><meta name="generator" content="WordPress 6.7">
         <link rel="stylesheet" href="/wp-content/plugins/woocommerce/assets/css/woocommerce.css"></head>
         <body class="home woocommerce-page woocommerce">x</body>`,
      ),
    );
    expect(r?.id).toBe("woocommerce");
    expect(r!.confidence).toBeGreaterThanOrEqual(0.9);
    expect(r!.alsoDetected).toContain("wordpress");
  });

  it("detects Shopify from headers and CDN assets", () => {
    const r = detect(
      page(
        `<head><script src="https://cdn.shopify.com/s/files/1/theme.js"></script>
         <script>window.Shopify = window.Shopify || {}; Shopify.theme = {"name":"Dawn"};</script></head>`,
        { "x-shopify-stage": "production", "x-shopid": "123" },
      ),
    );
    expect(r?.id).toBe("shopify");
    expect(r!.confidence).toBeGreaterThanOrEqual(0.9);
    expect(r!.evidence).toContain("header x-shopify-stage");
    expect(r!.evidence).toContain("asset path cdn.shopify.com");
  });

  it("detects Shopify from cdn.shopify.com + Shopify.theme without headers at 0.9+", () => {
    const r = detect(
      page(
        `<script src="https://cdn.shopify.com/s/files/1/theme.js"></script>
         <script>Shopify.theme = {"name":"Dawn"};</script>`,
      ),
    );
    expect(r?.id).toBe("shopify");
    expect(r!.confidence).toBeGreaterThanOrEqual(0.9);
  });

  it("detects Drupal from headers and /sites/default/files", () => {
    const r = detect(
      page(`<img src="/sites/default/files/logo.png">`, {
        "x-drupal-cache": "HIT",
        "x-drupal-dynamic-cache": "MISS",
      }),
    );
    expect(r?.id).toBe("drupal");
    expect(r!.confidence).toBeGreaterThanOrEqual(0.9);
    expect(r!.evidence).toContain("asset path /sites/default/files");
  });

  it("detects Joomla", () => {
    const r = detect(
      page(
        `<meta name="generator" content="Joomla! - Open Source Content Management">
         <script src="/media/system/js/core.js"></script>`,
      ),
    );
    expect(r?.id).toBe("joomla");
    expect(r!.confidence).toBeGreaterThanOrEqual(0.9);
  });

  it("detects Webflow from data-wf-site", () => {
    const r = detect(
      page(
        `<html data-wf-page="abc" data-wf-site="def"><head>
         <link href="https://cdn.prod.website-files.com/def/css/site.css" rel="stylesheet"></head>`,
      ),
    );
    expect(r?.id).toBe("webflow");
    expect(r!.confidence).toBeGreaterThanOrEqual(0.9);
  });

  it("detects Squarespace from CDN assets", () => {
    const r = detect(
      page(
        `<script src="https://static1.squarespace.com/static/vta/x/scripts/site-bundle.js"></script>
         <img src="https://images.squarespace-cdn.com/content/v1/a.jpg">`,
      ),
    );
    expect(r?.id).toBe("squarespace");
    expect(r!.confidence).toBeGreaterThanOrEqual(0.75);
  });

  it("detects Wix", () => {
    const r = detect(
      page(
        `<meta name="generator" content="Wix.com Website Builder">
         <img src="https://static.wixstatic.com/media/a.jpg">`,
        { "x-wix-request-id": "1.2.3" },
      ),
    );
    expect(r?.id).toBe("wix");
    expect(r!.confidence).toBeGreaterThanOrEqual(0.9);
  });

  it("detects Ghost from the generator", () => {
    const r = detect(page(`<meta name="generator" content="Ghost 5.80">`));
    expect(r?.id).toBe("ghost");
    expect(r!.confidence).toBeGreaterThanOrEqual(0.9);
  });

  it("detects Ghost from the cache header", () => {
    const r = detect(page(`<p>hi</p>`, { "x-ghost-cache-status": "HIT" }));
    expect(r?.id).toBe("ghost");
  });

  it("detects Framer", () => {
    const r = detect(
      page(
        `<meta name="generator" content="Framer 9e0a2e4">
         <img src="https://framerusercontent.com/images/a.png">`,
      ),
    );
    expect(r?.id).toBe("framer");
    expect(r!.confidence).toBeGreaterThanOrEqual(0.9);
  });

  it("detects Magento", () => {
    const r = detect(
      page(
        `<link href="https://shop.example.com/static/version1700000000/frontend/Magento/luma/en_US/css/styles.css" rel="stylesheet">
         <script type="text/x-magento-init">{"*":{"Magento_PageCache/js/form-key-provider":{}}}</script>`,
      ),
    );
    expect(r?.id).toBe("magento");
    expect(r!.confidence).toBeGreaterThanOrEqual(0.9);
  });

  it("detects BigCommerce", () => {
    const r = detect(
      page(`<link href="https://cdn11.bigcommerce.com/s-abc/stencil/theme.css" rel="stylesheet">`),
    );
    expect(r?.id).toBe("bigcommerce");
  });

  it("detects HubSpot CMS from the generator", () => {
    const r = detect(page(`<meta name="generator" content="HubSpot">`));
    expect(r?.id).toBe("hubspot");
    expect(r!.confidence).toBeGreaterThanOrEqual(0.9);
  });

  it("treats a HubSpot tracking script on WordPress as alsoDetected", () => {
    const r = detect(
      page(
        `<meta name="generator" content="WordPress 6.7">
         <script id="hs-script-loader" src="//js.hs-scripts.com/123.js"></script>`,
      ),
    );
    expect(r?.id).toBe("wordpress");
    expect(r!.alsoDetected).toContain("hubspot");
  });
});

describe("detectPlatform: frameworks and static site generators", () => {
  it("detects Next.js pages router from __NEXT_DATA__", () => {
    const r = detect(
      page(`<div id="__next"></div><script id="__NEXT_DATA__" type="application/json">{"props":{}}</script>`),
    );
    expect(r?.id).toBe("nextjs");
    expect(r!.confidence).toBeGreaterThanOrEqual(0.9);
    expect(r!.evidence).toContain("inline __NEXT_DATA__");
  });

  it("detects Next.js app router from self.__next_f", () => {
    const r = detect(
      page(
        `<script src="/_next/static/chunks/main-app.js" async></script>
         <script>(self.__next_f=self.__next_f||[]).push([0])</script>`,
      ),
    );
    expect(r?.id).toBe("nextjs");
    expect(r!.confidence).toBeGreaterThanOrEqual(0.9);
    expect(r!.evidence).toContain("asset path /_next/static/");
  });

  it("detects Nuxt", () => {
    const r = detect(
      page(
        `<div id="__nuxt"></div><script src="/_nuxt/entry.js"></script>
         <script>window.__NUXT__={}</script>`,
      ),
    );
    expect(r?.id).toBe("nuxt");
    expect(r!.confidence).toBeGreaterThanOrEqual(0.9);
  });

  it("detects Astro", () => {
    const r = detect(
      page(
        `<meta name="generator" content="Astro v4.16.0">
         <link rel="stylesheet" href="/_astro/index.abc.css"><astro-island uid="x"></astro-island>`,
      ),
    );
    expect(r?.id).toBe("astro");
    expect(r!.confidence).toBeGreaterThanOrEqual(0.9);
  });

  it("detects Gatsby", () => {
    const r = detect(
      page(`<meta name="generator" content="Gatsby 5.13.0"><div id="___gatsby"></div>`),
    );
    expect(r?.id).toBe("gatsby");
    expect(r!.confidence).toBeGreaterThanOrEqual(0.9);
  });

  it("detects SvelteKit", () => {
    const r = detect(
      page(
        `<body data-sveltekit-preload-data="hover"><script>__sveltekit_1abc = { base: "" };</script></body>`,
      ),
    );
    expect(r?.id).toBe("sveltekit");
    expect(r!.confidence).toBeGreaterThanOrEqual(0.9);
  });

  it("detects Remix", () => {
    const r = detect(page(`<script>window.__remixContext = {"url":"/"};</script>`));
    expect(r?.id).toBe("remix");
    expect(r!.confidence).toBeGreaterThanOrEqual(0.9);
  });

  it("detects Angular", () => {
    const r = detect(page(`<app-root ng-version="17.3.0"></app-root>`));
    expect(r?.id).toBe("angular");
    expect(r!.confidence).toBeGreaterThanOrEqual(0.9);
  });

  it("detects Hugo and Jekyll from the generator", () => {
    expect(detect(page(`<meta name="generator" content="Hugo 0.121.1">`))?.id).toBe("hugo");
    expect(detect(page(`<meta name="generator" content="Jekyll v4.3.2" />`))?.id).toBe("jekyll");
  });

  it("detects a bare React SPA only weakly and only without a framework", () => {
    const spa = detect(page(`<div id="root" data-reactroot=""></div>`));
    expect(spa?.id).toBe("react-spa");
    expect(spa!.confidence).toBeLessThanOrEqual(0.5);

    const next = detect(
      page(`<div data-reactroot=""></div><script id="__NEXT_DATA__" type="application/json">{}</script>`),
    );
    expect(next?.id).toBe("nextjs");
    expect(next!.alsoDetected ?? []).not.toContain("react-spa");
  });

  it("detects Vue weakly from data-v-app", () => {
    const r = detect(page(`<div id="app" data-v-app=""></div>`));
    expect(r?.id).toBe("vue");
    expect(r!.confidence).toBeLessThanOrEqual(0.5);
  });

  it("prefers Next.js over WordPress for a headless front end (wp-content only in image URLs)", () => {
    const r = detect(
      page(
        `<img src="https://cms.example.com/wp-content/uploads/2024/01/a.jpg">
         <script id="__NEXT_DATA__" type="application/json">{}</script>`,
      ),
    );
    expect(r?.id).toBe("nextjs");
    expect(r!.alsoDetected).toContain("wordpress");
  });
});

describe("detectPlatform: hosting and CDN", () => {
  it("reports a Vercel-hosted Next.js site as nextjs with vercel in alsoDetected", () => {
    const r = detect(
      page(`<script id="__NEXT_DATA__" type="application/json">{}</script>`, {
        server: "Vercel",
        "x-vercel-id": "iad1::abc",
        "x-vercel-cache": "HIT",
      }),
    );
    expect(r?.id).toBe("nextjs");
    expect(r!.alsoDetected).toEqual(["vercel"]);
  });

  it("puts cf-ray in alsoDetected as cloudflare", () => {
    const r = detect(
      page(`<meta name="generator" content="WordPress 6.7">`, {
        "cf-ray": "8a1b2c3d4e5f-IAD",
        server: "cloudflare",
      }),
    );
    expect(r?.id).toBe("wordpress");
    expect(r!.alsoDetected).toEqual(["cloudflare"]);
  });

  it("returns null for cf-ray alone", () => {
    expect(detect(page(`<p>hello</p>`, { "cf-ray": "abc-IAD", server: "cloudflare" }))).toBeNull();
  });

  it("returns low-confidence vercel when only hosting headers are present", () => {
    const r = detect(page(`<p>hello</p>`, { "x-vercel-id": "iad1::abc" }));
    expect(r?.id).toBe("vercel");
    expect(r!.confidence).toBeLessThanOrEqual(0.5);
  });

  it("returns low-confidence netlify when only netlify headers are present", () => {
    const r = detect(page(`<p>hello</p>`, { "x-nf-request-id": "01ABC", server: "Netlify" }));
    expect(r?.id).toBe("netlify");
    expect(r!.confidence).toBeLessThanOrEqual(0.5);
  });

  it("detects cloudflare-pages from a pages.dev host", () => {
    const r = detect(page(`<p>hello</p>`, { "cf-ray": "abc" }, "https://my-site.pages.dev/"));
    expect(r?.id).toBe("cloudflare-pages");
    expect(r!.confidence).toBeLessThanOrEqual(0.5);
  });
});

describe("detectPlatform: negatives and output shape", () => {
  it("returns null for plain hand-written HTML", () => {
    expect(
      detect(
        page(
          `<head><title>Me</title><link rel="stylesheet" href="/style.css"></head>
           <body><div id="app"><h1>Hello</h1><p>Welcome.</p></div><script src="/main.js"></script></body>`,
        ),
      ),
    ).toBeNull();
  });

  it("returns null for no samples", () => {
    expect(detectPlatform([])).toBeNull();
  });

  it("ignores wp-content / cdn.shopify.com mentioned in text or code blocks", () => {
    const r = detect(
      page(
        `<body><p>Uploads live under /wp-content/uploads/ on most sites, and Shopify serves from cdn.shopify.com.</p>
         <pre><code>&lt;img src=&quot;/wp-content/uploads/a.jpg&quot;&gt;</code></pre></body>`,
      ),
    );
    expect(r).toBeNull();
  });

  it("orders confidence: strong signal > weak signal", () => {
    const strong = detect(page(`<meta name="generator" content="WordPress 6.7">`))!;
    const weak = detect(page(`<img src="/wp-content/uploads/a.jpg">`))!;
    expect(strong.confidence).toBeGreaterThan(weak.confidence);
  });

  it("raises confidence slightly when signals repeat across pages", () => {
    const one = detect(page(`<img src="/wp-content/uploads/a.jpg">`))!;
    const three = detect(
      page(`<img src="/wp-content/uploads/a.jpg">`, {}, "https://example.com/a"),
      page(`<img src="/wp-content/uploads/b.jpg">`, {}, "https://example.com/b"),
      page(`<img src="/wp-content/uploads/c.jpg">`, {}, "https://example.com/c"),
    )!;
    expect(three.confidence).toBeGreaterThan(one.confidence);
    expect(three.confidence - one.confidence).toBeLessThanOrEqual(0.1);
    expect(three.evidence.filter((e) => e === "asset path /wp-content/")).toHaveLength(1);
  });

  it("caps confidence at 0.99 and evidence at 8 unique entries", () => {
    const html = `<meta name="generator" content="WordPress 6.7">
      <link rel="https://api.w.org/" href="https://example.com/wp-json/">
      <link href="/wp-content/themes/x/style.css" rel="stylesheet">
      <script src="/wp-includes/js/jquery.js"></script>`;
    const headers = {
      link: '<https://example.com/wp-json/>; rel="https://api.w.org/"',
      "x-pingback": "https://example.com/xmlrpc.php",
      "x-powered-by": "W3 Total Cache/2.2",
    };
    const r = detect(page(html, headers, "https://example.com/a"), page(html, headers, "https://example.com/b"))!;
    expect(r.id).toBe("wordpress");
    expect(r.confidence).toBeLessThanOrEqual(0.99);
    expect(r.evidence.length).toBeLessThanOrEqual(8);
    expect(new Set(r.evidence).size).toBe(r.evidence.length);
  });

  it("is deterministic and returns sorted alsoDetected", () => {
    const samples = [
      page(
        `<script id="__NEXT_DATA__" type="application/json">{}</script>
         <img src="https://cms.example.com/wp-content/uploads/a.jpg">`,
        { "x-vercel-id": "iad1::abc", "cf-ray": "abc" },
      ),
      page(`<script src="/_next/static/chunks/a.js"></script>`, { "x-vercel-cache": "HIT" }),
    ];
    const a = detectPlatform(samples);
    const b = detectPlatform(samples.map((s) => ({ ...s })));
    expect(a).toEqual(b);
    expect(a!.alsoDetected).toEqual([...a!.alsoDetected!].sort());
    expect(a!.alsoDetected).toEqual(["cloudflare", "vercel", "wordpress"]);
  });
});
