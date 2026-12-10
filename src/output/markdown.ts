// `--format markdown`: a client-ready deliverable. Executive summary,
// scorecards, action plan, root causes, policy panel, protocol inventory, blind
// spots, then an appendix with every finding and every affected URL.

import { htmlPageUrls, platformName, type Assessment, type Finding } from "../assess/index.js";
import { ignoredLine, type IgnoreSummary } from "../cli/ignore.js";
import type { SiteReport } from "../types.js";
import { bucketUrls, isOk, siteWideExtras, type OutputContext, type SiteResult } from "./common.js";

/** Escape text for inline markdown (also neutralizes raw HTML). */
export function md(s: string): string {
  return s
    .replace(/\r?\n/g, " ")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/([\\`*_[\]#|])/g, "\\$1");
}

/** Escape for a table cell. */
function cell(s: string): string {
  return md(s);
}

/** A URL rendered as an autolink when it is http(s), escaped text otherwise. */
export function mdUrl(url: string): string {
  try {
    const u = new URL(url);
    if ((u.protocol === "http:" || u.protocol === "https:") && !/[\s<>]/.test(url)) return `<${u.href}>`;
  } catch {
    // fall through
  }
  return md(url);
}

function code(s: string): string {
  return `\`${s.replace(/`/g, "")}\``;
}

const BUCKET_TITLE = { "fix-first": "Fix first", next: "Next", later: "Later" } as const;

function urlList(origin: string, urls: string[], indent = ""): string[] {
  const out: string[] = [];
  for (const b of bucketUrls(origin, urls)) {
    for (const rest of b.rest) out.push(`${indent}- ${mdUrl(b.prefix === "" ? rest : `${origin}${b.prefix}${rest}`)}`);
  }
  return out;
}

function executiveSummary(report: SiteReport, a: Assessment): string[] {
  const out: string[] = ["## Executive summary", ""];
  const failing = a.scorecards.aeo.gates.filter((g) => g.status === "fail");
  for (const g of failing) out.push(`- **AI search access: ${md(g.label.toLowerCase())} fails.** ${md(g.detail)}`);
  const movers = a.scorecards.seo.deductions.slice(0, 3);
  if (movers.length > 0) {
    out.push(
      `- **Search foundations score ${a.scorecards.seo.score}/100.** Biggest deductions: ${movers
        .map((d) => `${code(d.code)} (−${Math.round(d.points * 10) / 10})`)
        .join(", ")}.`,
    );
  } else {
    out.push(`- **Search foundations score ${a.scorecards.seo.score}/100.**`);
  }
  const first = a.actionPlan.filter((x) => x.bucket === "fix-first");
  out.push(
    `- ${a.actionPlan.length} actionable finding(s): ${first.length} to fix first, ${a.actionPlan.filter((x) => x.bucket === "next").length} next, ${a.actionPlan.filter((x) => x.bucket === "later").length} later.`,
  );
  const sw = a.rootCauses.filter((g) => g.kind !== "same-value");
  if (sw.length > 0) {
    out.push(`- ${sw.length} problem(s) come from one shared cause each (a template or a site-wide setting), so one change fixes many pages.`);
  }
  const opp = [...new Set([...a.scorecards.seo.unscored, ...a.scorecards.aeo.unscored])];
  if (opp.length > 0) out.push(`- Opportunities (practitioner evidence, not scored): ${opp.map(code).join(", ")}.`);
  if (a.platform) out.push(`- Detected stack: ${md(platformName(a.platform.id))}${a.platform.alsoDetected.length ? ` with ${a.platform.alsoDetected.map((p) => md(platformName(p))).join(", ")}` : ""}. Fixes name the files and settings for it where known.`);
  for (const n of a.coverage.notes) out.push(`- ${md(n)}`);
  void report;
  return out;
}

function scorecards(a: Assessment): string[] {
  const { seo, aeo, agent } = a.scorecards;
  const out = [
    "## Scorecards",
    "",
    "| Scorecard | Result | What it measures |",
    "|---|---|---|",
    `| Search foundations (SEO) | ${seo.score}/100 | ${cell(seo.caption)} |`,
    `| AI search readiness (AEO) | ${aeo.status}; extractability ${aeo.score}/100${aeo.capped ? " (capped at 40 by a failing gate)" : ""} | ${cell(aeo.caption)} |`,
    `| Agent usability | ${agent.score}/100 | ${cell(agent.caption)} |`,
    "",
    "### AI search readiness gates",
    "",
    "| Gate | Status | Detail |",
    "|---|---|---|",
    ...aeo.gates.map((g) => `| ${cell(g.label)} | ${g.status} | ${cell(g.detail)} |`),
    "",
  ];
  const deductions = [
    ...seo.deductions.map((d) => ({ card: "SEO", ...d })),
    ...aeo.deductions.map((d) => ({ card: "AEO", ...d })),
    ...agent.deductions.map((d) => ({ card: "Agent", ...d })),
  ];
  if (deductions.length > 0) {
    out.push("### Score deductions", "", "| Scorecard | Code | Severity | Evidence | Share of pages | Points |", "|---|---|---|---|---|---|");
    for (const d of deductions) {
      out.push(`| ${d.card} | ${code(d.code)} | ${d.severity} | ${d.evidence ?? "uncataloged"} | ${Math.round(d.ratio * 100)}% | −${d.points} |`);
    }
    out.push("");
  }
  return out;
}

function actionPlan(a: Assessment): string[] {
  const out = ["## Action plan", ""];
  if (a.actionPlan.length === 0) return [...out, "No actionable findings.", ""];
  for (const bucket of ["fix-first", "next", "later"] as const) {
    const items = a.actionPlan.filter((x) => x.bucket === bucket);
    if (items.length === 0) continue;
    out.push(`### ${BUCKET_TITLE[bucket]}`, "");
    for (const x of items) {
      const where = x.scope === "site" ? "site-wide" : x.scope === "site-wide" ? `site-wide (${x.pages} pages)` : `${x.pages} page(s)`;
      const traffic = x.traffic ? `; affected pages had ${x.traffic.clicks} clicks, ${x.traffic.impressions} impressions, ${x.traffic.sessions} sessions` : "";
      out.push(`${x.rank}. **${md(x.title)}** (${code(x.code)}, ${x.severity}, ${where}${traffic})`);
      out.push(`   Fix: ${md(x.fix)}`);
      if (x.rootCauses.length > 0) out.push(`   Root cause: ${x.rootCauses.join(", ")} (see below).`);
    }
    out.push("");
  }
  return out;
}

function rootCauses(a: Assessment): string[] {
  if (a.rootCauses.length === 0) return [];
  const out = ["## Root causes", ""];
  for (const g of a.rootCauses) {
    out.push(`### ${g.id}: ${md(g.label)} (${g.kind}, ${g.codes.map(code).join(", ")})`, "");
    out.push(md(g.cause), "", `**Fix:** ${md(g.fix)}`, "");
    if (g.kind === "site-wide") {
      const ex = g.exceptions ?? [];
      out.push(ex.length === 0 ? "Affects every crawled HTML page." : `Affects every crawled HTML page except these ${ex.length}:`, "");
      for (const u of ex) out.push(`- ${mdUrl(u)}`);
      if (ex.length > 0) out.push("");
    } else {
      out.push(`Affected URLs (${g.urls.length}):`, "", ...urlList(a.origin, g.urls), "");
    }
  }
  return out;
}

function policyPanel(a: Assessment): string[] {
  const p = a.policy;
  const out = ["## AI usage policy (not scored)", ""];
  if (!p.available) {
    out.push("No robots.txt AI policy data in this report (saved by an older version). Re-run the audit to fill the matrix.", "");
  } else {
    out.push("| Vendor | Training | Search | User fetch | Agent |", "|---|---|---|---|---|");
    for (const r of p.rows) {
      const c = (x: typeof r.training) => cell(x.signals.length ? `${x.state} (${x.signals.join("; ")})` : x.state);
      out.push(`| ${cell(r.vendor)} | ${c(r.training)} | ${c(r.search)} | ${c(r.user)} | ${cell(r.agent.state)} |`);
    }
    out.push("");
    if (p.contentSignals) {
      out.push(`Content-Signal: search=${p.contentSignals.search}, ai-train=${p.contentSignals.aiTrain}, ai-input=${p.contentSignals.aiInput}.`, "");
    }
    if (p.contentUsage.length > 0) out.push(`Content-Usage: ${p.contentUsage.map(md).join("; ")}.`, "");
    if (p.usageAiTrainingGroup) out.push("robots.txt has a `User-agent: __usage_ai-training` group.", "");
    if (p.bing) {
      const fmt = (xs: Array<{ value: string; pages: number }>) => (xs.length ? xs.map((x) => `${md(x.value)} (${x.pages} page(s))`).join(", ") : "none");
      out.push(`Bing: ai-training ${fmt(p.bing.aiTraining)}; ai-grounding ${fmt(p.bing.aiGrounding)}; legacy noarchive/nocache ${fmt(p.bing.legacy)}.`, "");
    }
  }
  out.push(`Pages with a snippet opt-out (nosnippet / max-snippet): ${p.snippetOptOutPages}.`, "");
  if (p.snippetOptOutUrls.length > 0) out.push(...urlList(a.origin, p.snippetOptOutUrls), "");
  for (const n of p.notes) out.push(`- ${md(n)}`);
  out.push("");
  out.push("## Agent protocols (inventory, not scored)", "", md(a.scorecards.agent.protocolsCaption), "");
  out.push("| Protocol | State | Evidence | Who uses it | Detail |", "|---|---|---|---|---|");
  for (const row of a.scorecards.agent.protocols) {
    out.push(`| ${cell(row.name)} | ${row.state} | ${row.evidence} | ${cell(row.consumers)} | ${cell(row.detail)} |`);
  }
  out.push("");
  const edge = a.scorecards.agent.edgeProbe;
  out.push(`CDN/WAF response to AI crawler user agents: **${edge.status}**. ${md(edge.detail)}`, "");
  return out;
}

function findingSection(f: Finding, a: Assessment, htmlPages: string[]): string[] {
  const where = f.siteWide ? `site-wide, ${f.urls.length} pages` : f.scope === "site" ? "site-wide" : `${f.urls.length} page(s)`;
  const out = [`### ${code(f.code)} ${md(f.title)}`, "", `Severity: ${f.severity} · ${where} · ${f.count} instance(s) · pillar: ${f.pillar} · evidence: ${f.evidence ?? "uncataloged"}`, ""];
  if (f.why) out.push(`Why it matters: ${md(f.why)}`, "");
  out.push(`Fix: ${md(f.fix)}`, "");
  if (f.platformFix && f.genericFix !== f.fix) out.push(`Generic fix: ${md(f.genericFix)}`, "");
  if (f.sources.length > 0) out.push(`Sources: ${f.sources.map(mdUrl).join(", ")}`, "");
  const ro = a.renderOnly.find((r) => r.code === f.code);
  if (ro) out.push(`**Needs --render:** ${md(ro.detail)}`, "");
  if (f.scope === "site") {
    for (const m of f.messages) out.push(`- ${md(m.message)}${m.count > 1 ? ` (×${m.count})` : ""}`);
    out.push("");
    return out;
  }
  let messages = f.messages;
  if (f.siteWide) {
    const sw = f.siteWide;
    out.push(`"${md(sw.message)}" on all ${sw.htmlPages} crawled HTML pages${sw.exceptions.length ? ` except:` : "."}`, "");
    for (const u of sw.exceptions) out.push(`- ${mdUrl(u)}`);
    if (sw.exceptions.length) out.push("");
    const extras = siteWideExtras(f, htmlPages);
    if (extras.nonHtmlUrls.length > 0) out.push("Also on:", "", ...urlList(a.origin, extras.nonHtmlUrls), "");
    messages = extras.otherMessages;
  }
  if (messages.length <= 3) {
    for (const m of messages) {
      out.push(`"${md(m.message)}" (${m.urls.length} page(s)):`, "", ...urlList(a.origin, m.urls), "");
    }
  } else {
    out.push("| URL | Detail |", "|---|---|");
    const rows = messages.flatMap((m) => m.urls.map((u) => [u, m.message] as const)).sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : x[1] < y[1] ? -1 : 1));
    for (const [u, m] of rows) out.push(`| ${mdUrl(u)} | ${cell(m)} |`);
    out.push("");
  }
  return out;
}

function lighthouseSection(report: SiteReport): string[] {
  const runs = report.lighthouse ?? [];
  if (runs.length === 0) return [];
  const out = [
    "## Lighthouse (lab)",
    "",
    "One simulated mobile load per page; values vary between runs. Field data (`--crux`) is what Google uses. Failing audits are listed with the other findings (codes starting with `LH_`).",
    "",
    "| Page | Performance | Accessibility | Best practices | SEO | LCP | TBT | CLS |",
    "|---|---|---|---|---|---|---|---|",
  ];
  const na = (v: number | null, f: (n: number) => string = String) => (v === null ? "n/a" : f(v));
  for (const r of runs) {
    if (r.error) {
      out.push(`| ${mdUrl(r.requestedUrl)} | error: ${cell(r.error)} | | | | | | |`);
      continue;
    }
    const s = r.scores;
    const m = r.metrics;
    out.push(
      `| ${mdUrl(r.finalUrl)} | ${na(s.performance)} | ${na(s.accessibility)} | ${na(s.bestPractices)} | ${na(s.seo)} | ${na(m.largestContentfulPaintMs, (v) => `${(v / 1000).toFixed(1)} s`)} | ${na(m.totalBlockingTimeMs, (v) => `${Math.round(v)} ms`)} | ${na(m.cumulativeLayoutShift)} |`,
    );
  }
  out.push("");
  for (const r of runs) {
    if (r.error || !r.lcpElement) continue;
    const phases = r.lcpElement.phases
      ? ` (${Object.entries(r.lcpElement.phases).map(([k, v]) => `${md(k)} ${v} ms`).join(", ")})`
      : "";
    out.push(`- LCP element on ${mdUrl(r.finalUrl)}: ${code(r.lcpElement.selector ?? r.lcpElement.snippet ?? "")}${phases}`);
  }
  out.push("");
  return out;
}

function gscInspectionSection(report: SiteReport): string[] {
  const g = report.gscInspection;
  if (!g) return [];
  const out = ["## Google's index status (URL Inspection)", ""];
  out.push(
    `Google Search Console URL Inspection for property ${code(g.property || "none")}: ${g.inspected.length} page(s) inspected, ${g.notInspected.length} not inspected${g.quotaExhausted ? " (daily quota exhausted)" : ""}. Problems are listed with the other findings (codes starting with \`GSC_\`).`,
    "",
  );
  if (g.error) out.push(`Error: ${md(g.error)}`, "");
  if (g.inspected.length > 0) {
    out.push("| Page | Verdict | Coverage | Last crawl | Google canonical | Crawled as |", "|---|---|---|---|---|---|");
    for (const r of g.inspected) {
      const canonical = !r.googleCanonical ? "n/a" : r.googleCanonical === r.url ? "same" : mdUrl(r.googleCanonical);
      out.push(
        `| ${mdUrl(r.url)} | ${cell(r.verdict ?? "n/a")} | ${cell(r.coverageState ?? "n/a")}${r.crawlExplains ? ` (crawl: ${cell(r.crawlExplains)})` : ""} | ${cell(r.lastCrawlTime?.slice(0, 10) ?? "never")} | ${canonical} | ${cell(r.crawledAs ?? "n/a")} |`,
      );
    }
    out.push("");
  }
  if (g.notInspected.length > 0) {
    out.push("Not inspected:", "");
    for (const n of g.notInspected) out.push(`- ${mdUrl(n.url)}: ${md(n.reason)}`);
    out.push("");
  }
  return out;
}

function renderSite(report: SiteReport, a: Assessment, ctx: OutputContext, heading: string, ignored?: IgnoreSummary | null): string[] {
  const htmlPages = htmlPageUrls(report);
  const out = [
    `${heading} SEO audit: ${md(report.startUrl)}`,
    "",
    `Generated ${ctx.generatedAt.slice(0, 10)} by ${md(ctx.tool.name)} ${md(ctx.tool.version)}. ${a.coverage.pagesCrawled} page(s) crawled${a.coverage.rendered ? " with JavaScript rendering" : ""}.`,
    "",
    ...(ignored ? [`> ${md(ignoredLine(ignored, "Ignored by configuration:"))}. These are left out of the scores and findings below.`, ""] : []),
    ...executiveSummary(report, a),
    "",
    ...scorecards(a),
    ...actionPlan(a),
    ...rootCauses(a),
    ...policyPanel(a),
    ...lighthouseSection(report),
    ...gscInspectionSection(report),
    "## What this audit can't see",
    "",
    ...a.blindSpots.map((b) => `- ${md(b)}`),
    "",
  ];
  if (a.render.suggested) {
    out.push(`These pages look client-rendered; re-run with \`--render\` to see their content: ${a.render.candidates.map(mdUrl).join(", ")}`, "");
  }
  if (a.renderOnly.length > 0) {
    out.push("Not checked without `--render`:", "");
    for (const r of a.renderOnly) out.push(`- ${code(r.code)} (needs --render): ${md(r.detail)}`);
    out.push("");
  }
  out.push("## Appendix A: all findings", "");
  if (a.findings.length === 0) out.push("No findings.", "");
  for (const f of a.findings) out.push(...findingSection(f, a, htmlPages));
  out.push(`## Appendix B: crawled pages (${report.pages.length})`, "");
  for (const p of [...report.pages].sort((x, y) => (x.finalUrl < y.finalUrl ? -1 : x.finalUrl > y.finalUrl ? 1 : 0))) {
    out.push(`- ${mdUrl(p.finalUrl)}${p.status !== 200 ? ` (HTTP ${p.status})` : ""}`);
  }
  out.push("");
  return out;
}

export function renderMarkdown(results: SiteResult[], ctx: OutputContext): string {
  const multi = results.length > 1;
  const out: string[] = [];
  if (multi) out.push(`# SEO audit: ${results.length} sites`, "");
  for (const r of results) {
    if (!isOk(r)) {
      out.push(`${multi ? "##" : "#"} SEO audit: ${md(r.url)}`, "", `The site could not be audited: ${md(r.error)}`, "");
      continue;
    }
    out.push(...renderSite(r.report, r.assessment, ctx, multi ? "##" : "#", r.ignored));
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd();
}
