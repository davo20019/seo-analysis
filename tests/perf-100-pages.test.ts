import { describe, expect, it } from "vitest";

import { analyzeSite } from "../src/analyzer.js";
import { FAST, html, withSite, type Routes } from "./helpers/site-server.js";

const PAGES = 100;
const para = (i: number) =>
  `<p>Section ${i} explains how the product handles caching, retries and timeouts in production systems with plenty of detail for readers.</p>`;

function page(i: number): string {
  const nav = Array.from({ length: 20 }, (_, n) => `<a href="/p${(i + n + 1) % PAGES}">Related page ${n}</a>`).join(" ");
  const body = Array.from({ length: 30 }, (_, n) => (n % 6 === 0 ? `<h2>Heading ${n}</h2>` : para(n))).join("");
  const images = Array.from({ length: 6 }, (_, n) => `<img src="/img/${i}-${n}.jpg" alt="Image ${n}" width="800" height="600">`).join("");
  const ld = JSON.stringify({
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: `Post ${i}`,
    datePublished: "2026-05-01T08:00:00Z",
    author: { "@type": "Person", name: "A. Writer" },
  });
  return html(
    `<header><nav>${nav}</nav></header><main><article><h1>Post ${i}</h1><time datetime="2026-05-01">May 1</time>${body}${images}</article></main><footer><a href="/about">About</a> <a href="/contact">Contact</a> <a href="/privacy">Privacy</a></footer><script type="application/ld+json">${ld}</script>`,
    `<title>Post number ${i} about caching and retries</title><meta name="description" content="A typical post page used for the performance fixture, number ${i}."><link rel="canonical" href="/p${i}">`,
  );
}

describe("performance", () => {
  it("finishes post-crawl analysis of 100 typical pages within 1 second", async () => {
    const routes: Routes = { "/": { body: page(0) } };
    for (let i = 0; i < PAGES; i++) routes[`/p${i}`] = { body: page(i) };
    await withSite(routes, async (origin) => {
      let crawlComplete = 0;
      const report = await analyzeSite(`${origin}/`, {
        ...FAST,
        maxPages: PAGES + 1,
        concurrency: 8,
        seedSitemap: false,
        probes: false,
        onProgress: (event) => {
          if (event.phase === "crawl-complete") crawlComplete = performance.now();
        },
      });
      const postCrawlMs = performance.now() - crawlComplete;
      expect(report.pages.length).toBe(PAGES + 1);
      if (process.env.PERF_LOG) console.log(`post-crawl ms: ${postCrawlMs.toFixed(0)}`);
      expect(postCrawlMs).toBeLessThan(1000);
    });
  }, 60_000);
});
