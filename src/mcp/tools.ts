// MCP tool definitions. Each tool returns text (the agent format by default).

import { writeFile } from "node:fs/promises";

import { analyzeSite as defaultAnalyzeSite } from "../analyzer.js";
import { assessReport } from "../assess/index.js";
import { OUTPUT_FORMATS, PILLARS, type OutputFormat } from "../cli/args.js";
import { toolInfo } from "../cli/version.js";
import { mapToGscCreds, resolveGoogleCredentialOptions } from "../cli/credentials.js";
import { DEFAULT_GSC_INSPECT_PAGES, MAX_GSC_INSPECT_PAGES } from "../enrichment/gsc-inspect.js";
import { renderDefinition } from "../commands/catalog.js";
import { renderIssues, selectIssues } from "../commands/issues.js";
import { renderLogsOutput } from "../commands/logs.js";
import { decideRenderAuto, defaultHtmlFetcher, findSpaMarkerUrls } from "../commands/render-auto.js";
import { loadChromium } from "../playwright-loader.js";
import { recheckSaved } from "../commands/recheck.js";
import { renderRecheckAgent, renderRecheckText } from "../recheck.js";
import { renderSavedReport } from "../commands/report.js";
import { loadSavedReports, parseSavedReports, savedResults } from "../commands/saved.js";
import { diffSiteReports, renderDiffJson, renderDiffText } from "../diff.js";
import { getIssueDefinition } from "../issues/catalog.js";
import { renderResults, type OutputContext } from "../output/index.js";
import { loadCrawlWithScope, persistCrawl, selectDiffPair } from "../persist.js";
import type { AnalyzeOptions } from "../types.js";
import { readFile } from "node:fs/promises";

export interface ToolContext {
  signal: AbortSignal;
  /** Report progress (sent only when the client gave a progressToken). */
  progress: (progress: number, total?: number, message?: string) => void;
  analyzeSite: typeof defaultAnalyzeSite;
}

interface JsonSchema {
  type: "object";
  properties: Record<string, unknown>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: JsonSchema;
  annotations?: Record<string, boolean | string>;
  run: (args: Record<string, unknown>, ctx: ToolContext) => Promise<string>;
}

const SAVED_SOURCE = {
  url: { type: "string", description: "Use the newest saved crawl of this site (from an earlier audit_site or `seo-audit <url>` run)." },
  reportPath: { type: "string", description: "Path to a report JSON file (`seo-audit --format json` output or a saved crawl file)." },
};

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

function strList(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === "string");
  return typeof v === "string" && v ? [v] : [];
}

function httpUrl(v: unknown, name: string): string {
  const s = str(v);
  if (!s) throw new Error(`${name} is required`);
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw new Error(`${name} must be an absolute http(s) URL (got "${s}")`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error(`${name} must be an http(s) URL`);
  return s;
}

function format<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  if (v === undefined || v === null || v === "") return fallback;
  if (typeof v === "string" && (allowed as readonly string[]).includes(v)) return v as T;
  throw new Error(`format must be one of: ${allowed.join(", ")}`);
}

function source(args: Record<string, unknown>): { from: string | null; last: string | null } {
  const reportPath = str(args.reportPath);
  if (reportPath) return { from: reportPath, last: null };
  return { from: null, last: httpUrl(args.url, "url (or reportPath)") };
}

function ctxFor(options: Record<string, unknown>): OutputContext {
  return { tool: toolInfo(), generatedAt: new Date().toISOString(), options };
}

const auditSite: ToolDef = {
  name: "audit_site",
  title: "Audit a website",
  description:
    "Crawl a site and return the finished audit: SEO score, AI search readiness (gates + extractability), agent usability, a prioritized action plan (fix first / next / later) with root causes and stack-specific fixes, and every finding with every affected URL. Default output is the agent format (plain text with stable line tags). Takes roughly 1-3 s per page. The crawl is saved so list_issues / render_report / diff_crawls work without recrawling.",
  inputSchema: {
    type: "object",
    properties: {
      url: { type: "string", description: "Start URL, e.g. https://example.com" },
      maxPages: { type: "integer", minimum: 1, maximum: 10000, default: 25, description: "Pages to crawl." },
      format: { type: "string", enum: ["agent", "json", "markdown", "text", "ndjson"], default: "agent" },
      render: {
        description: "\"auto\" (default) re-crawls with headless Chromium only if pages look client-rendered and Playwright is installed; true renders every page; false never renders.",
        oneOf: [{ type: "boolean" }, { type: "string", enum: ["auto"] }],
      },
      device: {
        type: "string",
        enum: ["mobile", "desktop"],
        default: "mobile",
        description: "Crawl as a phone (default; Google indexes the mobile version) or a desktop browser. A few pages are also compared across both (MOBILE_DESKTOP_MISMATCH).",
      },
      lighthouse: {
        type: "boolean",
        default: false,
        description: "Run Lighthouse (mobile, lab) on the start page and one page per URL template; failing audits become LH_* findings. Needs `npm i lighthouse` and Chrome. Adds about 10-20 s per page.",
      },
      lighthousePages: { type: "integer", minimum: 1, maximum: 100, default: 3, description: "Pages to run Lighthouse on." },
      gscInspect: {
        type: "boolean",
        default: false,
        description:
          "Ask Google Search Console's URL Inspection API for Google's own index status of the most important pages (start page, top GSC clicks, one per URL template). Uses the GSC service account from GOOGLE_APPLICATION_CREDENTIALS / GOOGLE_APPLICATION_CREDENTIALS_JSON / GSC_SERVICE_ACCOUNT_KEY. Findings are GSC_* codes; without credentials the audit still completes and reports the error.",
      },
      gscInspectPages: {
        type: "integer",
        minimum: 1,
        maximum: MAX_GSC_INSPECT_PAGES,
        default: DEFAULT_GSC_INSPECT_PAGES,
        description: "Pages to inspect. Google allows about 2,000 inspections per property per day.",
      },
      agentReadiness: { type: "boolean", default: true, description: "AI-bot policy, llms.txt depth and well-known agent endpoints (on by default; stays within the 25-request probe budget)." },
      probes: { type: "boolean", default: true, description: "Default origin probes (soft-404 baseline, well-known endpoints, markdown negotiation). false = --no-probes." },
      probeAiUserAgents: {
        type: "boolean",
        default: false,
        description: "Sends a few requests identifying as AI crawlers to check whether the CDN/WAF blocks them. Use only on sites you own or are authorized to test.",
      },
      includePaths: { type: "array", items: { type: "string" }, description: "Only crawl paths matching these regexes." },
      excludePaths: { type: "array", items: { type: "string" }, description: "Skip paths matching these regexes." },
      sampleSitemap: { type: "boolean", default: false, description: "Sample representative sitemap URLs up to maxPages." },
      persist: { type: "boolean", default: true, description: "Save the crawl for drill-down and diffs." },
    },
    required: ["url"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, openWorldHint: true, idempotentHint: false },
  async run(args, ctx) {
    const url = httpUrl(args.url, "url");
    const maxPages = typeof args.maxPages === "number" && Number.isInteger(args.maxPages) ? Math.min(10000, Math.max(1, args.maxPages)) : 25;
    const fmt = format(args.format, OUTPUT_FORMATS, "agent");
    const renderMode = args.render === true ? "on" : args.render === false ? "off" : "auto";
    const includePathPatterns = strList(args.includePaths);
    const excludePathPatterns = strList(args.excludePaths);
    for (const p of [...includePathPatterns, ...excludePathPatterns]) new RegExp(p);
    const options = (render: boolean): AnalyzeOptions => ({
      maxPages,
      render,
      device: args.device === "desktop" ? "desktop" : "mobile",
      agentReadiness: args.agentReadiness !== false,
      probes: args.probes !== false,
      probeAiUserAgents: args.probes !== false && args.probeAiUserAgents === true,
      includePathPatterns,
      excludePathPatterns,
      sampleSitemap: args.sampleSitemap === true,
      lighthouse: args.lighthouse === true,
      ...(args.gscInspect === true
        ? {
            gscInspect: true,
            ...mapToGscCreds(resolveGoogleCredentialOptions(null)),
            ...(typeof args.gscInspectPages === "number" && Number.isInteger(args.gscInspectPages)
              ? { gscInspectPageCount: Math.min(MAX_GSC_INSPECT_PAGES, Math.max(1, args.gscInspectPages)) }
              : {}),
          }
        : {}),
      ...(args.lighthouse === true && typeof args.lighthousePages === "number" && Number.isInteger(args.lighthousePages)
        ? { lighthousePageCount: Math.min(100, Math.max(1, args.lighthousePages)) }
        : {}),
      onProgress: (e) => {
        if (e.phase === "page-complete") ctx.progress(e.crawledPages, e.maxPages ?? undefined, `Crawled ${e.crawledPages} page(s)`);
      },
    });
    let report = await ctx.analyzeSite(url, options(renderMode === "on"));
    let rendered = renderMode === "on";
    let spaMarkerUrls: string[] = [];
    if (renderMode === "auto") {
      spaMarkerUrls = await findSpaMarkerUrls(report, defaultHtmlFetcher(null, 10_000));
      if (decideRenderAuto(report, spaMarkerUrls).rerender) {
        let chromiumReady = true;
        try {
          await loadChromium();
        } catch (err) {
          chromiumReady = false;
          process.stderr.write(`mcp: pages look client-rendered, but rendering is unavailable (${(err as Error).message}); keeping the static crawl.\n`);
        }
        if (chromiumReady) {
          report = await ctx.analyzeSite(url, options(true));
          rendered = true;
        }
      }
    }
    if (args.persist !== false) {
      try {
        await persistCrawl(report, {
          scope: { maxPages, includePathPatterns, excludePathPatterns, sampleSitemap: args.sampleSitemap === true, render: rendered },
        });
      } catch (err) {
        process.stderr.write(`mcp: could not save crawl: ${(err as Error).message}\n`);
      }
    }
    const assessment = assessReport(report, { maxPages, render: rendered, spaMarkerUrls });
    return renderResults(fmt, [{ url, report, assessment }], ctxFor({ url, maxPages, render: renderMode, agentReadiness: args.agentReadiness !== false, probes: args.probes !== false, probeAiUserAgents: args.probeAiUserAgents === true }));
  },
};

const listIssues: ToolDef = {
  name: "list_issues",
  title: "List issues from a saved crawl",
  description: "Filter the issue instances of a saved crawl by code, page URL, minimum severity or pillar. No crawling.",
  inputSchema: {
    type: "object",
    properties: {
      ...SAVED_SOURCE,
      codes: { type: "array", items: { type: "string" } },
      pageUrl: { type: "string", description: "Exact URL, path, or substring." },
      severity: { type: "string", enum: ["high", "medium", "low", "info"], description: "Minimum severity." },
      pillar: { type: "string", enum: [...PILLARS] },
      format: { type: "string", enum: ["agent", "json", "text", "markdown", "ndjson"], default: "agent" },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true },
  async run(args) {
    const saved = await loadSavedReports(source(args));
    const filter = {
      codes: strList(args.codes).map((c) => c.toUpperCase()),
      url: str(args.pageUrl) ?? null,
      severity: (str(args.severity) as "high" | "medium" | "low" | "info" | undefined) ?? null,
      pillar: str(args.pillar) ?? null,
    };
    const rows = savedResults(saved).flatMap((r) => ("report" in r ? selectIssues(r.report, r.assessment, filter) : []));
    return renderIssues(rows, format(args.format, OUTPUT_FORMATS, "agent"), filter);
  },
};

const recheckPages: ToolDef = {
  name: "recheck_pages",
  title: "Re-check pages after fixes",
  description:
    "After fixing issues, re-audit only the affected pages of the newest saved crawl (no full re-crawl) and report per page which issue codes are fixed, still present or new. Pick pages by URL, by issue code, or (default) every page with a page-level issue. Cross-page, sitemap and external-data codes are listed as unverified. Nothing is saved.",
  inputSchema: {
    type: "object",
    properties: {
      ...SAVED_SOURCE,
      pageUrls: { type: "array", items: { type: "string" }, description: "Absolute URLs to re-check." },
      codes: { type: "array", items: { type: "string" }, description: "Re-check the pages that had these codes." },
      maxPages: { type: "integer", minimum: 1, maximum: 500, default: 25 },
      format: { type: "string", enum: ["agent", "json", "text"], default: "agent" },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, openWorldHint: true },
  async run(args, ctx) {
    const [saved] = await loadSavedReports(source(args));
    const maxPages = typeof args.maxPages === "number" ? Math.max(1, Math.min(500, Math.floor(args.maxPages))) : 25;
    const result = await recheckSaved(
      { report: saved.report, render: saved.scope?.render ?? false, savedAt: null },
      { urls: strList(args.pageUrls), codes: strList(args.codes).map((c) => c.toUpperCase()), maxPages },
      { analyze: (url, options) => ctx.analyzeSite(url, options) },
    );
    const fmt = format(args.format, ["agent", "json", "text"] as const, "agent");
    return fmt === "json" ? JSON.stringify(result, null, 2) : fmt === "text" ? renderRecheckText(result) : renderRecheckAgent(result);
  },
};

const explainIssue: ToolDef = {
  name: "explain_issue",
  title: "Explain an issue code",
  description: "What an issue code means, why it matters, how to fix it (generic and per platform), evidence level and sources.",
  inputSchema: {
    type: "object",
    properties: { code: { type: "string" }, format: { type: "string", enum: ["text", "json"], default: "text" } },
    required: ["code"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true },
  async run(args) {
    const code = String(args.code).toUpperCase();
    const def = getIssueDefinition(code);
    if (!def) throw new Error(`Unknown issue code "${code}".`);
    return renderDefinition(def, format(args.format, ["text", "json"] as const, "text"));
  },
};

const diffCrawls: ToolDef = {
  name: "diff_crawls",
  title: "Compare two crawls",
  description: "Compare the two newest saved crawls of a site (same scope), or two report JSON files: new, resolved and persisting issues, status changes and coverage changes.",
  inputSchema: {
    type: "object",
    properties: {
      url: { type: "string" },
      oldPath: { type: "string" },
      newPath: { type: "string" },
      format: { type: "string", enum: ["text", "json"], default: "text" },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true },
  async run(args) {
    const fmt = format(args.format, ["text", "json"] as const, "text");
    let older;
    let newer;
    const warnings: string[] = [];
    if (str(args.oldPath) && str(args.newPath)) {
      const load = async (p: string) => {
        const [first] = parseSavedReports(await readFile(p, "utf8"), p);
        return { report: first.report, scope: first.scope };
      };
      older = await load(String(args.oldPath));
      newer = await load(String(args.newPath));
    } else {
      const url = httpUrl(args.url, "url (or oldPath + newPath)");
      const pair = await selectDiffPair(url);
      if (!pair) throw new Error(`Need at least 2 saved crawls of ${url}; run audit_site twice (before and after changes).`);
      warnings.push(...pair.warnings);
      [older, newer] = await Promise.all([loadCrawlWithScope(pair.older.path), loadCrawlWithScope(pair.newer.path)]);
    }
    const diff = diffSiteReports(older.report, newer.report, { oldScope: older.scope, newScope: newer.scope });
    const body = fmt === "json" ? renderDiffJson(diff) : renderDiffText(diff);
    return warnings.length && fmt === "text" ? `${warnings.map((w) => `Warning: ${w}`).join("\n")}\n${body}` : body;
  },
};

const analyzeLogsTool: ToolDef = {
  name: "analyze_logs",
  title: "Analyze a server access log",
  description: "Parse an access log, verify search and AI bots, and join with the newest saved crawl: orphan pages, stale priority pages, status mismatches, AI crawler vs AI user-fetch traffic.",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", description: "Path to the log file." },
      site: { type: "string", description: "Site URL the log belongs to." },
      logFormat: { type: "string", enum: ["auto", "combined", "json", "cloudflare", "fastly"], default: "auto" },
      verifyBots: { type: "boolean", default: true },
      since: { type: "string" },
      until: { type: "string" },
      format: { type: "string", enum: ["agent", "json", "markdown", "text", "ndjson"], default: "agent" },
    },
    required: ["path", "site"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, openWorldHint: true },
  async run(args) {
    const site = httpUrl(args.site, "site");
    const { analyzeLogs } = await import("../logs/index.js");
    const logFormat = format(args.logFormat, ["auto", "combined", "json", "cloudflare", "fastly"] as const, "auto");
    const report = await analyzeLogs(String(args.path), {
      site,
      format: logFormat,
      verifyBots: args.verifyBots !== false,
      ...(str(args.since) ? { since: String(args.since) } : {}),
      ...(str(args.until) ? { until: String(args.until) } : {}),
    });
    const fmt = format(args.format, OUTPUT_FORMATS, "agent") as OutputFormat;
    return renderLogsOutput(report, { outputFormat: fmt }, ctxFor({ site, logFormat }));
  },
};

const renderReport: ToolDef = {
  name: "render_report",
  title: "Render a saved crawl as a deliverable",
  description: "Re-render a saved crawl as markdown (client-ready), HTML, PDF, agent text or JSON without crawling. PDF needs outputPath and Playwright.",
  inputSchema: {
    type: "object",
    properties: {
      ...SAVED_SOURCE,
      format: { type: "string", enum: ["markdown", "html", "pdf", "agent", "json", "text"], default: "markdown" },
      outputPath: { type: "string", description: "Write to this file and return a short note instead of the content." },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false },
  async run(args) {
    const fmt = format(args.format, ["markdown", "html", "pdf", "agent", "json", "text"] as const, "markdown");
    const outputPath = str(args.outputPath);
    if (fmt === "pdf" && !outputPath) throw new Error("format pdf needs outputPath");
    const saved = await loadSavedReports(source(args));
    const out = await renderSavedReport(savedResults(saved), fmt, ctxFor({ format: fmt }));
    if (outputPath) {
      await writeFile(outputPath, out);
      return `Wrote ${fmt} report for ${saved.map((s) => s.report.startUrl).join(", ")} to ${outputPath}.`;
    }
    return typeof out === "string" ? out : out.toString("utf8");
  },
};

export const TOOLS: ToolDef[] = [auditSite, listIssues, recheckPages, explainIssue, diffCrawls, analyzeLogsTool, renderReport];

export const DEFAULT_TOOL_CONTEXT: Pick<ToolContext, "analyzeSite"> = { analyzeSite: defaultAnalyzeSite };
