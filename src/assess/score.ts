import type { EvidenceLevel } from "../issues/catalog.js";
import type { PageReport, Severity, SiteReport } from "../types.js";
import { compareStrings } from "./collect.js";
import { AEO_EXTRACT_CODES } from "./findings.js";
import type { AeoGate, AeoScorecard, Finding, ScoreDeduction, Scorecard } from "./types.js";

export const SEVERITY_WEIGHT: Record<Severity, number> = { high: 0.15, medium: 0.06, low: 0.02, info: 0 };
/** Spec 4.1: official 1.0, emerging 0.5, practitioner 0. Uncataloged codes count at full weight. */
export function evidenceWeight(e: EvidenceLevel | null): number {
  if (e === "emerging") return 0.5;
  if (e === "practitioner") return 0;
  return 1;
}

export const SEO_CAPTION =
  "Crawl, index and on-page basics found on the crawled pages, weighted by severity, by how many pages are affected and by how well documented each check is. It does not measure rankings or traffic.";
export const AEO_CAPTION =
  "Measures whether AI answer engines can access, read and attribute your pages. It does not measure or predict how often you are cited.";
export const AGENT_CAPTION =
  "Measures whether AI agents and browser agents can read and operate your pages (accessible names, labels, content that does not depend on JavaScript, stable layout). Agent protocols are listed separately and are not scored.";
export const PROTOCOLS_CAPTION =
  "Inventory only. A missing emerging protocol is neutral; only a broken one is reported as an issue.";

const SEO_PILLARS = new Set(["seo", "performance", "security"]);
const AGENT_USABILITY_CODES = new Map<string, number>([
  ["CONTENT_JS_DEPENDENT", 1],
  ["AGENT_EDGE_BLOCKS_AI_UA", 0.5],
  ["CRUX_CLS_POOR", 1],
  ["CRUX_CLS_NEEDS_IMPROVEMENT", 1],
]);

/** Codes that decide the AEO gates; they don't also count toward extractability. */
export const GATE_CODES = {
  indexable: (c: string) => /^ROBOTS_.*NOINDEX$/.test(c) || c === "HEADER_X_ROBOTS_NOINDEX" || c === "ROBOTS_BLOCKS_ALL",
  aiSearch: (c: string) => c === "AI_SEARCH_CRAWLERS_BLOCKED",
  snippets: (c: string) => c === "AI_SNIPPET_OPTOUT",
  js: (c: string) => c === "CONTENT_JS_DEPENDENT",
  logs: (c: string) => c === "LOG_AI_BOT_BLOCKED",
  robots: (c: string) => c === "ROBOTS_TXT_SERVER_ERROR" || c === "ROBOTS_UNREACHABLE",
};

export function isGateCode(code: string): boolean {
  return Object.values(GATE_CODES).some((fn) => fn(code));
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

function deductionsFor(f: Finding, crawled: number, factor = 1): ScoreDeduction[] {
  const ev = evidenceWeight(f.evidence) * factor;
  if (f.scope === "site" || f.siteWide) {
    const points = SEVERITY_WEIGHT[f.severity] * ev * 100;
    return points > 0 ? [{ code: f.code, severity: f.severity, evidence: f.evidence, ratio: 1, points: round4(points) }] : [];
  }
  const out: ScoreDeduction[] = [];
  for (const s of ["high", "medium", "low"] as Severity[]) {
    if (f.bySeverity[s] === 0) continue;
    const ratio = Math.min(1, f.pagesBySeverity[s] / Math.max(1, crawled));
    const points = SEVERITY_WEIGHT[s] * ev * ratio * 100;
    if (points > 0) out.push({ code: f.code, severity: s, evidence: f.evidence, ratio: round4(ratio), points: round4(points) });
  }
  return out;
}

function scorecard(findings: Finding[], crawled: number, caption: string, factorOf: (code: string) => number = () => 1): Scorecard {
  const deductions = findings.flatMap((f) => deductionsFor(f, crawled, factorOf(f.code)));
  deductions.sort((a, b) => b.points - a.points || compareStrings(a.code, b.code));
  const total = deductions.reduce((n, d) => n + d.points, 0);
  const unscored = findings
    .filter((f) => f.evidence === "practitioner" && f.severity !== "info")
    .map((f) => f.code)
    .sort(compareStrings);
  return { score: Math.max(0, Math.min(100, Math.round(100 - total))), caption, deductions, unscored };
}

export function seoScorecard(findings: Finding[], crawled: number): Scorecard {
  return scorecard(
    findings.filter((f) => SEO_PILLARS.has(f.pillar) && !AEO_EXTRACT_CODES.has(f.code)),
    crawled,
    SEO_CAPTION,
  );
}

export function agentUsabilityScorecard(findings: Finding[], crawled: number, report: SiteReport): Scorecard {
  const scoped = findings.filter(
    (f) => f.pillar === "accessibility" || f.code.startsWith("A11Y_") || AGENT_USABILITY_CODES.has(f.code),
  );
  const card = scorecard(scoped, crawled, AGENT_CAPTION, (c) => AGENT_USABILITY_CODES.get(c) ?? 1);
  // Lab CLS from Lighthouse when no CrUX CLS finding exists. One lab run is noisy,
  // so the deduction is scaled by the share of measured pages that shift, and a
  // lab-only signal is never rated high.
  const hasCruxCls = scoped.some((f) => f.code.startsWith("CRUX_CLS_"));
  const measured = (report.lighthouse ?? [])
    .map((l) => l.metrics?.cumulativeLayoutShift)
    .filter((v): v is number => typeof v === "number");
  const shifting = measured.filter((v) => v > 0.1);
  if (!hasCruxCls && shifting.length > 0) {
    const severity: Severity = Math.max(...shifting) > 0.25 ? "medium" : "low";
    const ratio = round4(shifting.length / measured.length);
    const points = round4(SEVERITY_WEIGHT[severity] * 100 * ratio);
    card.deductions.push({ code: "LIGHTHOUSE_CLS", severity, evidence: "official", ratio, points });
    card.score = Math.max(0, Math.round(card.score - points));
  }
  return card;
}

function keyPages(report: SiteReport): Set<string> {
  const keys = new Set<string>();
  const pages = report.pages ?? [];
  const start = pages.find((p) => p.url === report.startUrl || p.finalUrl === report.startUrl) ?? pages[0];
  if (start) keys.add(start.finalUrl);
  for (const t of (report.linkGraph?.topPages ?? []).slice(0, 10)) keys.add(t.url);
  const traffic = (p: PageReport) =>
    (p.metrics?.gsc?.clicks ?? 0) + (p.metrics?.gsc?.impressions ?? 0) / 100 + (p.metrics?.ga4?.sessions ?? 0);
  pages
    .filter((p) => traffic(p) > 0)
    .sort((a, b) => traffic(b) - traffic(a) || compareStrings(a.finalUrl, b.finalUrl))
    .slice(0, 10)
    .forEach((p) => keys.add(p.finalUrl));
  return keys;
}

export function aeoScorecard(
  findings: Finding[],
  crawled: number,
  report: SiteReport,
  intentional: Set<string>,
  rendered = false,
): AeoScorecard {
  const keys = keyPages(report);
  const startUrl = [...keys][0];
  const matching = (pred: (c: string) => boolean) => findings.filter((f) => pred(f.code));
  const onKeyPages = (fs: Finding[]) => fs.flatMap((f) => f.urls.filter((u) => keys.has(u)));

  const gates: AeoGate[] = [];

  const idx = matching(GATE_CODES.indexable);
  const idxSite = idx.some((f) => f.scope === "site");
  const idxKey = [...new Set(onKeyPages(idx))].sort(compareStrings);
  gates.push({
    id: "indexable",
    label: "Key pages are indexable",
    status: idxSite || idxKey.length > 0 ? "fail" : "pass",
    codes: idx.map((f) => f.code),
    detail: idxSite
      ? "robots.txt or a site-wide rule blocks indexing."
      : idxKey.length > 0
        ? `noindex on key page(s): ${idxKey.join(", ")}`
        : "No noindex on the homepage, top linked or top traffic pages.",
    reach: idxSite || (startUrl !== undefined && idxKey.includes(startUrl)) ? "site" : "pages",
  });

  const ai = matching(GATE_CODES.aiSearch);
  const aiHigh = ai.filter((f) => f.bySeverity.high > 0);
  const aiChecked = Boolean(report.aiPolicy) || Boolean(report.agentReadiness) || report.infrastructure?.robotsTxt?.status != null || ai.length > 0;
  gates.push({
    id: "ai-search-crawlers",
    label: "AI search crawlers can fetch the site",
    status: !aiChecked ? "not-checked" : aiHigh.length > 0 ? "fail" : "pass",
    codes: ai.map((f) => f.code),
    detail:
      aiHigh.length > 0
        ? aiHigh.map((f) => f.messages[0]?.message ?? f.code).join(" ")
        : ai.length > 0
          ? "Some AI search crawlers are limited, not blocked site-wide."
          : aiChecked
            ? "robots.txt does not block the search-purpose AI crawlers."
            : "robots.txt could not be evaluated.",
    reach: "site",
  });

  const snip = matching(GATE_CODES.snippets).filter((f) => !intentional.has(f.code));
  const snipKey = [...new Set(onKeyPages(snip))].sort(compareStrings);
  gates.push({
    id: "snippets",
    label: "Key pages allow snippets",
    status: snipKey.length > 0 ? "fail" : "pass",
    codes: snip.map((f) => f.code),
    detail:
      snipKey.length > 0
        ? `nosnippet/max-snippet on key page(s): ${snipKey.join(", ")}. If this is intentional, it is a policy choice, not a defect.`
        : "No snippet opt-out on key pages.",
    reach: "pages",
  });

  const jsAll = matching(GATE_CODES.js);
  const js = jsAll.filter((f) => f.bySeverity.high > 0);
  const jsStaticPages = jsAll.reduce((n, f) => n + f.pagesBySeverity.medium, 0);
  gates.push({
    id: "js-content",
    label: "Main content is in the HTML (not only after JavaScript)",
    status: js.length > 0 ? "fail" : !rendered && jsStaticPages > 0 ? "not-checked" : "pass",
    codes: (js.length > 0 ? js : jsAll).map((f) => f.code),
    detail:
      js.length > 0
        ? `${js[0].pagesBySeverity.high} page(s) need JavaScript to show their main content.`
        : !rendered && jsStaticPages > 0
          ? `${jsStaticPages} page(s) look JavaScript-dependent in the static HTML. Needs --render to confirm.`
          : rendered
            ? "No page was found to depend on JavaScript for its main content."
            : "The static HTML check found no JavaScript-dependent page. The full check needs --render.",
    reach: js.some((f) => f.pagesBySeverity.high >= crawled / 2) ? "site" : "pages",
  });

  const logs = matching(GATE_CODES.logs);
  gates.push({
    id: "log-ai-bots",
    label: "Verified AI bots are not refused by the server",
    status: logs.length > 0 ? "fail" : "not-checked",
    codes: logs.map((f) => f.code),
    detail: logs.length > 0 ? logs[0].messages[0]?.message ?? "" : "Needs server logs: seo-audit logs <access.log> --site <url>.",
    reach: "site",
  });

  const rob = matching(GATE_CODES.robots);
  gates.push({
    id: "robots-reachable",
    label: "robots.txt does not return a server error",
    status: rob.length > 0 ? "fail" : "pass",
    codes: rob.map((f) => f.code),
    detail: rob.length > 0 ? "A 5xx or unreachable robots.txt makes crawlers treat the whole site as disallowed." : "robots.txt is reachable or absent (404).",
    reach: "site",
  });

  const failing = gates.filter((g) => g.status === "fail");
  const status = failing.some((g) => g.reach === "site") ? "blocked" : failing.length > 0 ? "partially-blocked" : "accessible";

  const extract = findings.filter((f) => (f.pillar === "aeo" || AEO_EXTRACT_CODES.has(f.code)) && !isGateCode(f.code));
  const card = scorecard(extract, crawled, AEO_CAPTION);
  const capped = failing.length > 0;
  return { ...card, score: capped ? Math.min(40, card.score) : card.score, status, gates, capped };
}
