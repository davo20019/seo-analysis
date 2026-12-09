import type { AgentBotPolicy, SiteReport } from "../types.js";
import { compareStrings } from "./collect.js";
import type { EvidenceLevel, Finding, PolicyCell, PolicyPanel, PolicyRow, ProtocolRow, ProtocolState } from "./types.js";

export const POLICY_NOTES = [
  "Opt-outs are choices, not defects: nothing in this panel changes a score.",
  "Google AI Overviews and AI Mode are controlled by the Search generative AI setting in Search Console, which an external audit can't see. Google-Extended does not control them.",
  "Bing's new ai-training and ai-grounding preferences take effect on 2027-02-01. After 2027-03-01, Bing stops reading the legacy noarchive and nocache directives as AI preferences.",
  "Google has said it intends to support a __usage_ai-training robots.txt group in early 2027; until then it is a stated intent, not a documented control.",
];

const SNIPPET_CODES = new Set(["AI_SNIPPET_OPTOUT", "SNIPPET_RESTRICTED", "SNIPPET_LIMITED", "AI_DATA_NOSNIPPET_BROAD"]);

function signal(b: AgentBotPolicy): string {
  const where = b.source === "specific" ? `${b.userAgent} group` : b.source === "wildcard" ? "* fallback" : "no matching group";
  const rule = b.matchedRule ? ` (${b.matchedRule})` : "";
  const paths = b.blockedPaths && b.blockedPaths.length > 0 ? `; ${b.blockedPaths.length} crawled path(s) disallowed` : "";
  return `${b.userAgent}: ${where}${rule}${paths}`;
}

function cell(bots: AgentBotPolicy[]): PolicyCell {
  if (bots.length === 0) return { state: "unknown", signals: [] };
  const statuses = new Set(bots.map((b) => b.status));
  let state: PolicyCell["state"];
  if (statuses.size === 1 && statuses.has("unspecified")) state = "no rule (allowed)";
  else if (statuses.has("partial") || (statuses.has("blocked") && (statuses.has("allowed") || statuses.has("unspecified")))) state = "partial";
  else if (statuses.has("blocked")) state = "blocked";
  else state = "allowed";
  return { state, signals: bots.map(signal).sort(compareStrings) };
}

export function buildPolicyPanel(report: SiteReport, findings: Finding[]): PolicyPanel {
  const snippetOptOutPages = new Set(findings.filter((f) => SNIPPET_CODES.has(f.code)).flatMap((f) => f.urls)).size;
  const ar = report.agentReadiness;
  if (!ar) {
    return {
      available: false,
      rows: [],
      contentSignals: null,
      snippetOptOutPages,
      notes: [...POLICY_NOTES, "Run with --agent-readiness for the per-vendor robots.txt matrix."],
    };
  }
  const byVendor = new Map<string, AgentBotPolicy[]>();
  for (const b of ar.botAccessControl.aiBots) {
    const vendor = b.operator ?? b.userAgent;
    const list = byVendor.get(vendor) ?? [];
    list.push(b);
    byVendor.set(vendor, list);
  }
  const rows: PolicyRow[] = [...byVendor.entries()]
    .sort((a, b) => compareStrings(a[0], b[0]))
    .map(([vendor, bots]) => ({
      vendor,
      training: cell(bots.filter((b) => b.category === "training")),
      search: cell(bots.filter((b) => b.category === "search")),
      user: cell(bots.filter((b) => b.category === "user" || b.category === undefined)),
      agent: { state: "not controllable by robots.txt", signals: ["Browser agents fetch pages as the user's browser."] },
    }));
  const cs = ar.botAccessControl.contentSignals;
  return {
    available: true,
    rows,
    contentSignals: { search: cs.search, aiTrain: cs.aiTrain, aiInput: cs.aiInput },
    snippetOptOutPages,
    notes: [...POLICY_NOTES],
  };
}

interface ProtocolSpec {
  id: string;
  name: string;
  evidence: EvidenceLevel;
  consumers: string;
  /** Probe names from agentReadiness.capabilities.probes that represent this protocol. */
  probes?: (name: string) => boolean;
  brokenCodes: string[];
  /** Text fragments that tie a generic well-known error to this row. */
  match?: string[];
}

const PROTOCOLS: ProtocolSpec[] = [
  { id: "llms-txt", name: "llms.txt", evidence: "emerging", consumers: "Not used by Google Search; read by some AI tools and checked by Chrome's experimental Lighthouse agent audit.", brokenCodes: ["LLMSTXT_EMPTY", "AGENT_LLMSTXT_LINKS_BROKEN"] },
  { id: "markdown", name: "Markdown negotiation / alternates", evidence: "emerging", consumers: "AI agents that request text/markdown.", brokenCodes: ["AGENT_MARKDOWN_NEGOTIATION_FLAWED"] },
  { id: "api-catalog", name: "API catalog (/.well-known/api-catalog, RFC 9727)", evidence: "official", consumers: "API clients and agents discovering APIs.", probes: (n) => n === "api-catalog", brokenCodes: [], match: ["api-catalog"] },
  { id: "oauth", name: "OAuth discovery (RFC 8414 / RFC 9728)", evidence: "official", consumers: "OAuth clients, MCP clients authorizing against your API.", probes: (n) => n.startsWith("oauth"), brokenCodes: [], match: ["oauth-authorization-server", "oauth-protected-resource"] },
  { id: "mcp", name: "MCP server card / AI Catalog / ARD", evidence: "emerging", consumers: "MCP clients discovering a server.", probes: (n) => n.includes("mcp") || n.includes("ai-catalog") || n === "ard", brokenCodes: [], match: ["mcp", "ai-catalog", "ard.json"] },
  { id: "a2a", name: "A2A agent card", evidence: "emerging", consumers: "Agent-to-agent (A2A) clients.", probes: (n) => n.includes("agent-card") || n === "agent.json" || n === "a2a", brokenCodes: [], match: ["agent-card", "agent.json"] },
  { id: "agent-skills", name: "Agent skills index", evidence: "emerging", consumers: "Agents that load published skills.", probes: (n) => n === "agent-skills", brokenCodes: [], match: ["agent-skills"] },
  { id: "webmcp", name: "WebMCP (declarative forms)", evidence: "emerging", consumers: "Chrome's WebMCP origin trial.", brokenCodes: ["AGENT_WEBMCP_INCOMPLETE"] },
  { id: "ucp", name: "UCP (Universal Commerce Protocol)", evidence: "emerging", consumers: "Shopping agents.", probes: (n) => n === "ucp" || n.includes("ucp"), brokenCodes: [], match: ["ucp"] },
  { id: "acp", name: "ACP (Agentic Commerce Protocol)", evidence: "emerging", consumers: "Checkout agents.", probes: (n) => n === "acp" || n.includes("acp"), brokenCodes: [], match: ["acp"] },
];

const GENERIC_BROKEN = ["AGENT_WELLKNOWN_INVALID", "AGENT_DISCOVERY_NONCONFORMANT"];

export function buildProtocolInventory(report: SiteReport, findings: Finding[]): ProtocolRow[] {
  const ar = report.agentReadiness;
  const probes = ar?.capabilities?.probes ?? [];
  return PROTOCOLS.map((spec) => {
    const codes: string[] = [];
    for (const c of spec.brokenCodes) if (findings.some((f) => f.code === c)) codes.push(c);
    for (const c of GENERIC_BROKEN) {
      const f = findings.find((x) => x.code === c);
      if (f && spec.match && f.messages.some((m) => spec.match!.some((t) => m.message.toLowerCase().includes(t)))) codes.push(c);
    }
    let state: ProtocolState;
    let detail: string;
    if (codes.length > 0) {
      state = "broken";
      detail = `Reported by ${codes.join(", ")}.`;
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
      if (!ar) {
        state = "not-checked";
        detail = "Run with --agent-readiness.";
      } else {
        state = ar.contentAccessibility.markdownNegotiationSupported ? "adopted" : "not-present";
        detail = state === "adopted" ? "Accept: text/markdown returns markdown." : "No markdown response or alternate advertised.";
      }
    } else if (spec.probes) {
      const hits = probes.filter((p) => spec.probes!(p.name));
      if (hits.length === 0) {
        state = "not-checked";
        detail = ar ? "Not probed by this version." : "Run with --agent-readiness.";
      } else {
        const present = hits.filter((p) => p.present);
        state = present.length > 0 ? "adopted" : "not-present";
        detail = present.length > 0 ? present.map((p) => p.url).join(", ") : hits.map((p) => `${p.url} (${p.status ?? "no response"})`).join(", ");
      }
    } else {
      state = "not-checked";
      detail = "Not detectable from this crawl.";
    }
    return { id: spec.id, name: spec.name, state, evidence: spec.evidence, consumers: spec.consumers, detail, codes };
  });
}
