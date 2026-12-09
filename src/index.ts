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
