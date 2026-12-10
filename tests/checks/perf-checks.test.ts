import { describe, it, expect } from "vitest";
import { load } from "cheerio";
import {
  findLikelyLcpImage,
  checkLcpImageLazy,
  checkDomSize,
  checkRenderBlockingHeadScripts,
} from "../../src/checks/perf-checks.js";

const BASE = "https://example.com/blog/post";

describe("findLikelyLcpImage", () => {
  it("prefers the img matching og:image by resolved URL", () => {
    const $ = load(`<html><body><main>
      <img src="/a.jpg" id="first"><img src="../img/hero.jpg" id="hero">
    </main></body></html>`);
    const lcp = findLikelyLcpImage($, "https://example.com/img/hero.jpg", BASE);
    expect(lcp?.selector).toBe("img#hero");
    expect(lcp?.element).toBe($("#hero")[0]);
  });

  it("falls back to the first eligible img in main, then body", () => {
    const $ = load(`<html><body>
      <header><img src="/logo.png" width="80" height="40" id="logo"></header>
      <img src="/side.jpg" id="side">
      <main><img src="data:image/gif;base64,R0lGOD" id="d"><img src="/px.gif" width="1" height="1"><img src="/m.jpg" id="m"></main>
    </body></html>`);
    expect(findLikelyLcpImage($, null, BASE)?.selector).toBe("img#m");

    const $2 = load(`<html><body>
      <nav><img src="/icon.png" height="24" id="icon"></nav>
      <div><img src="/b.jpg" id="b"></div>
    </body></html>`);
    expect(findLikelyLcpImage($2, null, BASE)?.selector).toBe("img#b");
  });

  it("detects carousel ancestors", () => {
    const $ = load(`<html><body><main><div class="hero-swiper"><img src="/s1.jpg" id="s1"></div></main></body></html>`);
    expect(findLikelyLcpImage($, null, BASE)?.inCarousel).toBe(true);
  });

  it("returns null when there is no eligible image", () => {
    const $ = load(`<html><body><p>text</p><img src="data:image/png;base64,AA"></body></html>`);
    expect(findLikelyLcpImage($, null, BASE)).toBeNull();
  });
});

describe("checkLcpImageLazy", () => {
  it("ignores a lazy image that sits below a screenful of text", () => {
    const words = Array.from({ length: 300 }, (_, i) => `w${i}`).join(" ");
    const below = load(`<body><main><h1>Title</h1><p>${words}</p><img src="https://i.ytimg.com/vi/x/hqdefault.jpg" width="480" height="360" loading="lazy"></main></body>`);
    expect(checkLcpImageLazy(below, null, BASE)).toEqual([]);
    const hero = load(`<body><main><h1>Title</h1><p>Short intro.</p><img src="/hero.jpg" width="1200" height="600" loading="lazy"><p>${words}</p></main></body>`);
    expect(checkLcpImageLazy(hero, null, BASE).map((i) => i.code)).toEqual(["PERF_LCP_IMAGE_LAZY"]);
  });

  it("counts the space blocks take, not only their words", () => {
    // ~60 words spread over 12 short blocks fill a phone screen.
    const blocks = Array.from({ length: 12 }, (_, i) => `<p>Short line number ${i} here.</p>`).join("");
    const $ = load(`<body><main><h1>Title</h1>${blocks}<img src="/photo.jpg" width="1200" height="600" loading="lazy"></main></body>`);
    expect(checkLcpImageLazy($, null, BASE)).toEqual([]);
  });

  it("treats a lazy video-host thumbnail (a facade) as below the top unless nothing precedes it", () => {
    const intro = "<p>" + Array.from({ length: 30 }, (_, i) => `w${i}`).join(" ") + "</p>";
    const proxied = "/_next/image?url=https%3A%2F%2Fi.ytimg.com%2Fvi%2Fx%2Fhqdefault.jpg&w=1200&q=75";
    const facade = load(`<body><main><h1>Title</h1>${intro}<img src="${proxied}" width="480" height="360" loading="lazy"></main></body>`);
    expect(checkLcpImageLazy(facade, null, BASE)).toEqual([]);
    const local = load(`<body><main><h1>Title</h1>${intro}<img src="/uploads/product-video.webp" width="1200" height="675" loading="lazy"></main></body>`);
    expect(checkLcpImageLazy(local, null, BASE).map((i) => i.code)).toEqual(["PERF_LCP_IMAGE_LAZY"]);
  });

  it("ignores a small lazy footer logo when the page has no content image", () => {
    const $ = load(`<html><body><header><img src="/logo.svg" alt="Site Logo" width="32" height="32" loading="eager"></header>
      <main><h1>Hello</h1><p>Text only.</p></main>
      <footer><img src="/logo.svg" alt="Site Logo" width="28" height="28" loading="lazy"></footer></body></html>`);
    expect(checkLcpImageLazy($, null, BASE)).toEqual([]);
  });

  it("ignores small lazy images anywhere", () => {
    const $ = load(`<html><body><main><img src="/avatar.jpg" width="48" height="48" loading="lazy"></main></body></html>`);
    expect(checkLcpImageLazy($, null, BASE)).toEqual([]);
  });

  it("stays silent when the likely LCP image is not lazy", () => {
    const $ = load(`<html><body><main><img src="/hero.jpg" fetchpriority="high"><img src="/b.jpg" loading="lazy"></main></body></html>`);
    expect(checkLcpImageLazy($, null, BASE)).toEqual([]);
  });

  it("flags a lazy-loaded LCP image (medium)", () => {
    const $ = load(`<html><body><main><img src="/hero.jpg" class="hero" loading="lazy"></main></body></html>`);
    const issues = checkLcpImageLazy($, null, BASE);
    expect(issues).toHaveLength(1);
    expect(issues[0].code).toBe("PERF_LCP_IMAGE_LAZY");
    expect(issues[0].severity).toBe("medium");
    expect(issues[0].message).toContain("img.hero");
    expect(issues[0].recommendation).toContain('fetchpriority="high"');
  });

  it("reports low when the image sits in a carousel", () => {
    const $ = load(`<html><body><main><div id="homeCarousel"><img src="/s.jpg" loading="LAZY"></div></main></body></html>`);
    const issues = checkLcpImageLazy($, null, BASE);
    expect(issues[0].severity).toBe("low");
  });
});

describe("checkDomSize", () => {
  const many = (n: number) => `<html><head></head><body>${"<p>x</p>".repeat(n)}</body></html>`;
  const deep = (d: number) => `<html><body>${"<div>".repeat(d)}x${"</div>".repeat(d)}</body></html>`;

  it("stays silent on a small, shallow page", () => {
    expect(checkDomSize(load(many(100)))).toEqual([]);
  });

  it("flags more than 1,400 elements as low and more than 3,000 as medium", () => {
    const low = checkDomSize(load(many(1500)));
    expect(low).toHaveLength(1);
    expect(low[0].code).toBe("PERF_DOM_SIZE_EXCESSIVE");
    expect(low[0].severity).toBe("low");
    expect(low[0].message).toContain("1,50");
    expect(checkDomSize(load(many(3100)))[0].severity).toBe("medium");
  });

  it("flags depth over 32 even on a small page", () => {
    const issues = checkDomSize(load(deep(40)));
    expect(issues).toHaveLength(1);
    expect(issues[0].severity).toBe("low");
    expect(issues[0].message).toMatch(/depth/i);
  });

  it("does not count text nodes", () => {
    const $ = load(`<html><body><p>${"word ".repeat(5000)}</p></body></html>`);
    expect(checkDomSize($)).toEqual([]);
  });

  it("runs quickly on a large page", () => {
    const $ = load(many(3000));
    const t = performance.now();
    checkDomSize($);
    expect(performance.now() - t).toBeLessThan(50);
  });
});

describe("checkRenderBlockingHeadScripts", () => {
  it("stays silent with fewer than 3 blocking scripts, or non-blocking ones", () => {
    const $ = load(`<html><head>
      <script src="/a.js"></script><script src="/b.js"></script>
      <script src="/c.js" async></script><script src="/d.js" defer></script>
      <script src="/e.js" type="module"></script>
      <script type="application/ld+json">{}</script>
      <script type="importmap" src="/map.json"></script>
      <script src="https://cdn.cookielaw.org/scripttemplates/otSDKStub.js"></script>
      <script src="https://consent.cookiebot.com/uc.js"></script>
      <script src="/tpl.html" type="text/x-template"></script>
    </head><body></body></html>`);
    expect(checkRenderBlockingHeadScripts($)).toEqual([]);
  });

  it("flags 3 or more blocking head scripts", () => {
    const $ = load(`<html><head>
      <script src="/jquery.js"></script><script src="/app.js" type="text/javascript"></script><script src="https://cdn.example.net/lib.js"></script>
    </head><body><script src="/late.js"></script></body></html>`);
    const issues = checkRenderBlockingHeadScripts($);
    expect(issues).toHaveLength(1);
    expect(issues[0].code).toBe("PERF_RENDER_BLOCKING_HEAD_SCRIPTS");
    expect(issues[0].severity).toBe("low");
    expect(issues[0].message).toMatch(/^3 /);
    expect(issues[0].message).toContain("/jquery.js");
  });
});
