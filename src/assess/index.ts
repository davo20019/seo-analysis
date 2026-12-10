// Assessment engine: turns a SiteReport into scorecards, a prioritized action
// plan, root-cause groups, stack-specific fixes, a policy panel, a protocol
// inventory and blind-spot notes. Pure and deterministic: same report in,
// byte-identical JSON out.

import { getIssueDefinition } from "../issues/catalog.js";
import type { PageReport, Severity, SiteReport } from "../types.js";
import { collectIssueInstances, compareStrings, htmlPageUrls, SEVERITY_RANK } from "./collect.js";
import { buildFindings } from "./findings.js";
import type { StackHint } from "./hints.js";
import { buildEdgeProbeStatus, buildPolicyPanel, buildProtocolInventory } from "./policy.js";
import { buildRootCauses } from "./rootcause.js";
import { aeoScorecard, agentUsabilityScorecard, PROTOCOLS_CAPTION, seoScorecard } from "./score.js";
import type {
  ActionItem,
  AeoScorecard,
  Assessment,
  AssessOptions,
  CoverageInfo,
  EvidenceLevel,
  Finding,
  PlanBucket,
  RenderAdvice,
  RenderOnlyCheck,
  RootCauseGroup,
} from "./types.js";
import { primaryOrigin } from "./urls.js";

export * from "./types.js";
export { collectIssueInstances, htmlPageUrls } from "./collect.js";
export { AEO_CAPTION, AGENT_CAPTION, SEO_CAPTION, PROTOCOLS_CAPTION, evidenceWeight, isGateCode } from "./score.js";
export { AI_UA_PROBE_DISCLOSURE, POLICY_NOTES } from "./policy.js";
export { platformName } from "./hints.js";

const PLAN_SEVERITY: Record<Severity, number> = { high: 1, medium: 0.4, low: 0.15, info: 0.02 };
const BUCKET_ORDER: Record<PlanBucket, number> = { "fix-first": 0, next: 1, later: 2 };
const SPA_PLATFORMS = new Set(["react-spa", "angular", "vue"]);
const THIN_WORDS = 50;

function planEvidence(e: EvidenceLevel | null): number {
  if (e === "emerging") return 0.6;
  if (e === "practitioner") return 0.3;
  return 1;
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

function buildPlan(
  findings: Finding[],
  pagesByUrl: Map<string, PageReport>,
  crawled: number,
  rootCauses: RootCauseGroup[],
  aeo: AeoScorecard,
): ActionItem[] {
  const gateCodes = new Set(aeo.gates.filter((g) => g.status === "fail").flatMap((g) => g.codes));
  const items: Omit<ActionItem, "rank">[] = [];
  for (const f of findings) {
    if (f.severity === "info") continue;
    const siteLevel = f.scope === "site" || f.siteWide !== null;
    const ratio = siteLevel ? 1 : Math.min(1, f.urls.length / Math.max(1, crawled));
    let clicks = 0;
    let impressions = 0;
    let sessions = 0;
    let anyMetrics = false;
    for (const u of f.urls) {
      const m = pagesByUrl.get(u)?.metrics;
      if (!m) continue;
      anyMetrics = true;
      clicks += m.gsc?.clicks ?? 0;
      impressions += m.gsc?.impressions ?? 0;
      sessions += m.ga4?.sessions ?? 0;
    }
    const boost = Math.min(2, Math.log10(1 + clicks + sessions + impressions / 100) / 2);
    const priority = round4(PLAN_SEVERITY[f.severity] * planEvidence(f.evidence) * ratio * (1 + boost));
    const gate = gateCodes.has(f.code);
    const bucket: PlanBucket = gate || f.severity === "high" ? "fix-first" : f.severity === "medium" ? "next" : "later";
    items.push({
      bucket,
      code: f.code,
      title: f.title,
      severity: f.severity,
      pillar: f.pillar,
      evidence: f.evidence,
      pages: f.urls.length,
      instances: f.siteWide ? 1 : f.count,
      scope: f.siteWide ? "site-wide" : f.scope,
      priority,
      traffic: anyMetrics ? { clicks, impressions, sessions } : null,
      fix: f.fix,
      fixSource: f.platformFix ? "platform" : f.cataloged ? "catalog" : "issue",
      rootCauses: rootCauses.filter((g) => g.codes.includes(f.code)).map((g) => g.id),
      gate,
    });
  }
  items.sort(
    (a, b) =>
      BUCKET_ORDER[a.bucket] - BUCKET_ORDER[b.bucket] ||
      b.priority - a.priority ||
      SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] ||
      compareStrings(a.code, b.code),
  );
  return items.map((item, i) => ({ rank: i + 1, ...item }));
}

function buildCoverage(report: SiteReport, htmlPages: string[], opts: AssessOptions, findings: Finding[]): CoverageInfo {
  const crawled = report.summary?.crawledPages ?? report.pages.length;
  const maxPages = opts.maxPages ?? null;
  const capReached = findings.some((f) => f.code === "CRAWL_CAP_REACHED") || (maxPages !== null && crawled >= maxPages);
  const sm = report.infrastructure?.sitemap;
  const sitemapUrls = sm?.present ? sm.urlCount : null;
  const notes: string[] = [];
  if (capReached) {
    const missing = sitemapUrls !== null && sitemapUrls > crawled ? sitemapUrls - crawled : null;
    notes.push(
      `The crawl stopped at ${maxPages ?? crawled} pages` +
        (missing !== null ? `; the sitemap lists ${sitemapUrls} URLs, so about ${missing} were not crawled` : "") +
        `. Findings cover crawled pages only. Re-run with --max-pages ${Math.max(sitemapUrls ?? 0, crawled * 2)} or --full-sitemap for full coverage` +
        (sitemapUrls !== null && sitemapUrls > crawled * 3
          ? `, or --sample-sitemap to check a spread of page types within --max-pages ${maxPages ?? crawled}.`
          : "."),
    );
  }
  if (sm?.coverageLimited) notes.push("The sitemap was only partly read (too large or nested); some sitemap URLs were not compared.");
  const throttled = report.pages.filter((p) => p.status === 429).length;
  if (throttled > 0) {
    notes.push(`${throttled} page(s) were not checked because the site rate-limited the crawler (HTTP 429); re-run with a lower --concurrency.`);
  }
  if (crawled > htmlPages.length) notes.push(`${crawled - htmlPages.length} crawled URL(s) were not successful HTML pages.`);
  return {
    pagesCrawled: crawled,
    htmlPages: htmlPages.length,
    maxPages,
    capReached,
    sitemapUrls,
    sitemapCoverageLimited: Boolean(sm?.coverageLimited),
    rendered: Boolean(opts.render),
    notes,
  };
}

/** Pages that look client-rendered in a static crawl (thin HTML plus SPA signals). */
export function detectClientRendered(report: SiteReport, spaMarkerUrls: string[] = []): string[] {
  const spaPlatform = report.platform ? SPA_PLATFORMS.has(report.platform.id) : false;
  const markers = new Set(spaMarkerUrls);
  return (report.pages ?? [])
    .filter((p) => p.status >= 200 && p.status < 300 && (p.contentType === null || /html/i.test(p.contentType)))
    .filter((p) => (p.checks?.wordCount ?? 0) < THIN_WORDS)
    .filter((p) => spaPlatform || markers.has(p.finalUrl) || p.issues.some((i) => i.code === "CONTENT_JS_DEPENDENT"))
    .map((p) => p.finalUrl)
    .sort(compareStrings);
}

/** Checks that only run (fully) with --render; listed when the crawl was not rendered. */
function buildRenderOnly(rendered: boolean, findings: Finding[]): RenderOnlyCheck[] {
  if (rendered) return [];
  const jsStatic = findings.find((f) => f.code === "CONTENT_JS_DEPENDENT");
  return [
    {
      code: "CONTENT_JS_DEPENDENT",
      coverage: "partial",
      label: "needs --render",
      detail: jsStatic
        ? "Only the static HTML heuristic ran (empty app mount or script-heavy thin HTML). Comparing raw and rendered content needs --render."
        : "Only the static HTML heuristic ran and found nothing. Comparing raw and rendered content needs --render.",
    },
    {
      code: "RENDER_SEO_TAGS_CHANGED",
      coverage: "none",
      label: "needs --render",
      detail: "Whether JavaScript changes the title, canonical, robots or hreflang was not checked.",
    },
  ];
}

function buildBlindSpots(report: SiteReport, coverage: CoverageInfo): string[] {
  const out = [
    "Google's Search generative AI setting in Search Console (it decides AI Overviews and AI Mode use) is visible only inside the property.",
    "Actual citations and mentions in AI answers are not measured. This audit checks access, readability and attribution signals only.",
    "Whether a WAF or bot manager refuses real crawler IPs (not just a user-agent string) needs server logs: seo-audit logs <access.log> --site <url>.",
    "Bing's AI Performance report has no public API; check it in Bing Webmaster Tools.",
  ];
  if (!report.gsc && !report.ga4) out.push("Search and analytics traffic per page: add --gsc and/or --ga4 to rank fixes by traffic.");
  if (!report.gscInspection) out.push("Google's own index status not checked; --gsc-inspect adds it (URL Inspection, needs the --gsc service account).");
  else if (report.gscInspection.error) out.push("Google's own index status could not be checked (see the GSC URL Inspection error).");
  if (!coverage.rendered) out.push("Content that appears only after JavaScript runs was not seen (static crawl). Use --render for client-rendered pages.");
  if (coverage.capReached) out.push("Pages beyond the crawl limit were not checked.");
  return out;
}

function buildNextCommands(site: string, actionPlan: ActionItem[], coverage: CoverageInfo, render: RenderAdvice, report: SiteReport): string[] {
  const out: string[] = [];
  const top = actionPlan[0]?.code;
  if (top) {
    out.push(`seo-audit issues --last ${site} --code ${top}`);
    out.push(`seo-audit explain ${top}`);
  }
  out.push(`seo-audit report --last ${site} --format markdown --output seo-audit.md`);
  if (render.suggested) out.push(`seo-audit ${site} --render`);
  if (coverage.capReached) out.push(`seo-audit ${site} --max-pages ${Math.max(coverage.sitemapUrls ?? 0, coverage.pagesCrawled * 2)}`);
  if (!report.gsc && !report.ga4) out.push(`seo-audit ${site} --gsc --ga4`);
  out.push(`seo-audit diff ${site}   # after fixing and re-running, confirm what changed`);
  return out;
}

export function assessReport(report: SiteReport, opts: AssessOptions = {}): Assessment {
  const catalog = opts.catalog ?? getIssueDefinition;
  const platform = report.platform ?? null;
  const stack: StackHint = { platform: platform?.id ?? null, alsoDetected: platform?.alsoDetected ?? [] };
  const instances = collectIssueInstances(report);
  const htmlPages = htmlPageUrls(report);
  const findings = buildFindings(instances, htmlPages, catalog, stack.platform);
  const crawled = Math.max(1, report.summary?.crawledPages ?? report.pages.length);

  const rootCauses = buildRootCauses(report, findings, htmlPages, stack);
  const seo = seoScorecard(findings, crawled);
  const aeo = aeoScorecard(findings, crawled, report, new Set(opts.intentional ?? []), Boolean(opts.render));
  const agentCard = agentUsabilityScorecard(findings, crawled, report);
  const protocols = buildProtocolInventory(report, findings);
  const pagesByUrl = new Map(report.pages.map((p) => [p.finalUrl, p]));
  const actionPlan = buildPlan(findings, pagesByUrl, crawled, rootCauses, aeo);
  const coverage = buildCoverage(report, htmlPages, opts, findings);
  const candidates = detectClientRendered(report, opts.spaMarkerUrls);
  const render: RenderAdvice = {
    rendered: Boolean(opts.render),
    suggested: !opts.render && candidates.length > 0,
    candidates,
  };

  const bySeverity: Record<Severity, number> = { high: 0, medium: 0, low: 0, info: 0 };
  for (const i of instances) bySeverity[i.severity] += 1;

  return {
    site: report.startUrl,
    origin: primaryOrigin(report.startUrl, report.pages.map((p) => p.finalUrl)),
    platform: platform
      ? {
          id: platform.id,
          confidence: platform.confidence,
          evidence: [...(platform.evidence ?? [])],
          alsoDetected: [...(platform.alsoDetected ?? [])],
        }
      : null,
    coverage,
    totals: { instances: instances.length, codes: findings.length, bySeverity },
    scorecards: {
      seo,
      aeo,
      agent: { ...agentCard, protocols, protocolsCaption: PROTOCOLS_CAPTION, edgeProbe: buildEdgeProbeStatus(report, findings) },
    },
    actionPlan,
    rootCauses,
    findings,
    policy: buildPolicyPanel(report, findings),
    render,
    renderOnly: buildRenderOnly(Boolean(opts.render), findings),
    blindSpots: buildBlindSpots(report, coverage),
    nextCommands: buildNextCommands(report.startUrl, actionPlan, coverage, render, report),
  };
}
