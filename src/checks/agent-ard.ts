import type { AgentWellKnownProbe, Issue } from "../types.js";
import type { ProbeFetcher } from "./agent-probes.js";

/**
 * AGENT_ARD_INVALID: an Agentic Resource Discovery manifest that exists (at
 * /.well-known/ard.json or advertised by `Agentmap:` in robots.txt,
 * `<link rel="ard">` or a `Link: <...>; rel="ard"` header) but breaks the
 * spec's MUST rules, or an advertised location that doesn't load.
 * Spec: https://agenticresourcediscovery.org/spec/ (v0.91, 2026-08-26) and its
 * JSON Schema; Lighthouse's ARD audit applies the same rules. The legacy
 * /.well-known/ai-catalog.json is never penalized (MCP still names it).
 */

/** `urn:air:<publisher>[:<namespace>...]:<name>` with the schema's segment characters. */
const SEGMENT = "(?:[a-zA-Z0-9._~!$&'()*+,;=@/-]|%[0-9a-fA-F]{2})+";
const IDENTIFIER = new RegExp(`^urn:air:[a-zA-Z0-9.-]+(?::${SEGMENT})+$`, "i");

const MAX_REPORTED = 8;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const nonEmptyString = (v: unknown): boolean => typeof v === "string" && v.trim() !== "";

/** Spec violations in a parsed ARD manifest; [] when it conforms. */
export function validateArdManifest(doc: unknown): string[] {
  if (!isObject(doc) || !Array.isArray(doc.entries)) return ["no `entries` array"];
  const problems: string[] = [];
  doc.entries.forEach((entry, i) => {
    const label = isObject(entry) && nonEmptyString(entry.identifier) ? `entry ${String(entry.identifier)}` : `entry ${i + 1}`;
    if (!isObject(entry)) {
      problems.push(`${label} is not an object`);
      return;
    }
    const missing = ["identifier", "displayName", "type"].filter((k) => !nonEmptyString(entry[k]));
    if (missing.length > 0) problems.push(`${label} lacks ${missing.join(", ")}`);
    if (nonEmptyString(entry.identifier) && !IDENTIFIER.test(String(entry.identifier).trim())) {
      problems.push(`${label}: identifier isn't urn:air:<publisher>:<name>`);
    }
    const hasUrl = entry.url !== undefined;
    const hasData = entry.data !== undefined;
    if (hasUrl === hasData) problems.push(`${label} has ${hasUrl ? "both url and data" : "neither url nor data"}`);
    if (entry.trustManifest !== undefined && !(isObject(entry.trustManifest) && entry.trustManifest.identity !== undefined)) {
      problems.push(`${label}: trustManifest has no identity`);
    }
    if (
      entry.representativeQueries !== undefined &&
      !(Array.isArray(entry.representativeQueries) && entry.representativeQueries.every((q) => typeof q === "string"))
    ) {
      problems.push(`${label}: representativeQueries isn't an array of strings`);
    }
  });
  if (problems.length > MAX_REPORTED) return [...problems.slice(0, MAX_REPORTED), `${problems.length - MAX_REPORTED} more`];
  return problems;
}

export interface ArdLocation {
  url: string;
  /** How it was advertised. */
  via: string;
}

/** Advertised ARD manifest locations (absolute http(s) URLs, deduplicated, in discovery order). */
export function ardLocations(args: {
  baseUrl: string;
  agentmap: string[];
  linkTags: string[];
  linkHeader: Array<{ href: string; rels: string[] }>;
}): ArdLocation[] {
  const out: ArdLocation[] = [];
  const add = (href: string, via: string) => {
    try {
      const u = new URL(href, args.baseUrl);
      if (u.protocol !== "http:" && u.protocol !== "https:") return;
      u.hash = "";
      if (!out.some((l) => l.url === u.href)) out.push({ url: u.href, via });
    } catch {
      // ignore malformed hrefs
    }
  };
  for (const h of args.agentmap) add(h, "robots.txt Agentmap");
  for (const h of args.linkTags) add(h, '<link rel="ard">');
  for (const l of args.linkHeader) if (l.rels.includes("ard")) add(l.href, 'Link header rel="ard"');
  return out;
}

const MAX_FETCHES = 2;

/**
 * Validates the well-known manifest (already probed) and up to two other
 * advertised locations. Fetch failures (network, exhausted budget) are not
 * reported; HTTP errors and invalid documents are.
 */
export async function checkArd(args: {
  origin: string;
  wellKnown: AgentWellKnownProbe | undefined;
  locations: ArdLocation[];
  fetcher: ProbeFetcher;
}): Promise<Issue[]> {
  const problems: string[] = [];
  const wellKnownUrl = `${args.origin.replace(/\/+$/, "")}/.well-known/ard.json`;
  if (args.wellKnown?.present && args.wellKnown.specProblems?.length) {
    problems.push(`/.well-known/ard.json: ${args.wellKnown.specProblems.join("; ")}`);
  }

  let fetched = 0;
  for (const loc of args.locations) {
    if (loc.url === wellKnownUrl) {
      if (args.wellKnown && args.wellKnown.status !== null && !args.wellKnown.present) {
        problems.push(`${loc.url} (advertised by ${loc.via}) ${args.wellKnown.invalidReason ?? `returned ${args.wellKnown.status}`}`);
      }
      continue;
    }
    if (fetched >= MAX_FETCHES) break;
    fetched += 1;
    let res: Awaited<ReturnType<ProbeFetcher>> | null;
    try {
      res = await args.fetcher(loc.url, { method: "GET", headers: { Accept: "application/json" } });
    } catch {
      res = null;
    }
    if (!res) continue;
    if (res.status < 200 || res.status >= 300) {
      problems.push(`${loc.url} (advertised by ${loc.via}) returned ${res.status}`);
      continue;
    }
    let doc: unknown;
    try {
      doc = JSON.parse(res.text.replace(/^﻿/, ""));
    } catch {
      problems.push(`${loc.url} (advertised by ${loc.via}) is not valid JSON`);
      continue;
    }
    const found = validateArdManifest(doc);
    if (found.length > 0) problems.push(`${loc.url}: ${found.join("; ")}`);
  }

  if (problems.length === 0) return [];
  return [{
    code: "AGENT_ARD_INVALID",
    severity: "low",
    message: `The Agentic Resource Discovery (ARD) manifest doesn't follow the spec: ${problems.join(". ")}.`,
    recommendation:
      "Give every entry an identifier (urn:air:<your-domain>:<name>), a displayName, a media type and exactly one of url or data, and make every advertised manifest location load.",
  }];
}
