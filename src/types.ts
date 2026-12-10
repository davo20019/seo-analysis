import type { PlatformId } from "./issues/catalog.js";
import type { RobotsRules } from "./checks/robots-checks.js";

export type Severity = "high" | "medium" | "low" | "info";

export interface Issue {
  code: string;
  severity: Severity;
  message: string;
  recommendation: string;
}

export interface RedirectHop {
  fromUrl: string;
  toUrl: string;
  status: number;
}

export interface HreflangAlternate {
  lang: string;
  url: string;
}

export interface PageChecks {
  title: string | null;
  titleLength: number;
  metaDescription: string | null;
  metaDescriptionLength: number;
  canonical: string | null;
  htmlLang: string | null;
  expectedLocale: string | null;
  hreflang: HreflangAlternate[];
  robotsMeta: string | null;
  h1s: string[];
  wordCount: number;
  imagesTotal: number;
  imagesMissingAlt: number;
  internalLinks: number;
  incomingInternalLinks: number;
  internalLinksWithoutAnchorText: number;
  internalLinksWithNonDescriptiveAnchorText: number;
  externalLinks: number;
  inSitemap: boolean;
  openGraph: {
    title: string | null;
    description: string | null;
    image: string | null;
  };
  schemaTypes: string[];
  bodyText: string | null;
  /** Words in the main content (main / [role=main] / article, minus nav, header, footer). */
  mainWordCount?: number;
  /** Parsed robots meta tags and X-Robots-Tag header lines. */
  robotsDirectives?: RobotsDirectiveGroup[];
  /** Decoded HTML size in bytes (as read; capped by maxBodyBytes). */
  htmlBytes?: number;
}

export interface KeywordLocationCounts {
  title: number;
  h1: number;
  metaDescription: number;
  body: number;
}

export interface KeywordMatch {
  keyword: string;
  locations: KeywordLocationCounts;
  totalOccurrences: number;
}

export interface KeywordSummary {
  keyword: string;
  pages: number;
  totalOccurrences: number;
  locations: KeywordLocationCounts;
  urls: string[];
}

export interface TermFrequency {
  term: string;
  pages: number;
  occurrences: number;
  locations: KeywordLocationCounts;
  urls: string[];
}

export interface PageReport {
  url: string;
  finalUrl: string;
  status: number;
  contentType: string | null;
  redirectChain: RedirectHop[];
  checks: PageChecks;
  issues: Issue[];
  discoveredLinks: string[];
  /**
   * Clicks from the start page: shortest path through internal links between
   * crawled pages (0 = start page). Absent when no crawled page links here.
   * An upper bound when the crawl was capped, sampled or path-filtered.
   */
  depth?: number;
  keywordMatches?: KeywordMatch[];
  metrics?: PageMetrics;
  linkGraph?: LinkGraphPage;
  extracted?: ExtractionResult;
  /**
   * Static crawl only: time to first byte of the final response and total
   * fetch time (redirects and body included), in ms. One measurement from the
   * crawler's network; varies between runs.
   */
  timing?: PageTiming;
}

export interface PageTiming {
  ttfbMs: number;
  totalMs: number;
}

/** Site-level response time and HTML weight summary (static crawl). */
export interface ResponseTimeSummary {
  /** HTML pages (2xx) with a timing measurement. */
  pagesMeasured: number;
  ttfbMedianMs: number;
  ttfbP90Ms: number;
  htmlBytesMedian: number;
  /** Slowest pages by TTFB (at most 5). */
  slowestPages: Array<{ url: string; ttfbMs: number; htmlBytes: number | null }>;
  /** Heaviest pages by HTML bytes (at most 5). */
  heaviestPages: Array<{ url: string; htmlBytes: number }>;
}

export type PageResourceKind = "css" | "js" | "image";

/** Internal CSS/JS/image references checked after the crawl (robots.txt and a bounded status sample). */
export interface ResourceCheckReport {
  /** Distinct internal resource URLs referenced by crawled pages. */
  distinctResources: number;
  /** Resources whose status was requested (bounded; 0 with --no-probes). */
  checked: number;
  /** Request budget for status checks. */
  budget: number;
  /** Resources that returned 4xx/5xx. */
  broken: Array<{ url: string; kind: PageResourceKind; status: number; pages: number }>;
  /** Resources robots.txt disallows for Googlebot (Googlebot-Image for images). */
  blockedByRobots: Array<{ url: string; kind: PageResourceKind; pages: number }>;
  /** CSS/JS files larger than Googlebot's 2 MB per-file limit (uncompressed). */
  oversized: Array<{ url: string; kind: PageResourceKind; bytes: number; pages: number }>;
}

/** Search-data cross-checks (`--gsc` / `--ga4`): URLs with traffic the crawl did not reach. */
export interface SearchDataReport {
  /** True when the crawl was complete (not capped), so uncrawled URLs are real orphan candidates. */
  crawlComplete: boolean;
  /** Top uncrawled same-site URLs with GSC clicks or GA4 sessions, most traffic first (at most 20). */
  uncrawledWithTraffic: Array<{
    url: string;
    clicks: number;
    impressions: number;
    sessions: number;
    /** Status when fetched (bounded sample); null when not fetched. 0 = fetch failed. */
    status: number | null;
    finalUrl: string | null;
  }>;
  /** Uncrawled URLs fetched to get their status. */
  fetched: number;
}

/** Sessions referred by AI assistants (GA4 sessionSource). */
export interface AiReferralSummary {
  sessions: number;
  /** Source name (chatgpt, perplexity, ...) → sessions. */
  bySource: Record<string, number>;
  /** Pages with the most AI-referred sessions (at most 10). */
  topPages: Array<{ url: string; sessions: number }>;
  /** Set when the AI-referrer query failed; the rest of GA4 data is unaffected. */
  error?: string | null;
}

export interface PageMetrics {
  gsc?: GscPageMetrics;
  ga4?: Ga4PageMetrics;
}

export interface GscPageMetrics {
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}

export interface Ga4PageMetrics {
  sessions: number;
  screenPageViews: number;
  totalUsers: number;
  engagementRate: number;
  /** Sessions whose source is an AI assistant (chatgpt.com, perplexity.ai, ...). Set when there were any. */
  aiSessions?: number;
  aiSources?: Record<string, number>;
}

export interface Ga4EnrichmentReport {
  property: string;
  startDate: string;
  endDate: string;
  totalRows: number;
  matchedPages: number;
  unmatchedRows: number;
  error: string | null;
  /** Sessions from AI assistants (sessionSource), site-wide and per page. */
  aiReferrals?: AiReferralSummary;
}

export interface GscEnrichmentReport {
  property: string;
  startDate: string;
  endDate: string;
  totalRows: number;
  matchedPages: number;
  unmatchedRows: number;
  error: string | null;
  /** True when the GSC row cap was hit and some pages got no data. */
  truncated?: boolean;
}

/** One rich result item from URL Inspection, with Google's issues for it. */
export interface GscRichResultItem {
  /** Rich result type as Google names it, e.g. Breadcrumbs, Product snippets. */
  type: string;
  /** Item name as Google reports it (often the schema type or "Unnamed item"). */
  name: string;
  issues: Array<{ message: string; severity: "error" | "warning" }>;
}

/**
 * Google's URL Inspection result for one page (`--gsc-inspect`). Enum values
 * are passed through as Google returns them; null when Google omitted the field.
 */
export interface GscUrlInspection {
  url: string;
  /** Index verdict: PASS (indexed), NEUTRAL (excluded), FAIL, PARTIAL or VERDICT_UNSPECIFIED. */
  verdict: string | null;
  /** Human-readable state, e.g. Submitted and indexed, Crawled - currently not indexed. */
  coverageState: string | null;
  /** ALLOWED or DISALLOWED. */
  robotsTxtState: string | null;
  /** INDEXING_ALLOWED, BLOCKED_BY_META_TAG, BLOCKED_BY_HTTP_HEADER or BLOCKED_BY_ROBOTS_TXT. */
  indexingState: string | null;
  /** RFC 3339 time of Google's last crawl; null when never crawled. */
  lastCrawlTime: string | null;
  /** SUCCESSFUL, SOFT_404, BLOCKED_ROBOTS_TXT, NOT_FOUND, ACCESS_DENIED, SERVER_ERROR, REDIRECT_ERROR, ACCESS_FORBIDDEN, BLOCKED_4XX, INTERNAL_CRAWL_ERROR or INVALID_URL. */
  pageFetchState: string | null;
  googleCanonical: string | null;
  userCanonical: string | null;
  /** DESKTOP or MOBILE. */
  crawledAs: string | null;
  sitemaps: string[];
  referringUrls: string[];
  /** Rich results verdict and detected items; null when Google reported none. */
  richResults: { verdict: string | null; items: GscRichResultItem[] } | null;
  /** Link to the URL Inspection report in Search Console. */
  inspectionResultLink: string | null;
  /**
   * Set when Google reports the page as not indexed and the crawl already
   * explains why (noindex, robots.txt, canonical elsewhere, non-200). No
   * GSC_NOT_INDEXED finding is raised then; the crawl's own finding covers it.
   */
  crawlExplains?: string | null;
}

/** `--gsc-inspect`: Google's own index status for the most important crawled pages. */
export interface GscInspectionReport {
  /** Search Console property the URLs were inspected under ("" when none was found). */
  property: string;
  /** Page cap (`--gsc-inspect-pages`). */
  maxPages: number;
  /** Inspected pages, in selection order. */
  inspected: GscUrlInspection[];
  /** Selected pages that were not inspected, with the reason (quota, API error). */
  notInspected: Array<{ url: string; reason: string }>;
  /** True when Google answered HTTP 429; no further requests were sent. */
  quotaExhausted: boolean;
  /** Set when inspection could not run at all (no credentials, no property, no access). */
  error: string | null;
}

export interface PrioritySummaryEntry {
  code: string;
  severity: Severity;
  url: string;
  rankedBy: "gsc" | "ga4";
  rankValue: number;
  metrics: PageMetrics;

  /** @deprecated Read from `metrics.gsc.impressions`. Kept for one minor cycle. */
  impressions?: number;
  /** @deprecated Read from `metrics.gsc.clicks`. Kept for one minor cycle. */
  clicks?: number;
  /** @deprecated Read from `metrics.gsc.position`. Kept for one minor cycle. */
  position?: number;
}

export interface InfrastructureReport {
  robotsTxt: {
    url: string;
    present: boolean;
    status: number | null;
    sitemaps: string[];
    blocksAllCrawlers: boolean;
    rules?: RobotsRules;
    /** `License:` lines (RSL licensing for AI crawlers), when present. */
    licenses?: string[];
  };
  sitemap: {
    url: string;
    present: boolean;
    status: number | null;
    urlCount: number;
    knownUrls: number;
    coverageLimited: boolean;
    isIndex: boolean;
  };
  llmsTxt: {
    url: string;
    present: boolean;
    status: number | null;
    isEmpty: boolean;
  };
  /** Present unless origin probes were disabled. */
  originProbes?: OriginProbeReport;
  /** Host canonicalization, TLS and favicon probes; absent with --no-probes. */
  siteProbes?: SiteProbeReport;
  /** URLs that answered HTTP 402 Payment Required (crawl or opt-in AI user-agent probe). */
  paymentRequired?: string[];
  issues: Issue[];
}

export interface SiteProbeReport {
  /** The other-protocol / other-host variants of the start page that were requested. */
  hostVariants: Array<{ url: string; status: number | null; finalUrl: string | null; canonical: string | null }>;
  tls: TlsCertificateInfo | null;
  favicon: { url: string | null; declared: boolean; status: number | null; contentType: string | null; width: number | null; height: number | null } | null;
  /** Requests and TLS connections spent. */
  requests: number;
}

export interface TlsCertificateInfo {
  host: string;
  port: number;
  /** Negotiated protocol, e.g. "TLSv1.3". */
  protocol: string | null;
  validFrom: string | null;
  validTo: string | null;
  daysLeft: number | null;
  issuer: string | null;
  hostnameMatches: boolean;
  /** Set when the connection failed (no certificate read). */
  error?: string;
}

export interface DuplicateGroup {
  value: string;
  count: number;
  urls: string[];
}

export interface LighthouseScores {
  performance: number | null;
  accessibility: number | null;
  bestPractices: number | null;
  seo: number | null;
}

export interface LighthouseMetrics {
  firstContentfulPaintMs: number | null;
  largestContentfulPaintMs: number | null;
  totalBlockingTimeMs: number | null;
  cumulativeLayoutShift: number | null;
  speedIndexMs: number | null;
  interactiveMs: number | null;
}

/** One failing Lighthouse audit (score below 0.9), with what it found. */
export interface LighthouseAuditResult {
  id: string;
  category: "performance" | "accessibility" | "best-practices" | "seo";
  title: string;
  /** 0-1. */
  score: number;
  displayValue: string | null;
  /** The audit's weight in its category score (0 for diagnostics). */
  weight: number;
  /** Estimated savings Lighthouse reports, when it does. */
  savings: { lcpMs?: number; fcpMs?: number; tbtMs?: number; cls?: number; ms?: number; bytes?: number };
  /** The resources or elements involved, already formatted (at most 10). */
  items: string[];
  itemCount: number;
  docsUrl: string | null;
}

export interface LighthouseElement {
  selector: string | null;
  snippet: string | null;
  label: string | null;
}

export interface LighthouseReport {
  requestedUrl: string;
  finalUrl: string;
  fetchTime: string | null;
  scores: LighthouseScores;
  metrics: LighthouseMetrics;
  error: string | null;
  lighthouseVersion?: string | null;
  formFactor?: string | null;
  /** Every failing audit in the four categories (score < 0.9), worst first. */
  audits?: LighthouseAuditResult[];
  /** The LCP element and, when Lighthouse reports them, the LCP phases in ms. */
  lcpElement?: (LighthouseElement & { phases?: Record<string, number> }) | null;
  /** The elements that shifted most, with their shift scores. */
  layoutShifts?: Array<LighthouseElement & { score: number }>;
}

export interface SiteSummary {
  crawledPages: number;
  issueTotals: Record<Severity, number>;
  pagesWithNoindex: number;
  pagesMissingTitle: number;
  pagesMissingDescription: number;
  internalLinksChecked: number;
  pagesWithBrokenInternalLinks: number;
  pagesWithRedirectingInternalLinks: number;
  pagesWithAnchorTextIssues: number;
  pagesWithFewIncomingInternalLinks: number;
  orphanCandidatePages: number;
  pagesMissingFromSitemap: number;
  pagesWithHreflangIssues: number;
  topIssues: Array<{
    code: string;
    count: number;
  }>;
  duplicateTitles: DuplicateGroup[];
  duplicateMetaDescriptions: DuplicateGroup[];
  priorityIssues?: PrioritySummaryEntry[];
}

/** `partial`: the site root is allowed but some crawled pages are disallowed. */
export type AgentBotPolicyStatus = "allowed" | "blocked" | "partial" | "unspecified";

/**
 * training = collects model-training data; search = indexes for an AI search/answer product;
 * user = fetches on a user's request; agent = browser/computer-use agent (no robots.txt token);
 * legacy = retired token that no longer has effect; info = other vendor crawler, informational only.
 */
export type AgentBotCategory = "training" | "search" | "user" | "agent" | "legacy" | "info";

export interface AgentBotPolicy {
  userAgent: string;
  status: AgentBotPolicyStatus;
  matchedRule?: string;
  category?: AgentBotCategory;
  operator?: string;
  /**
   * Which robots.txt group decided the status: the bot's own, another bot's
   * group the vendor says it follows when it isn't named (`fallback`, e.g.
   * Applebot → Googlebot), `*`, or none.
   */
  source?: "specific" | "fallback" | "wildcard" | "none";
  /** Crawled page paths disallowed for this bot (when status is partial/blocked). */
  blockedPaths?: string[];
  /** Short caveat, e.g. legacy token or "may not follow robots.txt". */
  note?: string;
}

export type AgentContentSignalValue = "yes" | "no" | "unspecified";

export interface AgentContentSignals {
  search: AgentContentSignalValue;
  aiTrain: AgentContentSignalValue;
  aiInput: AgentContentSignalValue;
  /** Raw entries that aren't valid Content-Signal syntax (values other than yes/no). */
  invalid?: string[];
  /** Signals declared per robots.txt User-agent group (lower-cased agent -> signals). */
  byGroup?: Record<string, { search: AgentContentSignalValue; aiTrain: AgentContentSignalValue; aiInput: AgentContentSignalValue }>;
}

/** IETF AIPREF `Content-Usage` preferences (robots.txt lines and the HTTP header). */
export interface AgentContentUsage {
  /** `path` is null for the HTTP header or a robots.txt line without a path. */
  rules: Array<{ path: string | null; prefs: Record<string, "y" | "n"> }>;
  invalid: string[];
}

export interface AgentLlmsTxtAnalysis {
  hasH1: boolean;
  sectionCount: number;
  linkCount: number;
  byteSize: number;
  /** llms.txt v2.1: a `> summary` blockquote. */
  hasBlockquoteSummary?: boolean;
  /** llms.txt v2.1: value of a `Base URL:` line, if any. */
  baseUrl?: string | null;
}

export interface AgentSchemaCoverage {
  homepageHasOrgOrWebsite: boolean;
  /**
   * The crawled page judged as the homepage: the origin root after redirects
   * (e.g. `/` → `/en`). False when the root wasn't crawled, so
   * `homepageHasOrgOrWebsite` is unknown rather than "no".
   */
  homepageCrawled?: boolean;
  homepageUrl?: string;
  articleLikePages: number;
  articleLikePagesWithSchema: number;
}

export interface AgentWellKnownProbe {
  name: string;
  url: string;
  /** 2xx AND a valid document for that endpoint. */
  present: boolean;
  status: number | null;
  contentType?: string | null;
  /** Set for 2xx responses: whether the body passed validation. */
  valid?: boolean;
  invalidReason?: string;
  /** Superseded discovery location (e.g. mcp/server-card.json, agent.json). */
  legacy?: boolean;
  /** Spec problems in a valid document (ARD entry rules, pre-1.0 A2A card shape). */
  specProblems?: string[];
  /** Kept response headers: only content-type and access-control-allow-origin. */
  headers?: Record<string, string>;
}

/** Result of requesting a page with `Accept: text/markdown`. */
export interface MarkdownNegotiationResult {
  supported: boolean;
  contentType: string | null;
  vary: string | null;
  contentSignal: string | null;
  /** `x-markdown-tokens` header (unstable, informational). */
  markdownTokens: string | null;
  bodyLooksHtml: boolean;
  /** Set only when the markdown response lacked `Vary: Accept`: whether a default browser Accept also got markdown. */
  defaultAcceptGetsMarkdown?: boolean;
  alternates: Array<{ url: string; status: number | null; ok: boolean }>;
}

export interface AgentReadinessReport {
  /** @deprecated Scoring moves to the catalog-based pillars; kept in the JSON for one minor version. */
  score: number;
  /** @deprecated Scoring moves to the catalog-based pillars; kept in the JSON for one minor version. */
  subscores: {
    discoverability: number;
    contentAccessibility: number;
    botAccessControl: number;
    capabilities: number;
  };
  discoverability: {
    robotsTxtPresent: boolean;
    sitemapPresent: boolean;
    linkHeaderPresent: boolean;
    linkHeaderRels: string[];
  };
  contentAccessibility: {
    llmsTxtPresent: boolean;
    llmsTxtAnalysis: AgentLlmsTxtAnalysis | null;
    llmsFullTxtPresent: boolean;
    markdownNegotiationSupported: boolean;
    markdownNegotiation?: MarkdownNegotiationResult;
  };
  botAccessControl: {
    aiBots: AgentBotPolicy[];
    contentSignals: AgentContentSignals;
    contentUsage?: AgentContentUsage;
    /** Informational: this origin operates a signed agent (Web Bot Auth). Not scored. */
    webBotAuthAdvertised: boolean;
  };
  capabilities: {
    probes: AgentWellKnownProbe[];
    schemaCoverage: AgentSchemaCoverage;
  };
  /**
   * Present only when `probeAiUserAgents` (`--probe-ai-user-agents`) was set:
   * requests were sent with these AI crawler user-agent strings to check for
   * CDN/WAF blocks (AGENT_EDGE_BLOCKS_AI_UA).
   */
  aiUserAgentProbe?: {
    userAgents: string[];
    urls: string[];
    /** URLs that answered 402 Payment Required to an AI user agent (pay-per-crawl). */
    paymentRequired?: string[];
  };
  issues: Issue[];
}

export interface SiteReport {
  startUrl: string;
  infrastructure: InfrastructureReport;
  summary: SiteSummary;
  pages: PageReport[];
  lighthouse: LighthouseReport[];
  keywordSummary?: KeywordSummary[];
  topTerms?: TermFrequency[];
  agentReadiness?: AgentReadinessReport;
  gsc?: GscEnrichmentReport;
  /** Present when `gscInspect` (`--gsc-inspect`) was set. */
  gscInspection?: GscInspectionReport;
  ga4?: Ga4EnrichmentReport;
  contentDedup?: ContentDedupReport;
  linkGraph?: LinkGraphReport;
  extractionSummary?: ExtractionSummary;
  /** Mobile/desktop comparison of a few representative pages (absent with --no-probes). */
  deviceParity?: import("./crawl/device-parity.js").DeviceParityReport;
  /** Detected site platform/stack, used for stack-specific fix text. Null when undetected. */
  platform?: DetectedPlatform | null;
  /** AI usage preferences and crawler access, for the policy panel. Opt-outs are choices, not defects. */
  aiPolicy?: AiPolicySummary;
  /** Internal URLs whose redirect chain left the site. Not crawled; not in `pages`. */
  offsiteRedirects?: OffsiteRedirect[];
  /** Median/p90 TTFB and HTML weight of the crawled pages (static crawl). */
  responseTimes?: ResponseTimeSummary;
  /** Internal CSS/JS/image checks (robots.txt, bounded status sample). */
  resources?: ResourceCheckReport;
  /** Present with --gsc / --ga4: URLs with traffic that the crawl did not reach. */
  searchData?: SearchDataReport;
}

/** Origin probes run by default (skipped with `probes: false`). */
export interface OriginProbeReport {
  /** Request to a random non-existent path (soft-404 baseline). */
  soft404: { url: string; status: number; finalUrl: string; soft404: boolean } | null;
  /** Well-known discovery endpoints (protocol inventory). `present` means valid. */
  wellKnown: AgentWellKnownProbe[];
  markdownNegotiation: MarkdownNegotiationResult | null;
  /** Requests spent out of the per-origin budget. */
  requests: number;
  budget: number;
}

export interface DetectedPlatform {
  id: PlatformId;
  /** 0..1 */
  confidence: number;
  /** Signals that led to the detection, e.g. 'meta generator "WordPress 6.7"'. */
  evidence: string[];
  /** Other stack layers seen (hosting/CDN/framework), e.g. ["vercel", "cloudflare"]. */
  alsoDetected?: string[];
}

export interface ContentClusterMember {
  url: string;
  similarityToRepresentative: number;  // 0..1 Jaccard
}

export interface ContentCluster {
  representativeUrl: string;
  members: ContentClusterMember[];
  shingleSize: number;
  threshold: number;
}

export interface ContentDedupReport {
  clusters: ContentCluster[];
  totalNearDuplicatePages: number;
  pagesAnalyzed: number;
  pagesSkipped: number;
}

export interface LinkGraphPage {
  pageRank: number;
}

export interface LinkGraphTopEntry {
  url: string;
  pageRank: number;
  wordCount: number;
  incomingInternalLinks: number;
}

export interface LinkGraphReport {
  pagesAnalyzed: number;
  edges: number;
  iterations: number;
  damping: number;
  topPages: LinkGraphTopEntry[];
  underLinkedImportantPages: LinkGraphTopEntry[];
}

export interface ExtractionRule {
  selector: string;
  attr?: string;
  html?: boolean;
  all?: boolean;
  required?: boolean;
}

export type ExtractionResult = Record<string, string | string[] | null>;

export interface ExtractionSummary {
  rules: string[];
  pagesEvaluated: number;
  matchCounts: Record<string, number>;
  missingRequiredCounts: Record<string, number>;
  pagesWithMissingRequired: number;
}

export interface LogTimeWindow {
  earliest: string;
  latest: string;
  durationHours: number;
}

export type BotName =
  | "googlebot"
  | "google-inspectiontool"
  | "googleother"
  | "bingbot"
  | "applebot"
  | "duckduckbot"
  | "yandexbot"
  | "baiduspider"
  | "gptbot"
  | "oai-searchbot"
  | "chatgpt-user"
  | "claudebot"
  | "claude-searchbot"
  | "claude-user"
  | "perplexitybot"
  | "perplexity-user"
  | "meta-externalagent"
  | "meta-externalfetcher"
  | "bytespider"
  | "ccbot"
  | "amazonbot"
  | "mistralai-user"
  | "cohere-ai"
  | "other";

/**
 * search: search-engine crawler. ai-crawler: AI training/index crawler.
 * ai-user: on-demand fetch triggered by a person using an AI assistant.
 */
export type BotCategory = "search" | "ai-crawler" | "ai-user" | "other";

export type BotVerificationMethod = "ip-ranges" | "ip-ranges+reverse-dns" | "reverse-dns" | "none";

export interface VerifiedBot {
  name: BotName;
  hits: number;
  uniqueUrls: number;
  uniqueIps: number;
  category?: BotCategory;
  /** Hits whose source IP was verified as the claimed bot. */
  verifiedHits?: number;
  /** Hits kept but not verified (no published method, DNS/range lookup failed, or verification off). */
  unverifiedHits?: number;
}

export interface BotVerificationStats {
  name: BotName;
  vendor: string;
  category: BotCategory;
  method: BotVerificationMethod;
  verifiedHits: number;
  /** Claimed this UA but the IP is definitively not the vendor's. Excluded from findings. */
  spoofedHits: number;
  /** Could not be checked (no published method, transient DNS failure, IP list unavailable). */
  unverifiableHits: number;
}

export interface AiTrafficSplit {
  /** AI training/index crawlers (GPTBot, ClaudeBot, PerplexityBot, ...), spoofed hits excluded. */
  crawlerHits: number;
  crawlerVerifiedHits: number;
  /** On-demand fetches for a user's AI prompt (ChatGPT-User, Claude-User, Perplexity-User, ...). */
  userFetchHits: number;
  userFetchVerifiedHits: number;
}

export interface OrphanFinding {
  url: string;
  hits: number;
  bots: string[];
  firstSeen: string;
  lastSeen: string;
}

export interface StaleFinding {
  url: string;
  pageRank: number;
  daysSinceLastCrawl: number | null;
  hitsInWindow: number;
}

export interface StatusMismatchFinding {
  url: string;
  crawlStatus: number;
  logStatuses: Record<number, number>;
  worstStatus: number;
  hits: number;
}

export interface LogAnalysisBaseline {
  crawledAt: string;
  pages: number;
  daysOld: number;
}

export interface LogAnalysisReport {
  source: string;
  format: string;
  totalLines: number;
  parseErrors: number;
  /** First few unparseable lines (truncated), to help pick the right --format. */
  parseErrorSamples?: string[];
  timeWindow: LogTimeWindow;
  bots: VerifiedBot[];
  spoofedHits: number;
  unverifiedBotHits: number;
  /** Per-bot verified / spoofed / unverifiable counts. */
  botVerification?: BotVerificationStats[];
  /** AI crawler vs AI on-demand user fetch split (matters differently for AEO). */
  aiTraffic?: AiTrafficSplit;
  baselineCrawl: LogAnalysisBaseline | null;
  orphans: OrphanFinding[];
  stalePriorities: StaleFinding[];
  statusMismatches: StatusMismatchFinding[];
  /** Human visits (non-bot user agents, page URLs) whose Referer is an AI assistant. */
  aiReferrals?: LogAiReferrals;
  issues: Issue[];
}

export interface LogAiReferrals {
  visits: number;
  /** Assistant name (chatgpt, perplexity, claude...) → visits. */
  bySource: Record<string, number>;
  /** Pages with the most AI-referred visits (at most 10). */
  topPages: Array<{ url: string; visits: number }>;
}

export type LogAnalysisProgressEvent =
  | { phase: "parse-start"; format: string }
  | { phase: "parse-progress"; linesRead: number; bytesRead: number }
  | { phase: "verify-start"; uniqueBotIps: number }
  | { phase: "verify-progress"; verified: number; total: number }
  | { phase: "join-start" }
  | { phase: "complete" };

export interface DnsResolver {
  reverse: (ip: string) => Promise<string[]>;
  resolve4: (host: string) => Promise<string[]>;
  resolve6: (host: string) => Promise<string[]>;
  /** Cancel outstanding queries (node:dns Resolver#cancel). Called when analysis ends. */
  cancel?: () => void;
}

/** Fetches a vendor's published IP-range JSON (Google-style prefixes list). */
export type IpRangeFetcher = (url: string) => Promise<unknown>;

export interface AnalyzeLogsOptions {
  site: string;
  format?: "auto" | "combined" | "json" | "cloudflare" | "fastly";
  verifyBots?: boolean;
  since?: string;
  until?: string;
  onProgress?: (event: LogAnalysisProgressEvent) => void;
  dnsResolver?: DnsResolver;
  /** Fetcher for published bot IP ranges (OpenAI, Perplexity, Anthropic, Google). Default: fetch, 5s timeout. */
  ipRangeFetcher?: IpRangeFetcher;
  /** Max concurrent bot verifications (DNS / range checks). Default 32. */
  verifyConcurrency?: number;
}

export type AnalyzeProgressPhase =
  | "crawl-start"
  | "page-start"
  | "page-complete"
  | "crawl-complete"
  | "analysis-start"
  | "analysis-complete";

export type AnalyzeProgressStage =
  | "lighthouse"
  | "device-parity"
  | "agent-readiness"
  | "gsc"
  | "gsc-inspect"
  | "ga4";

export interface AnalyzeProgressEvent {
  phase: AnalyzeProgressPhase;
  stage?: AnalyzeProgressStage;
  url?: string;
  finalUrl?: string;
  status?: number;
  crawledPages: number;
  maxPages: number | null;
  queuedUrls: number;
  activePages: number;
}

export interface AnalyzeOptions {
  maxPages?: number;
  timeoutMs?: number;
  userAgent?: string;
  /** Which device to crawl as when no userAgent is given (default mobile, like Google's mobile-first indexing). */
  device?: "mobile" | "desktop";
  concurrency?: number;
  retries?: number;
  seedSitemap?: boolean;
  fullSitemap?: boolean;
  sampleSitemap?: boolean;
  /**
   * Audit exactly these URLs (plus the start URL) and nothing else: no link
   * following and no sitemap seeding. Used by `recheck` after fixes.
   */
  onlyUrls?: string[];
  /**
   * Extra request headers for a protected staging/preview deploy (e.g.
   * `authorization`, a preview-bypass token). Sent only to the start URL's
   * host and its www twin (same port; https only when the start URL is
   * https), never to other hosts. Lighthouse does not run when this is set.
   */
  requestHeaders?: Record<string, string>;
  lighthouse?: boolean;
  lighthousePageCount?: number;
  includePathPatterns?: string[];
  excludePathPatterns?: string[];
  keywords?: string[];
  extractTerms?: boolean;
  topTermsCount?: number;
  render?: boolean;
  renderTimeoutMs?: number;
  crux?: boolean;
  cruxApiKey?: string;
  /**
   * AI crawler policy, llms.txt depth and well-known agent endpoints. Default
   * true; it stays within the per-origin probe budget. Set false to skip.
   */
  agentReadiness?: boolean;
  gsc?: boolean;
  gscProperty?: string;
  gscDays?: number;
  /** Row cap for the GSC Search Analytics query. Default 100,000; `report.gsc.truncated` is set when hit. */
  gscMaxRows?: number;
  gscServiceAccountKey?: string;
  gscServiceAccountKeyFile?: string;
  /**
   * Inspect the most important crawled pages with Google Search Console's URL
   * Inspection API (Google's own index status). Uses the GSC credentials and
   * property. Default false.
   */
  gscInspect?: boolean;
  /** Pages to inspect with `gscInspect` (1-2000). Default 20. Quota is about 2,000 per property per day. */
  gscInspectPageCount?: number;
  ga4?: boolean;
  ga4Property?: string;
  ga4Days?: number;
  ga4ServiceAccountKey?: string;
  ga4ServiceAccountKeyFile?: string;
  contentDedup?: boolean;
  linkGraph?: boolean;
  extract?: Record<string, string | ExtractionRule>;
  onProgress?: (event: AnalyzeProgressEvent) => void;
  /** Safety cap on crawled pages for unbounded modes (--full-sitemap). Default 10000. */
  hardMaxPages?: number;
  /** Maximum HTML body bytes read per page. Default 10 MB. */
  maxBodyBytes?: number;
  /** Keep `checks.bodyText` in the returned report. Default false. */
  includeBodyText?: boolean;
  /**
   * Run P2 / experimental checks (render-blocking head scripts, autocomplete,
   * WebMCP declarations, security-header baseline, discovery conformance).
   * Default false.
   */
  experimental?: boolean;
  /**
   * Run extra origin probes (soft-404 baseline, well-known agent endpoints).
   * At most 25 extra requests per origin. Default true; `--no-probes` sets false.
   */
  probes?: boolean;
  /**
   * Send a few requests identifying as AI crawlers (published OAI-SearchBot,
   * Claude-SearchBot, PerplexityBot, ChatGPT-User user-agent strings) to check
   * whether a CDN/WAF blocks them (AGENT_EDGE_BLOCKS_AI_UA). Use only on sites
   * you own or are authorized to test. Default false.
   */
  probeAiUserAgents?: boolean;
}

/** Directives from one robots meta tag name or one X-Robots-Tag user-agent scope. */
export interface RobotsDirectiveGroup {
  /** "*" for `<meta name="robots">` and unscoped X-Robots-Tag rules; otherwise the bot token (lower-case). */
  agent: string;
  source: "meta" | "header";
  /** Directive name (lower-case) → value (`max-snippet` → "20") or `true` for flags (`noindex`). */
  directives: Record<string, string | true>;
}

/** Site-level redirect outcome: an internal link whose redirect chain leaves the site. */
export interface OffsiteRedirect {
  url: string;
  finalUrl: string;
  status: number;
  /** Status of the first redirect hop (301, 302, 307, 308…). */
  firstHopStatus: number;
  inSitemap: boolean;
  /** Crawled pages that link to `url`. */
  sourcePages: string[];
}

/** Unscored AI usage policy observations (rendered by the output layer as a policy panel). */
export interface AiPolicySummary {
  /** Pages carrying nosnippet / max-snippet opt-outs. */
  snippetOptOutPages: string[];
  /** Bing ai-training / ai-grounding values seen on pages: value → page count. */
  bingAiTraining: Record<string, number>;
  bingAiGrounding: Record<string, number>;
  /** Legacy noarchive / nocache usage: directive → page count. */
  bingLegacy: Record<string, number>;
  /** Robots.txt has a `User-agent: __usage_ai-training` group. */
  usageAiTrainingGroup: boolean;
  /** Content-Signal (robots.txt `*` group / HTTP header) values. */
  contentSignals: AgentContentSignals;
  /** Content-Usage rules (robots.txt / HTTP header). */
  contentUsage: AgentContentUsage;
  /** Effective robots.txt state per AI user agent. */
  bots: AgentBotPolicy[];
}
