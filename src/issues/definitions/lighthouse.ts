// Catalog entries for findings derived from Lighthouse (`--lighthouse`).
// Lab data: one simulated mobile load per page, so values vary between runs.
// Field data (`--crux`) is what Google uses; these findings explain causes.

import type { IssueDefinition } from "../catalog.js";
import { LIGHTHOUSE_PERF_AUDITS } from "../../lighthouse-audits.js";

const WEB = "https://web.dev/articles";
const CWV = "https://developers.google.com/search/docs/appearance/core-web-vitals";
const SCORING = "https://developer.chrome.com/docs/lighthouse/performance/performance-scoring";

const LAB_NOTE = " Lab result from one simulated mobile load; confirm with field data (--crux) before prioritizing.";

const METRICS: IssueDefinition[] = [
  {
    code: "LH_LAB_LCP_SLOW",
    severity: "medium",
    pillar: "performance",
    title: "Slow Largest Contentful Paint (lab)",
    why: "LCP over 2.5 s means the main content appears late. The message names the LCP element and where the time goes (server response, load delay, load time, render delay)." + LAB_NOTE,
    fix: "Work on the largest phase first: slow server response → cache HTML; load delay → make the LCP resource discoverable in the HTML and preload it; render delay → remove render-blocking CSS and JavaScript.",
    platformFixes: {
      nextjs: "Set `priority` on the hero <Image>, use next/font, and statically generate the page where possible.",
      wordpress: "Enable full-page caching, exclude the hero image from lazy-loading, and defer non-critical JavaScript.",
    },
    evidence: "official",
    sources: [`${WEB}/lcp`, `${WEB}/optimize-lcp`, CWV],
    scope: "page",
  },
  {
    code: "LH_LAB_FCP_SLOW",
    severity: "low",
    pillar: "performance",
    title: "Slow First Contentful Paint (lab)",
    why: "FCP over 1.8 s means the page stays blank for a while; usually render-blocking resources or a slow server response." + LAB_NOTE,
    fix: "Reduce server response time and remove render-blocking resources (see the other Lighthouse findings for this page).",
    evidence: "official",
    sources: [`${WEB}/fcp`, SCORING],
    scope: "page",
  },
  {
    code: "LH_LAB_TBT_HIGH",
    severity: "medium",
    pillar: "performance",
    title: "High Total Blocking Time (lab)",
    why: "TBT over 200 ms means long JavaScript tasks block the main thread; it is the lab proxy for slow interactions (INP)." + LAB_NOTE,
    fix: "Ship less JavaScript, split long tasks, and delay third-party scripts; the JavaScript execution findings list the costliest scripts.",
    evidence: "official",
    sources: [`${WEB}/tbt`, CWV],
    scope: "page",
  },
  {
    code: "LH_LAB_CLS_HIGH",
    severity: "medium",
    pillar: "performance",
    title: "Layout shifts (lab)",
    why: "CLS over 0.1 means content moves while the page loads. The message lists the elements that shifted most." + LAB_NOTE,
    fix: "Reserve space for images, embeds and late content (width/height or aspect-ratio), and avoid inserting content above existing content.",
    evidence: "official",
    sources: [`${WEB}/cls`, CWV],
    scope: "page",
  },
];

const FALLBACKS: IssueDefinition[] = [
  {
    code: "LH_PERF_AUDIT_FAILED",
    severity: "low",
    pillar: "performance",
    title: "Lighthouse performance audit failed",
    why: "A Lighthouse performance diagnostic failed. The message names the audit, its estimated savings and the resources involved." + LAB_NOTE,
    fix: "Follow the audit's documentation linked in the message.",
    evidence: "official",
    sources: [SCORING],
    scope: "page",
  },
  {
    code: "LH_A11Y_AUDIT_FAILED",
    severity: "medium",
    pillar: "accessibility",
    title: "Lighthouse accessibility audit failed",
    why: "Checked in a real browser (axe-core), so it covers what static HTML can't, such as color contrast. The message names the audit and the failing elements.",
    fix: "Fix the elements listed; the audit's documentation is linked in the message.",
    evidence: "official",
    sources: ["https://developer.chrome.com/docs/lighthouse/accessibility/scoring", "https://www.w3.org/WAI/standards-guidelines/wcag/"],
    scope: "page",
  },
  {
    code: "LH_BEST_PRACTICES_AUDIT_FAILED",
    severity: "low",
    pillar: "security",
    title: "Lighthouse best-practices audit failed",
    why: "Lighthouse's best-practices checks cover HTTPS, deprecated APIs, console errors, third-party cookies and similar. Few of them affect search directly.",
    fix: "Review the audit named in the message; its documentation is linked.",
    evidence: "practitioner",
    sources: ["https://developer.chrome.com/docs/lighthouse/best-practices/is-on-https"],
    scope: "page",
  },
  {
    code: "LH_SEO_AUDIT_FAILED",
    severity: "low",
    pillar: "seo",
    title: "Lighthouse SEO audit failed",
    why: "Lighthouse's SEO checks overlap with this tool's own crawl checks, which are more detailed; listed so nothing Lighthouse reports is dropped.",
    fix: "See the matching crawl finding, or the audit's documentation linked in the message.",
    evidence: "practitioner",
    sources: ["https://developer.chrome.com/docs/lighthouse/seo/is-crawlable"],
    scope: "page",
  },
];

const OPPORTUNITIES: IssueDefinition[] = LIGHTHOUSE_PERF_AUDITS.map((m) => ({
  code: m.code,
  severity: "low",
  pillar: "performance",
  title: `${m.title} (Lighthouse)`,
  why: m.why + LAB_NOTE,
  fix: m.fix,
  ...(m.platformFixes ? { platformFixes: m.platformFixes } : {}),
  evidence: "official",
  sources: [m.source],
  scope: "page",
}));

export const LIGHTHOUSE_DEFINITIONS: IssueDefinition[] = [...METRICS, ...FALLBACKS, ...OPPORTUNITIES].sort((a, b) =>
  a.code < b.code ? -1 : a.code > b.code ? 1 : 0,
);
