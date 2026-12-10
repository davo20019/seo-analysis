import { collectIssueInstances } from "../assess/index.js";
import { isOk, SCHEMA_VERSION, type OutputContext, type SiteResult } from "./common.js";

/**
 * `--format json`: an array with one self-describing entry per requested
 * site. Each entry is the full SiteReport (unchanged field names, so existing
 * `.[0].summary` consumers keep working) plus `schemaVersion`, `tool`,
 * `generatedAt`, `options` and `assessment`. Validated by schema/report.schema.json.
 */
export function buildJsonEntries(results: SiteResult[], ctx: OutputContext): Array<Record<string, unknown>> {
  return results.map((r) => {
    const meta = { schemaVersion: SCHEMA_VERSION, tool: ctx.tool, generatedAt: ctx.generatedAt, options: ctx.options };
    if (!isOk(r)) return { ...meta, startUrl: r.url, error: r.error };
    return { ...meta, ...r.report, assessment: r.assessment, ...(r.ignored ? { ignored: r.ignored } : {}) };
  });
}

export function renderJson(results: SiteResult[], ctx: OutputContext): string {
  return JSON.stringify(buildJsonEntries(results, ctx), null, 2);
}

/** `--format ndjson`: one object per issue instance, then one summary object per site. */
export function renderNdjson(results: SiteResult[], ctx: OutputContext): string {
  const lines: string[] = [];
  for (const r of results) {
    if (!isOk(r)) {
      lines.push(JSON.stringify({ type: "error", site: r.url, error: r.error }));
      continue;
    }
    const a = r.assessment;
    const byCode = new Map(a.findings.map((f) => [f.code, f]));
    for (const i of collectIssueInstances(r.report)) {
      const f = byCode.get(i.code);
      lines.push(
        JSON.stringify({
          type: "issue",
          site: r.report.startUrl,
          code: i.code,
          severity: i.severity,
          scope: i.scope,
          url: i.url,
          message: i.message,
          recommendation: i.recommendation,
          pillar: f?.pillar ?? "seo",
          evidence: f?.evidence ?? null,
          title: f?.title ?? i.code,
          fix: f?.fix ?? i.recommendation,
          siteWide: Boolean(f?.siteWide),
        }),
      );
    }
    lines.push(
      JSON.stringify({
        type: "summary",
        site: r.report.startUrl,
        schemaVersion: SCHEMA_VERSION,
        tool: ctx.tool,
        generatedAt: ctx.generatedAt,
        pagesCrawled: a.coverage.pagesCrawled,
        totals: a.totals,
        scores: {
          seo: a.scorecards.seo.score,
          aeoStatus: a.scorecards.aeo.status,
          aeoExtractability: a.scorecards.aeo.score,
          agentUsability: a.scorecards.agent.score,
        },
        actionPlan: a.actionPlan.map((x) => ({ rank: x.rank, bucket: x.bucket, code: x.code, severity: x.severity, pages: x.pages, fix: x.fix })),
        rootCauses: a.rootCauses.map((g) => ({ id: g.id, kind: g.kind, codes: g.codes, label: g.label, count: g.count, cause: g.cause, fix: g.fix })),
        ...(r.ignored ? { ignored: r.ignored } : {}),
      }),
    );
  }
  return lines.join("\n");
}
