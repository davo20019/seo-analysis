// Output formats for `seo-audit logs` (agent, markdown, ndjson). Text lives in
// text-report.ts and HTML in report.ts. Nothing is truncated.

import type { LogAnalysisReport } from "../types.js";
import { oneLine, quoted, SCHEMA_VERSION, type OutputContext } from "./common.js";
import { md, mdUrl } from "./markdown.js";

export function renderLogsAgent(r: LogAnalysisReport, ctx: OutputContext): string {
  const out = [
    "# seo-audit log analysis (agent format). Each line starts with a stable tag.",
    `TOOL ${ctx.tool.name} ${ctx.tool.version} schema=${SCHEMA_VERSION} format=agent/1 kind=logs`,
    `SOURCE ${r.source} format=${r.format} lines=${r.totalLines} parse_errors=${r.parseErrors}`,
    `WINDOW ${r.timeWindow.earliest || "n/a"} ${r.timeWindow.latest || "n/a"} hours=${r.timeWindow.durationHours}`,
    r.baselineCrawl
      ? `BASELINE crawled_at=${r.baselineCrawl.crawledAt} pages=${r.baselineCrawl.pages} days_old=${r.baselineCrawl.daysOld}`
      : "BASELINE none (run seo-audit <site> first to enable orphan/stale/status findings)",
    `HITS spoofed=${r.spoofedHits} unverified=${r.unverifiedBotHits}`,
  ];
  if (r.aiTraffic) {
    const a = r.aiTraffic;
    out.push(`AI_TRAFFIC crawler_hits=${a.crawlerHits} crawler_verified=${a.crawlerVerifiedHits} user_fetch_hits=${a.userFetchHits} user_fetch_verified=${a.userFetchVerifiedHits}`);
  }
  if (r.aiReferrals) {
    const ref = r.aiReferrals;
    const sources = Object.entries(ref.bySource).map(([k, v]) => `${k}:${v}`).join(",");
    out.push(`AI_REFERRALS human_visits=${ref.visits}${sources ? ` sources=${sources}` : ""} (visits whose Referer is an AI assistant)`);
    for (const p of ref.topPages) out.push(`  AI_REFERRED ${p.url} visits=${p.visits}`);
  }
  for (const b of r.bots) {
    out.push(
      `BOT ${b.name} category=${b.category ?? "n/a"} hits=${b.hits} urls=${b.uniqueUrls} ips=${b.uniqueIps}` +
        (b.verifiedHits !== undefined ? ` verified=${b.verifiedHits}` : "") +
        (b.unverifiedHits !== undefined ? ` unverified=${b.unverifiedHits}` : ""),
    );
  }
  for (const v of r.botVerification ?? []) {
    out.push(`VERIFY ${v.name} vendor=${quoted(v.vendor)} category=${v.category} method=${v.method} verified=${v.verifiedHits} spoofed=${v.spoofedHits} unverifiable=${v.unverifiableHits}`);
  }
  for (const s of r.parseErrorSamples ?? []) out.push(`PARSE_ERROR_SAMPLE ${quoted(s)}`);
  for (const i of r.issues) {
    out.push(`ISSUE ${i.code} severity=${i.severity} ${quoted(i.message)}`);
    out.push(`  FIX ${oneLine(i.recommendation)}`);
  }
  for (const o of r.orphans) out.push(`ORPHAN ${o.url} hits=${o.hits} bots=${o.bots.join(",")} first=${o.firstSeen} last=${o.lastSeen}`);
  for (const s of r.stalePriorities) out.push(`STALE ${s.url} pagerank=${s.pageRank.toFixed(4)} days_since_crawl=${s.daysSinceLastCrawl ?? "never"} hits=${s.hitsInWindow}`);
  for (const m of r.statusMismatches) {
    out.push(`STATUS_MISMATCH ${m.url} crawl=${m.crawlStatus} worst_log=${m.worstStatus} hits=${m.hits} statuses=${JSON.stringify(m.logStatuses)}`);
  }
  out.push("END");
  return out.join("\n");
}

export function renderLogsNdjson(r: LogAnalysisReport, ctx: OutputContext): string {
  const lines = r.issues.map((i) => JSON.stringify({ type: "issue", source: r.source, ...i }));
  lines.push(
    JSON.stringify({
      type: "summary",
      schemaVersion: SCHEMA_VERSION,
      tool: ctx.tool,
      generatedAt: ctx.generatedAt,
      source: r.source,
      format: r.format,
      totalLines: r.totalLines,
      parseErrors: r.parseErrors,
      timeWindow: r.timeWindow,
      bots: r.bots,
      aiTraffic: r.aiTraffic ?? null,
      aiReferrals: r.aiReferrals ?? null,
      orphans: r.orphans.length,
      stalePriorities: r.stalePriorities.length,
      statusMismatches: r.statusMismatches.length,
    }),
  );
  return lines.join("\n");
}

export function renderLogsMarkdown(r: LogAnalysisReport, ctx: OutputContext): string {
  const out = [
    "# Log analysis",
    "",
    `Generated ${ctx.generatedAt.slice(0, 10)} by ${md(ctx.tool.name)} ${md(ctx.tool.version)} from ${md(r.source)} (${md(r.format)}, ${r.totalLines} lines, ${r.parseErrors} parse errors).`,
    "",
    `Window: ${md(r.timeWindow.earliest || "n/a")} to ${md(r.timeWindow.latest || "n/a")} (${r.timeWindow.durationHours} h).`,
    "",
  ];
  if (r.aiTraffic) {
    const a = r.aiTraffic;
    out.push(`AI crawler hits: ${a.crawlerHits} (${a.crawlerVerifiedHits} verified). AI user fetches: ${a.userFetchHits} (${a.userFetchVerifiedHits} verified).`, "");
  }
  if (r.aiReferrals && r.aiReferrals.visits > 0) {
    const ref = r.aiReferrals;
    out.push(`Visits referred by AI assistants: ${ref.visits} (${Object.entries(ref.bySource).map(([k, v]) => `${md(k)} ${v}`).join(", ")}).`, "");
    out.push(...ref.topPages.map((p) => `- ${mdUrl(p.url)} (${p.visits} visits)`), "");
  }
  out.push("## Findings", "");
  if (r.issues.length === 0) out.push("No findings.", "");
  for (const i of r.issues) out.push(`- **${md(i.code)}** (${i.severity}): ${md(i.message)} Fix: ${md(i.recommendation)}`);
  out.push("", "## Bots", "", "| Bot | Category | Hits | Verified | URLs | IPs |", "|---|---|---|---|---|---|");
  for (const b of r.bots) out.push(`| ${md(b.name)} | ${b.category ?? ""} | ${b.hits} | ${b.verifiedHits ?? ""} | ${b.uniqueUrls} | ${b.uniqueIps} |`);
  if ((r.botVerification ?? []).length > 0) {
    out.push("", "## Verification", "", "| Bot | Vendor | Method | Verified | Spoofed | Unverifiable |", "|---|---|---|---|---|---|");
    for (const v of r.botVerification ?? []) out.push(`| ${md(v.name)} | ${md(v.vendor)} | ${v.method} | ${v.verifiedHits} | ${v.spoofedHits} | ${v.unverifiableHits} |`);
  }
  if (r.orphans.length) out.push("", `## Orphan pages (${r.orphans.length})`, "", ...r.orphans.map((o) => `- ${mdUrl(o.url)} (${o.hits} hits)`));
  if (r.stalePriorities.length) out.push("", `## Stale priority pages (${r.stalePriorities.length})`, "", ...r.stalePriorities.map((s) => `- ${mdUrl(s.url)} (last crawled: ${s.daysSinceLastCrawl ?? "never"} days)`));
  if (r.statusMismatches.length) out.push("", `## Status mismatches (${r.statusMismatches.length})`, "", ...r.statusMismatches.map((m) => `- ${mdUrl(m.url)}: crawl ${m.crawlStatus}, worst in logs ${m.worstStatus} (${m.hits} hits)`));
  if ((r.parseErrorSamples ?? []).length) out.push("", "## Unparsed line samples", "", ...(r.parseErrorSamples ?? []).map((s) => `- \`${s.replace(/`/g, "'")}\``));
  return out.join("\n");
}
