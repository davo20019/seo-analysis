import type { Assessment } from "./assess/index.js";
import { formatAssessmentSummary } from "./output/text.js";
import type {
  AgentReadinessReport,
  ContentDedupReport,
  DuplicateGroup,
  ExtractionSummary,
  Ga4EnrichmentReport,
  GscEnrichmentReport,
  GscInspectionReport,
  KeywordSummary,
  LighthouseReport,
  LinkGraphReport,
  LogAnalysisReport,
  PrioritySummaryEntry,
  SiteReport,
  TermFrequency
} from "./types.js";

export function truncate(value: string, maxLength: number): string {
  if (value.length <= maxLength) {
    return value;
  }

  return `${value.slice(0, Math.max(0, maxLength - 1))}…`;
}

function formatInfrastructure(report: SiteReport): string[] {
  const lines = [
    `robots.txt: ${report.infrastructure.robotsTxt.present ? "present" : "missing"}`
  ];

  if (report.infrastructure.robotsTxt.present) {
    lines.push(`robots sitemap directives: ${report.infrastructure.robotsTxt.sitemaps.length}`);
  }

  lines.push(`sitemap.xml: ${report.infrastructure.sitemap.present ? "present" : "missing"}`);

  if (report.infrastructure.sitemap.present) {
    lines.push(`sitemap URLs detected: ${report.infrastructure.sitemap.urlCount}`);
  }

  if (report.infrastructure.sitemap.knownUrls > 0) {
    lines.push(
      `known sitemap URLs collected: ${report.infrastructure.sitemap.knownUrls}${report.infrastructure.sitemap.coverageLimited ? " (partial)" : ""}`
    );
  }

  lines.push(`llms.txt: ${report.infrastructure.llmsTxt.present ? "present" : "missing"}`);

  return lines;
}

function formatDuplicateGroups(label: string, groups: DuplicateGroup[]): string[] {
  if (groups.length === 0) {
    return [];
  }

  return [
    "",
    `${label}:`,
    ...groups.slice(0, 5).map((group) => `- ${group.count} pages: "${truncate(group.value, 90)}"`)
  ];
}

function formatLighthouseReport(lighthouse: LighthouseReport[]): string[] {
  if (lighthouse.length === 0) {
    return [];
  }

  return [
    "",
    "Lighthouse:",
    ...lighthouse.map((entry) => {
      if (entry.error) {
        return `- ${entry.requestedUrl}: error=${truncate(entry.error, 140)}`;
      }

      return [
        `- ${entry.finalUrl}`,
        `  performance=${entry.scores.performance ?? "n/a"} accessibility=${entry.scores.accessibility ?? "n/a"} best_practices=${entry.scores.bestPractices ?? "n/a"} seo=${entry.scores.seo ?? "n/a"}`,
        `  lcp_ms=${entry.metrics.largestContentfulPaintMs ?? "n/a"} cls=${entry.metrics.cumulativeLayoutShift ?? "n/a"} tbt_ms=${entry.metrics.totalBlockingTimeMs ?? "n/a"}`,
        ...(entry.lcpElement ? [`  lcp_element=${entry.lcpElement.selector ?? entry.lcpElement.snippet ?? "?"}`] : []),
        ...((entry.audits ?? []).length > 0 ? [`  failing_audits=${(entry.audits ?? []).map((x) => x.id).join(",")}`] : [])
      ].join("\n");
    })
  ];
}

function formatKeywordSummary(summary: KeywordSummary[]): string[] {
  if (summary.length === 0) {
    return [];
  }

  const lines = ["", "Keyword Search Results:"];

  for (const entry of summary) {
    const locations: string[] = [];

    if (entry.locations.title > 0) locations.push(`title(${entry.locations.title})`);
    if (entry.locations.h1 > 0) locations.push(`h1(${entry.locations.h1})`);
    if (entry.locations.metaDescription > 0) locations.push(`meta(${entry.locations.metaDescription})`);
    if (entry.locations.body > 0) locations.push(`body(${entry.locations.body})`);

    const foundIn = locations.length > 0 ? locations.join(" ") : "\u2014";
    lines.push(
      `  "${truncate(entry.keyword, 30)}"  pages=${entry.pages}  occurrences=${entry.totalOccurrences}  found_in=${foundIn}`
    );
  }

  return lines;
}

function formatGscEnrichment(gsc: GscEnrichmentReport): string[] {
  if (gsc.error) {
    return ["", `GSC enrichment: ${gsc.error}`];
  }
  return [
    "",
    `GSC enrichment: property=${gsc.property} window=${gsc.startDate}..${gsc.endDate}`,
    `  rows fetched: ${gsc.totalRows}, matched to crawled pages: ${gsc.matchedPages}, unmatched: ${gsc.unmatchedRows}`
  ];
}

function formatGscInspection(g: GscInspectionReport): string[] {
  const lines = [
    "",
    `GSC URL Inspection: property=${g.property || "none"} inspected=${g.inspected.length} not_inspected=${g.notInspected.length}${g.quotaExhausted ? " quota_exhausted" : ""}`,
  ];
  if (g.error) lines.push(`  ${g.error}`);
  for (const r of g.inspected) {
    lines.push(`  ${r.url}  verdict=${r.verdict ?? "n/a"}  coverage="${r.coverageState ?? "n/a"}"  last_crawl=${r.lastCrawlTime?.slice(0, 10) ?? "never"}`);
  }
  return lines;
}

function formatGa4Enrichment(ga4: Ga4EnrichmentReport): string[] {
  if (ga4.error) {
    return ["", `GA4 enrichment: ${ga4.error}`];
  }
  return [
    "",
    `GA4 enrichment: property=${ga4.property} window=${ga4.startDate}..${ga4.endDate}`,
    `  rows fetched: ${ga4.totalRows}, matched to crawled pages: ${ga4.matchedPages}, unmatched: ${ga4.unmatchedRows}`,
  ];
}

function formatContentDedup(r: ContentDedupReport): string[] {
  if (r.clusters.length === 0) {
    return [
      "",
      `Content duplicates: 0 near-duplicate clusters (${r.pagesAnalyzed} analyzed, ${r.pagesSkipped} skipped due to short body).`,
    ];
  }
  const firstCluster = r.clusters[0];
  const lines = [
    "",
    `Content duplicates: ${r.clusters.length} cluster(s) covering ${r.totalNearDuplicatePages} pages (Jaccard ≥ ${firstCluster.threshold}, shingle=${firstCluster.shingleSize}):`,
  ];
  for (const c of r.clusters) {
    lines.push(`  Cluster (${c.members.length} pages, representative: ${c.representativeUrl}):`);
    const members = c.members.slice(0, 50);
    for (const m of members) {
      const tag = m.url === c.representativeUrl ? "★" : "·";
      lines.push(`    ${tag} ${m.url} (similarity ${m.similarityToRepresentative.toFixed(2)})`);
    }
    if (c.members.length > 50) {
      lines.push(`    … and ${c.members.length - 50} more`);
    }
  }
  return lines;
}

function formatLinkGraph(r: LinkGraphReport): string[] {
  if (r.pagesAnalyzed < 2) {
    return ["", `Internal link equity: skipped (need ≥2 crawled pages, have ${r.pagesAnalyzed}).`];
  }
  const lines = [
    "",
    `Internal link equity (PageRank d=${r.damping}, ${r.iterations} iterations, ${r.edges} internal edges):`,
    `  Top by PageRank:`,
  ];
  for (const e of r.topPages) {
    lines.push(
      `    ${e.url}  rank=${e.pageRank.toFixed(4)}  words=${e.wordCount}  incoming=${e.incomingInternalLinks}`,
    );
  }
  if (r.underLinkedImportantPages.length > 0) {
    lines.push(`  Underlinked important pages (high content, low rank):`);
    for (const e of r.underLinkedImportantPages) {
      lines.push(
        `    ${e.url}  rank=${e.pageRank.toFixed(4)}  words=${e.wordCount}  incoming=${e.incomingInternalLinks}`,
      );
    }
  }
  return lines;
}

function formatExtractions(s: ExtractionSummary): string[] {
  if (s.rules.length === 0) return [];
  const lines: string[] = ["", "Custom extractions:"];
  lines.push(`  Rules: ${s.rules.join(", ")} (${s.rules.length})`);
  lines.push("  Match coverage:");
  for (const name of s.rules) {
    const matched = s.matchCounts[name] ?? 0;
    const pct = s.pagesEvaluated === 0 ? 0 : Math.round((matched / s.pagesEvaluated) * 100);
    lines.push(`    ${name.padEnd(20)} ${pct}% (${matched}/${s.pagesEvaluated})`);
  }
  if (s.pagesWithMissingRequired > 0) {
    lines.push(`  Pages with missing required fields: ${s.pagesWithMissingRequired}`);
    for (const name of s.rules) {
      const m = s.missingRequiredCounts[name] ?? 0;
      if (m > 0) lines.push(`    ${name}: ${m}`);
    }
  }
  return lines;
}

function formatPriorityIssues(entries: PrioritySummaryEntry[]): string[] {
  if (entries.length === 0) return [];
  const lines = ["", "Priority issues (high/medium severity on pages with traffic):"];
  for (const e of entries) {
    if (e.rankedBy === "gsc") {
      const g = e.metrics.gsc;
      lines.push(
        `  [${e.severity}] ${e.code} — ${e.url} (via GSC: impr=${g?.impressions ?? 0}, clicks=${g?.clicks ?? 0}, pos=${(g?.position ?? 0).toFixed(1)})`,
      );
    } else {
      const g = e.metrics.ga4;
      lines.push(
        `  [${e.severity}] ${e.code} — ${e.url} (via GA4: sessions=${g?.sessions ?? 0}, users=${g?.totalUsers ?? 0}, eng=${((g?.engagementRate ?? 0) * 100).toFixed(1)}%)`,
      );
    }
  }
  return lines;
}

function formatAgentReadiness(readiness: AgentReadinessReport): string[] {
  const lines = [
    "",
    `Agent Readiness: score=${readiness.score}/100 (discoverability=${readiness.subscores.discoverability} content=${readiness.subscores.contentAccessibility} bot_access=${readiness.subscores.botAccessControl} capabilities=${readiness.subscores.capabilities})`
  ];

  // Bots with their own robots.txt group; `*` fallbacks and no-rule bots are summarized in the policy panel.
  const explicitBots = readiness.botAccessControl.aiBots.filter((b) => b.source === "specific");
  if (explicitBots.length === 0) {
    lines.push("  AI bot policy: no explicit rules for known agents");
  } else {
    lines.push(
      `  AI bot policy: ${explicitBots
        .map((b) => {
          return `${b.userAgent}=${b.status}${b.category ? ` [${b.category}]` : ""}`;
        })
        .join(", ")}`
    );
  }

  const signals = readiness.botAccessControl.contentSignals;
  if (
    signals.search !== "unspecified" ||
    signals.aiTrain !== "unspecified" ||
    signals.aiInput !== "unspecified"
  ) {
    lines.push(
      `  Content signals: search=${signals.search} ai-train=${signals.aiTrain} ai-input=${signals.aiInput}`
    );
  }

  if (readiness.contentAccessibility.llmsTxtPresent) {
    const a = readiness.contentAccessibility.llmsTxtAnalysis;
    if (a) {
      lines.push(
        `  llms.txt: ${a.byteSize}B sections=${a.sectionCount} links=${a.linkCount} h1=${a.hasH1 ? "yes" : "no"}`
      );
    }
  } else {
    lines.push("  llms.txt: missing");
  }

  lines.push(
    `  llms-full.txt: ${readiness.contentAccessibility.llmsFullTxtPresent ? "present" : "missing"}`
  );
  lines.push(
    `  markdown content negotiation: ${readiness.contentAccessibility.markdownNegotiationSupported ? "supported" : "not advertised"}`
  );
  lines.push(
    `  Web Bot Auth directory: ${readiness.botAccessControl.webBotAuthAdvertised ? "advertised" : "not advertised"}`
  );

  const presentProbes = readiness.capabilities.probes.filter((p) => p.present);
  lines.push(
    `  well-known endpoints: ${presentProbes.length}/${readiness.capabilities.probes.length}` +
      (presentProbes.length > 0 ? ` (${presentProbes.map((p) => p.name).join(", ")})` : "")
  );

  const cov = readiness.capabilities.schemaCoverage;
  lines.push(
    `  homepage Org/WebSite schema: ${cov.homepageCrawled === false ? "homepage not crawled" : cov.homepageHasOrgOrWebsite ? "yes" : "no"}; article schema: ${cov.articleLikePagesWithSchema}/${cov.articleLikePages}`
  );

  if (readiness.issues.length > 0) {
    lines.push("  Agent readiness issues:");
    for (const issue of readiness.issues) {
      lines.push(`  - ${issue.code}: ${issue.message}`);
    }
  }

  return lines;
}

function formatTopTerms(terms: TermFrequency[]): string[] {
  if (terms.length === 0) {
    return [];
  }

  const lines = ["", "Top Site Terms:"];

  for (let i = 0; i < terms.length; i += 1) {
    const entry = terms[i];
    const locations: string[] = [];

    if (entry.locations.title > 0) locations.push(`title(${entry.locations.title})`);
    if (entry.locations.h1 > 0) locations.push(`h1(${entry.locations.h1})`);
    if (entry.locations.metaDescription > 0) locations.push(`meta(${entry.locations.metaDescription})`);
    if (entry.locations.body > 0) locations.push(`body(${entry.locations.body})`);

    lines.push(
      `  ${i + 1}. "${entry.term}"  pages=${entry.pages}  occurrences=${entry.occurrences}  ${locations.join(" ")}`
    );
  }

  return lines;
}

function formatPage(page: SiteReport["pages"][number], siteWide: Set<string> = new Set()): string {
  const own = page.issues.filter((issue) => !siteWide.has(issue.code));
  const hidden = page.issues.length - own.length;
  const issuePreview =
    (own.length > 0 ? own.slice(0, 5).map((issue) => issue.code).join(", ") : "none") +
    (hidden > 0 ? ` (+${hidden} site-wide, see Root causes)` : "");
  const lines = [
    `- ${page.finalUrl}`,
    `  status=${page.status} redirects=${page.redirectChain.length} words=${page.checks.wordCount} h1s=${page.checks.h1s.length} internal_links=${page.checks.internalLinks} incoming_internal_links=${page.checks.incomingInternalLinks} issues=${page.issues.length}`,
    `  title=${page.checks.titleLength || 0} chars description=${page.checks.metaDescriptionLength || 0} chars html_lang=${page.checks.htmlLang ?? "missing"} expected_locale=${page.checks.expectedLocale ?? "n/a"} hreflang=${page.checks.hreflang.length} in_sitemap=${page.checks.inSitemap ? "yes" : "no"}`,
    `  internal_anchor_empty=${page.checks.internalLinksWithoutAnchorText} internal_anchor_generic=${page.checks.internalLinksWithNonDescriptiveAnchorText}`,
    `  top_issues=${issuePreview}`
  ];

  const gsc = page.metrics?.gsc;
  if (gsc) {
    lines.splice(2, 0, `  gsc impressions=${gsc.impressions} clicks=${gsc.clicks} ctr=${(gsc.ctr * 100).toFixed(1)}% pos=${gsc.position.toFixed(1)}`);
  }

  const ga4 = page.metrics?.ga4;
  if (ga4) {
    // Insert below the GSC line if present, otherwise at the same position.
    lines.splice(gsc ? 3 : 2, 0, `  ga4 sessions=${ga4.sessions} pageviews=${ga4.screenPageViews} users=${ga4.totalUsers} eng=${(ga4.engagementRate * 100).toFixed(1)}%`);
  }

  if (page.url !== page.finalUrl) {
    lines.splice(1, 0, `  requested=${page.url}`);
  }

  return lines.join("\n");
}

export function formatTextReport(report: SiteReport, assessment?: Assessment): string {
  const siteWide = new Set((assessment?.findings ?? []).filter((f) => f.siteWide).map((f) => f.code));
  const topIssues =
    report.summary.topIssues.length > 0
      ? report.summary.topIssues.map((issue) => `${issue.code} (${issue.count})`).join(", ")
      : "none";

  const lines = [
    `Site: ${report.startUrl}`,
    ...(assessment ? [...formatAssessmentSummary(assessment), ""] : []),
    `Crawled pages: ${report.summary.crawledPages}`,
    `Issue totals: high=${report.summary.issueTotals.high} medium=${report.summary.issueTotals.medium} low=${report.summary.issueTotals.low}${report.summary.issueTotals.info ? ` info=${report.summary.issueTotals.info}` : ""}`,
    `Pages with noindex: ${report.summary.pagesWithNoindex}`,
    `Pages missing title: ${report.summary.pagesMissingTitle}`,
    `Pages missing description: ${report.summary.pagesMissingDescription}`,
    `Internal links checked: ${report.summary.internalLinksChecked}`,
    `Pages with broken internal links: ${report.summary.pagesWithBrokenInternalLinks}`,
    `Pages with redirecting internal links: ${report.summary.pagesWithRedirectingInternalLinks}`,
    `Pages with anchor text issues: ${report.summary.pagesWithAnchorTextIssues}`,
    `Pages with few incoming internal links: ${report.summary.pagesWithFewIncomingInternalLinks}`,
    `Orphan candidates: ${report.summary.orphanCandidatePages}`,
    `Pages missing from sitemap: ${report.summary.pagesMissingFromSitemap}`,
    `Pages with hreflang issues: ${report.summary.pagesWithHreflangIssues}`,
    `Duplicate title groups: ${report.summary.duplicateTitles.length}`,
    `Duplicate description groups: ${report.summary.duplicateMetaDescriptions.length}`,
    `Top issues: ${topIssues}`,
    ...formatInfrastructure(report),
    ...formatDuplicateGroups("Duplicate Titles", report.summary.duplicateTitles),
    ...formatDuplicateGroups("Duplicate Descriptions", report.summary.duplicateMetaDescriptions),
    ...formatLighthouseReport(report.lighthouse),
    "",
    "Pages:",
    ...report.pages.map((p) => formatPage(p, siteWide))
  ];

  if (report.infrastructure.issues.length > 0) {
    lines.push("", "Infrastructure issues:");
    lines.push(...report.infrastructure.issues.map((issue) => `- ${issue.code}: ${issue.message}`));
  }

  if (report.agentReadiness) {
    lines.push(...formatAgentReadiness(report.agentReadiness));
  }

  if (report.gsc) {
    lines.push(...formatGscEnrichment(report.gsc));
  }

  if (report.gscInspection) {
    lines.push(...formatGscInspection(report.gscInspection));
  }

  if (report.ga4) {
    lines.push(...formatGa4Enrichment(report.ga4));
  }

  if (report.contentDedup) lines.push(...formatContentDedup(report.contentDedup));
  if (report.linkGraph)    lines.push(...formatLinkGraph(report.linkGraph));
  if (report.extractionSummary) lines.push(...formatExtractions(report.extractionSummary));

  if (report.summary.priorityIssues && report.summary.priorityIssues.length > 0) {
    lines.push(...formatPriorityIssues(report.summary.priorityIssues));
  }

  if (report.keywordSummary) {
    lines.push(...formatKeywordSummary(report.keywordSummary));
  }

  if (report.topTerms) {
    lines.push(...formatTopTerms(report.topTerms));
  }

  return lines.join("\n");
}

export function totalBotHits(r: LogAnalysisReport): number {
  return r.bots.reduce((sum, b) => sum + b.hits, 0);
}

export function formatLogAnalysisReport(r: LogAnalysisReport): string {
  const lines: string[] = [];
  lines.push(`Log analysis: ${r.source} (format=${r.format})`);
  if (r.timeWindow.earliest !== "") {
    lines.push(`Log window:      ${r.timeWindow.earliest} → ${r.timeWindow.latest}  (${r.timeWindow.durationHours}h)`);
  }
  if (r.baselineCrawl !== null) {
    lines.push(`Crawl baseline:  ${r.baselineCrawl.crawledAt}  (${r.baselineCrawl.daysOld} days old, ${r.baselineCrawl.pages} pages)`);
  } else {
    lines.push("Crawl baseline:  none — Layer B disabled. Run `seo-audit <site>` to enable joined findings.");
  }
  lines.push(`Total lines:     ${r.totalLines} (parse errors: ${r.parseErrors})`);
  lines.push(`Spoofed hits:    ${r.spoofedHits}`);
  lines.push(`Unverified hits: ${r.unverifiedBotHits}`);
  if (r.aiTraffic) {
    const a = r.aiTraffic;
    lines.push(`AI traffic:      crawlers=${a.crawlerHits} (verified ${a.crawlerVerifiedHits}), user fetches=${a.userFetchHits} (verified ${a.userFetchVerifiedHits})`);
  }
  if (r.aiReferrals && r.aiReferrals.visits > 0) {
    const sources = Object.entries(r.aiReferrals.bySource).map(([k, v]) => `${k} ${v}`).join(", ");
    lines.push(`AI referrals:    ${r.aiReferrals.visits} human visits from AI assistants (${sources})`);
  }
  lines.push("");
  lines.push("Bots:");
  if (r.bots.length === 0) lines.push("  (none)");
  for (const b of r.bots) {
    const extra =
      (b.category ? ` category=${b.category}` : "") +
      (b.verifiedHits !== undefined ? ` verified=${b.verifiedHits}` : "") +
      (b.unverifiedHits !== undefined ? ` unverified=${b.unverifiedHits}` : "");
    lines.push(`  ${b.name.padEnd(16)} hits=${b.hits} urls=${b.uniqueUrls} ips=${b.uniqueIps}${extra}`);
  }
  if (r.botVerification && r.botVerification.length > 0) {
    lines.push("", "Bot verification:");
    for (const v of r.botVerification) {
      lines.push(`  ${v.name.padEnd(16)} ${v.vendor} method=${v.method} verified=${v.verifiedHits} spoofed=${v.spoofedHits} unverifiable=${v.unverifiableHits}`);
    }
  }
  if (r.parseErrorSamples && r.parseErrorSamples.length > 0) {
    lines.push("", "Unparsed line samples (check --log-format):");
    for (const sample of r.parseErrorSamples) lines.push(`  ${sample}`);
  }
  if (r.issues.length > 0) {
    lines.push("", `Findings (${r.issues.length}):`);
    for (const i of r.issues) lines.push(`  [${i.severity}] ${i.code}: ${i.message}`);
  }
  if (r.orphans.length > 0) {
    lines.push("", `Orphan pages (${r.orphans.length}):`);
    for (const o of r.orphans.slice(0, 20)) lines.push(`  ${o.url}  hits=${o.hits}`);
    if (r.orphans.length > 20) lines.push(`  … and ${r.orphans.length - 20} more`);
  }
  if (r.stalePriorities.length > 0) {
    lines.push("", `Stale priority pages (${r.stalePriorities.length}):`);
    for (const s of r.stalePriorities) {
      const days = s.daysSinceLastCrawl === null ? "never" : `${s.daysSinceLastCrawl}d`;
      lines.push(`  ${s.url}  rank=${s.pageRank.toFixed(4)}  last=${days}`);
    }
  }
  if (r.statusMismatches.length > 0) {
    lines.push("", `Status mismatches (${r.statusMismatches.length}):`);
    for (const m of r.statusMismatches.slice(0, 20)) {
      lines.push(`  ${m.url}  crawl=${m.crawlStatus}  worstLog=${m.worstStatus}  hits=${m.hits}`);
    }
    if (r.statusMismatches.length > 20) lines.push(`  … and ${r.statusMismatches.length - 20} more`);
  }
  return lines.join("\n");
}
