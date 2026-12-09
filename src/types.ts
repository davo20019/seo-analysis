import type { RobotsRules } from "./checks/robots-checks.js";

export type Severity = "high" | "medium" | "low";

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
  keywordMatches?: KeywordMatch[];
  metrics?: PageMetrics;
  linkGraph?: LinkGraphPage;
  extracted?: ExtractionResult;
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
}

export interface Ga4EnrichmentReport {
  property: string;
  startDate: string;
  endDate: string;
  totalRows: number;
  matchedPages: number;
  unmatchedRows: number;
  error: string | null;
}

export interface GscEnrichmentReport {
  property: string;
  startDate: string;
  endDate: string;
  totalRows: number;
  matchedPages: number;
  unmatchedRows: number;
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
  issues: Issue[];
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

export interface LighthouseReport {
  requestedUrl: string;
  finalUrl: string;
  fetchTime: string | null;
  scores: LighthouseScores;
  metrics: LighthouseMetrics;
  error: string | null;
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

/** training = collects model-training data; search = indexes for an AI search/answer product; user = fetches on a user's request. */
export type AgentBotCategory = "training" | "search" | "user";

export interface AgentBotPolicy {
  userAgent: string;
  status: AgentBotPolicyStatus;
  matchedRule?: string;
  category?: AgentBotCategory;
  operator?: string;
  /** Which robots.txt group decided the status: the bot's own, `*`, or none. */
  source?: "specific" | "wildcard" | "none";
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
}

export interface AgentLlmsTxtAnalysis {
  hasH1: boolean;
  sectionCount: number;
  linkCount: number;
  byteSize: number;
}

export interface AgentSchemaCoverage {
  homepageHasOrgOrWebsite: boolean;
  articleLikePages: number;
  articleLikePagesWithSchema: number;
}

export interface AgentWellKnownProbe {
  name: string;
  url: string;
  present: boolean;
  status: number | null;
}

export interface AgentReadinessReport {
  score: number;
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
  };
  botAccessControl: {
    aiBots: AgentBotPolicy[];
    contentSignals: AgentContentSignals;
    webBotAuthAdvertised: boolean;
  };
  capabilities: {
    probes: AgentWellKnownProbe[];
    schemaCoverage: AgentSchemaCoverage;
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
  ga4?: Ga4EnrichmentReport;
  contentDedup?: ContentDedupReport;
  linkGraph?: LinkGraphReport;
  extractionSummary?: ExtractionSummary;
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

export interface VerifiedBot {
  name:
    | "googlebot"
    | "bingbot"
    | "applebot"
    | "duckduckbot"
    | "claudebot"
    | "gptbot"
    | "perplexitybot"
    | "other";
  hits: number;
  uniqueUrls: number;
  uniqueIps: number;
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
  timeWindow: LogTimeWindow;
  bots: VerifiedBot[];
  spoofedHits: number;
  unverifiedBotHits: number;
  baselineCrawl: LogAnalysisBaseline | null;
  orphans: OrphanFinding[];
  stalePriorities: StaleFinding[];
  statusMismatches: StatusMismatchFinding[];
  issues: Issue[];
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
}

export interface AnalyzeLogsOptions {
  site: string;
  format?: "auto" | "combined" | "json" | "cloudflare" | "fastly";
  verifyBots?: boolean;
  since?: string;
  until?: string;
  onProgress?: (event: LogAnalysisProgressEvent) => void;
  dnsResolver?: DnsResolver;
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
  | "agent-readiness"
  | "gsc"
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
  concurrency?: number;
  retries?: number;
  seedSitemap?: boolean;
  fullSitemap?: boolean;
  sampleSitemap?: boolean;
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
  agentReadiness?: boolean;
  gsc?: boolean;
  gscProperty?: string;
  gscDays?: number;
  gscServiceAccountKey?: string;
  gscServiceAccountKeyFile?: string;
  ga4?: boolean;
  ga4Property?: string;
  ga4Days?: number;
  ga4ServiceAccountKey?: string;
  ga4ServiceAccountKeyFile?: string;
  contentDedup?: boolean;
  linkGraph?: boolean;
  extract?: Record<string, string | ExtractionRule>;
  onProgress?: (event: AnalyzeProgressEvent) => void;
}
