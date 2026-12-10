// Content hygiene: JSON-LD over-escaping and placeholder text left in templates.
//
// SCHEMA_JSONLD_OVERESCAPED (practitioner, Ahrefs Sep 2026): string values in
// JSON-LD that still carry HTML entities (&amp;, &#039;) or a literal
// backslash escape after JSON decoding (`\\/` in the source decodes to `\/`).
// A single `\/` in the source is a valid JSON escape for `/` and is not flagged.
//
// CONTENT_PLACEHOLDER_TEXT (practitioner): "lorem ipsum dolor" filler in the
// page text (outside code samples), placeholder contact emails
// (example.com/.org/.net, yourdomain.com...) and fictional 555-01xx or
// 123-456-7890 phone numbers in mailto:/tel: links, footer/address text or
// JSON-LD email/telephone. Code samples are excluded so developer docs that
// show user@example.com do not fire.

import type { CheerioAPI } from "cheerio";

import type { Issue } from "../types.js";
import { makeIssue, summarizeValues, truncate } from "../crawl/util.js";

const HTML_ENTITY = /&(?:amp|quot|apos|lt|gt|nbsp|#\d{2,7}|#x[0-9a-f]{2,6});/i;
const LITERAL_ESCAPE = /\\(?:\/|u[0-9a-f]{4}|")/i;

interface Finding {
  path: string;
  value: string;
}

function walk(value: unknown, path: string, out: Finding[]): void {
  if (out.length >= 20) return;
  if (typeof value === "string") {
    if (HTML_ENTITY.test(value) || LITERAL_ESCAPE.test(value)) out.push({ path, value });
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item) => walk(item, path, out));
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      walk(child, key, out);
    }
  }
}

/** JSON-LD string values with HTML entities or double escapes. Unparseable blocks are skipped (JSONLD_PARSE_ERROR covers them). */
export function checkJsonLdEscaping(rawScripts: string[]): Issue[] {
  const found: Finding[] = [];
  for (const raw of rawScripts) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw.trim());
    } catch {
      continue;
    }
    walk(parsed, "(root)", found);
  }
  if (found.length === 0) return [];
  const examples = found.map((f) => `${f.path}: ${truncate(JSON.stringify(f.value), 60)}`);
  return [
    makeIssue(
      "SCHEMA_JSONLD_OVERESCAPED",
      "low",
      `${found.length >= 20 ? "20+" : found.length} JSON-LD value(s) contain HTML entities or double escapes that are read literally: ${summarizeValues(examples)}.`,
      "Serialize JSON-LD with a JSON encoder from the raw values; don't HTML-escape them first.",
    ),
  ];
}

const PLACEHOLDER_EMAIL_DOMAIN = /@(?:example\.(?:com|org|net)|(?:your-?(?:domain|site|company|website|email|business))\.(?:com|net|org))$/i;
const EMAIL_IN_TEXT = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
const FICTIONAL_PHONE_TEXT = /(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]?555[\s.-]?01\d{2}\b/g;

/** True for 555-0100..555-0199 (reserved for fiction) and obvious dummy numbers. */
export function isPlaceholderPhone(raw: string): boolean {
  let digits = raw.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
  if (digits.length !== 10) return false;
  if (digits.slice(3, 6) === "555" && digits.slice(6, 8) === "01") return true;
  return digits === "1234567890" || /^0{10}$/.test(digits);
}

function isPlaceholderEmail(raw: string): boolean {
  return PLACEHOLDER_EMAIL_DOMAIN.test(raw.trim());
}

/** Text outside code samples, form fields and scripts. */
function proseText($: CheerioAPI, selector: string): string {
  const parts: string[] = [];
  $(selector).each((_, el) => {
    const clone = $(el).clone();
    clone.find("script, style, noscript, template, code, pre, kbd, samp, textarea, select, svg").remove();
    parts.push(clone.text());
  });
  return parts.join(" ").replace(/\s+/g, " ");
}

function contactValues(nodes: Array<{ node: Record<string, unknown> }>, key: "email" | "telephone"): string[] {
  const out: string[] = [];
  for (const { node } of nodes) {
    const v = node[key];
    for (const item of Array.isArray(v) ? v : [v]) if (typeof item === "string") out.push(item);
  }
  return out;
}

export function checkPlaceholderContent(
  $: CheerioAPI,
  jsonLdNodes: Array<{ node: Record<string, unknown> }>,
  title: string | null,
  h1s: string[],
): Issue[] {
  const found: string[] = [];

  // A page about lorem ipsum (title or H1 names it) is not a template leftover.
  const aboutLorem = /lorem ipsum/i.test(`${title ?? ""} ${h1s.join(" ")}`);
  if (!aboutLorem && /\blorem ipsum dolor\b/i.test(proseText($, "body"))) found.push("lorem ipsum filler text");

  for (const el of $('a[href^="mailto:" i]').toArray()) {
    const rawAddress = ($(el).attr("href") ?? "").slice(7).split("?")[0] ?? "";
    let address = rawAddress;
    try {
      address = decodeURIComponent(rawAddress);
    } catch {
      // keep the raw value
    }
    if (isPlaceholderEmail(address)) found.push(`placeholder email ${address} (mailto link)`);
  }
  for (const el of $('a[href^="tel:" i]').toArray()) {
    const number = ($(el).attr("href") ?? "").slice(4);
    if (isPlaceholderPhone(number)) found.push(`placeholder phone ${number.trim()} (tel link)`);
  }
  const contactText = proseText($, "footer, address, [itemprop=email], [itemprop=telephone]");
  for (const match of contactText.match(EMAIL_IN_TEXT) ?? []) {
    if (isPlaceholderEmail(match)) found.push(`placeholder email ${match} (footer/contact text)`);
  }
  for (const match of contactText.match(FICTIONAL_PHONE_TEXT) ?? []) {
    if (isPlaceholderPhone(match)) found.push(`placeholder phone ${match.trim()} (footer/contact text)`);
  }
  for (const email of contactValues(jsonLdNodes, "email")) {
    const address = email.replace(/^mailto:/i, "");
    if (isPlaceholderEmail(address)) found.push(`placeholder email ${address} (JSON-LD email)`);
  }
  for (const phone of contactValues(jsonLdNodes, "telephone")) {
    if (isPlaceholderPhone(phone)) found.push(`placeholder phone ${phone.trim()} (JSON-LD telephone)`);
  }

  if (found.length === 0) return [];
  return [
    makeIssue(
      "CONTENT_PLACEHOLDER_TEXT",
      "low",
      `Placeholder content was found: ${summarizeValues(found, 4)}.`,
      "Replace the placeholder text and contact details with the real ones.",
    ),
  ];
}
