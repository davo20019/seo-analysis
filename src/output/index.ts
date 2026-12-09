import { formatTextReport } from "../text-report.js";
import { renderAgent } from "./agent.js";
import { isOk, type OutputContext, type SiteResult } from "./common.js";
import { renderJson, renderNdjson } from "./json.js";
import { renderMarkdown } from "./markdown.js";

export * from "./common.js";
export { renderAgent, AGENT_FORMAT_VERSION } from "./agent.js";
export { buildJsonEntries, renderJson, renderNdjson } from "./json.js";
export { renderMarkdown } from "./markdown.js";

export type ReportFormat = "text" | "json" | "agent" | "markdown" | "ndjson";

export function renderText(results: SiteResult[]): string {
  return results
    .map((r) => (isOk(r) ? formatTextReport(r.report, r.assessment) : `Site: ${r.url}\nError: ${r.error}`))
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
    case "text":
      return renderText(results);
  }
}
