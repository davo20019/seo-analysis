// Extracts what Lighthouse found from its JSON report: every failing audit in
// the four categories with its savings and the resources or elements involved,
// the LCP element with its phases, and the elements that shifted most.

import type { LighthouseAuditResult, LighthouseElement, LighthouseReport } from "./types.js";
import { LIGHTHOUSE_SKIPPED_AUDITS } from "./lighthouse-audits.js";

type Json = Record<string, unknown>;

const CATEGORIES = ["performance", "accessibility", "best-practices", "seo"] as const;
const FAILING_MODES = new Set(["binary", "numeric", "metricSavings"]);
const MAX_ITEMS = 10;

const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
/** Lighthouse uses non-breaking spaces in display values. */
const clean = (s: string): string => s.replace(/[  ]/g, " ").replace(/\s+/g, " ").trim();

function kib(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MiB` : `${Math.round(bytes / 1024)} KiB`;
}

function element(node: unknown): LighthouseElement | null {
  if (!isObj(node)) return null;
  const selector = str(node.selector);
  const snippet = str(node.snippet);
  const label = str(node.nodeLabel);
  if (!selector && !snippet && !label) return null;
  return {
    selector,
    snippet: snippet ? clean(snippet).slice(0, 160) : null,
    label: label ? clean(label).slice(0, 100) : null,
  };
}

export function describeElement(e: LighthouseElement): string {
  const parts = [e.selector ?? e.snippet ?? ""];
  if (e.label && e.label !== e.selector) parts.push(`"${e.label}"`);
  return parts.filter(Boolean).join(" ");
}

/** "[Learn more about X](https://...)" → the URL. */
function docsUrl(description: unknown): string | null {
  if (typeof description !== "string") return null;
  const m = description.match(/\]\((https?:\/\/[^)\s]+)\)/);
  return m ? m[1] : null;
}

/** Long ad and tracking URLs bloat output; keep origin + path and a hint that a query existed. */
function shortUrl(u: string | null | undefined): string | null {
  if (!u) return null;
  if (u.startsWith("data:")) return "data: URI";
  try {
    const url = new URL(u);
    const base = `${url.origin}${url.pathname}`;
    const out = url.search ? `${base}?…` : base;
    return out.length > 120 ? `${out.slice(0, 117)}…` : out;
  } catch {
    return u.length > 120 ? `${u.slice(0, 117)}…` : u;
  }
}

function describeItem(item: Json): string | null {
  const node = element(item.node);
  const subject =
    shortUrl(str(item.url)) ??
    (node ? describeElement(node) : null) ??
    str(item.href) ??
    shortUrl(str(item.source && isObj(item.source) ? item.source.url : null)) ??
    str(item.name) ??
    str(item.entity && isObj(item.entity) ? item.entity.text : item.entity) ??
    str(item.groupLabel) ??
    str(item.label);
  if (!subject) return null;
  const extras: string[] = [];
  const wastedBytes = num(item.wastedBytes);
  const wastedMs = num(item.wastedMs);
  const totalBytes = num(item.totalBytes) ?? num(item.transferSize);
  const blocking = num(item.blockingTime);
  const duration = num(item.duration) ?? num(item.total);
  if (wastedBytes !== undefined) extras.push(`saves ${kib(wastedBytes)}`);
  else if (totalBytes !== undefined) extras.push(kib(totalBytes));
  if (wastedMs !== undefined) extras.push(`saves ${Math.round(wastedMs)} ms`);
  if (blocking !== undefined && blocking > 0) extras.push(`blocks ${Math.round(blocking)} ms`);
  else if (duration !== undefined && wastedMs === undefined) extras.push(`${Math.round(duration)} ms`);
  if (typeof item.text === "string" && str(item.href)) extras.push(`text "${clean(item.text).slice(0, 60)}"`);
  const cacheMs = num(item.cacheLifetimeMs);
  if (cacheMs !== undefined) extras.push(cacheMs === 0 ? "no cache" : `cached ${Math.round(cacheMs / 60000)} min`);
  return extras.length > 0 ? `${subject} (${extras.join(", ")})` : subject;
}

/** Table items; for list-type details (LH 12), the items of the first table inside. */
function tableItems(details: unknown): Json[] {
  if (!isObj(details)) return [];
  const items = Array.isArray(details.items) ? details.items.filter(isObj) : [];
  if (details.type === "list") {
    const first = items.find((i) => i.type === "table");
    return first && Array.isArray(first.items) ? first.items.filter(isObj) : [];
  }
  // Accessibility audits nest failing nodes per check under subItems; the top level is enough.
  return items;
}

function savingsOf(audit: Json): LighthouseAuditResult["savings"] {
  const out: LighthouseAuditResult["savings"] = {};
  const ms = isObj(audit.metricSavings) ? audit.metricSavings : {};
  const lcp = num(ms.LCP);
  const fcp = num(ms.FCP);
  const tbt = num(ms.TBT);
  const cls = num(ms.CLS);
  if (lcp) out.lcpMs = Math.round(lcp);
  if (fcp) out.fcpMs = Math.round(fcp);
  if (tbt) out.tbtMs = Math.round(tbt);
  if (cls) out.cls = Math.round(cls * 1000) / 1000;
  const details = isObj(audit.details) ? audit.details : {};
  const overallMs = num(details.overallSavingsMs);
  const overallBytes = num(details.overallSavingsBytes);
  if (overallMs) out.ms = Math.round(overallMs);
  if (overallBytes) out.bytes = Math.round(overallBytes);
  return out;
}

export function failingAudits(parsed: Json): LighthouseAuditResult[] {
  const audits = isObj(parsed.audits) ? parsed.audits : {};
  const categories = isObj(parsed.categories) ? parsed.categories : {};
  const out: LighthouseAuditResult[] = [];
  const seen = new Set<string>();
  for (const category of CATEGORIES) {
    const cat = categories[category];
    if (!isObj(cat) || !Array.isArray(cat.auditRefs)) continue;
    for (const ref of cat.auditRefs) {
      if (!isObj(ref) || typeof ref.id !== "string") continue;
      // Performance insight audits in the hidden group repeat the classic diagnostics.
      // Other categories put real audits there (e.g. accessibility's label-content-name-mismatch).
      if ((ref.group === "hidden" && category === "performance") || LIGHTHOUSE_SKIPPED_AUDITS.has(ref.id)) continue;
      const key = `${category}:${ref.id}`;
      if (seen.has(key)) continue;
      const audit = audits[ref.id];
      if (!isObj(audit)) continue;
      const score = num(audit.score);
      if (score === undefined || score >= 0.9) continue;
      if (!FAILING_MODES.has(String(audit.scoreDisplayMode))) continue;
      seen.add(key);
      const items = tableItems(audit.details);
      const described = items.map(describeItem).filter((x): x is string => x !== null);
      out.push({
        id: ref.id,
        category,
        title: clean(String(audit.title ?? ref.id)),
        score: Math.round(score * 100) / 100,
        displayValue: typeof audit.displayValue === "string" && audit.displayValue ? clean(audit.displayValue) : null,
        weight: num(ref.weight) ?? 0,
        savings: savingsOf(audit),
        items: described.slice(0, MAX_ITEMS),
        itemCount: described.length,
        docsUrl: docsUrl(audit.description),
      });
    }
  }
  const impact = (a: LighthouseAuditResult) =>
    Math.max(a.savings.lcpMs ?? 0, a.savings.fcpMs ?? 0, a.savings.tbtMs ?? 0, a.savings.ms ?? 0);
  return out.sort(
    (x, y) =>
      CATEGORIES.indexOf(x.category) - CATEGORIES.indexOf(y.category) ||
      impact(y) - impact(x) ||
      y.weight - x.weight ||
      x.score - y.score ||
      (x.id < y.id ? -1 : x.id > y.id ? 1 : 0),
  );
}

export function lcpElement(parsed: Json): LighthouseReport["lcpElement"] {
  const audits = isObj(parsed.audits) ? parsed.audits : {};
  const audit = audits["largest-contentful-paint-element"];
  if (!isObj(audit) || !isObj(audit.details)) return null;
  const details = audit.details;
  const tables = details.type === "list" && Array.isArray(details.items) ? details.items.filter(isObj) : [details];
  let found: LighthouseElement | null = null;
  const phases: Record<string, number> = {};
  for (const t of tables) {
    for (const item of Array.isArray(t.items) ? t.items.filter(isObj) : []) {
      if (!found) found = element(item.node);
      const phase = str(item.phase);
      const timing = num(item.timing);
      if (phase && timing !== undefined) phases[phase] = Math.round(timing);
    }
  }
  if (!found) return null;
  return Object.keys(phases).length > 0 ? { ...found, phases } : found;
}

export function layoutShifts(parsed: Json): NonNullable<LighthouseReport["layoutShifts"]> {
  const audits = isObj(parsed.audits) ? parsed.audits : {};
  const audit = audits["layout-shifts"];
  if (!isObj(audit)) return [];
  const out: NonNullable<LighthouseReport["layoutShifts"]> = [];
  for (const item of tableItems(audit.details)) {
    const e = element(item.node);
    const score = num(item.score);
    if (e && score !== undefined) out.push({ ...e, score: Math.round(score * 1000) / 1000 });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 5);
}

export function lighthouseDetails(parsed: Json): Pick<
  LighthouseReport,
  "audits" | "lcpElement" | "layoutShifts" | "lighthouseVersion" | "formFactor"
> {
  const config = isObj(parsed.configSettings) ? parsed.configSettings : {};
  return {
    lighthouseVersion: str(parsed.lighthouseVersion),
    formFactor: str(config.formFactor),
    audits: failingAudits(parsed),
    lcpElement: lcpElement(parsed),
    layoutShifts: layoutShifts(parsed),
  };
}
