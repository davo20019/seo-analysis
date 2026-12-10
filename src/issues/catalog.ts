// Single registry of every issue code the tool can emit.
//
// Checks emit `{ code, severity, message, recommendation }`. The catalog adds
// the stable, documented metadata that reports, `seo-audit explain`, the agent
// output format and scoring rely on. A test asserts every code emitted anywhere
// in src/ has an entry here.

import type { Severity } from "../types.js";
import { CORE_DEFINITIONS } from "./definitions/core.js";
import { V09_DEFINITIONS } from "./definitions/v09.js";
import { LIGHTHOUSE_DEFINITIONS } from "./definitions/lighthouse.js";
import { GSC_INSPECTION_DEFINITIONS } from "./definitions/gsc-inspection.js";
import { INDEXABILITY_DEFINITIONS } from "./definitions/indexability.js";
import { SITE_INFRASTRUCTURE_DEFINITIONS } from "./definitions/site-infrastructure.js";
import { RESOURCES_DATA_DEFINITIONS } from "./definitions/resources-data.js";
import { AGENT_AI_DEFINITIONS } from "./definitions/agent-ai.js";

/** Which scorecard an issue counts toward. */
export type IssuePillar =
  | "seo" // classic crawl/index/on-page SEO
  | "aeo" // answer-engine / generative-search readiness
  | "agentic" // AI agent and crawler access, discovery, capabilities
  | "performance"
  | "accessibility"
  | "security";

/**
 * How strong the evidence behind the check is.
 * - official: stated by the platform that consumes the signal (Google, Bing, OpenAI, Anthropic, W3C, IETF RFC…)
 * - emerging: draft standard / pre-1.0 protocol / origin trial
 * - practitioner: consensus or studies; correlational
 */
export type EvidenceLevel = "official" | "emerging" | "practitioner";

/** Platforms the crawler can detect; used to phrase fixes for the site's stack. */
export type PlatformId =
  | "wordpress"
  | "shopify"
  | "nextjs"
  | "nuxt"
  | "astro"
  | "gatsby"
  | "hugo"
  | "jekyll"
  | "drupal"
  | "joomla"
  | "webflow"
  | "squarespace"
  | "wix"
  | "ghost"
  | "framer"
  | "sveltekit"
  | "remix"
  | "angular"
  | "vue"
  | "react-spa"
  | "magento"
  | "bigcommerce"
  | "woocommerce"
  | "hubspot"
  | "cloudflare-pages"
  | "vercel"
  | "netlify";

export interface IssueDefinition {
  code: string;
  /** Default severity. Checks may emit a different one for a specific case. */
  severity: Severity;
  pillar: IssuePillar;
  /** Short human title, e.g. "Title tag missing". */
  title: string;
  /** Why it matters, 1–3 sentences, no hype. */
  why: string;
  /** Generic fix that works on any stack. */
  fix: string;
  /** Optional stack-specific fix text (which file, plugin, setting or config to change). */
  platformFixes?: Partial<Record<PlatformId, string>>;
  evidence: EvidenceLevel;
  /** Primary-source URLs backing the check. */
  sources: string[];
  /** Scope the issue is reported at. */
  scope: "page" | "site";
}

const definitions: IssueDefinition[] = [
  ...CORE_DEFINITIONS,
  ...V09_DEFINITIONS,
  ...LIGHTHOUSE_DEFINITIONS,
  ...GSC_INSPECTION_DEFINITIONS,
  ...INDEXABILITY_DEFINITIONS,
  ...SITE_INFRASTRUCTURE_DEFINITIONS,
  ...RESOURCES_DATA_DEFINITIONS,
  ...AGENT_AI_DEFINITIONS,
];

export const ISSUE_CATALOG: ReadonlyMap<string, IssueDefinition> = new Map(
  definitions.map((d) => [d.code, d]),
);

export function getIssueDefinition(code: string): IssueDefinition | undefined {
  return ISSUE_CATALOG.get(code);
}

export function listIssueDefinitions(): IssueDefinition[] {
  return [...ISSUE_CATALOG.values()].sort((a, b) => a.code.localeCompare(b.code));
}
