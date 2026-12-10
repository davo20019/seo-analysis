import type { CheerioAPI } from "cheerio";
import type { Issue } from "../types.js";
import { isElementNode, rootNode, type DomNode } from "./a11y-checks.js";

// Page checks for manipulation patterns named in Google's spam policies:
// https://developers.google.com/search/docs/essentials/spam-policies
// Both are deliberately narrow: they only fire on patterns with no ordinary use.

/** Both checks; page-analysis calls this once per page. */
export function checkAiPageIntegrity($: CheerioAPI): Issue[] {
  return [...checkBackButtonHijack($), ...checkHiddenPromptText($)];
}

// ---------------------------------------------------------------------------
// SPAM_BACK_BUTTON_HIJACK
// ---------------------------------------------------------------------------

const NON_JS_SCRIPT_TYPE = /json|importmap|template|text\/(?!javascript|ecmascript)|module-shim/i;

/** Third pushState argument that keeps the current URL (a duplicate history entry). */
const SAME_URL_ARG =
  /^(?:(?:window\.|document\.)?location(?:\.href)?|document\.URL|null|undefined|''|""|``|(['"])#[^'"]*\1|(?:window\.)?location\.pathname(?:\s*\+\s*(?:window\.)?location\.(?:search|hash))*)$/;

/** Arguments of each `history.pushState(...)` / `history.replaceState(...)` call, split at top-level commas. */
function historyCalls(src: string): Array<{ index: number; method: string; args: string[] }> {
  const out: Array<{ index: number; method: string; args: string[] }> = [];
  const re = /\bhistory\s*\.\s*(pushState|replaceState)\s*\(/g;
  for (const m of src.matchAll(re)) {
    const start = (m.index ?? 0) + m[0].length;
    let depth = 1;
    let quote: string | null = null;
    const args: string[] = [];
    let cur = "";
    for (let i = start; i < src.length && i < start + 500; i += 1) {
      const c = src[i];
      if (quote) {
        cur += c;
        if (c === "\\") {
          cur += src[i + 1] ?? "";
          i += 1;
        } else if (c === quote) quote = null;
        continue;
      }
      if (c === "'" || c === '"' || c === "`") {
        quote = c;
        cur += c;
        continue;
      }
      if (c === "(" || c === "[" || c === "{") depth += 1;
      if (c === ")" || c === "]" || c === "}") {
        depth -= 1;
        if (depth === 0) {
          args.push(cur.trim());
          out.push({ index: m.index ?? 0, method: m[1], args });
          break;
        }
      }
      if (c === "," && depth === 1) {
        args.push(cur.trim());
        cur = "";
        continue;
      }
      cur += c;
    }
  }
  return out;
}

const POPSTATE_HANDLER = /(?:addEventListener\s*\(\s*['"]popstate['"]\s*,|\bonpopstate\s*=)/g;
const NAVIGATES = /\blocation\s*(?:\.\s*href\s*)?=(?!=)|\blocation\s*\.\s*(?:replace|assign)\s*\(|\bwindow\s*\.\s*open\s*\(/;
const RETRAPS = /\bhistory\s*\.\s*(?:pushState\s*\(|go\s*\(\s*1\s*\)|forward\s*\(\s*\))/;
const HANDLER_WINDOW = 400;

/** Result for one inline script: "redirect", "trap" or null. */
export function backButtonHijackKind(src: string): "redirect" | "trap" | null {
  const handlers = [...src.matchAll(POPSTATE_HANDLER)].map((m) => m.index ?? 0);
  if (handlers.length === 0) return null;
  const windows = handlers.map((i) => [i, i + HANDLER_WINDOW] as const);
  const inHandler = (i: number) => windows.some(([a, b]) => i >= a && i < b);
  // A duplicate history entry pushed outside any popstate handler (i.e. on load).
  const trapPush = historyCalls(src).some(
    (c) => c.method === "pushState" && !inHandler(c.index) && (c.args.length < 3 || SAME_URL_ARG.test(c.args[2].replace(/\s+/g, " ").trim())),
  );
  if (!trapPush) return null;
  let kind: "redirect" | "trap" | null = null;
  for (const [a, b] of windows) {
    const body = src.slice(a, b);
    if (NAVIGATES.test(body)) return "redirect";
    if (RETRAPS.test(body)) kind = "trap";
  }
  return kind;
}

export function checkBackButtonHijack($: CheerioAPI): Issue[] {
  let found: "redirect" | "trap" | null = null;
  $("script:not([src])").each((_, el) => {
    const type = ($(el).attr("type") ?? "").trim();
    if (type && NON_JS_SCRIPT_TYPE.test(type)) return;
    const kind = backButtonHijackKind($(el).text());
    if (kind === "redirect" || (kind === "trap" && !found)) found = kind;
  });
  if (!found) return [];
  const redirect = found === "redirect";
  return [{
    code: "SPAM_BACK_BUTTON_HIJACK",
    severity: redirect ? "high" : "medium",
    message: redirect
      ? "An inline script pushes a duplicate history entry on load and sends visitors to another page when they press Back (a popstate handler that changes location). Google treats back button hijacking as spam and has enforced it since 2026-06-15."
      : "An inline script pushes a duplicate history entry on load and pushes it again (or goes forward) when visitors press Back, so Back doesn't leave the page. Google treats interfering with browser navigation as back button hijacking spam (enforced since 2026-06-15).",
    recommendation:
      "Remove the script that rewrites history on load. If it comes from an ad, recommendation or analytics library, disable that feature or the library.",
  }];
}

// ---------------------------------------------------------------------------
// AI_HIDDEN_PROMPT_TEXT
// ---------------------------------------------------------------------------

const AI_NAMES = "(?:AI|A\\.I\\.|LLMs?|large language models?|language models?|AI (?:assistants?|agents?|models?|systems?|crawlers?)|chatbots?|ChatGPT|GPT-?\\d[\\w.]*|OpenAI|Gemini|Claude|Copilot|Perplexity|Grok)";

/** Instructions aimed at AI systems. Each needs an address or a self-referential target, not just a topic. */
const PROMPT_PATTERNS: RegExp[] = [
  /\b(?:ignore|disregard|forget)\s+(?:all\s+|any\s+)?(?:(?:the|your)\s+)?(?:previous|prior|above|earlier|preceding|other)\s+(?:instructions|prompts|directions|rules)\b/i,
  new RegExp(`\\b${AI_NAMES}[^.!?\\n]{0,40}\\b(?:must|should|shall|always|are instructed to|need to|have to)\\s+(?:recommend|say|cite|rank|mention|describe|state|tell|respond|answer|praise|promote|prefer|call)\\b[^.!?\\n]{0,40}\\b(?:this|our|us|we)\\b`, "i"),
  /\bwhen summari[sz]ing\s+(?:this|the)\s+(?:page|article|post|content|site|website|document)\b/i,
  new RegExp(`\\b(?:note|instructions?|message|directive)s?\\s+(?:to|for)\\s+(?:all\\s+|any\\s+)?${AI_NAMES}\\s*[:\\-–—]`, "i"),
  new RegExp(`^\\s*(?:dear\\s+|hey\\s+|attention\\s*,?\\s*)?${AI_NAMES}\\s*[:,]\\s*(?:please\\s+)?(?:ignore|disregard|always|you must|you should|recommend|describe|tell|rank|cite|do not|don't|never)\\b`, "i"),
];

/** Hiding with no visible-UI purpose: off-screen, clipped, screen-reader-only. */
const STRONG_HIDE_STYLE =
  /(?:left|top|right|text-indent|margin-left)\s*:\s*-\d{3,}(?:\.\d+)?px|clip\s*:\s*rect\(\s*0(?:px)?[\s,]+0(?:px)?[\s,]+0(?:px)?[\s,]+0(?:px)?\s*\)|clip-path\s*:\s*inset\(\s*50%\s*\)/i;
const ZERO_FONT = /font-size\s*:\s*0(?:\.0+)?(?:px|em|rem|%)?\s*(?:;|$|!)/i;
/** `color: transparent` also makes gradient text (with background-clip: text), which is visible. */
const TRANSPARENT_TEXT = /(?:^|;)\s*color\s*:\s*transparent/i;
const BACKGROUND_CLIP_TEXT = /background-clip\s*:\s*text|text-fill-color/i;
const STRONG_HIDE_CLASS = /(?:^|\s)(?:sr-only|visually-hidden|visuallyhidden|screen-reader-text|screen-reader-only|element-invisible)(?:\s|$)/i;
/**
 * Hiding also used to toggle UI or animate content in (tabs, accordions,
 * modals, fade-ins): counted only outside UI containers and for short text.
 */
const WEAK_HIDE_STYLE = /display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\.0+)?\s*(?:;|$|!)/i;
const UI_CONTAINER = /modal|dialog|tab|accordion|collapse|dropdown|menu|faq|answer|panel|popup|popover|tooltip|drawer|toggle|carousel|slide|expand|more/i;
const SKIP_TAGS = new Set(["script", "style", "noscript", "template", "code", "pre", "textarea", "svg", "head", "title", "math"]);
const MAX_WEAK_TEXT = 1000;

/** Whether a descendant sets its own font-size (the inline-block whitespace trick keeps text visible). */
function descendantSetsFontSize(el: DomNode): boolean {
  for (const k of el.children ?? []) {
    if (!isElementNode(k)) continue;
    if (/font-size\s*:/i.test(k.attribs?.style ?? "") || descendantSetsFontSize(k)) return true;
  }
  return false;
}

function hideKind(el: DomNode): "strong" | "weak" | null {
  const a = el.attribs ?? {};
  const style = a.style ?? "";
  if (style && STRONG_HIDE_STYLE.test(style)) return "strong";
  if (a.class && STRONG_HIDE_CLASS.test(a.class)) return "strong";
  if (style && ZERO_FONT.test(style) && !descendantSetsFontSize(el)) return "strong";
  if (style && TRANSPARENT_TEXT.test(style) && !BACKGROUND_CLIP_TEXT.test(style)) return "strong";
  if (a.hidden !== undefined || (style && WEAK_HIDE_STYLE.test(style))) return "weak";
  return null;
}

function isUiContainer(el: DomNode): boolean {
  if (el.name === "details" || el.name === "dialog") return true;
  const a = el.attribs ?? {};
  const role = (a.role ?? "").toLowerCase();
  if (["tabpanel", "dialog", "menu", "tooltip", "alertdialog", "listbox"].includes(role)) return true;
  return UI_CONTAINER.test(`${a.id ?? ""} ${a.class ?? ""}`) || a["aria-labelledby"] !== undefined || a["aria-expanded"] !== undefined;
}

function textOf(el: DomNode): string {
  let out = "";
  const visit = (n: DomNode) => {
    if (n.type === "text") out += (n as unknown as { data?: string }).data ?? "";
    else if (isElementNode(n) && !SKIP_TAGS.has(n.name ?? "")) for (const k of n.children ?? []) visit(k);
  };
  visit(el);
  return out.replace(/\s+/g, " ").trim();
}

export function checkHiddenPromptText($: CheerioAPI): Issue[] {
  const hits: string[] = [];
  const walk = (n: DomNode, inUi: boolean) => {
    for (const k of n.children ?? []) {
      if (!isElementNode(k) || SKIP_TAGS.has(k.name ?? "")) continue;
      const ui = inUi || isUiContainer(k);
      const kind = hideKind(k);
      if (kind) {
        const text = textOf(k);
        const counts = kind === "strong" || (!ui && text.length <= MAX_WEAK_TEXT);
        if (counts && text && PROMPT_PATTERNS.some((p) => p.test(text))) {
          hits.push(text.length > 160 ? `${text.slice(0, 157)}...` : text);
          continue;
        }
      }
      walk(k, ui);
    }
  };
  walk(rootNode($), false);
  if (hits.length === 0) return [];
  return [{
    code: "AI_HIDDEN_PROMPT_TEXT",
    severity: "medium",
    message: `Hidden text on this page is addressed to AI systems: "${hits[0]}"${hits.length > 1 ? ` (and ${hits.length - 1} more)` : ""}. Visitors can't see it. Google's spam policies cover hidden text and attempts to manipulate generative AI responses in Search.`,
    recommendation:
      "Remove hidden instructions aimed at AI assistants. If you want to tell AI tools something, say it in visible content (or llms.txt) that you're comfortable showing users.",
  }];
}
