// Turns Lighthouse results into page issues, so lab findings land in the same
// findings, action plan and output formats as the crawl's own checks.

import type { Issue, LighthouseAuditResult, LighthouseReport, PageReport, Severity } from "./types.js";
import { describeElement } from "./lighthouse-parse.js";
import { LIGHTHOUSE_FALLBACK_CODES, LIGHTHOUSE_METRIC_CODES, LIGHTHOUSE_PERF_AUDIT_BY_ID } from "./lighthouse-audits.js";

const LAB = "Lighthouse lab result (simulated mobile load)";

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

function metricIssues(r: LighthouseReport): Issue[] {
  const m = r.metrics;
  const out: Issue[] = [];
  const lcp = m.largestContentfulPaintMs;
  if (lcp !== null && lcp > 2500) {
    const el = r.lcpElement;
    const where = el ? ` LCP element: ${describeElement(el)}.` : "";
    const phases = el?.phases
      ? ` Phases: ${Object.entries(el.phases).map(([k, v]) => `${k} ${v} ms`).join(", ")}.`
      : "";
    out.push({
      code: LIGHTHOUSE_METRIC_CODES.lcp,
      severity: lcp > 4000 ? "medium" : "low",
      message: `${LAB}: Largest Contentful Paint ${seconds(lcp)} (good is at most 2.5 s).${where}${phases}`,
      recommendation: "Work on the largest LCP phase first (server response, resource load delay, load time or render delay).",
    });
  }
  const fcp = m.firstContentfulPaintMs;
  if (fcp !== null && fcp > 1800) {
    out.push({
      code: LIGHTHOUSE_METRIC_CODES.fcp,
      severity: "low",
      message: `${LAB}: First Contentful Paint ${seconds(fcp)} (good is at most 1.8 s).`,
      recommendation: "Reduce server response time and render-blocking resources.",
    });
  }
  const tbt = m.totalBlockingTimeMs;
  if (tbt !== null && tbt > 200) {
    out.push({
      code: LIGHTHOUSE_METRIC_CODES.tbt,
      severity: tbt > 600 ? "medium" : "low",
      message: `${LAB}: Total Blocking Time ${Math.round(tbt)} ms (good is at most 200 ms).`,
      recommendation: "Reduce and split JavaScript work on the main thread.",
    });
  }
  const cls = m.cumulativeLayoutShift;
  if (cls !== null && cls > 0.1) {
    const shifted = (r.layoutShifts ?? []).filter((s) => s.score > 0).slice(0, 3);
    const which = shifted.length > 0
      ? ` Largest shifts: ${shifted.map((s) => `${describeElement(s)} (${s.score})`).join("; ")}.`
      : "";
    out.push({
      code: LIGHTHOUSE_METRIC_CODES.cls,
      severity: cls > 0.25 ? "medium" : "low",
      message: `${LAB}: Cumulative Layout Shift ${cls} (good is at most 0.1).${which}`,
      recommendation: "Reserve space for content that loads late.",
    });
  }
  return out;
}

function savingsText(a: LighthouseAuditResult): string {
  const s = a.savings;
  const parts: string[] = [];
  if (s.lcpMs) parts.push(`LCP ${s.lcpMs} ms`);
  if (s.fcpMs) parts.push(`FCP ${s.fcpMs} ms`);
  if (s.tbtMs) parts.push(`TBT ${s.tbtMs} ms`);
  if (s.cls) parts.push(`CLS ${s.cls}`);
  return parts.length > 0 ? ` Estimated savings: ${parts.join(", ")}.` : "";
}

/** A performance opportunity Lighthouse failed but estimates saves nothing. */
function noSavings(a: LighthouseAuditResult): boolean {
  const s = a.savings;
  return a.category === "performance" && !s.lcpMs && !s.fcpMs && !s.tbtMs && !s.cls && !s.ms && !s.bytes;
}

/** Lighthouse's robots.txt validator predates Cloudflare's Content-Signal directive. */
function contentSignalOnly(a: LighthouseAuditResult): boolean {
  return a.id === "robots-txt" && a.items.length > 0 && a.items.every((i) => /content-signal/i.test(i));
}

function severityOf(a: LighthouseAuditResult): Severity {
  if (noSavings(a) || contentSignalOnly(a)) return "info";
  if (a.category === "performance") {
    const s = a.savings;
    const big = (s.lcpMs ?? 0) >= 1000 || (s.fcpMs ?? 0) >= 1000 || (s.tbtMs ?? 0) >= 300 || (s.ms ?? 0) >= 1000 || (s.cls ?? 0) >= 0.1;
    return big ? "medium" : "low";
  }
  if (a.category === "accessibility") return a.weight >= 7 ? "medium" : "low";
  return "low";
}

function auditIssue(a: LighthouseAuditResult): Issue {
  const mapped = a.category === "performance" ? LIGHTHOUSE_PERF_AUDIT_BY_ID.get(a.id) : undefined;
  const code = mapped?.code ?? LIGHTHOUSE_FALLBACK_CODES[a.category];
  const head = mapped ? `${a.title}` : `${a.title} [${a.category}/${a.id}]`;
  const value = a.displayValue ? `: ${a.displayValue}` : "";
  const items = a.items.length > 0
    ? ` ${a.itemCount > a.items.length ? `Top ${a.items.length} of ${a.itemCount}` : a.items.length === 1 ? "Item" : "Items"}: ${a.items.join("; ")}.`
    : "";
  const docs = !mapped && a.docsUrl ? ` Docs: ${a.docsUrl}` : "";
  const note = contentSignalOnly(a)
    ? " Only the Content-Signal line (Cloudflare's AI-use directive) is unknown to Lighthouse; Google ignores lines it doesn't understand, so this isn't a crawling problem."
    : noSavings(a)
      ? " Lighthouse estimates no measurable savings on this page."
      : "";
  return {
    code,
    severity: severityOf(a),
    message: `${LAB}. ${head}${value}.${savingsText(a)}${items}${note}${docs}`,
    recommendation: mapped?.fix ?? "Follow the linked Lighthouse documentation for this audit.",
  };
}

export function lighthouseIssues(r: LighthouseReport): Issue[] {
  if (r.error) return [];
  return [...metricIssues(r), ...(r.audits ?? []).map(auditIssue)];
}

/** Adds each Lighthouse report's issues to the crawled page it measured. */
export function applyLighthouseIssues(pages: PageReport[], reports: LighthouseReport[]): void {
  for (const r of reports) {
    const page = pages.find((p) => p.finalUrl === r.requestedUrl) ?? pages.find((p) => p.finalUrl === r.finalUrl);
    if (!page) continue;
    page.issues.push(...lighthouseIssues(r));
    // A measured LCP element beats the static guess: if it isn't an image, a lazy
    // image on the page isn't delaying LCP.
    const lcp = r.lcpElement;
    if (lcp && !/\bimg\b|<img/i.test(`${lcp.selector ?? ""} ${lcp.snippet ?? ""}`)) {
      page.issues = page.issues.filter((i) => i.code !== "PERF_LCP_IMAGE_LAZY");
    }
  }
}
