import { describe, it, expect } from "vitest";
import { load } from "cheerio";
import {
  checkControlNames,
  checkFormFieldLabels,
  checkClickableNonSemantic,
  checkAriaHiddenFocusable,
  checkAutocomplete,
} from "../../src/checks/a11y-checks.js";

const isInternal = (href: string) => href.startsWith("/") || href.startsWith("https://example.com");
const page = (body: string) => load(`<html><head><title>t</title></head><body>${body}</body></html>`);

describe("checkControlNames", () => {
  it("stays silent on a page whose controls all have names", () => {
    const $ = page(`
      <button>Save</button>
      <button aria-label="Close"><svg aria-hidden="true"></svg></button>
      <span id="lbl">Open menu</span><button aria-labelledby="lbl"></button>
      <button title="Search"></button>
      <button><img src="/x.png" alt="Print"></button>
      <button><svg><title>Share</title></svg></button>
      <button><i class="fa fa-x" aria-hidden="true"></i><span class="sr-only">Dismiss</span></button>
      <a href="https://other.com/">Other site</a>
      <input type="button" value="Go">
      <input type="submit">
      <input type="reset">
      <input type="image" src="/go.png" alt="Go">
      <div role="button" aria-label="Toggle"></div>
      <details><summary>More</summary>x</details>
      <label for="b1">Upload</label><button id="b1"></button>
    `);
    expect(checkControlNames($, isInternal)).toEqual([]);
  });

  it("flags unnamed buttons, external links, inputs and role controls with a count and samples", () => {
    const $ = page(`
      <button class="icon-close"><svg></svg></button>
      <button id="burger"><span aria-hidden="true">≡</span></button>
      <a href="https://other.com/cart"><i class="icon"></i></a>
      <input type="button" name="go">
      <div role="link" class="fake-link"></div>
    `);
    const issues = checkControlNames($, isInternal);
    expect(issues).toHaveLength(1);
    expect(issues[0].code).toBe("A11Y_CONTROL_NO_NAME");
    expect(issues[0].severity).toBe("medium");
    expect(issues[0].message).toContain("5");
    expect(issues[0].message).toContain("button.icon-close");
    expect(issues[0].message).toContain("button#burger");
    expect(issues[0].message).toContain('a[href="https://other.com/cart"]');
    expect(issues[0].message).not.toContain("fake-link");
  });

  it("skips internal links (covered by INTERNAL_LINK_ANCHOR_EMPTY)", () => {
    const $ = page(`<a href="/cart"><img src="/c.png"></a>`);
    expect(checkControlNames($, isInternal)).toEqual([]);
  });

  it("does not accept an aria-labelledby that points to nothing", () => {
    const $ = page(`<button aria-labelledby="missing"></button>`);
    expect(checkControlNames($, isInternal)).toHaveLength(1);
  });

  it("does not accept an image with empty alt as a name", () => {
    const $ = page(`<button><img src="/x.png" alt=""></button>`);
    expect(checkControlNames($, isInternal)).toHaveLength(1);
  });

  it("skips hidden, aria-hidden, display:none and template content", () => {
    const $ = page(`
      <button hidden></button>
      <div aria-hidden="true"><button></button></div>
      <div style="display: none"><a href="https://other.com"></a></div>
      <button style="display:none"></button>
      <template><button></button></template>
    `);
    expect(checkControlNames($, isInternal)).toEqual([]);
  });
});

describe("a11y check performance", () => {
  it("runs all checks on a ~3,000-element page in a few ms", () => {
    const row = `<li class="item"><a href="https://other.com/p"><span>Item</span></a><button aria-hidden="true"><i></i></button><input name="q"></li>`;
    const $ = page(`<form><ul>${row.repeat(600)}</ul><button>Go</button></form>`);
    checkControlNames($, isInternal); // warm up
    const t = performance.now();
    checkControlNames($, isInternal);
    checkFormFieldLabels($);
    checkClickableNonSemantic($);
    checkAriaHiddenFocusable($);
    checkAutocomplete($);
    expect(performance.now() - t).toBeLessThan(100);
  });
});

describe("checkFormFieldLabels", () => {
  it("stays silent when every field is labeled", () => {
    const $ = page(`<form>
      <label for="email">Email</label><input id="email" type="email">
      <label>Name <input name="name"></label>
      <input aria-label="Search" type="search">
      <span id="ql">Quantity</span><input aria-labelledby="ql" type="number">
      <input title="Coupon code">
      <select aria-label="Country"><option>US</option></select>
      <textarea id="msg"></textarea><label for="msg">Message</label>
      <input type="hidden" name="csrf"><input type="submit"><input type="button" value="x">
      <input type="image" src="/a.png" alt="Go"><input type="reset">
    </form>`);
    expect(checkFormFieldLabels($)).toEqual([]);
  });

  it("flags unlabeled fields and names how many rely only on placeholder", () => {
    const $ = page(`<form>
      <input id="email" type="email" placeholder="Email">
      <input name="phone" placeholder="Phone">
      <select name="size"><option>S</option></select>
      <textarea class="notes"></textarea>
    </form>`);
    const issues = checkFormFieldLabels($);
    expect(issues).toHaveLength(1);
    expect(issues[0].code).toBe("A11Y_FORM_FIELD_UNLABELED");
    expect(issues[0].severity).toBe("medium");
    expect(issues[0].message).toMatch(/^4 form field/);
    expect(issues[0].message).toContain("2 of them");
    expect(issues[0].message).toContain("placeholder");
    expect(issues[0].message).toContain("input#email");
    expect(issues[0].message).toContain('input[name="phone"]');
  });

  it("keeps disabled fields in scope", () => {
    const $ = page(`<input disabled name="x">`);
    expect(checkFormFieldLabels($)).toHaveLength(1);
  });

  it("skips honeypots and hidden containers", () => {
    const $ = page(`<form>
      <div style="position:absolute; left:-5000px"><input name="b_123" tabindex="-1"></div>
      <input name="hp_email">
      <input name="honeypot">
      <div aria-hidden="true"><input name="a"></div>
      <div hidden><input name="b"></div>
      <div style="display:none"><input name="c"></div>
    </form>`);
    expect(checkFormFieldLabels($)).toEqual([]);
  });
});

describe("checkClickableNonSemantic", () => {
  it("stays silent on semantic controls and complete ARIA widgets", () => {
    const $ = page(`
      <button onclick="go()">Go</button>
      <div role="button" tabindex="0" onclick="go()">Go</div>
      <span role="tab" tabindex="-1" onclick="go()">Tab</span>
      <a href="/x"><span onclick="track()">x</span></a>
      <button><span onclick="x()">x</span></button>
      <div onclick="location='/a'" class="card"><a href="/a">Card</a></div>
    `);
    expect(checkClickableNonSemantic($)).toEqual([]);
  });

  it("flags click-handler elements without an interactive role or tabindex", () => {
    const $ = page(`
      <div class="menu-toggle" onclick="open()">Menu</div>
      <span role="button" onclick="x()">Missing tabindex</span>
      <li tabindex="0" onclick="x()">No role</li>
      <img src="/a.png" alt="zoom" onclick="zoom()" id="zoom">
    `);
    const issues = checkClickableNonSemantic($);
    expect(issues).toHaveLength(1);
    expect(issues[0].code).toBe("A11Y_CLICKABLE_NON_SEMANTIC");
    expect(issues[0].severity).toBe("medium");
    expect(issues[0].message).toMatch(/^4 /);
    expect(issues[0].message).toContain("div.menu-toggle");
  });
});

describe("checkAriaHiddenFocusable", () => {
  it("stays silent when aria-hidden content has nothing focusable", () => {
    const $ = page(`
      <div aria-hidden="true">
        <a href="/x" tabindex="-1">x</a>
        <button disabled>y</button>
        <input type="hidden" name="z">
        <a>no href</a>
        <div inert><button>inert</button></div>
      </div>
      <a href="/ok">ok</a>
    `);
    expect(checkAriaHiddenFocusable($)).toEqual([]);
  });

  it("flags focusable descendants (and focusable elements that are themselves aria-hidden)", () => {
    const $ = page(`
      <div aria-hidden="true" class="slide"><a href="/p/1">Product</a><button class="buy">Buy</button></div>
      <a href="/p/2" aria-hidden="true"><img src="/p2.png" alt=""></a>
      <div aria-hidden="true"><span tabindex="0">focus</span></div>
    `);
    const issues = checkAriaHiddenFocusable($);
    expect(issues).toHaveLength(1);
    expect(issues[0].code).toBe("A11Y_ARIA_HIDDEN_FOCUSABLE");
    expect(issues[0].severity).toBe("medium");
    expect(issues[0].message).toMatch(/^4 /);
    expect(issues[0].message).toContain('a[href="/p/1"]');
  });
});

describe("checkAutocomplete", () => {
  it("stays silent on well-tokened forms", () => {
    const $ = page(`<form>
      <input type="email" name="email" autocomplete="email">
      <input name="first_name" autocomplete="given-name">
      <input type="tel" autocomplete="shipping tel">
      <input name="zip" autocomplete="section-checkout billing postal-code">
      <input type="password" autocomplete="current-password webauthn">
      <input name="username" autocomplete="username">
      <input name="work_phone" autocomplete="work tel-national">
      <input name="comment">
      <input type="checkbox" name="email_optin">
      <button>Send</button>
    </form>`);
    expect(checkAutocomplete($)).toEqual([]);
  });

  it("flags missing, invalid and off tokens on personal-data fields", () => {
    const $ = page(`<form>
      <input type="email" id="email">
      <input name="postcode" autocomplete="zip">
      <input type="password" name="pw" autocomplete="off">
      <input name="billing[first_name]">
      <input type="submit" value="Buy">
    </form>`);
    const issues = checkAutocomplete($);
    expect(issues).toHaveLength(1);
    expect(issues[0].code).toBe("A11Y_AUTOCOMPLETE_MISSING");
    expect(issues[0].severity).toBe("low");
    expect(issues[0].message).toMatch(/^4 /);
    expect(issues[0].message).toContain("input#email");
  });

  it("rejects a contact modifier on a non-contact field", () => {
    const $ = page(`<form><input name="zip" autocomplete="home postal-code"><button>Go</button></form>`);
    expect(checkAutocomplete($)).toHaveLength(1);
  });

  it("ignores forms without a submit control and search forms", () => {
    const $ = page(`
      <form><input type="email"></form>
      <form><input type="search" name="email"><button>Search</button></form>
      <div role="search"><form><input name="name"><button>Go</button></form></div>
      <form><input type="email"><button type="button">Not submit</button></form>
    `);
    expect(checkAutocomplete($)).toEqual([]);
  });
});
