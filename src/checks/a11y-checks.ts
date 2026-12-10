import type { CheerioAPI } from "cheerio";
import type { Issue } from "../types.js";

// Static-HTML accessibility checks (spec v0.9 §2.4). All checks walk the parsed
// tree directly in one pass instead of running per-element selector queries, so
// they stay linear in the number of nodes.

/** Minimal structural view of a domhandler node; avoids a direct domhandler dependency. */
export interface DomNode {
  type: string;
  name?: string;
  attribs?: Record<string, string>;
  children?: DomNode[];
  parent?: DomNode | null;
  data?: string;
}

export function isElementNode(n: DomNode): boolean {
  return n.type === "tag" || n.type === "script" || n.type === "style";
}

export function rootNode($: CheerioAPI): DomNode {
  return $.root()[0] as unknown as DomNode;
}

const DISPLAY_NONE = /display\s*:\s*none|visibility\s*:\s*hidden/i;
const OFFSCREEN = /(?:^|[;\s])(?:left|top|right|text-indent)\s*:\s*-\d{3,}/i;

/** Inherited per-element context computed during the walk. */
export interface WalkCtx {
  /** Not rendered: [hidden], display:none / visibility:hidden on self or ancestor. */
  hidden: boolean;
  /** aria-hidden="true" on self or ancestor. */
  ariaHidden: boolean;
  /** [inert] on self or ancestor. */
  inert: boolean;
  /** Inside an <a> or <button> (not counting self). */
  inLinkOrButton: boolean;
  /** Off-screen inline style on self or ancestor (honeypot pattern). */
  offscreen: boolean;
  /** Nearest ancestor <label> (not self). */
  label: DomNode | null;
  /** Nearest ancestor <form> (not self). */
  form: DomNode | null;
  /** Inside role=search (self or ancestor). */
  search: boolean;
}

const ROOT_CTX: WalkCtx = {
  hidden: false, ariaHidden: false, inert: false, inLinkOrButton: false,
  offscreen: false, label: null, form: null, search: false,
};

/**
 * Depth-first walk over elements in document order. Skips <template> content
 * (it is not part of the rendered DOM). `visit` receives the element and its
 * context (ancestor flags already folded in with the element's own attributes,
 * except `inLinkOrButton`, `label` and `form`, which describe ancestors only).
 */
export function walkElements($: CheerioAPI, visit: (el: DomNode, ctx: WalkCtx) => void): void {
  const stack: Array<[DomNode, WalkCtx]> = [];
  const pushChildren = (n: DomNode, ctx: WalkCtx) => {
    const kids = n.children;
    if (!kids) return;
    for (let i = kids.length - 1; i >= 0; i--) {
      const k = kids[i];
      if (isElementNode(k)) stack.push([k, ctx]);
    }
  };
  pushChildren(rootNode($), ROOT_CTX);
  while (stack.length > 0) {
    const [el, parentCtx] = stack.pop()!;
    if (el.name === "template") continue;
    const a = el.attribs ?? {};
    let ctx = parentCtx;
    const hidden = parentCtx.hidden || a.hidden !== undefined || (a.style !== undefined && DISPLAY_NONE.test(a.style));
    const ariaHidden = parentCtx.ariaHidden || (a["aria-hidden"] ?? "").trim().toLowerCase() === "true";
    const inert = parentCtx.inert || a.inert !== undefined;
    const offscreen = parentCtx.offscreen || (a.style !== undefined && OFFSCREEN.test(a.style));
    const search = parentCtx.search || (a.role ?? "").trim().toLowerCase() === "search";
    if (hidden !== ctx.hidden || ariaHidden !== ctx.ariaHidden || inert !== ctx.inert
      || offscreen !== ctx.offscreen || search !== ctx.search) {
      ctx = { ...ctx, hidden, ariaHidden, inert, offscreen, search };
    }
    visit(el, ctx);
    let childCtx = ctx;
    const name = el.name;
    if (name === "a" || name === "button") {
      if (!childCtx.inLinkOrButton) childCtx = { ...childCtx, inLinkOrButton: true };
    } else if (name === "label") {
      childCtx = { ...childCtx, label: el };
    } else if (name === "form") {
      childCtx = { ...childCtx, form: el };
    }
    pushChildren(el, childCtx);
  }
}

/** Concatenated text of all descendant text nodes (no hidden filtering). */
export function fullText(n: DomNode): string {
  if (n.type === "text") return n.data ?? "";
  if (!n.children) return "";
  let out = "";
  for (const c of n.children) out += fullText(c);
  return out;
}

function attr(el: DomNode, name: string): string | undefined {
  return el.attribs?.[name];
}

function nonEmpty(v: string | undefined): boolean {
  return v !== undefined && v.trim() !== "";
}

function truncate(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** Short CSS-like descriptor: tag#id, tag.firstClass, a[href="…"], input[name="…"]. */
export function describeElement(el: DomNode): string {
  const tag = el.name ?? "element";
  const id = attr(el, "id")?.trim();
  if (id) return `${tag}#${id}`;
  const cls = attr(el, "class")?.trim().split(/\s+/)[0];
  if (cls) return `${tag}.${cls}`;
  const href = attr(el, "href")?.trim();
  if (href !== undefined && href !== "") return `${tag}[href="${truncate(href, 60)}"]`;
  const name = attr(el, "name")?.trim();
  if (name) return `${tag}[name="${truncate(name, 40)}"]`;
  const src = attr(el, "src")?.trim();
  if (src && !src.startsWith("data:")) return `${tag}[src="${truncate(src, 60)}"]`;
  const type = attr(el, "type")?.trim();
  if (type) return `${tag}[type="${type}"]`;
  return tag;
}

export function samplesText(els: DomNode[]): string {
  return els.slice(0, 3).map(describeElement).join(", ");
}

/** Lazily built id → element map and label[for] → labels map (one extra walk, only when needed). */
class DocIndex {
  private ids: Map<string, DomNode> | null = null;
  private labelsFor: Map<string, DomNode[]> | null = null;
  constructor(private $: CheerioAPI) {}
  private build(): void {
    this.ids = new Map();
    this.labelsFor = new Map();
    walkElements(this.$, (el) => {
      const id = attr(el, "id");
      if (id && !this.ids!.has(id)) this.ids!.set(id, el);
      if (el.name === "label") {
        const f = attr(el, "for");
        if (f) {
          const list = this.labelsFor!.get(f);
          if (list) list.push(el);
          else this.labelsFor!.set(f, [el]);
        }
      }
    });
  }
  byId(id: string): DomNode | undefined {
    if (!this.ids) this.build();
    return this.ids!.get(id);
  }
  labels(id: string): DomNode[] {
    if (!this.labelsFor) this.build();
    return this.labelsFor!.get(id) ?? [];
  }
}

function labelledByHasText(el: DomNode, index: DocIndex): boolean {
  const ref = attr(el, "aria-labelledby");
  if (!nonEmpty(ref)) return false;
  for (const id of ref!.trim().split(/\s+/)) {
    const target = index.byId(id);
    if (!target) continue;
    if (nonEmpty(attr(target, "aria-label")) || fullText(target).trim() !== "") return true;
  }
  return false;
}

function isHiddenForName(el: DomNode): boolean {
  const a = el.attribs ?? {};
  return a.hidden !== undefined
    || (a["aria-hidden"] ?? "").trim().toLowerCase() === "true"
    || (a.style !== undefined && DISPLAY_NONE.test(a.style));
}

/**
 * Whether descendants supply an accessible name ("name from content"): visible or
 * visually-hidden text, a descendant aria-label/title, img[alt], or svg > title.
 * Descendants hidden from the accessibility tree are skipped.
 */
function hasNameFromContent(n: DomNode): boolean {
  const kids = n.children;
  if (!kids) return false;
  for (const c of kids) {
    if (c.type === "text") {
      if ((c.data ?? "").trim() !== "") return true;
      continue;
    }
    if (!isElementNode(c) || c.type !== "tag") continue; // skip script/style/comments
    if (c.name === "template" || isHiddenForName(c)) continue;
    if (nonEmpty(attr(c, "aria-label")) || nonEmpty(attr(c, "title"))) return true;
    if ((c.name === "img" || c.name === "area") && nonEmpty(attr(c, "alt"))) return true;
    if (c.name === "svg") {
      for (const s of c.children ?? []) {
        if (s.name === "title" && fullText(s).trim() !== "") return true;
      }
      continue;
    }
    if (hasNameFromContent(c)) return true;
  }
  return false;
}

// ── A11Y_CONTROL_NO_NAME ────────────────────────────────────────────────────

const NAMED_INPUT_TYPES = new Set(["submit", "button", "image", "reset"]);

function controlKind(el: DomNode): "button" | "link" | "input" | "summary" | null {
  const role = (attr(el, "role") ?? "").trim().toLowerCase();
  if (el.name === "button") return "button";
  if (el.name === "a" && attr(el, "href") !== undefined) return "link";
  if (el.name === "input") {
    const t = (attr(el, "type") ?? "").trim().toLowerCase();
    return NAMED_INPUT_TYPES.has(t) ? "input" : null;
  }
  if (el.name === "summary") return "summary";
  if (role === "button" || role === "link") return "button";
  return null;
}

function controlHasName(el: DomNode, index: DocIndex): boolean {
  if (nonEmpty(attr(el, "aria-label")) || nonEmpty(attr(el, "title"))) return true;
  if (labelledByHasText(el, index)) return true;
  if (el.name === "input") {
    const t = (attr(el, "type") ?? "").trim().toLowerCase();
    if (t === "image") return nonEmpty(attr(el, "alt")) || labelForHasText(el, index);
    // submit/reset without value get a browser default name ("Submit", "Reset").
    if (t === "submit" || t === "reset") return true;
    return nonEmpty(attr(el, "value")) || labelForHasText(el, index);
  }
  if (el.name === "button" && labelForHasText(el, index)) return true;
  return hasNameFromContent(el);
}

function labelForHasText(el: DomNode, index: DocIndex): boolean {
  const id = attr(el, "id");
  if (!id) return false;
  return index.labels(id).some((l) => fullText(l).trim() !== "");
}

export function checkControlNames($: CheerioAPI, isInternalHref: (href: string) => boolean): Issue[] {
  const index = new DocIndex($);
  const offenders: DomNode[] = [];
  walkElements($, (el, ctx) => {
    if (ctx.hidden || ctx.ariaHidden) return;
    const kind = controlKind(el);
    if (!kind) return;
    if (kind === "link" && isInternalHref(attr(el, "href")!.trim())) return;
    if (!controlHasName(el, index)) offenders.push(el);
  });
  if (offenders.length === 0) return [];
  return [{
    code: "A11Y_CONTROL_NO_NAME",
    severity: "medium",
    message: `${offenders.length} button(s) or link(s) have no accessible name (e.g. ${samplesText(offenders)}). Agents and screen readers see them as unlabeled controls.`,
    recommendation: "Give every button and link an accessible name, with visible text or aria-label. Agents and screen readers can't act on an unnamed control.",
  }];
}

// ── A11Y_FORM_FIELD_UNLABELED ───────────────────────────────────────────────

const NON_FIELD_INPUT_TYPES = new Set(["hidden", "submit", "button", "image", "reset"]);
const HONEYPOT_NAME = /honeypot|hp_/i;

function isFormField(el: DomNode): boolean {
  if (el.name === "select" || el.name === "textarea") return true;
  if (el.name !== "input") return false;
  const t = (attr(el, "type") ?? "").trim().toLowerCase();
  return !NON_FIELD_INPUT_TYPES.has(t);
}

function fieldHasLabel(el: DomNode, ctx: WalkCtx, index: DocIndex): boolean {
  if (ctx.label) return true;
  if (nonEmpty(attr(el, "aria-label")) || nonEmpty(attr(el, "aria-labelledby")) || nonEmpty(attr(el, "title"))) return true;
  const id = attr(el, "id");
  return !!id && index.labels(id).length > 0;
}

function isHoneypot(el: DomNode, ctx: WalkCtx): boolean {
  const name = `${attr(el, "name") ?? ""} ${attr(el, "id") ?? ""}`;
  if (HONEYPOT_NAME.test(name)) return true;
  return (attr(el, "tabindex") ?? "").trim() === "-1" && ctx.offscreen;
}

/** A field described by what identifies it in the source: name, id, type, placeholder. */
function fieldText(el: DomNode): string {
  const bits = [describeElement(el)];
  for (const a of ["name", "id", "type", "placeholder"]) {
    const v = attr(el, a);
    if (nonEmpty(v)) bits.push(`${a}="${String(v).slice(0, 40)}"`);
  }
  return bits.join(" ");
}

export function checkFormFieldLabels($: CheerioAPI): Issue[] {
  const index = new DocIndex($);
  const offenders: DomNode[] = [];
  let placeholderOnly = 0;
  walkElements($, (el, ctx) => {
    if (ctx.hidden || ctx.ariaHidden) return;
    if (!isFormField(el)) return;
    if (isHoneypot(el, ctx)) return;
    if (fieldHasLabel(el, ctx, index)) return;
    offenders.push(el);
    if (nonEmpty(attr(el, "placeholder"))) placeholderOnly++;
  });
  if (offenders.length === 0) return [];
  const placeholderNote = placeholderOnly > 0
    ? ` ${placeholderOnly} of them are labeled only by placeholder text, which isn't a label.`
    : "";
  return [{
    code: "A11Y_FORM_FIELD_UNLABELED",
    severity: "medium",
    message: `${offenders.length} form field(s) have no label (e.g. ${offenders.slice(0, 3).map(fieldText).join(", ")}).${placeholderNote}`,
    recommendation: "Associate a <label for> with each field. Agents fill forms by label, and a placeholder isn't a label.",
  }];
}

// ── A11Y_CLICKABLE_NON_SEMANTIC ─────────────────────────────────────────────

const CLICKABLE_TAGS = new Set(["div", "span", "li", "td", "img"]);
const INTERACTIVE_ROLES = new Set([
  "button", "link", "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "checkbox",
  "radio", "switch", "option", "treeitem", "combobox", "slider", "spinbutton",
]);
const FOCUSABLE_TAGS = new Set(["button", "input", "select", "textarea"]);

function containsFocusable(n: DomNode): boolean {
  for (const c of n.children ?? []) {
    if (c.type !== "tag") continue;
    if (c.name === "template") continue;
    if (FOCUSABLE_TAGS.has(c.name!) || (c.name === "a" && attr(c, "href") !== undefined)) return true;
    if (containsFocusable(c)) return true;
  }
  return false;
}

/**
 * Static mode only. Render mode (computed cursor + CDP listeners) is the caller's job.
 */
export function checkClickableNonSemantic($: CheerioAPI): Issue[] {
  const offenders: DomNode[] = [];
  walkElements($, (el, ctx) => {
    if (!CLICKABLE_TAGS.has(el.name!) || attr(el, "onclick") === undefined) return;
    if (ctx.inLinkOrButton || ctx.hidden) return;
    const role = (attr(el, "role") ?? "").trim().toLowerCase().split(/\s+/)[0];
    const hasRole = INTERACTIVE_ROLES.has(role);
    const hasTabindex = nonEmpty(attr(el, "tabindex"));
    if (hasRole && hasTabindex) return;
    // A clickable card that wraps a real link or button is still keyboard reachable.
    if (containsFocusable(el)) return;
    offenders.push(el);
  });
  if (offenders.length === 0) return [];
  return [{
    code: "A11Y_CLICKABLE_NON_SEMANTIC",
    severity: "medium",
    message: `${offenders.length} element(s) use an onclick handler without a button/link role and tabindex (e.g. ${samplesText(offenders)}). Keyboard users and agents may not discover them.`,
    recommendation: "Use <button> or <a href> for actions. If you can't, add the right role and tabindex=0. Agents and keyboard users can't reliably discover click-handler divs.",
  }];
}

// ── A11Y_ARIA_HIDDEN_FOCUSABLE ──────────────────────────────────────────────

function isFocusable(el: DomNode): boolean {
  const a = el.attribs ?? {};
  const tabindex = a.tabindex?.trim();
  if (tabindex !== undefined && tabindex !== "" && Number(tabindex) < 0) return false;
  if (a.disabled !== undefined) return false;
  const name = el.name;
  if (name === "a") return a.href !== undefined || (tabindex !== undefined && tabindex !== "");
  if (name === "input") return (a.type ?? "").trim().toLowerCase() !== "hidden";
  if (name === "button" || name === "select" || name === "textarea") return true;
  return tabindex !== undefined && tabindex !== "" && !Number.isNaN(Number(tabindex));
}

export function checkAriaHiddenFocusable($: CheerioAPI): Issue[] {
  const offenders: DomNode[] = [];
  walkElements($, (el, ctx) => {
    if (!ctx.ariaHidden || ctx.inert || ctx.hidden) return;
    if (isFocusable(el)) offenders.push(el);
  });
  if (offenders.length === 0) return [];
  return [{
    code: "A11Y_ARIA_HIDDEN_FOCUSABLE",
    severity: "medium",
    message: `${offenders.length} focusable element(s) sit inside aria-hidden="true" content (e.g. ${samplesText(offenders)}). Keyboard focus can land on controls that agents and screen readers can't see.`,
    recommendation: "Content hidden from the accessibility tree still contains interactive controls. Remove aria-hidden or make those controls unfocusable.",
  }];
}

// ── A11Y_AUTOCOMPLETE_MISSING ───────────────────────────────────────────────

// HTML Living Standard, "Autofill" field names.
const AUTOFILL_FIELDS = new Set([
  "name", "honorific-prefix", "given-name", "additional-name", "family-name", "honorific-suffix",
  "nickname", "username", "new-password", "current-password", "one-time-code", "organization-title",
  "organization", "street-address", "address-line1", "address-line2", "address-line3",
  "address-level4", "address-level3", "address-level2", "address-level1", "country", "country-name",
  "postal-code", "cc-name", "cc-given-name", "cc-additional-name", "cc-family-name", "cc-number",
  "cc-exp", "cc-exp-month", "cc-exp-year", "cc-csc", "cc-type", "transaction-currency",
  "transaction-amount", "language", "bday", "bday-day", "bday-month", "bday-year", "sex", "url", "photo",
]);
const AUTOFILL_CONTACT_FIELDS = new Set([
  "tel", "tel-country-code", "tel-national", "tel-area-code", "tel-local", "tel-local-prefix",
  "tel-local-suffix", "tel-extension", "email", "impp",
]);
const AUTOFILL_CONTACT_MODIFIERS = new Set(["home", "work", "mobile", "fax", "pager"]);

/** Validates an autocomplete value against the HTML autofill detail-token grammar. "off" is not accepted. */
export function isValidAutocomplete(value: string): boolean {
  const tokens = value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return false;
  if (tokens.length === 1 && tokens[0] === "on") return true;
  let i = 0;
  if (tokens[i]?.startsWith("section-") && tokens[i].length > "section-".length) i++;
  if (tokens[i] === "shipping" || tokens[i] === "billing") i++;
  if (AUTOFILL_CONTACT_MODIFIERS.has(tokens[i])) {
    i++;
    if (!AUTOFILL_CONTACT_FIELDS.has(tokens[i])) return false;
    i++;
  } else if (AUTOFILL_FIELDS.has(tokens[i]) || AUTOFILL_CONTACT_FIELDS.has(tokens[i])) {
    i++;
  } else {
    return false;
  }
  if (tokens[i] === "webauthn") i++;
  return i === tokens.length;
}

const TEXTLIKE_TYPES = new Set(["", "text", "email", "tel", "password", "number", "url"]);

function nameSegments(s: string): string[] {
  return s.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

/** Whether type/name/id indicate a personal-data field covered by WCAG 1.3.5. */
function isPersonalDataField(el: DomNode): boolean {
  const type = (attr(el, "type") ?? "").trim().toLowerCase();
  if (!TEXTLIKE_TYPES.has(type)) return false;
  if (type === "email" || type === "tel" || type === "password") return true;
  for (const raw of [attr(el, "name") ?? "", attr(el, "id") ?? ""]) {
    if (!raw) continue;
    const seg = nameSegments(raw);
    const joined = seg.join("");
    const has = (w: string) => seg.includes(w);
    if (has("email") || has("mail")) return true;
    if (has("phone") || has("tel") || has("telephone")) return true;
    if (has("mobile") && (seg.length === 1 || has("number") || has("no"))) return true;
    if (has("zip") || has("zipcode") || has("postal") || has("postcode")) return true;
    if (has("country") || has("address") || has("street")) return true;
    if (joined === "username" || (has("user") && has("name"))) return true;
    if (has("password")) return true;
    if (/^(cc|ccnumber|cardnumber|creditcard|cvc|cvv|csc)$/.test(seg[0] ?? "")) return true;
    if (joined.includes("cardnumber") || joined.includes("ccnumber")) return true;
    if (/^(fname|lname|surname|fullname|firstname|lastname|givenname|familyname)$/.test(seg[seg.length - 1] ?? "")) return true;
    if (seg[seg.length - 1] === "name") {
      const prev = seg[seg.length - 2];
      if (prev === undefined || ["first", "last", "full", "given", "family", "your", "contact", "billing", "shipping"].includes(prev)) return true;
    }
  }
  return false;
}

function isSubmitControl(el: DomNode): boolean {
  const t = (attr(el, "type") ?? "").trim().toLowerCase();
  if (el.name === "button") return t === "" || t === "submit";
  if (el.name === "input") return t === "submit" || t === "image";
  return false;
}

/** P2: the caller runs this only with --experimental. */
export function checkAutocomplete($: CheerioAPI): Issue[] {
  const formsWithSubmit = new Set<DomNode>();
  const candidates: Array<{ el: DomNode; form: DomNode }> = [];
  walkElements($, (el, ctx) => {
    if (!ctx.form) return;
    if (isSubmitControl(el)) formsWithSubmit.add(ctx.form);
    if (el.name !== "input" || ctx.search || ctx.hidden) return;
    if ((attr(el, "type") ?? "").trim().toLowerCase() === "search") return;
    if (!isPersonalDataField(el)) return;
    const ac = attr(el, "autocomplete");
    if (ac !== undefined && isValidAutocomplete(ac)) return;
    candidates.push({ el, form: ctx.form });
  });
  const offenders = candidates.filter((c) => formsWithSubmit.has(c.form)).map((c) => c.el);
  if (offenders.length === 0) return [];
  return [{
    code: "A11Y_AUTOCOMPLETE_MISSING",
    severity: "low",
    message: `${offenders.length} personal-data field(s) have a missing, invalid or "off" autocomplete value (e.g. ${samplesText(offenders)}).`,
    recommendation: "Add standard autocomplete tokens such as email, postal-code and current-password. They're required for WCAG 2.2 AA (1.3.5) and give agents and password managers unambiguous field semantics.",
  }];
}
