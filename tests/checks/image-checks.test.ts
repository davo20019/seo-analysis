import { describe, it, expect } from "vitest";
import { load } from "cheerio";
import { checkImageDimensions, checkImageLazyLoading, checkImageFormats } from "../../src/checks/image-checks.js";

describe("checkImageDimensions", () => {
  it("flags images missing both width and height", () => {
    const $ = load(`<html><body>
      <img src="a.jpg">
      <img src="b.jpg" width="100" height="50">
    </body></html>`);
    const issues = checkImageDimensions($);
    expect(issues).toHaveLength(1);
    expect(issues[0].code).toBe("IMAGES_MISSING_DIMENSIONS");
    expect(issues[0].severity).toBe("low");
  });

  it("returns no issues when every image has dimensions", () => {
    const $ = load(`<img src="a.jpg" width="1" height="1">`);
    expect(checkImageDimensions($)).toEqual([]);
  });

  it("returns no issues when there are no images", () => {
    const $ = load(`<html><body><p>no images</p></body></html>`);
    expect(checkImageDimensions($)).toEqual([]);
  });
});

describe("checkImageLazyLoading", () => {
  const imgs = (n: number) =>
    Array.from({ length: n }, (_, i) => `<img src="/i${i}.jpg">`).join("");

  it("never flags the first 3 images, which are likely above the fold", () => {
    const $ = load(`<body>${imgs(3)}</body>`);
    expect(checkImageLazyLoading($)).toEqual([]);
  });

  it("flags later images without a loading attribute", () => {
    const $ = load(`<body>${imgs(3)}<img src="/b.jpg"><img src="/c.jpg"><img src="/d.jpg" loading="lazy"></body>`);
    const issues = checkImageLazyLoading($);
    expect(issues).toHaveLength(1);
    expect(issues[0].code).toBe("IMAGES_MISSING_LAZY_LOADING");
    expect(issues[0].severity).toBe("low");
    expect(issues[0].message).toMatch(/^2 /);
    expect(issues[0].message).toMatch(/below the fold/i);
    expect(issues[0].recommendation).toMatch(/LCP/);
  });

  it("does not flag when later images opt into lazy or eager loading", () => {
    const $ = load(`${imgs(3)}<img src="a.jpg" loading="lazy"><img src="b.jpg" loading="eager">`);
    expect(checkImageLazyLoading($)).toEqual([]);
  });

  it("excludes the likely LCP image and data: URIs", () => {
    const $ = load(`<body>${imgs(3)}<img src="/hero.jpg" id="hero"><img src="data:image/gif;base64,R0lGOD"></body>`);
    expect(checkImageLazyLoading($, $("#hero")[0])).toEqual([]);
    expect(checkImageLazyLoading($)).toHaveLength(1);
  });
});

describe("checkImageFormats", () => {
  it("flags legacy formats (.jpg/.jpeg/.png/.gif)", () => {
    const $ = load(`<img src="/a.jpg"><img src="/b.webp"><img src="/c.PNG">`);
    const issues = checkImageFormats($);
    expect(issues).toHaveLength(1);
    expect(issues[0].code).toBe("IMAGES_LEGACY_FORMAT");
    expect(issues[0].message).toContain("2");
  });

  it("ignores non-image src values (data: URIs, missing src)", () => {
    const $ = load(`<img src="data:image/svg+xml;base64,PHN2Zy8+"><img>`);
    expect(checkImageFormats($)).toEqual([]);
  });

  it("does not flag webp/avif", () => {
    const $ = load(`<img src="/a.webp"><img src="/b.avif">`);
    expect(checkImageFormats($)).toEqual([]);
  });

  it("skips a legacy fallback inside <picture> with an avif or webp source", () => {
    const $ = load(`
      <picture><source srcset="/a.avif" type="image/avif"><img src="/a.jpg"></picture>
      <picture><source srcset="/b.webp" type="image/webp"><source srcset="/b.jpg"><img src="/b.jpg"></picture>
    `);
    expect(checkImageFormats($)).toEqual([]);
  });

  it("still flags <picture> whose sources are all legacy formats", () => {
    const $ = load(`<picture><source srcset="/a-2x.jpg" media="(min-width: 800px)" type="image/jpeg"><img src="/a.jpg"></picture>`);
    expect(checkImageFormats($)).toHaveLength(1);
  });

  it("skips image CDNs that negotiate format by Accept header", () => {
    const $ = load(`
      <img src="https://cdn.shopify.com/s/files/1/0001/products/shirt.jpg?v=123">
      <img src="//shop.example.com/cdn/shop/files/hat.png?v=1&width=600">
      <img src="/_next/image?url=%2Fhero.jpg&w=1080&q=75">
      <img src="https://res.cloudinary.com/demo/image/upload/f_auto,q_auto/sample.jpg">
      <img src="https://assets.imgix.net/photo.jpg?auto=format,compress&w=600">
      <img src="https://example.com/cdn-cgi/image/width=800,format=auto/photo.png">
      <img src="https://img.example.com/photo.jpg?w=400&format=auto">
    `);
    expect(checkImageFormats($)).toEqual([]);
  });

  it("still flags CDN URLs without a format-auto parameter", () => {
    const $ = load(`
      <img src="https://res.cloudinary.com/demo/image/upload/q_auto/sample.jpg">
      <img src="https://assets.imgix.net/photo.jpg?w=600">
      <img src="https://example.com/cdn-cgi/image/width=800/photo.png">
    `);
    expect(checkImageFormats($)[0].message).toMatch(/^3 /);
  });
});
