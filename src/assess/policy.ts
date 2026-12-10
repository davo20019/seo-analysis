import type { AgentBotPolicy, AgentWellKnownProbe, AiPolicySummary, SiteReport } from "../types.js";
import { compareStrings } from "./collect.js";
import type {
  EdgeProbeStatus,
  EvidenceLevel,
  Finding,
  PolicyCell,
  PolicyPanel,
  PolicyRow,
  ProtocolRow,
  ProtocolState,
} from "./types.js";

export const POLICY_NOTES = [
  "Opt-outs are choices, not defects: nothing in this panel changes a score.",
  "Google AI Overviews and AI Mode are controlled by the Search generative AI setting in Search Console, which an external audit can't see. Google-Extended does not control them.",
  "Bing's new ai-training and ai-grounding preferences take effect on 2027-02-01. After 2027-03-01, Bing stops reading the legacy noarchive and nocache directives as AI preferences.",
  "Google has said it intends to support a __usage_ai-training robots.txt group in early 2027; until then it is a stated intent, not a documented control.",
];

/** Fallback for reports without `aiPolicy` (saved before v0.9). */
const SNIPPET_CODES = new Set(["AI_SNIPPET_OPTOUT", "AI_DATA_NOSNIPPET_BROAD"]);

export const AI_UA_PROBE_DISCLOSURE =
  "Sends a few requests identifying as AI crawlers to check whether your CDN/WAF blocks them. Use only on sites you own or are authorized to test.";

function signal(b: AgentBotPolicy): string {
  const where = b.source === "specific" ? `${b.userAgent} group` : b.source === "fallback" ? "fallback group" : b.source === "wildcard" ? "* fallback" : "no matching group";
  const rule = b.matchedRule ? ` (${b.matchedRule})` : "";
  const paths = b.blockedPaths && b.blockedPaths.length > 0 ? `; ${b.blockedPaths.length} crawled path(s) disallowed` : "";
  return `${b.userAgent}: ${where}${rule}${paths}`;
}

/** "No rule" = the bot has no group and no `*` group decides it (or an old report's `unspecified`). */
function noRule(b: AgentBotPolicy): boolean {
  return b.status === "unspecified" || (b.source === "none" && b.status === "allowed");
}

function cell(bots: AgentBotPolicy[]): PolicyCell {
  if (bots.length === 0) return { state: "unknown", signals: [] };
  const signals = bots.map(signal).sort(compareStrings);
  if (bots.every(noRule)) return { state: "no rule (allowed)", signals };
  const statuses = new Set(bots.map((b) => (noRule(b) ? "allowed" : b.status)));
  let state: PolicyCell["state"];
  if (statuses.has("partial") || (statuses.has("blocked") && statuses.has("allowed"))) state = "partial";
  else if (statuses.has("blocked")) state = "blocked";
  else state = "allowed";
  return { state, signals };
}

function agentCell(bots: AgentBotPolicy[]): PolicyCell {
  const names = bots.map((b) => b.userAgent).sort(compareStrings);
  return {
    state: "not controllable by robots.txt",
    signals: names.length > 0 ? [`${names.join(", ")}: browser agents fetch pages as the user's browser.`] : ["Browser agents fetch pages as the user's browser."],
  };
}

function counts(map: Record<string, number> | undefined): Array<{ value: string; pages: number }> {
  return Object.entries(map ?? {})
    .map(([value, pages]) => ({ value, pages }))
    .sort((a, b) => compareStrings(a.value, b.value));
}

function contentUsageLines(policy: AiPolicySummary | undefined): string[] {
  return (policy?.contentUsage?.rules ?? []).map((r) => {
    const prefs = Object.entries(r.prefs)
      .sort((a, b) => compareStrings(a[0], b[0]))
      .map(([k, v]) => `${k}=${v}`)
      .join(", ");
    return `${r.path ?? "(all paths)"} ${prefs}`;
  });
}

/**
 * The AI usage policy panel (spec 4.3). Built from `report.aiPolicy`, which the
 * checks layer fills on every crawl; falls back to `agentReadiness` for older
 * saved reports. Opt-outs are choices: nothing here is scored.
 */
export function buildPolicyPanel(report: SiteReport, findings: Finding[]): PolicyPanel {
  const policy = report.aiPolicy;
  const bots = policy?.bots ?? report.agentReadiness?.botAccessControl.aiBots ?? [];
  const snippetUrls = policy
    ? [...policy.snippetOptOutPages].sort(compareStrings)
    : [...new Set(findings.filter((f) => SNIPPET_CODES.has(f.code)).flatMap((f) => f.urls))].sort(compareStrings);
  const source: PolicyPanel["source"] = policy ? "aiPolicy" : report.agentReadiness ? "agentReadiness" : null;

  const byVendor = new Map<string, AgentBotPolicy[]>();
  const legacy: string[] = [];
  for (const b of bots) {
    if (b.category === "legacy" || b.category === "info") {
      if (b.source === "specific") legacy.push(`${b.userAgent} has its own robots.txt group (${b.status})${b.note ? `: ${b.note}` : ""}.`);
      continue;
    }
    if (b.userAgent === "__usage_ai-training") continue;
    const vendor = b.operator ?? b.userAgent;
    const list = byVendor.get(vendor) ?? [];
    list.push(b);
    byVendor.set(vendor, list);
  }
  const rows: PolicyRow[] = [...byVendor.entries()]
    .sort((a, b) => compareStrings(a[0], b[0]))
    .map(([vendor, list]) => ({
      vendor,
      training: cell(list.filter((b) => b.category === "training")),
      search: cell(list.filter((b) => b.category === "search")),
      user: cell(list.filter((b) => b.category === "user" || b.category === undefined)),
      agent: agentCell(list.filter((b) => b.category === "agent")),
    }));

  const cs = policy?.contentSignals ?? report.agentReadiness?.botAccessControl.contentSignals ?? null;
  const notes = [...POLICY_NOTES, ...legacy.sort(compareStrings)];
  if (!source) notes.push("No robots.txt AI policy data in this report (it was saved by an older version). Re-run the audit to fill the matrix.");
  return {
    available: source !== null,
    source,
    rows,
    contentSignals: cs ? { search: cs.search, aiTrain: cs.aiTrain, aiInput: cs.aiInput } : null,
    contentUsage: contentUsageLines(policy),
    usageAiTrainingGroup: policy?.usageAiTrainingGroup ?? false,
    bing: policy
      ? { aiTraining: counts(policy.bingAiTraining), aiGrounding: counts(policy.bingAiGrounding), legacy: counts(policy.bingLegacy) }
      : null,
    snippetOptOutPages: snippetUrls.length,
    snippetOptOutUrls: snippetUrls,
    notes,
  };
}

interface ProtocolSpec {
  id: string;
  name: string;
  evidence: EvidenceLevel;
  consumers: string;
  /** Well-known probe names that represent this protocol. */
  probes?: (name: string) => boolean;
  brokenCodes: string[];
  /** Text fragments that tie a generic discovery error to this row. */
  match?: string[];
}

const PROTOCOLS: ProtocolSpec[] = [
  { id: "llms-txt", name: "llms.txt", evidence: "emerging", consumers: "Not used by Google Search; read by some AI tools and checked by Chrome's experimental Lighthouse agent audit.", brokenCodes: ["LLMSTXT_EMPTY", "LLMSTXT_UNREACHABLE", "AGENT_LLMSTXT_LINKS_BROKEN"] },
  { id: "markdown", name: "Markdown negotiation / alternates", evidence: "emerging", consumers: "AI agents that request text/markdown.", brokenCodes: ["AGENT_MARKDOWN_NEGOTIATION_FLAWED"] },
  { id: "api-catalog", name: "API catalog (/.well-known/api-catalog, RFC 9727)", evidence: "official", consumers: "API clients and agents discovering APIs.", probes: (n) => n === "api-catalog", brokenCodes: [], match: ["api-catalog"] },
  { id: "oauth", name: "OAuth discovery (RFC 8414 / RFC 9728)", evidence: "official", consumers: "OAuth clients, MCP clients authorizing against your API.", probes: (n) => n.startsWith("oauth"), brokenCodes: [], match: ["oauth-authorization-server", "oauth-protected-resource"] },
  { id: "mcp", name: "MCP server card / AI Catalog / ARD", evidence: "emerging", consumers: "MCP clients discovering a server.", probes: (n) => n.includes("mcp") || n === "ai-catalog" || n === "ard", brokenCodes: [], match: ["mcp", "ai-catalog", "ard.json"] },
  { id: "a2a", name: "A2A agent card", evidence: "emerging", consumers: "Agent-to-agent (A2A) clients.", probes: (n) => n === "agent-card" || n === "agent-json", brokenCodes: [], match: ["agent-card", "agent.json"] },
  { id: "agent-skills", name: "Agent skills index", evidence: "emerging", consumers: "Agents that load published skills.", probes: (n) => n === "agent-skills", brokenCodes: [], match: ["agent-skills"] },
  { id: "webmcp", name: "WebMCP (declarative forms)", evidence: "emerging", consumers: "Chrome's WebMCP origin trial.", brokenCodes: ["AGENT_WEBMCP_INCOMPLETE"] },
  { id: "ucp", name: "UCP (Universal Commerce Protocol)", evidence: "emerging", consumers: "Shopping agents.", probes: (n) => n === "ucp", brokenCodes: [], match: ["/ucp"] },
  { id: "acp", name: "ACP (Agentic Commerce Protocol)", evidence: "emerging", consumers: "Checkout agents.", probes: (n) => n === "acp", brokenCodes: [], match: ["acp.json"] },
  { id: "rsl", name: "RSL license (robots.txt License:)", evidence: "emerging", consumers: "AI crawlers and licensing platforms that read RSL terms.", brokenCodes: [] },
  { id: "pay-per-crawl", name: "Pay per crawl (HTTP 402)", evidence: "emerging", consumers: "AI crawlers that support paid access (e.g. Cloudflare pay per crawl).", brokenCodes: [] },
];

const GENERIC_BROKEN = ["AGENT_WELLKNOWN_INVALID", "AGENT_DISCOVERY_NONCONFORMANT"];

function wellKnownProbes(report: SiteReport): { probes: AgentWellKnownProbe[]; checked: boolean } {
  const origin = report.infrastructure?.originProbes;
  if (origin) return { probes: origin.wellKnown, checked: true };
  const legacy = report.agentReadiness?.capabilities?.probes ?? [];
  return { probes: legacy, checked: legacy.length > 0 };
}

function describe(p: AgentWellKnownProbe): string {
  if (p.present) return `${p.url} (valid${p.legacy ? ", superseded location" : ""})`;
  if (p.valid === false) return `${p.url} returned ${p.status} but ${p.invalidReason ?? "is not a valid document"}`;
  return `${p.url} (${p.status ?? "no response"})`;
}

/**
 * Agent protocol inventory (spec 4.2 C): Adopted (valid) / Broken / Not present.
 * Built from the default origin probes (`infrastructure.originProbes`). A
 * missing emerging protocol is neutral; only a broken one is an issue.
 */
export function buildProtocolInventory(report: SiteReport, findings: Finding[]): ProtocolRow[] {
  const { probes, checked } = wellKnownProbes(report);
  const notChecked = "Not checked: origin probes were skipped (--no-probes) or this report predates them.";
  return PROTOCOLS.map((spec) => {
    const codes: string[] = [];
    for (const c of spec.brokenCodes) if (findings.some((f) => f.code === c)) codes.push(c);
    for (const c of GENERIC_BROKEN) {
      const f = findings.find((x) => x.code === c);
      if (f && spec.match && f.messages.some((m) => spec.match!.some((t) => m.message.toLowerCase().includes(t)))) codes.push(c);
    }
    let state: ProtocolState;
    let detail: string;
    const hits = spec.probes ? probes.filter((p) => spec.probes!(p.name)) : [];
    const invalid = hits.filter((p) => p.valid === false);
    if (codes.length > 0 || invalid.length > 0) {
      state = "broken";
      const why = invalid.map(describe);
      detail = [...why, ...(codes.length > 0 ? [`Reported by ${codes.join(", ")}.`] : [])].join("; ");
    } else if (spec.id === "llms-txt") {
      const l = report.infrastructure?.llmsTxt;
      if (!l || (l.status === null && !l.present)) {
        state = "not-checked";
        detail = "llms.txt could not be fetched.";
      } else {
        state = l.present && !l.isEmpty ? "adopted" : "not-present";
        detail = l.present ? `${l.url} (HTTP ${l.status ?? "?"})` : `${l.url} returned ${l.status ?? "no response"}.`;
      }
    } else if (spec.id === "markdown") {
      const mn = report.infrastructure?.originProbes?.markdownNegotiation ?? report.agentReadiness?.contentAccessibility.markdownNegotiation ?? null;
      const supported = mn?.supported ?? report.agentReadiness?.contentAccessibility.markdownNegotiationSupported;
      if (supported === undefined) {
        state = "not-checked";
        detail = notChecked;
      } else if (supported) {
        state = "adopted";
        detail = "Accept: text/markdown returns markdown.";
      } else {
        const okAlt = mn?.alternates.find((a) => a.ok);
        state = okAlt ? "adopted" : "not-present";
        detail = okAlt ? `Markdown alternate: ${okAlt.url}` : "No markdown response or alternate advertised.";
      }
    } else if (spec.id === "rsl") {
      const robots = report.infrastructure?.robotsTxt;
      const licenses = robots?.licenses ?? [];
      if (!robots || !robots.present) {
        state = "not-checked";
        detail = "robots.txt was not available.";
      } else {
        state = licenses.length > 0 ? "adopted" : "not-present";
        detail = licenses.length > 0 ? `License: ${licenses.join(", ")}` : "No License: line in robots.txt.";
      }
    } else if (spec.id === "pay-per-crawl") {
      const paid = report.infrastructure?.paymentRequired ?? [];
      if (paid.length > 0) {
        state = "adopted";
        detail = `HTTP 402 from ${paid.slice(0, 3).join(", ")}${paid.length > 3 ? `, +${paid.length - 3} more` : ""}.`;
      } else if (report.agentReadiness?.aiUserAgentProbe) {
        state = "not-present";
        detail = "No 402 response to the crawl or to the AI user-agent probe.";
      } else {
        state = "not-checked";
        detail = "No 402 response to the crawl. Pay per crawl answers only AI crawlers; checked with --probe-ai-user-agents.";
      }
    } else if (spec.probes) {
      if (!checked) {
        state = "not-checked";
        detail = notChecked;
      } else if (hits.length === 0) {
        state = "not-checked";
        detail = "Not probed by this version.";
      } else {
        const present = hits.filter((p) => p.present);
        state = present.length > 0 ? "adopted" : "not-present";
        detail = (present.length > 0 ? present : hits).map(describe).join(", ");
      }
    } else {
      state = "not-checked";
      detail = "Reported only when a page declares it incompletely (--experimental).";
    }
    return { id: spec.id, name: spec.name, state, evidence: spec.evidence, consumers: spec.consumers, detail, codes };
  });
}

/** Whether requests with AI crawler user agents were sent (opt-in) and what they found. */
export function buildEdgeProbeStatus(report: SiteReport, findings: Finding[]): EdgeProbeStatus {
  const run = report.agentReadiness?.aiUserAgentProbe;
  const blocked = findings.find((f) => f.code === "AGENT_EDGE_BLOCKS_AI_UA");
  if (!run && !blocked) {
    return {
      status: "not-checked",
      userAgents: [],
      detail: `Not checked. CDN/WAF blocking of AI crawler user agents is tested only with --probe-ai-user-agents. ${AI_UA_PROBE_DISCLOSURE}`,
    };
  }
  const userAgents = [...(run?.userAgents ?? [])];
  const sent = userAgents.length > 0 ? `Requests were sent with these AI crawler user agents: ${userAgents.join(", ")}.` : "No AI crawler user agent was allowed by robots.txt, so none was sent.";
  return blocked
    ? { status: "fail", userAgents, detail: `${sent} ${blocked.messages[0]?.message ?? "Some were refused."}` }
    : { status: "pass", userAgents, detail: `${sent} None was refused at the edge.` };
}
