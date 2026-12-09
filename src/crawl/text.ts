import type { CheerioAPI } from "cheerio";

/** Structural view of the domhandler nodes cheerio produces. */
interface DomNode {
  type: string;
  data?: string;
  name?: string;
  attribs?: Record<string, string>;
  children?: DomNode[];
}

/** Elements whose contents are never rendered as page text. */
const NON_TEXT_ELEMENTS = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "svg",
  "math",
  "iframe",
  "object",
  "embed",
  "canvas",
  "video",
  "audio",
  "head",
  "title",
  "meta",
  "link",
  "select",
  "datalist",
]);

/**
 * Elements that start a new line of text when rendered. Links are included:
 * adjacent nav links ("About", "Services") are almost always laid out as
 * separate items even when the markup has no whitespace between them.
 */
const BLOCK_ELEMENTS = new Set([
  "a", "address", "article", "aside", "blockquote", "body", "br", "button", "caption",
  "dd", "details", "dialog", "div", "dl", "dt", "fieldset", "figcaption", "figure",
  "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hgroup", "hr",
  "html", "img", "input", "label", "legend", "li", "main", "menu", "nav", "ol",
  "option", "p", "pre", "section", "summary", "table", "tbody", "td", "textarea",
  "tfoot", "th", "thead", "tr", "ul",
]);

const DISPLAY_NONE = /(?:^|;)\s*display\s*:\s*none\s*(?:!important\s*)?(?:;|$)/i;

function isHidden(element: DomNode): boolean {
  const attribs = element.attribs ?? {};
  if ("hidden" in attribs && attribs.hidden.toLowerCase() !== "until-found") return true;
  const style = attribs.style;
  return typeof style === "string" && DISPLAY_NONE.test(style);
}

function collect(node: DomNode, out: string[], skip: ReadonlySet<string> = NON_TEXT_ELEMENTS): void {
  if (node.type === "text") {
    out.push(node.data ?? "");
    return;
  }

  if (node.type !== "tag" && node.type !== "root") {
    // comments, directives, CDATA, <script>/<style> (typed separately by domhandler)
    return;
  }

  const element = node;
  const name = element.name?.toLowerCase();

  if (name && (skip.has(name) || isHidden(element))) {
    return;
  }

  const block = name !== undefined && BLOCK_ELEMENTS.has(name);
  if (block) out.push(" ");
  for (const child of element.children ?? []) {
    collect(child, out, skip);
  }
  if (block) out.push(" ");
}

/**
 * Visible body text: skips script/style/noscript/template/svg/iframe and
 * elements hidden via the `hidden` attribute or inline `display:none`, and
 * separates block elements and `<br>` with whitespace. `aria-hidden` content
 * is still visible on screen, so it is kept.
 */
export function extractVisibleText($: CheerioAPI): string {
  const body = ($("body").get(0) ?? $.root().get(0)) as unknown as DomNode | undefined;
  if (!body) return "";
  const out: string[] = [];
  collect(body, out);
  return out.join("").replace(/\s+/gu, " ").trim();
}

/** Page chrome excluded from the main-content text. */
const MAIN_CONTENT_SKIP: ReadonlySet<string> = new Set([...NON_TEXT_ELEMENTS, "nav", "header", "footer"]);

/**
 * The element holding the page's main content: `<main>`, then `[role=main]`,
 * then a single `<article>`, else `<body>`. Several `<article>` elements
 * (archive/listing pages) fall back to body.
 */
export function mainContentRoot($: CheerioAPI): DomNode | undefined {
  const main = $("main").get(0) ?? $('[role="main" i]').get(0);
  if (main) return main as unknown as DomNode;
  const articles = $("article");
  if (articles.length === 1) return articles.get(0) as unknown as DomNode;
  return ($("body").get(0) ?? $.root().get(0)) as unknown as DomNode | undefined;
}

/**
 * Visible text of the main content (see mainContentRoot) without script,
 * style, noscript, template, svg, nav, header and footer. Used for word
 * counts and the AEO content checks so site chrome doesn't count.
 */
export function mainContentText($: CheerioAPI): string {
  const root = mainContentRoot($);
  if (!root) return "";
  const out: string[] = [];
  for (const child of root.children ?? []) collect(child, out, MAIN_CONTENT_SKIP);
  return out.join("").replace(/\s+/gu, " ").trim();
}

/** Counts whitespace-separated words (any Unicode whitespace). */
export function countWords(text: string | null | undefined): number {
  if (!text) return 0;
  return text.split(/\s+/u).filter(Boolean).length;
}
