export { analyzeSite } from "./analyzer.js";
export { analyzeLogs } from "./logs/index.js";
export { scanDirectory } from "./directory-scanner.js";
export type { DirectoryScanOptions } from "./directory-scanner.js";
export {
  buildKeywordSummary,
  countOccurrences,
  extractTermFrequencies,
  matchKeywordsOnPage,
} from "./keywords.js";
export type { PageTextContent } from "./keywords.js";
export type {
  AnalyzeLogsOptions,
  AnalyzeOptions,
  AnalyzeProgressEvent,
  AnalyzeProgressPhase,
  AnalyzeProgressStage,
  ContentCluster,
  ContentClusterMember,
  ContentDedupReport,
  DnsResolver,
  DuplicateGroup,
  ExtractionResult,
  ExtractionRule,
  ExtractionSummary,
  GscInspectionReport,
  GscRichResultItem,
  GscUrlInspection,
  InfrastructureReport,
  Issue,
  KeywordLocationCounts,
  KeywordMatch,
  KeywordSummary,
  LighthouseMetrics,
  LighthouseReport,
  LighthouseScores,
  LinkGraphPage,
  LinkGraphReport,
  LinkGraphTopEntry,
  LogAnalysisBaseline,
  LogAnalysisProgressEvent,
  LogAnalysisReport,
  LogTimeWindow,
  OrphanFinding,
  PageChecks,
  PageReport,
  Severity,
  SiteReport,
  SiteSummary,
  StaleFinding,
  StatusMismatchFinding,
  TermFrequency,
  VerifiedBot,
} from "./types.js";

// v0.9
export { getIssueDefinition, listIssueDefinitions, ISSUE_CATALOG } from "./issues/catalog.js";
export type { EvidenceLevel, IssueDefinition, IssuePillar, PlatformId } from "./issues/catalog.js";
export { detectPlatform } from "./platform/detect.js";
export type { PlatformSample } from "./platform/detect.js";
export { parseRobotsDirectives, checkRobotsDirectives } from "./checks/robots-directives.js";
export { mainContentText } from "./crawl/text.js";
export { estimateTitleWidthPx, TITLE_MAX_WIDTH_PX } from "./checks/title-width.js";
export { SEVERITY_RANK, sortIssues } from "./crawl/ordering.js";
export type {
  AiPolicySummary,
  DetectedPlatform,
  OffsiteRedirect,
  OriginProbeReport,
  RobotsDirectiveGroup,
} from "./types.js";

// v0.9 assessment, output and agent surfaces
export { assessReport } from "./assess/index.js";
export type {
  ActionItem,
  AeoScorecard,
  AgentScorecard,
  Assessment,
  AssessOptions,
  Finding,
  PolicyPanel,
  RootCauseGroup,
  Scorecard,
} from "./assess/index.js";
export { buildJsonEntries, renderAgent, renderMarkdown, renderNdjson, renderResults, SCHEMA_VERSION } from "./output/index.js";
export type { OutputContext, ReportFormat, SiteResult } from "./output/index.js";
export { crawlsDir, latestCrawlForUrl } from "./persist.js";
export { McpServer, MCP_PROTOCOL_VERSION } from "./mcp/server.js";
export { configDir } from "./config-dir.js";
