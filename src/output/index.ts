import { ignoredLine } from "../cli/ignore.js";
import { formatTextReport } from "../text-report.js";
import { renderAgent } from "./agent.js";
import { isOk, type OutputContext, type SiteResult } from "./common.js";
import { renderJson, renderNdjson } from "./json.js";
import { renderMarkdown } from "./markdown.js";
import { renderCsv, renderSarif } from "./sarif.js";

export * from "./common.js";
export { renderAgent, AGENT_FORMAT_VERSION } from "./agent.js";
export { buildJsonEntries, renderJson, renderNdjson } from "./json.js";
export { renderMarkdown } from "./markdown.js";
export { buildCsv, buildSarif, flattenResults, renderCsv, renderSarif, sarifLevel, type FlatIssue } from "./sarif.js";

export type ReportFormat = "text" | "json" | "agent" | "markdown" | "ndjson" | "csv" | "sarif";

export function renderText(results: SiteResult[]): string {
  return results
    .map((r) => {
      if (!isOk(r)) return `Site: ${r.url}\nError: ${r.error}`;
      const text = formatTextReport(r.report, r.assessment);
      return r.ignored ? `${ignoredLine(r.ignored, "Ignored:")}\n${text}` : text;
    })
    .join("\n\n");
}

/** Render audit results in any stdout format. Deterministic for a fixed context. */
export function renderResults(format: ReportFormat, results: SiteResult[], ctx: OutputContext): string {
  switch (format) {
    case "json":
      return renderJson(results, ctx);
    case "agent":
      return renderAgent(results, ctx);
    case "markdown":
      return renderMarkdown(results, ctx);
    case "ndjson":
      return renderNdjson(results, ctx);
    case "csv":
      return renderCsv(results);
    case "sarif":
      return renderSarif(results, ctx);
    case "text":
      return renderText(results);
  }
}
