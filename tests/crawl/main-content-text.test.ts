import { load } from "cheerio";
import { describe, expect, it } from "vitest";

import { countWords, mainContentText } from "../../src/crawl/text.js";

describe("mainContentText", () => {
  it("prefers <main> and drops nav/header/footer/script", () => {
    const $ = load(`<body><header>Site name menu</header><nav>Home About</nav>
      <main><h1>Title</h1><p>Real words here</p><nav>skip me</nav><script>var x</script></main>
      <footer>Copyright</footer></body>`);
    expect(mainContentText($)).toBe("Title Real words here");
  });

  it("uses [role=main], then a single article, then body", () => {
    expect(mainContentText(load(`<body><div role="main">A b</div><p>outside</p></body>`))).toBe("A b");
    expect(mainContentText(load(`<body><nav>x</nav><article><p>One two</p></article><p>z</p></body>`))).toBe("One two");
    const listing = load(`<body><nav>menu</nav><article>one</article><article>two</article></body>`);
    expect(mainContentText(listing)).toBe("one two");
  });

  it("returns empty text for an empty mount node", () => {
    const $ = load(`<body><div id="root"></div><script src="/app.js"></script></body>`);
    expect(countWords(mainContentText($))).toBe(0);
  });
});
