// `--format agent`: the complete audit as plain text with stable line tags,
// written for an LLM to read once and act on. Every finding and every affected
// URL is present; compactness comes from structure (paths relative to ORIGIN,
// URLs grouped by directory, site-wide codes listed by their exceptions), not
// from dropping anything. No timestamps, so two renders of the same report are
// byte-identical.

import { htmlPageUrls, type Assessment, type Finding } from "../assess/index.js";
import { ignoredLine, type IgnoreSummary } from "../cli/ignore.js";
import type { SiteReport } from "../types.js";
import { bucketUrls, isOk, oneLine, quoted, relativeTo, SCHEMA_VERSION, siteWideExtras, yesNo, type OutputContext, type SiteResult } from "./common.js";

export const AGENT_FORMAT_VERSION = "1";

function urlLines(indent: string, tag: string, origin: string, urls: string[]): string[] {
  return bucketUrls(origin, urls).map((b) =>
    b.prefix === ""
      ? `${indent}${tag} [${b.rest.length}]: ${b.rest.join(" ")}`
      : `${indent}${tag} ${b.prefix} [${b.rest.length}]: ${b.rest.map((r) => (r === "" ? "." : r)).join(" ")}`,
  );
}

function legend(): string[] {
  return [
    "# seo-audit agent report. Each line starts with a stable tag; indented lines belong to the block above.",
    "# Paths are relative to ORIGIN. 'URLS <dir> [n]: a b' means ORIGIN<dir>a and ORIGIN<dir>b (every URL is listed); '.' is the directory itself.",
    "# 'SITE_WIDE ... except [n]: ...' means every crawled HTML page in PAGES except the ones listed.",
    "# Findings are computed from the fetched responses; MESSAGE and AT lines carry the observed values, so there is no need to re-fetch pages to confirm them.",
    "# LH_* findings come from Lighthouse (--lighthouse): lab data from one simulated mobile load per page.",
    "# GSC_* findings come from Google Search Console URL Inspection (--gsc-inspect): Google's own index status for that page.",
    "# ACTION lines rank the FINDING blocks (same code); the fix and affected URLs are in the FINDING block. SOURCES ids refer to the SOURCE lines at the end of the site.",
  ];
}

function header(report: SiteReport, a: Assessment, ctx: OutputContext, ignored: IgnoreSummary | null | undefined): string[] {
  const out = [`SITE ${report.startUrl}`, `ORIGIN ${a.origin}`];
  if (a.platform) {
    const also = a.platform.alsoDetected.length > 0 ? ` also=${a.platform.alsoDetected.join(",")}` : "";
    out.push(`PLATFORM ${a.platform.id} confidence=${a.platform.confidence}${also} evidence=${quoted(a.platform.evidence.join("; "))}`);
  } else {
    out.push("PLATFORM unknown (fixes are generic)");
  }
  const c = a.coverage;
  out.push(
    `COVERAGE pages=${c.pagesCrawled} html=${c.htmlPages} max_pages=${c.maxPages ?? "n/a"} cap_reached=${yesNo(c.capReached)}` +
      ` sitemap_urls=${c.sitemapUrls ?? "none"} rendered=${yesNo(c.rendered)}` +
      (report.responseTimes
        ? ` ttfb_median_ms=${report.responseTimes.ttfbMedianMs} ttfb_p90_ms=${report.responseTimes.ttfbP90Ms} html_median_bytes=${report.responseTimes.htmlBytesMedian}`
        : ""),
  );
  for (const n of c.notes) out.push(`COVERAGE_NOTE ${oneLine(n)}`);
  const parity = report.deviceParity;
  out.push(
    parity
      ? `DEVICE crawled_as=${parity.crawledAs} robots_evaluated_for=Googlebot parity_pages=${parity.pages.length} mismatches=${parity.pages.filter((p) => p.severity).length} (Google indexes the mobile version; MOBILE_DESKTOP_MISMATCH lists differences)`
      : "DEVICE parity=not-checked robots_evaluated_for=Googlebot (--no-probes)",
  );
  const edge = a.scorecards.agent.edgeProbe;
  out.push(
    edge.status === "not-checked"
      ? "PROBES ai_user_agents=no (no request identified as an AI crawler)"
      : `PROBES ai_user_agents=yes user_agents=${edge.userAgents.join(",") || "none"} (requests identified as AI crawlers; --probe-ai-user-agents)`,
  );
  if (report.gsc) out.push(`DATA gsc rows=${report.gsc.totalRows} matched=${report.gsc.matchedPages}${report.gsc.truncated ? " truncated=yes" : ""}${report.gsc.error ? ` error=${quoted(report.gsc.error)}` : ""}`);
  if (report.ga4) out.push(`DATA ga4 rows=${report.ga4.totalRows} matched=${report.ga4.matchedPages}${report.ga4.error ? ` error=${quoted(report.ga4.error)}` : ""}`);
  const ai = report.ga4?.aiReferrals;
  if (ai) {
    const sources = Object.entries(ai.bySource).sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1)).map(([k, v]) => `${k}:${v}`).join(",");
    out.push(`DATA ga4_ai_referrals sessions=${ai.sessions}${sources ? ` sources=${sources}` : ""}${ai.error ? ` error=${quoted(ai.error)}` : ""}`);
    for (const p of ai.topPages) out.push(`  AI_REFERRED ${relativeTo(a.origin, p.url)} sessions=${p.sessions}`);
  }
  const sd = report.searchData;
  if (sd) {
    out.push(`SEARCH_DATA crawl_complete=${yesNo(sd.crawlComplete)} uncrawled_with_traffic=${sd.uncrawledWithTraffic.length} fetched=${sd.fetched}`);
    for (const u of sd.uncrawledWithTraffic) {
      out.push(`  UNCRAWLED ${relativeTo(a.origin, u.url)} clicks=${u.clicks} impressions=${u.impressions} sessions=${u.sessions} status=${u.status ?? "not-fetched"}`);
    }
  }
  const res = report.resources;
  if (res) {
    out.push(
      `RESOURCES internal=${res.distinctResources} status_checked=${res.checked} budget=${res.budget} broken=${res.broken.length}` +
        ` blocked_by_robots=${res.blockedByRobots.length} over_2mb=${res.oversized.length}${res.budget === 0 ? " (status not checked: --no-probes)" : ""}`,
    );
  }
  const t = a.totals;
  out.push(
    `TOTALS instances=${t.instances} codes=${t.codes} high=${t.bySeverity.high} medium=${t.bySeverity.medium} low=${t.bySeverity.low} info=${t.bySeverity.info}`,
  );
  if (ignored) out.push(ignoredLine(ignored));
  void ctx;
  return out;
}

function scores(a: Assessment): string[] {
  const { seo, aeo, agent } = a.scorecards;
  const out: string[] = [];
  out.push(`SCORE seo ${seo.score}/100`);
  out.push(`  CAPTION ${seo.caption}`);
  for (const d of seo.deductions) out.push(`  DEDUCT ${d.code} -${d.points} severity=${d.severity} evidence=${d.evidence ?? "uncataloged"} ratio=${d.ratio}`);
  out.push(`SCORE aeo status=${aeo.status} extractability=${aeo.score}/100${aeo.capped ? " capped_by_gate=yes" : ""}`);
  out.push(`  CAPTION ${aeo.caption}`);
  for (const g of aeo.gates) {
    out.push(`  GATE ${g.status} ${g.id} ${quoted(g.label)}${g.codes.length ? ` codes=${g.codes.join(",")}` : ""} detail=${quoted(g.detail)}`);
  }
  for (const d of aeo.deductions) out.push(`  DEDUCT ${d.code} -${d.points} severity=${d.severity} evidence=${d.evidence ?? "uncataloged"} ratio=${d.ratio}`);
  out.push(`SCORE agent_usability ${agent.score}/100`);
  out.push(`  CAPTION ${agent.caption}`);
  for (const d of agent.deductions) out.push(`  DEDUCT ${d.code} -${d.points} severity=${d.severity} evidence=${d.evidence ?? "uncataloged"} ratio=${d.ratio}`);
  const unscored = [...new Set([...seo.unscored, ...aeo.unscored, ...agent.unscored])].sort();
  if (unscored.length > 0) out.push(`UNSCORED practitioner-evidence findings (listed, no points): ${unscored.join(" ")}`);
  return out;
}

function plan(a: Assessment): string[] {
  const out: string[] = [];
  let bucket = "";
  for (const item of a.actionPlan) {
    if (item.bucket !== bucket) {
      bucket = item.bucket;
      out.push(`PLAN ${bucket}`);
    }
    const traffic = item.traffic
      ? ` traffic=clicks:${item.traffic.clicks},impressions:${item.traffic.impressions},sessions:${item.traffic.sessions}`
      : "";
    out.push(
      `ACTION ${item.rank} ${item.code} severity=${item.severity} scope=${item.scope} pages=${item.pages} instances=${item.instances}` +
        ` pillar=${item.pillar} evidence=${item.evidence ?? "uncataloged"} priority=${item.priority}${item.gate ? " gate=yes" : ""}${traffic}`,
    );
    out.push(`  TITLE ${oneLine(item.title)}`);
    if (item.rootCauses.length > 0) out.push(`  ROOT_CAUSES ${item.rootCauses.join(" ")}`);
  }
  if (a.actionPlan.length === 0) out.push("PLAN none (no actionable findings)");
  return out;
}

function rootCauses(a: Assessment): string[] {
  const out: string[] = [];
  for (const g of a.rootCauses) {
    out.push(`ROOT_CAUSE ${g.id} ${g.kind} codes=${g.codes.join(",")} count=${g.count} label=${quoted(g.label)}`);
    out.push(`  CAUSE ${oneLine(g.cause)}`);
    out.push(`  FIX ${oneLine(g.fix)}`);
    if (g.kind === "site-wide") {
      const ex = g.exceptions ?? [];
      out.push(ex.length === 0 ? "  EXCEPT [0]" : `  EXCEPT [${ex.length}]: ${ex.map((u) => relativeTo(a.origin, u)).join(" ")}`);
    } else if (g.kind === "template") {
      // Derivable from the FINDING block; don't repeat the list.
      out.push(`  URLS the ${g.count} ${g.codes[0]} URLs under ${g.label} (listed in FINDING ${g.codes[0]})`);
    } else {
      out.push(...urlLines("  ", "URLS", a.origin, g.urls));
    }
  }
  return out;
}

/** Assigns stable ids (S1, S2, ...) to source URLs in order of first use. */
class SourceTable {
  private ids = new Map<string, string>();
  id(url: string): string {
    let id = this.ids.get(url);
    if (!id) {
      id = `S${this.ids.size + 1}`;
      this.ids.set(url, id);
    }
    return id;
  }
  lines(): string[] {
    return [...this.ids].map(([url, id]) => `SOURCE ${id} ${url}`);
  }
}

function finding(f: Finding, a: Assessment, htmlPages: string[], sources: SourceTable): string[] {
  const scope = f.siteWide ? "site-wide" : f.scope;
  const out = [
    `FINDING ${f.code} severity=${f.severity} scope=${scope} count=${f.count} pages=${f.urls.length} pillar=${f.pillar} evidence=${f.evidence ?? "uncataloged"}`,
    `  TITLE ${oneLine(f.title)}`,
  ];
  if (f.why) out.push(`  WHY ${oneLine(f.why)}`);
  out.push(`  FIX${f.platformFix ? `(${f.platformFix.platform})` : ""} ${oneLine(f.fix)}`);
  if (f.platformFix && f.genericFix !== f.fix) out.push(`  FIX_GENERIC ${oneLine(f.genericFix)}`);
  if (f.sources.length > 0) out.push(`  SOURCES ${f.sources.map((u) => sources.id(u)).join(" ")}`);
  const ro = a.renderOnly.find((r) => r.code === f.code);
  if (ro) out.push(`  NEEDS_RENDER ${oneLine(ro.detail)}`);

  if (f.scope === "site") {
    for (const m of f.messages) out.push(`  MESSAGE${m.count > 1 ? ` x${m.count}` : ""} ${quoted(m.message)}`);
    return out;
  }

  let messages = f.messages;
  if (f.siteWide) {
    const sw = f.siteWide;
    out.push(`  MESSAGE x${sw.affectedHtmlPages} ${quoted(sw.message)}`);
    out.push(
      sw.exceptions.length === 0
        ? `  SITE_WIDE all ${sw.htmlPages} HTML pages`
        : `  SITE_WIDE all ${sw.htmlPages} HTML pages except [${sw.exceptions.length}]: ${sw.exceptions.map((u) => relativeTo(a.origin, u)).join(" ")}`,
    );
    const extras = siteWideExtras(f, htmlPages);
    if (extras.nonHtmlUrls.length > 0) out.push(...urlLines("  ", "ALSO", a.origin, extras.nonHtmlUrls));
    messages = extras.otherMessages;
  }

  // Few distinct messages: message + URL list. Many: one line per instance.
  if (messages.length <= 3) {
    for (const m of messages) {
      out.push(`  MESSAGE x${m.count} ${quoted(m.message)}`);
      out.push(...urlLines("    ", "URLS", a.origin, m.urls));
    }
  } else {
    const rows = messages
      .flatMap((m) => m.urls.map((u) => ({ path: relativeTo(a.origin, u), message: m.message })))
      .sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : x.message < y.message ? -1 : x.message > y.message ? 1 : 0));
    for (const r of rows) out.push(`  AT ${r.path} ${quoted(r.message)}`);
  }
  return out;
}

function pagesBlock(report: SiteReport, a: Assessment): string[] {
  const out = [`PAGES ${report.pages.length}`];
  out.push(...urlLines("  ", "URLS", a.origin, report.pages.map((p) => p.finalUrl)));
  const odd = report.pages.filter((p) => p.status !== 200 || p.url !== p.finalUrl);
  for (const p of [...odd].sort((x, y) => (x.finalUrl < y.finalUrl ? -1 : 1))) {
    const from = p.url !== p.finalUrl ? ` requested=${relativeTo(a.origin, p.url)}` : "";
    out.push(`  STATUS ${relativeTo(a.origin, p.finalUrl)} ${p.status}${from}`);
  }
  return out;
}

function lighthouseBlock(report: SiteReport, a: Assessment): string[] {
  const runs = report.lighthouse ?? [];
  if (runs.length === 0) return [];
  const first = runs.find((r) => !r.error);
  const out = [
    `LIGHTHOUSE pages=${runs.length} form_factor=${first?.formFactor ?? "unknown"} version=${first?.lighthouseVersion ?? "unknown"}` +
      " (lab data from one simulated load per page; values vary between runs; failing audits are LH_* FINDING blocks)",
  ];
  for (const r of runs) {
    const path = relativeTo(a.origin, r.finalUrl);
    if (r.error) {
      out.push(`  LH_PAGE ${path} error=${quoted(r.error)}`);
      continue;
    }
    const s = r.scores;
    const ms = (v: number | null) => (v === null ? "n/a" : String(Math.round(v)));
    const m = {
      largestContentfulPaintMs: ms(r.metrics.largestContentfulPaintMs),
      firstContentfulPaintMs: ms(r.metrics.firstContentfulPaintMs),
      totalBlockingTimeMs: ms(r.metrics.totalBlockingTimeMs),
      speedIndexMs: ms(r.metrics.speedIndexMs),
      cumulativeLayoutShift: r.metrics.cumulativeLayoutShift,
    };
    out.push(
      `  LH_PAGE ${path} performance=${s.performance ?? "n/a"} accessibility=${s.accessibility ?? "n/a"} best_practices=${s.bestPractices ?? "n/a"} seo=${s.seo ?? "n/a"}` +
        ` lcp_ms=${m.largestContentfulPaintMs ?? "n/a"} fcp_ms=${m.firstContentfulPaintMs ?? "n/a"} tbt_ms=${m.totalBlockingTimeMs ?? "n/a"} cls=${m.cumulativeLayoutShift ?? "n/a"} si_ms=${m.speedIndexMs ?? "n/a"}`,
    );
    if (r.lcpElement) {
      const phases = r.lcpElement.phases ? ` phases=${quoted(Object.entries(r.lcpElement.phases).map(([k, v]) => `${k}:${v}`).join(","))}` : "";
      out.push(`    LCP_ELEMENT ${quoted(r.lcpElement.selector ?? r.lcpElement.snippet ?? "")}${r.lcpElement.label ? ` label=${quoted(r.lcpElement.label)}` : ""}${phases}`);
    }
    const failing = r.audits ?? [];
    for (const cat of ["performance", "accessibility", "best-practices", "seo"] as const) {
      const ids = failing.filter((x) => x.category === cat).map((x) => x.id);
      if (ids.length > 0) out.push(`    FAILED ${cat} [${ids.length}]: ${ids.join(" ")}`);
    }
  }
  return out;
}

function gscInspectionBlock(report: SiteReport, a: Assessment): string[] {
  const g = report.gscInspection;
  if (!g) return [];
  const out = [
    `GSC_INSPECTION property=${g.property || "none"} inspected=${g.inspected.length} not_inspected=${g.notInspected.length} max_pages=${g.maxPages}` +
      ` quota_exhausted=${yesNo(g.quotaExhausted)}${g.error ? ` error=${quoted(g.error)}` : ""}` +
      " (Google's own index status; problems are GSC_* FINDING blocks)",
  ];
  const na = (v: string | null) => v ?? "n/a";
  for (const r of g.inspected) {
    const rich = r.richResults
      ? ` rich_results=${na(r.richResults.verdict)}:${r.richResults.items.map((i) => i.type).filter((t, i, all) => all.indexOf(t) === i).join(",") || "none"}`
      : "";
    out.push(
      `  GSC_PAGE ${relativeTo(a.origin, r.url)} verdict=${na(r.verdict)} coverage=${quoted(r.coverageState ?? "n/a")} fetch=${na(r.pageFetchState)}` +
        ` google_canonical=${r.googleCanonical ? relativeTo(a.origin, r.googleCanonical) : "n/a"}` +
        ` user_canonical=${r.userCanonical ? relativeTo(a.origin, r.userCanonical) : "n/a"}` +
        ` crawled_as=${na(r.crawledAs)} last_crawl=${na(r.lastCrawlTime)}${rich}` +
        (r.crawlExplains ? ` crawl_explains=${quoted(r.crawlExplains)}` : ""),
    );
  }
  for (const n of g.notInspected) out.push(`  GSC_NOT_INSPECTED ${relativeTo(a.origin, n.url)} reason=${quoted(n.reason)}`);
  return out;
}

function policy(a: Assessment): string[] {
  const p = a.policy;
  const out: string[] = [];
  out.push(`POLICY available=${yesNo(p.available)} snippet_optout_pages=${p.snippetOptOutPages} (unscored)`);
  for (const r of p.rows) {
    out.push(
      `  VENDOR ${quoted(r.vendor)} training=${quoted(r.training.state)} search=${quoted(r.search.state)} user=${quoted(r.user.state)} agent=${quoted(r.agent.state)}`,
    );
    for (const [col, c] of [["training", r.training], ["search", r.search], ["user", r.user]] as const) {
      for (const s of c.signals) out.push(`    SIGNAL ${col} ${oneLine(s)}`);
    }
  }
  if (p.contentSignals) {
    out.push(`  CONTENT_SIGNAL search=${p.contentSignals.search} ai-train=${p.contentSignals.aiTrain} ai-input=${p.contentSignals.aiInput}`);
  }
  for (const u of p.contentUsage) out.push(`  CONTENT_USAGE ${oneLine(u)}`);
  if (p.usageAiTrainingGroup) out.push("  USAGE_AI_TRAINING_GROUP yes (robots.txt has a User-agent: __usage_ai-training group)");
  if (p.bing) {
    const fmt = (xs: Array<{ value: string; pages: number }>) => (xs.length ? xs.map((x) => `${x.value}:${x.pages}`).join(",") : "none");
    out.push(`  BING ai-training=${fmt(p.bing.aiTraining)} ai-grounding=${fmt(p.bing.aiGrounding)} legacy=${fmt(p.bing.legacy)} (value:pages)`);
  }
  if (p.snippetOptOutUrls.length > 0) out.push(...urlLines("  ", "NOSNIPPET", a.origin, p.snippetOptOutUrls));
  for (const n of p.notes) out.push(`  NOTE ${oneLine(n)}`);
  out.push(`PROTOCOLS ${a.scorecards.agent.protocolsCaption}`);
  for (const row of a.scorecards.agent.protocols) {
    out.push(
      `  PROTOCOL ${row.id} state=${row.state} evidence=${row.evidence} name=${quoted(row.name)} detail=${quoted(row.detail)} consumers=${quoted(row.consumers)}`,
    );
  }
  const edge = a.scorecards.agent.edgeProbe;
  out.push(`  EDGE_PROBE ${edge.status} detail=${quoted(edge.detail)}`);
  return out;
}

function renderSite(report: SiteReport, a: Assessment, ctx: OutputContext, ignored?: IgnoreSummary | null): string[] {
  const htmlPages = htmlPageUrls(report);
  const out: string[] = [];
  out.push(...header(report, a, ctx, ignored), "");
  out.push(...scores(a), "");
  out.push(...plan(a), "");
  if (a.rootCauses.length > 0) out.push(...rootCauses(a), "");
  const sources = new SourceTable();
  for (const f of a.findings) out.push(...finding(f, a, htmlPages, sources));
  if (a.findings.length > 0) out.push("");
  out.push(...pagesBlock(report, a), "");
  const lh = lighthouseBlock(report, a);
  if (lh.length > 0) out.push(...lh, "");
  const gi = gscInspectionBlock(report, a);
  if (gi.length > 0) out.push(...gi, "");
  out.push(...policy(a), "");
  out.push(
    `RENDER suggested=${yesNo(a.render.suggested)} rendered=${yesNo(a.render.rendered)} candidates=${a.render.candidates.length}` +
      (a.render.candidates.length > 0 ? `: ${a.render.candidates.map((u) => relativeTo(a.origin, u)).join(" ")}` : ""),
  );
  for (const r of a.renderOnly) out.push(`NEEDS_RENDER ${r.code} coverage=${r.coverage} ${quoted(r.detail)}`);
  for (const b of a.blindSpots) out.push(`CANT_SEE ${oneLine(b)}`);
  for (const n of a.nextCommands) out.push(`NEXT ${n}`);
  const sourceLines = sources.lines();
  if (sourceLines.length > 0) out.push("", ...sourceLines);
  return out;
}

export function renderAgent(results: SiteResult[], ctx: OutputContext): string {
  const out: string[] = [
    ...legend(),
    `TOOL ${ctx.tool.name} ${ctx.tool.version} schema=${SCHEMA_VERSION} format=agent/${AGENT_FORMAT_VERSION} sites=${results.length}`,
    "EXIT_CODES 0=ok 1=--fail-on tripped 2=usage error 3=runtime error",
    "",
  ];
  for (const r of results) {
    if (!isOk(r)) {
      out.push(`SITE ${r.url}`, `ERROR ${oneLine(r.error)}`, "END_SITE", "");
      continue;
    }
    out.push(...renderSite(r.report, r.assessment, ctx, r.ignored), "END_SITE", "");
  }
  out.push("END");
  return out.join("\n");
}
