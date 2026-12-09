import type { EvidenceLevel, IssueDefinition, IssuePillar, PlatformId } from "../issues/catalog.js";
import type { Severity } from "../types.js";

export type { EvidenceLevel, IssueDefinition, IssuePillar, PlatformId };

/** Looks up catalog metadata for a code. Injected in tests; defaults to the real catalog. */
export type CatalogLookup = (code: string) => IssueDefinition | undefined;

/** One emitted issue, wherever it came from in the report. */
export interface IssueInstance {
  code: string;
  severity: Severity;
  message: string;
  recommendation: string;
  scope: "page" | "site";
  /** Page final URL for page issues; null for site-level issues. */
  url: string | null;
  source: "page" | "infrastructure" | "agentReadiness";
}

export interface FindingMessage {
  message: string;
  count: number;
  /** Page URLs that carry this message (empty for site-level). */
  urls: string[];
}

/**
 * A code that fires on (almost) every crawled HTML page with the same message:
 * one site-wide cause. `exceptions` are the HTML pages WITHOUT the issue.
 */
export interface SiteWideCollapse {
  htmlPages: number;
  affectedHtmlPages: number;
  exceptions: string[];
  message: string;
}

export interface Finding {
  code: string;
  /** Highest severity among the instances. */
  severity: Severity;
  bySeverity: Record<Severity, number>;
  /** Distinct pages per severity (page findings). */
  pagesBySeverity: Record<Severity, number>;
  pillar: IssuePillar;
  /** null when the code has no catalog entry (counted at full weight). */
  evidence: EvidenceLevel | null;
  cataloged: boolean;
  title: string;
  why: string | null;
  /** The fix to show: the stack-specific one when available, else the generic one. */
  fix: string;
  genericFix: string;
  platformFix: { platform: PlatformId; text: string } | null;
  sources: string[];
  scope: "page" | "site";
  /** Issue instances (a page can carry a code more than once). */
  count: number;
  /** Distinct affected page URLs, sorted. Empty for site-level findings. */
  urls: string[];
  messages: FindingMessage[];
  siteWide: SiteWideCollapse | null;
}

export type RootCauseKind = "site-wide" | "template" | "same-value";

export interface RootCauseGroup {
  /** Stable within one assessment: RC1, RC2, ... */
  id: string;
  kind: RootCauseKind;
  codes: string[];
  /** Short label: a URL pattern, the shared value, or "all pages". */
  label: string;
  cause: string;
  fix: string;
  /** Every affected URL. For site-wide groups, see `exceptions` instead. */
  urls: string[];
  count: number;
  /** Site-wide groups: crawled HTML pages that do NOT have the issue. */
  exceptions?: string[];
}

export interface ScoreDeduction {
  code: string;
  severity: Severity;
  evidence: EvidenceLevel | null;
  /** affected pages / crawled pages, 1 for site-level and site-wide findings. */
  ratio: number;
  /** Points removed from 100. */
  points: number;
}

export interface Scorecard {
  score: number;
  caption: string;
  deductions: ScoreDeduction[];
  /** Codes with practitioner-level evidence: listed as opportunities, not scored. */
  unscored: string[];
}

export type GateStatus = "pass" | "fail" | "not-checked";

export interface AeoGate {
  id: "indexable" | "ai-search-crawlers" | "snippets" | "js-content" | "log-ai-bots" | "robots-reachable";
  label: string;
  status: GateStatus;
  codes: string[];
  detail: string;
  /** "site" when a failure affects the whole site. */
  reach: "site" | "pages";
}

export interface AeoScorecard extends Scorecard {
  status: "accessible" | "partially-blocked" | "blocked";
  gates: AeoGate[];
  /** True when a failing gate capped the extractability score at 40. */
  capped: boolean;
}

export type ProtocolState = "adopted" | "broken" | "not-present" | "not-checked";

export interface ProtocolRow {
  id: string;
  name: string;
  state: ProtocolState;
  evidence: EvidenceLevel;
  consumers: string;
  detail: string;
  codes: string[];
}

/** The opt-in AI user-agent edge probe (--probe-ai-user-agents). */
export interface EdgeProbeStatus {
  status: "pass" | "fail" | "not-checked";
  /** AI crawler user agents the requests identified as (empty when not run). */
  userAgents: string[];
  detail: string;
}

export interface AgentScorecard extends Scorecard {
  protocols: ProtocolRow[];
  protocolsCaption: string;
  edgeProbe: EdgeProbeStatus;
}

export type PolicyCellState = "allowed" | "blocked" | "partial" | "no rule (allowed)" | "not controllable by robots.txt" | "unknown";

export interface PolicyCell {
  state: PolicyCellState;
  /** What decided it, e.g. "GPTBot group: Disallow: /", "* fallback". */
  signals: string[];
}

export interface PolicyRow {
  vendor: string;
  training: PolicyCell;
  search: PolicyCell;
  user: PolicyCell;
  agent: PolicyCell;
}

export interface PolicyPanel {
  available: boolean;
  /** Where the matrix came from: `report.aiPolicy` (v0.9+), `agentReadiness` (older reports) or nothing. */
  source: "aiPolicy" | "agentReadiness" | null;
  rows: PolicyRow[];
  contentSignals: { search: string; aiTrain: string; aiInput: string } | null;
  /** IETF AIPREF Content-Usage rules, e.g. "/ train-ai=n". */
  contentUsage: string[];
  /** robots.txt has a `User-agent: __usage_ai-training` group. */
  usageAiTrainingGroup: boolean;
  /** Bing ai-training / ai-grounding values and legacy noarchive/nocache use, with page counts. */
  bing: {
    aiTraining: Array<{ value: string; pages: number }>;
    aiGrounding: Array<{ value: string; pages: number }>;
    legacy: Array<{ value: string; pages: number }>;
  } | null;
  /** Pages carrying nosnippet/max-snippet style opt-outs. */
  snippetOptOutPages: number;
  snippetOptOutUrls: string[];
  notes: string[];
}

/** A check that only runs fully with --render, listed when the crawl was not rendered. */
export interface RenderOnlyCheck {
  code: string;
  /** "full": nothing ran; "partial": a static heuristic ran, the full check needs rendering. */
  coverage: "none" | "partial";
  label: "needs --render";
  detail: string;
}

export type PlanBucket = "fix-first" | "next" | "later";

export interface ActionItem {
  rank: number;
  bucket: PlanBucket;
  code: string;
  title: string;
  severity: Severity;
  pillar: IssuePillar;
  evidence: EvidenceLevel | null;
  /** Distinct pages affected (0 for site-level findings). */
  pages: number;
  /** Instances; site-wide collapsed findings count as 1. */
  instances: number;
  scope: "page" | "site" | "site-wide";
  priority: number;
  traffic: { clicks: number; impressions: number; sessions: number } | null;
  fix: string;
  fixSource: "platform" | "catalog" | "issue";
  rootCauses: string[];
  /** True when the code fails an AEO gate. */
  gate: boolean;
}

export interface CoverageInfo {
  pagesCrawled: number;
  htmlPages: number;
  maxPages: number | null;
  capReached: boolean;
  sitemapUrls: number | null;
  sitemapCoverageLimited: boolean;
  rendered: boolean;
  notes: string[];
}

export interface RenderAdvice {
  rendered: boolean;
  suggested: boolean;
  /** Pages that look client-rendered in a static crawl. */
  candidates: string[];
}

export interface Assessment {
  site: string;
  origin: string;
  platform: { id: PlatformId; confidence: number; evidence: string[]; alsoDetected: string[] } | null;
  coverage: CoverageInfo;
  totals: { instances: number; codes: number; bySeverity: Record<Severity, number> };
  scorecards: { seo: Scorecard; aeo: AeoScorecard; agent: AgentScorecard };
  actionPlan: ActionItem[];
  rootCauses: RootCauseGroup[];
  findings: Finding[];
  policy: PolicyPanel;
  render: RenderAdvice;
  /** Render-only checks that did not (fully) run because the crawl was not rendered. Empty when rendered. */
  renderOnly: RenderOnlyCheck[];
  blindSpots: string[];
  nextCommands: string[];
}

export interface AssessOptions {
  /** Catalog lookup; defaults to getIssueDefinition from src/issues/catalog.ts. */
  catalog?: CatalogLookup;
  /** --max-pages used for the crawl, when known. */
  maxPages?: number | null;
  /** Whether pages were rendered with a browser. */
  render?: boolean;
  /** Page URLs whose raw HTML showed SPA markers (from --render auto). */
  spaMarkerUrls?: string[];
  /** Codes the site owner declared intentional (e.g. AI_SNIPPET_OPTOUT); they don't fail gates. */
  intentional?: string[];
}
