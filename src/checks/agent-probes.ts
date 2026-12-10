import { createHash } from "node:crypto";
import { load, type CheerioAPI } from "cheerio";
import type { AgentWellKnownProbe, Issue, MarkdownNegotiationResult } from "../types.js";
import { validateArdManifest } from "./agent-ard.js";
import { checkUaContentDiffers, type UaResponsePair } from "./agent-ua-content.js";
import { aiUserAgent } from "./agent-user-agents.js";

export interface ProbeFetcher {
  (url: string, init?: { method?: "GET" | "HEAD"; headers?: Record<string, string> }): Promise<{
    status: number;
    headers: Record<string, string>;
    text: string;
    /** URL after redirects, when the fetcher follows them. */
    finalUrl?: string;
  }>;
}

type ProbeResponse = Awaited<ReturnType<ProbeFetcher>>;

/** Calls the fetcher, turning rejections (network errors, exhausted probe budget) into null. */
export async function safeFetch(
  fetcher: ProbeFetcher,
  url: string,
  init?: Parameters<ProbeFetcher>[1],
): Promise<ProbeResponse | null> {
  try {
    return await fetcher(url, init);
  } catch {
    return null;
  }
}

export function headerValue(headers: Record<string, string> | undefined, name: string): string | null {
  if (!headers) return null;
  const want = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === want) return v;
  }
  return null;
}

/** Runs `fn` over items with at most `limit` in flight, preserving order. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** FNV-1a 32-bit hash (hex) of the text with whitespace collapsed. */
export function bodyHash(text: string): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function isHtmlContentType(ct: string | null): boolean {
  return !!ct && /text\/html|application\/xhtml\+xml/i.test(ct);
}

export function looksLikeHtml(body: string): boolean {
  const head = body.slice(0, 2000);
  return /^\s*(<!doctype html|<html[\s>])/i.test(head) || (/<head[\s>]/i.test(head) && /<body[\s>]/i.test(body));
}

const is2xx = (status: number | null | undefined) => status != null && status >= 200 && status < 300;

// ---------------------------------------------------------------------------
// Soft-404 baseline
// ---------------------------------------------------------------------------

export interface Soft404Probe {
  url: string;
  status: number;
  finalUrl: string;
  contentType: string | null;
  bodyHash: string | null;
  soft404: boolean;
}

/**
 * Path token for the soft-404 probe: derived from the origin so repeated runs
 * request the same URL and produce identical reports. It is still an unlikely
 * path for a real page.
 */
export function soft404Token(origin: string): string {
  return createHash("sha256").update(`seo-audit-soft404:${origin.replace(/\/+$/, "")}`).digest("hex").slice(0, 12);
}

/** GETs a non-existent path; records status and a body hash as the catch-all baseline. */
export async function probeSoft404(origin: string, fetcher: ProbeFetcher, randomToken?: string): Promise<Soft404Probe | null> {
  const token = randomToken ?? soft404Token(origin);
  const url = `${origin.replace(/\/+$/, "")}/seo-audit-404-${token}`;
  const res = await safeFetch(fetcher, url, { method: "GET" });
  if (!res) return null;
  const contentType = headerValue(res.headers, "content-type");
  const html = isHtmlContentType(contentType) || (!contentType && looksLikeHtml(res.text));
  return {
    url,
    status: res.status,
    finalUrl: res.finalUrl ?? url,
    contentType,
    bodyHash: res.text ? bodyHash(res.text) : null,
    soft404: is2xx(res.status) && html,
  };
}

export function checkSoft404Sitewide(p: Soft404Probe | null): Issue[] {
  if (!p || !p.soft404) return [];
  const redirected = p.finalUrl !== p.url ? `, after redirecting to ${p.finalUrl}` : "";
  return [{
    code: "SOFT_404_SITEWIDE",
    severity: "high",
    message: `A request for a non-existent URL (${p.url}) returned ${p.status} with an HTML page${redirected}. Final URL: ${p.finalUrl}.`,
    recommendation:
      "Non-existent URLs return 200. Search engines classify these as soft 404s, which wastes crawl, and agents and auditors mistake them for real endpoints. Return 404 or 410.",
  }];
}

// ---------------------------------------------------------------------------
// Well-known discovery endpoints
// ---------------------------------------------------------------------------

type Validator = (doc: unknown) => string | null;

const has = (doc: unknown, path: string[]): unknown => {
  let cur: unknown = doc;
  for (const key of path) {
    if (!cur || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
};

const requireFields = (...fields: Array<{ path: string[]; array?: boolean }>): Validator => (doc) => {
  const missing = fields
    .filter(({ path, array }) => {
      const v = has(doc, path);
      return array ? !Array.isArray(v) : v === undefined || v === null || v === "";
    })
    .map(({ path, array }) => `${path.join(".")}${array ? "[]" : ""}`);
  return missing.length > 0 ? `missing required field(s): ${missing.join(", ")}` : null;
};

interface WellKnownSpec {
  name: string;
  path: string;
  spec: string;
  validate: Validator;
  legacy?: boolean;
}

const WELL_KNOWN_PROBE_PATHS: WellKnownSpec[] = [
  { name: "agent-skills", path: "/.well-known/agent-skills/index.json", spec: "agent skills index", validate: requireFields({ path: ["skills"], array: true }) },
  { name: "api-catalog", path: "/.well-known/api-catalog", spec: "RFC 9727 API catalog", validate: requireFields({ path: ["linkset"], array: true }) },
  { name: "mcp-server-card", path: "/.well-known/mcp/server-card.json", spec: "MCP server card", validate: requireFields({ path: ["name"] }, { path: ["version"] }), legacy: true },
  { name: "ai-catalog", path: "/.well-known/ai-catalog.json", spec: "AI Catalog", validate: requireFields({ path: ["entries"], array: true }) },
  { name: "ard", path: "/.well-known/ard.json", spec: "ARD document", validate: requireFields({ path: ["entries"], array: true }) },
  { name: "agent-card", path: "/.well-known/agent-card.json", spec: "A2A agent card", validate: requireFields({ path: ["name"] }, { path: ["skills"] }) },
  { name: "agent-json", path: "/.well-known/agent.json", spec: "A2A agent card", validate: requireFields({ path: ["name"] }, { path: ["skills"] }), legacy: true },
  { name: "ucp", path: "/.well-known/ucp", spec: "UCP profile", validate: requireFields({ path: ["ucp", "version"] }, { path: ["ucp", "services"] }) },
  { name: "acp", path: "/.well-known/acp.json", spec: "ACP discovery document", validate: requireFields({ path: ["protocol", "version"] }) },
  { name: "oauth-authorization-server", path: "/.well-known/oauth-authorization-server", spec: "OAuth authorization server metadata", validate: requireFields({ path: ["issuer"] }) },
  { name: "oauth-protected-resource", path: "/.well-known/oauth-protected-resource", spec: "OAuth protected resource metadata", validate: requireFields({ path: ["resource"] }) },
];

const KEPT_HEADERS = ["content-type", "access-control-allow-origin"];

function validateWellKnown(
  spec: WellKnownSpec,
  res: ProbeResponse,
  baseline: Soft404Probe | null | undefined,
): { reason: string | null; doc?: unknown } {
  const ct = headerValue(res.headers, "content-type");
  if (ct && /text\/html/i.test(ct)) return { reason: `returns an HTML page (content-type ${ct.split(";")[0].trim()}), not a ${spec.spec}` };
  if (baseline?.bodyHash && res.text && bodyHash(res.text) === baseline.bodyHash) {
    return { reason: "returns the same body as a non-existent URL (catch-all response)" };
  }
  let doc: unknown;
  try {
    doc = JSON.parse(res.text.replace(/^﻿/, ""));
  } catch {
    return { reason: `is not valid JSON, so it isn't a valid ${spec.spec}` };
  }
  return { reason: spec.validate(doc), doc };
}

/**
 * Spec problems in a document that parsed and passed the basic check: ARD
 * entry rules (AGENT_ARD_INVALID) and the pre-1.0 A2A card shape (A2A 1.0
 * moved the endpoint from a top-level `url` to `supportedInterfaces[].url`;
 * cards with either are accepted as valid).
 */
function specProblems(name: string, doc: unknown): string[] {
  if (name === "ard") return validateArdManifest(doc);
  if (name === "agent-card" || name === "agent-json") {
    const card = doc as Record<string, unknown>;
    if (typeof card.url === "string" && !Array.isArray(card.supportedInterfaces)) {
      return ["pre-1.0 A2A card: top-level url without supportedInterfaces"];
    }
  }
  return [];
}

/**
 * Probes agent discovery endpoints (≤3 at a time). `present` means 2xx AND a
 * valid document; a 2xx that fails validation is marked `valid: false` with a
 * reason. Fetch failures count as absent.
 */
export async function probeWellKnownEndpoints(
  origin: string,
  fetcher: ProbeFetcher,
  baseline?: Soft404Probe | null,
): Promise<AgentWellKnownProbe[]> {
  const base = origin.replace(/\/+$/, "");
  return mapLimit(WELL_KNOWN_PROBE_PATHS, 3, async (spec) => {
    const url = `${base}${spec.path}`;
    const probe: AgentWellKnownProbe = { name: spec.name, url, status: null, present: false, ...(spec.legacy ? { legacy: true } : {}) };
    const res = await safeFetch(fetcher, url, {
      method: "GET",
      headers: { Accept: "application/json, application/linkset+json;q=0.9, */*;q=0.1" },
    });
    if (!res) return probe;
    probe.status = res.status;
    probe.contentType = headerValue(res.headers, "content-type");
    const kept: Record<string, string> = {};
    for (const name of KEPT_HEADERS) {
      const v = headerValue(res.headers, name);
      if (v !== null) kept[name] = v;
    }
    probe.headers = kept;
    if (!is2xx(res.status)) return probe;
    const { reason, doc } = validateWellKnown(spec, res, baseline);
    probe.valid = reason === null;
    probe.present = reason === null;
    if (reason) probe.invalidReason = reason;
    else {
      const problems = specProblems(spec.name, doc);
      if (problems.length > 0) probe.specProblems = problems;
    }
    return probe;
  });
}

export function checkWellKnownValidity(probes: AgentWellKnownProbe[]): Issue[] {
  const invalid = probes.filter((p) => p.valid === false);
  if (invalid.length === 0) return [];
  const list = invalid.map((p) => `${pathOf(p.url)} (${p.invalidReason ?? "invalid"})`);
  return [{
    code: "AGENT_WELLKNOWN_INVALID",
    severity: "medium",
    message: `${invalid.length} well-known endpoint(s) return 2xx but aren't valid documents, probably a catch-all page: ${list.join("; ")}.`,
    recommendation: "Return 404 for these paths, or publish a valid file at each one.",
  }];
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

/**
 * AGENT_DISCOVERY_NONCONFORMANT: discovery documents that exist but use
 * superseded locations, the wrong media type, or lack CORS. Absence is never
 * an issue.
 */
export function checkDiscoveryConformance(
  probes: AgentWellKnownProbe[],
  headersByName?: Record<string, Record<string, string>>,
): Issue[] {
  const present = new Map(probes.filter((p) => p.present).map((p) => [p.name, p]));
  const headerOf = (p: AgentWellKnownProbe, name: string) =>
    headerValue(headersByName?.[p.name], name) ?? headerValue(p.headers, name) ?? (name === "content-type" ? p.contentType ?? null : null);
  const findings: string[] = [];

  // Either catalog location counts: MCP's server-card extension names
  // /.well-known/ai-catalog.json, while ARD v0.91 prefers /.well-known/ard.json
  // and treats ai-catalog.json as its predecessor. Neither is penalized.
  const mcp = present.get("mcp-server-card");
  if (mcp && !present.has("ai-catalog") && !present.has("ard")) {
    findings.push("Only /.well-known/mcp/server-card.json exists, a placement MCP's server-card extension considered and did not recommend. Clients discover server cards through a catalog: /.well-known/ai-catalog.json (MCP) or /.well-known/ard.json (ARD).");
  }
  if (present.has("agent-json") && !present.has("agent-card")) {
    findings.push("/.well-known/agent.json exists without /.well-known/agent-card.json, the current A2A location.");
  }
  const card = present.get("agent-card") ?? present.get("agent-json");
  if (card?.specProblems?.some((p) => p.startsWith("pre-1.0 A2A card"))) {
    findings.push(`${pathOf(card.url)} uses the pre-1.0 A2A card shape (a top-level url and no supportedInterfaces); A2A 1.0 moved the endpoint to supportedInterfaces[].url.`);
  }
  const catalog = present.get("api-catalog");
  if (catalog) {
    const ct = headerOf(catalog, "content-type");
    if (!ct || !/application\/linkset\+json/i.test(ct)) {
      findings.push(`/.well-known/api-catalog is served as ${ct ? ct.split(";")[0].trim() : "no content type"}, not application/linkset+json.`);
    }
  }
  // MCP requires CORS on hosted server-card endpoints (not on the catalog itself).
  if (mcp && !headerOf(mcp, "access-control-allow-origin")) {
    findings.push(`${pathOf(mcp.url)} has no Access-Control-Allow-Origin header, which MCP requires on server-card endpoints.`);
  }

  if (findings.length === 0) return [];
  return [{
    code: "AGENT_DISCOVERY_NONCONFORMANT",
    severity: "low",
    message: findings.join(" "),
    recommendation:
      "List MCP server cards in a catalog: publish /.well-known/ard.json and keep /.well-known/ai-catalog.json as a mirror so both ARD and MCP clients find them. Use agent-card.json with supportedInterfaces for A2A, and serve each document with the right media type and CORS.",
  }];
}

/** `Agentmap:` lines in robots.txt (ARD discovery). */
export function parseAgentmap(robotsText: string): string[] {
  const out: string[] = [];
  for (const rawLine of robotsText.split(/\r\n|\r|\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    const m = line.match(/^agentmap\s*:\s*(\S+)/i);
    if (m && !out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

/** `<link rel="ard" href>` values (unresolved). */
export function extractArdLinks(input: CheerioAPI | string): string[] {
  const $ = typeof input === "string" ? load(input) : input;
  const out: string[] = [];
  $("link[rel][href]").each((_, el) => {
    const rels = ($(el).attr("rel") ?? "").toLowerCase().split(/\s+/);
    const href = ($(el).attr("href") ?? "").trim();
    if (rels.includes("ard") && href && !out.includes(href)) out.push(href);
  });
  return out;
}

// ---------------------------------------------------------------------------
// Web Bot Auth (informational only)
// ---------------------------------------------------------------------------

const WEB_BOT_AUTH_PATH = "/.well-known/http-message-signatures-directory";

/** Informational: whether this origin operates a signed agent. Not scored. */
export async function probeWebBotAuth(origin: string, fetcher: ProbeFetcher): Promise<boolean> {
  const res = await safeFetch(fetcher, `${origin}${WEB_BOT_AUTH_PATH}`, { method: "GET" });
  return !!res && is2xx(res.status);
}

// ---------------------------------------------------------------------------
// Link header
// ---------------------------------------------------------------------------

export async function probeLinkHeader(url: string, fetcher: ProbeFetcher): Promise<{ present: boolean; rels: string[] }> {
  const res = await safeFetch(fetcher, url, { method: "HEAD" });
  const value = res ? headerValue(res.headers, "link") ?? "" : "";
  if (!value) return { present: false, rels: [] };
  const rels = new Set<string>();
  for (const link of parseLinkHeader(value)) for (const rel of link.rels) rels.add(rel);
  return { present: true, rels: [...rels] };
}

export function parseLinkHeader(value: string): Array<{ href: string; rels: string[]; type: string | null }> {
  const out: Array<{ href: string; rels: string[]; type: string | null }> = [];
  for (const m of value.matchAll(/<([^>]*)>([^,<]*(?:"[^"]*"[^,<]*)*)/g)) {
    const params = m[2];
    const rel = params.match(/;\s*rel\s*=\s*(?:"([^"]*)"|([^;,\s]+))/i);
    const type = params.match(/;\s*type\s*=\s*(?:"([^"]*)"|([^;,\s]+))/i);
    out.push({
      href: m[1].trim(),
      rels: (rel?.[1] ?? rel?.[2] ?? "").toLowerCase().split(/\s+/).filter(Boolean),
      type: type ? (type[1] ?? type[2] ?? "").toLowerCase() : null,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Markdown content negotiation
// ---------------------------------------------------------------------------

const DEFAULT_BROWSER_ACCEPT = "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8";

const isMarkdownType = (ct: string | null) => !!ct && /text\/markdown|application\/markdown|text\/x-markdown/i.test(ct);

/**
 * Requests `url` with `Accept: text/markdown`, records the negotiation headers,
 * re-requests with a browser Accept only when the markdown response lacks
 * `Vary: Accept`, and checks up to 2 advertised markdown alternates.
 */
export async function probeMarkdownNegotiation(
  url: string,
  fetcher: ProbeFetcher,
  opts: { alternateHrefs?: string[] } = {},
): Promise<MarkdownNegotiationResult> {
  const result: MarkdownNegotiationResult = {
    supported: false,
    contentType: null,
    vary: null,
    contentSignal: null,
    markdownTokens: null,
    bodyLooksHtml: false,
    alternates: [],
  };
  const res = await safeFetch(fetcher, url, { method: "GET", headers: { Accept: "text/markdown" } });
  const alternateHrefs = [...(opts.alternateHrefs ?? [])];
  if (res) {
    result.contentType = headerValue(res.headers, "content-type");
    result.vary = headerValue(res.headers, "vary");
    result.contentSignal = headerValue(res.headers, "content-signal");
    result.markdownTokens = headerValue(res.headers, "x-markdown-tokens");
    result.supported = is2xx(res.status) && isMarkdownType(result.contentType);
    result.bodyLooksHtml = result.supported && looksLikeHtml(res.text);
    const link = headerValue(res.headers, "link");
    if (link) {
      for (const l of parseLinkHeader(link)) {
        if (l.rels.includes("alternate") && l.type && isMarkdownType(l.type)) alternateHrefs.push(l.href);
      }
    }

    const varyHasAccept = !!result.vary && /(^|,)\s*(accept|\*)\s*(,|$)/i.test(result.vary);
    if (result.supported && !varyHasAccept) {
      const browser = await safeFetch(fetcher, url, { method: "GET", headers: { Accept: DEFAULT_BROWSER_ACCEPT } });
      if (browser) {
        result.defaultAcceptGetsMarkdown = is2xx(browser.status) && isMarkdownType(headerValue(browser.headers, "content-type"));
      }
    }
  }

  const targets: string[] = [];
  for (const href of alternateHrefs) {
    try {
      const abs = new URL(href, url);
      if (abs.protocol !== "http:" && abs.protocol !== "https:") continue;
      abs.hash = "";
      if (!targets.includes(abs.href)) targets.push(abs.href);
    } catch {
      // ignore malformed hrefs
    }
    if (targets.length >= 2) break;
  }
  for (const target of targets) {
    const alt = await safeFetch(fetcher, target, { method: "GET", headers: { Accept: "text/markdown, text/plain;q=0.9" } });
    if (!alt) {
      result.alternates.push({ url: target, status: null, ok: false });
      continue;
    }
    const ct = headerValue(alt.headers, "content-type");
    const ok = is2xx(alt.status) && !isHtmlContentType(ct) && !looksLikeHtml(alt.text);
    result.alternates.push({ url: target, status: alt.status, ok });
  }
  return result;
}

export function checkMarkdownNegotiation(r: MarkdownNegotiationResult): Issue[] {
  const findings: string[] = [];
  const varyHasAccept = !!r.vary && /(^|,)\s*(accept|\*)\s*(,|$)/i.test(r.vary);
  if (r.defaultAcceptGetsMarkdown) {
    findings.push("A request with a normal browser Accept header also received markdown, so browsers may be served markdown from shared caches.");
  }
  if (r.supported && !varyHasAccept) {
    findings.push("The markdown response has no `Vary: Accept` header, so shared caches may serve markdown to browsers.");
  }
  if (r.bodyLooksHtml) findings.push("The response is labelled text/markdown but the body is HTML.");
  const broken = r.alternates.filter((a) => a.status !== null && !a.ok);
  if (broken.length > 0) {
    findings.push(`Advertised markdown alternates don't resolve to markdown: ${broken.map((a) => `${a.url} (${a.status})`).join(", ")}.`);
  }
  if (findings.length === 0) return [];
  return [{
    code: "AGENT_MARKDOWN_NEGOTIATION_FLAWED",
    severity: r.defaultAcceptGetsMarkdown ? "high" : "medium",
    message: findings.join(" "),
    recommendation: "Send `Vary: Accept` on negotiated responses and make sure advertised markdown alternates resolve.",
  }];
}

// ---------------------------------------------------------------------------
// Edge / WAF blocks for AI user agents (probable)
// ---------------------------------------------------------------------------

const EDGE_PROBE_TOKENS = ["OAI-SearchBot", "Claude-SearchBot", "PerplexityBot", "ChatGPT-User"];

function challengeMarker(res: ProbeResponse): string | null {
  const mitigated = headerValue(res.headers, "cf-mitigated");
  if (mitigated && /challenge/i.test(mitigated)) return "a Cloudflare challenge";
  const body = res.text.slice(0, 20000);
  if (/<title>\s*Just a moment\.\.\.\s*<\/title>/i.test(body)) return "a \"Just a moment...\" challenge page";
  if (body.includes("_Incapsula_")) return "an Incapsula challenge";
  if (/<title>\s*Access Denied\s*<\/title>/i.test(body) && /Reference\s*(&#32;)?#|edgesuite/i.test(body)) {
    return "an Akamai \"Access Denied\" page";
  }
  return null;
}

/**
 * AGENT_EDGE_BLOCKS_AI_UA: for each AI search/user token that robots.txt
 * allows, GET up to 2 URLs with the vendor's UA string and compare with a
 * baseline request. Reported as probable: our request is spoofed. The same
 * 2xx responses feed AGENT_UA_CONTENT_DIFFERS (no extra requests).
 */
export async function probeEdgeBlocks(
  urls: string[],
  fetcher: ProbeFetcher,
  allowedTokens: string[],
  /** Collects URLs that answered 402 Payment Required (pay-per-crawl); not a block. */
  paymentRequired?: string[],
): Promise<Issue[]> {
  const allowed = new Set(allowedTokens.map((t) => t.toLowerCase()));
  const tokens = EDGE_PROBE_TOKENS.filter((t) => allowed.has(t.toLowerCase()))
    .map((t) => aiUserAgent(t))
    .filter((a): a is NonNullable<typeof a> => !!a?.uaString);
  if (tokens.length === 0) return [];

  const findings: Array<{ token: string; url: string; what: string; baseline: number }> = [];
  const served: UaResponsePair[] = [];
  for (const url of urls.slice(0, 2)) {
    const baseline = await safeFetch(fetcher, url, { method: "GET" });
    if (!baseline || !is2xx(baseline.status) || challengeMarker(baseline)) continue;
    for (const bot of tokens) {
      const res = await safeFetch(fetcher, url, { method: "GET", headers: { "user-agent": bot.uaString! } });
      if (!res) continue;
      if (res.status === 402 && paymentRequired && !paymentRequired.includes(url)) paymentRequired.push(url);
      const challenge = challengeMarker(res);
      if ([403, 429, 503].includes(res.status) || challenge) {
        findings.push({ token: bot.token, url, what: challenge ? `${res.status} with ${challenge}` : String(res.status), baseline: baseline.status });
      } else if (is2xx(res.status)) {
        served.push({ token: bot.token, url, baseline, bot: res });
      }
    }
  }
  const contentIssues = checkUaContentDiffers(served);
  if (findings.length === 0) return contentIssues;

  const bots = [...new Set(findings.map((f) => f.token))];
  const examples = findings.slice(0, 4).map((f) => `${f.token} got ${f.what} on ${f.url} (normal request: ${f.baseline})`);
  return [{
    code: "AGENT_EDGE_BLOCKS_AI_UA",
    severity: "medium",
    message: `Probable edge block: robots.txt allows ${bots.join(", ")}, but requests sent with ${bots.length > 1 ? "their" : "its"} user-agent string were refused: ${examples.join("; ")}. These requests were spoofed from an unverified IP, and many CDNs and WAFs block spoofed bot user agents on purpose, so real ${bots.length > 1 ? "crawler" : bots[0]} traffic may still get through. Confirm with \`seo-audit logs\` or your CDN's bot analytics.`,
    recommendation: `If verified ${bots.join(", ")} traffic is blocked too, those AI services can't read your pages. Check your CDN or WAF verified-bot settings, for example Cloudflare AI Crawl Control.`,
  }, ...contentIssues];
}
