// Deterministic, hand-built SiteReport fixtures for output/assessment tests.
// No network. `cannedReport()` is a 100-page site with planted root causes:
//  - HEADER_HSTS_MISSING / HEADER_VARY_ACCEPT_ENCODING_MISSING on 96/100 pages
//    and HEADER_CACHE_CONTROL_AGGRESSIVE_NOCACHE on 87 (site-wide headers)
//  - META_DESCRIPTION_MISSING on 38 of 40 /blog/* pages (template)
//  - TITLE_TOO_LONG on 30 blog pages that share the " | Example Corp Global Solutions" suffix
//  - INTERNAL_LINK_BROKEN to the same target from 5 pages (same value)
//  - AGENT_AI_SEARCH_BOTS_BLOCKED (high, site) + a noindex page

import type { IssueDefinition } from "../../src/issues/catalog.js";
import type { Issue, PageReport, SiteReport } from "../../src/types.js";

export const ORIGIN = "https://example.com";

function page(path: string, issues: Issue[], extra: Partial<PageReport["checks"]> = {}, metrics?: PageReport["metrics"]): PageReport {
  const url = `${ORIGIN}${path}`;
  return {
    url,
    finalUrl: url,
    status: 200,
    contentType: "text/html; charset=utf-8",
    redirectChain: [],
    checks: {
      title: `Page ${path}`,
      titleLength: 10,
      metaDescription: "desc",
      metaDescriptionLength: 4,
      canonical: url,
      htmlLang: "en",
      expectedLocale: null,
      hreflang: [],
      robotsMeta: null,
      h1s: ["Heading"],
      wordCount: 600,
      imagesTotal: 0,
      imagesMissingAlt: 0,
      internalLinks: 10,
      incomingInternalLinks: 5,
      internalLinksWithoutAnchorText: 0,
      internalLinksWithNonDescriptiveAnchorText: 0,
      externalLinks: 1,
      inSitemap: true,
      openGraph: { title: null, description: null, image: null },
      schemaTypes: [],
      bodyText: null,
      ...extra,
    },
    issues,
    discoveredLinks: [],
    ...(metrics ? { metrics } : {}),
  };
}

const HSTS: Issue = {
  code: "HEADER_HSTS_MISSING",
  severity: "medium",
  message: "No Strict-Transport-Security header on an HTTPS response.",
  recommendation: "Send Strict-Transport-Security: max-age=31536000; includeSubDomains.",
};
const VARY: Issue = {
  code: "HEADER_VARY_ACCEPT_ENCODING_MISSING",
  severity: "low",
  message: "Compressed response without Vary: Accept-Encoding.",
  recommendation: "Add Vary: Accept-Encoding to compressed responses.",
};
const NOCACHE: Issue = {
  code: "HEADER_CACHE_CONTROL_AGGRESSIVE_NOCACHE",
  severity: "low",
  message: "Cache-Control: no-store on an HTML page.",
  recommendation: "Allow short caching of HTML.",
};

export function cannedReport(): SiteReport {
  const paths: string[] = ["/"];
  for (let i = 1; i <= 40; i++) paths.push(`/blog/post-${i}`);
  for (let i = 1; i <= 30; i++) paths.push(`/products/item-${i}`);
  for (let i = 1; i <= 20; i++) paths.push(`/docs/guide/page-${i}`);
  paths.push("/about", "/contact", "/privacy", "/terms", "/pricing", "/careers", "/legacy", "/press", "/team");

  const pages = paths.map((path, idx) => {
    const issues: Issue[] = [];
    // 96 pages missing HSTS/Vary: exceptions are the last 4 pages.
    if (idx < 96) issues.push({ ...HSTS }, { ...VARY });
    if (idx < 87) issues.push({ ...NOCACHE });
    const extra: Partial<PageReport["checks"]> = {};
    const blogN = path.startsWith("/blog/") ? Number(path.split("-")[1]) : 0;
    if (blogN > 0 && blogN <= 38) {
      issues.push({
        code: "META_DESCRIPTION_MISSING",
        severity: "medium",
        message: "Meta description is missing.",
        recommendation: "Write a unique meta description.",
      });
      extra.metaDescription = null;
    }
    if (blogN > 0) {
      extra.title = `Post number ${blogN} | Example Corp Global Solutions`;
      extra.titleLength = extra.title.length;
    }
    if (blogN > 0 && blogN <= 30) {
      issues.push({
        code: "TITLE_TOO_LONG",
        severity: "low",
        message: `Title is ${60 + blogN} characters.`,
        recommendation: "Keep titles under 60 characters.",
      });
    }
    if (path.startsWith("/products/") && Number(path.split("-")[1]) <= 5) {
      issues.push({
        code: "INTERNAL_LINK_BROKEN",
        severity: "high",
        message: "Links to https://example.com/old-page which returns 404.",
        recommendation: "Update or remove the link.",
      });
    }
    if (path === "/legacy") {
      issues.push({
        code: "ROBOTS_NOINDEX",
        severity: "medium",
        message: "Page has a noindex robots directive.",
        recommendation: "Remove noindex if this page should be indexed.",
      });
    }
    if (path.startsWith("/docs/") && Number(path.split("-")[1]) <= 3) {
      issues.push({
        code: "LOW_WORD_COUNT",
        severity: "low",
        message: `Only ${40 + Number(path.split("-")[1])} words of visible text.`,
        recommendation: "Expand the page content.",
      });
      extra.wordCount = 40;
    }
    const metrics =
      blogN > 0 && blogN <= 5
        ? { gsc: { clicks: 100 * blogN, impressions: 2000 * blogN, ctr: 0.05, position: 4.2 } }
        : undefined;
    return page(path, issues, extra, metrics);
  });

  const report: SiteReport = {
    startUrl: `${ORIGIN}/`,
    infrastructure: {
      robotsTxt: { url: `${ORIGIN}/robots.txt`, present: true, status: 200, sitemaps: [], blocksAllCrawlers: false },
      sitemap: { url: `${ORIGIN}/sitemap.xml`, present: true, status: 200, urlCount: 340, knownUrls: 340, coverageLimited: false, isIndex: false },
      llmsTxt: { url: `${ORIGIN}/llms.txt`, present: false, status: 404, isEmpty: false },
      issues: [
        { code: "ROBOTS_NO_SITEMAP", severity: "low", message: "robots.txt does not reference a sitemap.", recommendation: "Add a Sitemap: line." },
        { code: "LLMSTXT_MISSING", severity: "info", message: "No /llms.txt file.", recommendation: "Optional: publish llms.txt." },
        { code: "CRAWL_CAP_REACHED", severity: "info", message: "Stopped at --max-pages 100.", recommendation: "Raise --max-pages." },
      ],
    },
    summary: {
      crawledPages: pages.length,
      issueTotals: { high: 0, medium: 0, low: 0, info: 0 },
      pagesWithNoindex: 1,
      pagesMissingTitle: 0,
      pagesMissingDescription: 38,
      internalLinksChecked: 1000,
      pagesWithBrokenInternalLinks: 5,
      pagesWithRedirectingInternalLinks: 0,
      pagesWithAnchorTextIssues: 0,
      pagesWithFewIncomingInternalLinks: 0,
      orphanCandidatePages: 0,
      pagesMissingFromSitemap: 0,
      pagesWithHreflangIssues: 0,
      topIssues: [],
      duplicateTitles: [],
      duplicateMetaDescriptions: [],
    },
    pages,
    lighthouse: [],
    agentReadiness: {
      score: 40,
      subscores: { discoverability: 10, contentAccessibility: 10, botAccessControl: 10, capabilities: 10 },
      discoverability: { robotsTxtPresent: true, sitemapPresent: true, linkHeaderPresent: false, linkHeaderRels: [] },
      contentAccessibility: { llmsTxtPresent: false, llmsTxtAnalysis: null, llmsFullTxtPresent: false, markdownNegotiationSupported: false },
      botAccessControl: {
        aiBots: [
          { userAgent: "GPTBot", status: "blocked", category: "training", operator: "OpenAI", source: "specific", matchedRule: "Disallow: /" },
          { userAgent: "OAI-SearchBot", status: "blocked", category: "search", operator: "OpenAI", source: "wildcard", matchedRule: "Disallow: /" },
          { userAgent: "ChatGPT-User", status: "unspecified", category: "user", operator: "OpenAI", source: "none" },
          { userAgent: "ClaudeBot", status: "allowed", category: "training", operator: "Anthropic", source: "specific", matchedRule: "Allow: /" },
          { userAgent: "Claude-SearchBot", status: "partial", category: "search", operator: "Anthropic", source: "wildcard", blockedPaths: ["/legacy"] },
        ],
        contentSignals: { search: "yes", aiTrain: "no", aiInput: "unspecified" },
        webBotAuthAdvertised: false,
      },
      capabilities: {
        probes: [
          { name: "agent-skills", url: `${ORIGIN}/.well-known/agent-skills/index.json`, present: false, status: 404 },
          { name: "api-catalog", url: `${ORIGIN}/.well-known/api-catalog`, present: true, status: 200 },
          { name: "mcp-server-card", url: `${ORIGIN}/.well-known/mcp/server-card.json`, present: false, status: 404 },
          { name: "oauth-authorization-server", url: `${ORIGIN}/.well-known/oauth-authorization-server`, present: false, status: 404 },
          { name: "oauth-protected-resource", url: `${ORIGIN}/.well-known/oauth-protected-resource`, present: false, status: 404 },
        ],
        schemaCoverage: { homepageHasOrgOrWebsite: true, articleLikePages: 40, articleLikePagesWithSchema: 10 },
      },
      issues: [
        {
          code: "AGENT_AI_SEARCH_BOTS_BLOCKED",
          severity: "high",
          message: "robots.txt blocks AI search crawlers: OAI-SearchBot.",
          recommendation: "Allow OAI-SearchBot if you want to appear in ChatGPT search.",
        },
      ],
    },
    linkGraph: {
      pagesAnalyzed: pages.length,
      edges: 1000,
      iterations: 20,
      damping: 0.85,
      topPages: [
        { url: `${ORIGIN}/`, pageRank: 0.2, wordCount: 600, incomingInternalLinks: 99 },
        { url: `${ORIGIN}/legacy`, pageRank: 0.05, wordCount: 600, incomingInternalLinks: 40 },
      ],
      underLinkedImportantPages: [],
    },
    platform: { id: "nextjs", confidence: 0.9, evidence: ["__NEXT_DATA__ script"], alsoDetected: ["cloudflare"] },
  };

  // Recompute totals so the fixture is internally consistent.
  for (const p of pages) for (const i of p.issues) report.summary.issueTotals[i.severity] += 1;
  for (const i of report.infrastructure.issues) report.summary.issueTotals[i.severity] += 1;
  return report;
}

/** A tiny clean report (one page, no issues). */
export function cleanReport(): SiteReport {
  const r = cannedReport();
  r.pages = [page("/", [])];
  r.summary.crawledPages = 1;
  r.infrastructure.issues = [];
  delete r.agentReadiness;
  delete r.linkGraph;
  r.platform = null;
  return r;
}

/** Catalog entries injected in tests (the real catalog is populated elsewhere). */
export const TEST_DEFINITIONS: IssueDefinition[] = [
  {
    code: "HEADER_HSTS_MISSING",
    severity: "medium",
    pillar: "security",
    title: "HSTS header missing",
    why: "Without HSTS, browsers may first connect over plain HTTP.",
    fix: "Send Strict-Transport-Security on every HTTPS response.",
    platformFixes: { nextjs: "Add Strict-Transport-Security in next.config.js `headers()`." },
    evidence: "official",
    sources: ["https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Strict-Transport-Security"],
    scope: "page",
  },
  {
    code: "META_DESCRIPTION_MISSING",
    severity: "medium",
    pillar: "seo",
    title: "Meta description missing",
    why: "Google may use the meta description for the snippet.",
    fix: "Write a unique meta description for each page.",
    platformFixes: { nextjs: "Set `description` in the route's `metadata` export." },
    evidence: "official",
    sources: ["https://developers.google.com/search/docs/appearance/snippet"],
    scope: "page",
  },
  {
    code: "AGENT_AI_SEARCH_BOTS_BLOCKED",
    severity: "high",
    pillar: "aeo",
    title: "AI search crawlers blocked",
    why: "Blocked search crawlers cannot index pages for AI answer products.",
    fix: "Allow the search-purpose AI crawlers in robots.txt.",
    evidence: "official",
    sources: ["https://platform.openai.com/docs/bots"],
    scope: "site",
  },
  {
    code: "LOW_WORD_COUNT",
    severity: "low",
    pillar: "seo",
    title: "Thin content",
    why: "Very short pages rarely answer a query.",
    fix: "Expand the content.",
    evidence: "practitioner",
    sources: [],
    scope: "page",
  },
];

export function testCatalog(defs: IssueDefinition[] = TEST_DEFINITIONS) {
  const map = new Map(defs.map((d) => [d.code, d]));
  return (code: string) => map.get(code);
}
