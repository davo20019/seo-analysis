// One page of a saved crawl, in full: status, head tags, content, links,
// every issue with its message and fix, and any GSC / GA4 / Lighthouse / URL
// Inspection data for it. Read-only (MCP get_page); nothing is fetched.

import { compareStrings, SEVERITY_RANK } from "../assess/collect.js";
import { getIssueDefinition } from "../issues/catalog.js";
import { oneLine, quoted, relativeTo } from "../output/common.js";
import type { GscUrlInspection, LighthouseReport, PageReport, Severity, SiteReport } from "../types.js";

export interface PageDetail {
  site: string;
  url: string;
  finalUrl: string;
  status: number;
  contentType: string | null;
  redirectChain: PageReport["redirectChain"];
  title: string | null;
  titleLength: number;
  metaDescription: string | null;
  metaDescriptionLength: number;
  canonical: string | null;
  robotsMeta: string | null;
  robotsDirectives: NonNullable<PageReport["checks"]["robotsDirectives"]>;
  htmlLang: string | null;
  h1s: string[];
  wordCount: number;
  mainWordCount: number | null;
  schemaTypes: string[];
  imagesTotal: number;
  imagesMissingAlt: number;
  links: { internalOut: number; externalOut: number; internalIn: number; inSitemap: boolean; pageRank: number | null };
  hreflang: PageReport["checks"]["hreflang"];
  issues: Array<{ code: string; severity: Severity; title: string; message: string; fix: string; pillar: string | null }>;
  gsc: NonNullable<PageReport["metrics"]>["gsc"] | null;
  ga4: NonNullable<PageReport["metrics"]>["ga4"] | null;
  lighthouse: LighthouseReport | null;
  gscInspection: GscUrlInspection | null;
}

function key(url: string): string {
  try {
    const u = new URL(url);
    u.hash = "";
    const s = u.toString();
    return s.endsWith("/") ? s.slice(0, -1) : s;
  } catch {
    return url;
  }
}

/** Find a page by absolute URL (requested or final, trailing slash ignored) or by path. */
export function findPage(report: SiteReport, pageUrl: string): PageReport | null {
  const pages = report.pages ?? [];
  const exact = pages.find((p) => p.finalUrl === pageUrl || p.url === pageUrl);
  if (exact) return exact;
  const k = key(pageUrl);
  const loose = pages.find((p) => key(p.finalUrl) === k || key(p.url) === k);
  if (loose) return loose;
  if (!pageUrl.startsWith("/")) return null;
  // A path: the start URL's origin first, then any crawled origin (the site
  // often redirects to its www twin or another scheme).
  const origins: string[] = [];
  for (const u of [report.startUrl, ...pages.flatMap((p) => [p.finalUrl, p.url])]) {
    try {
      const o = new URL(u).origin;
      if (!origins.includes(o)) origins.push(o);
    } catch {
      // skip
    }
  }
  for (const origin of origins) {
    const k2 = key(`${origin}${pageUrl}`);
    const hit = pages.find((p) => key(p.finalUrl) === k2 || key(p.url) === k2);
    if (hit) return hit;
  }
  return null;
}

/** Up to `n` crawled URLs that contain `needle`, for a helpful not-found error. */
export function similarPages(report: SiteReport, needle: string, n = 5): string[] {
  let path = needle;
  try {
    path = new URL(needle).pathname;
  } catch {
    // a path or substring already
  }
  const trimmed = path.replace(/\/+$/, "");
  return (report.pages ?? [])
    .map((p) => p.finalUrl)
    .filter((u) => trimmed !== "" && u.includes(trimmed))
    .sort(compareStrings)
    .slice(0, n);
}

export function pageDetail(report: SiteReport, page: PageReport): PageDetail {
  const c = page.checks;
  const lighthouse =
    (report.lighthouse ?? []).find((l) => key(l.finalUrl) === key(page.finalUrl) || key(l.requestedUrl) === key(page.finalUrl) || key(l.requestedUrl) === key(page.url)) ??
    null;
  const gscInspection = report.gscInspection?.inspected.find((i) => key(i.url) === key(page.finalUrl) || key(i.url) === key(page.url)) ?? null;
  const issues = [...(page.issues ?? [])]
    .map((i) => {
      const def = getIssueDefinition(i.code);
      return { code: i.code, severity: i.severity, title: def?.title ?? i.code, message: i.message, fix: def?.fix ?? i.recommendation, pillar: def?.pillar ?? null };
    })
    .sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || compareStrings(a.code, b.code) || compareStrings(a.message, b.message));
  return {
    site: report.startUrl,
    url: page.url,
    finalUrl: page.finalUrl,
    status: page.status,
    contentType: page.contentType,
    redirectChain: page.redirectChain ?? [],
    title: c?.title ?? null,
    titleLength: c?.titleLength ?? 0,
    metaDescription: c?.metaDescription ?? null,
    metaDescriptionLength: c?.metaDescriptionLength ?? 0,
    canonical: c?.canonical ?? null,
    robotsMeta: c?.robotsMeta ?? null,
    robotsDirectives: c?.robotsDirectives ?? [],
    htmlLang: c?.htmlLang ?? null,
    h1s: c?.h1s ?? [],
    wordCount: c?.wordCount ?? 0,
    mainWordCount: c?.mainWordCount ?? null,
    schemaTypes: c?.schemaTypes ?? [],
    imagesTotal: c?.imagesTotal ?? 0,
    imagesMissingAlt: c?.imagesMissingAlt ?? 0,
    links: {
      internalOut: c?.internalLinks ?? 0,
      externalOut: c?.externalLinks ?? 0,
      internalIn: c?.incomingInternalLinks ?? 0,
      inSitemap: c?.inSitemap ?? false,
      pageRank: page.linkGraph?.pageRank ?? null,
    },
    hreflang: c?.hreflang ?? [],
    issues,
    gsc: page.metrics?.gsc ?? null,
    ga4: page.metrics?.ga4 ?? null,
    lighthouse,
    gscInspection,
  };
}

function q(s: string | null): string {
  return s === null ? "none" : quoted(s);
}

/** Line-tagged text, same conventions as `--format agent`. */
export function renderPageAgent(d: PageDetail): string {
  const origin = (() => {
    try {
      return new URL(d.site).origin;
    } catch {
      return "";
    }
  })();
  const out = [`PAGE ${d.finalUrl}`, `  SITE ${d.site}`];
  if (d.url !== d.finalUrl) out.push(`  REQUESTED ${d.url}`);
  out.push(`  STATUS ${d.status} content_type=${d.contentType ?? "none"}`);
  for (const h of d.redirectChain) out.push(`  REDIRECT ${h.status} ${relativeTo(origin, h.fromUrl)} -> ${relativeTo(origin, h.toUrl)}`);
  out.push(`  TITLE ${q(d.title)} length=${d.titleLength}`);
  out.push(`  DESCRIPTION ${q(d.metaDescription)} length=${d.metaDescriptionLength}`);
  out.push(`  CANONICAL ${d.canonical ?? "none"}`);
  out.push(`  ROBOTS meta=${q(d.robotsMeta)}`);
  for (const g of d.robotsDirectives) {
    const dirs = Object.entries(g.directives)
      .map(([k, v]) => (v === true ? k : `${k}:${v}`))
      .join(",");
    out.push(`    DIRECTIVES source=${g.source} agent=${g.agent} ${dirs || "none"}`);
  }
  out.push(`  LANG ${d.htmlLang ?? "none"}`);
  out.push(`  H1 [${d.h1s.length}]${d.h1s.length ? `: ${d.h1s.map(quoted).join(" ")}` : ""}`);
  out.push(`  WORDS total=${d.wordCount}${d.mainWordCount !== null ? ` main=${d.mainWordCount}` : ""}`);
  out.push(`  SCHEMA ${d.schemaTypes.length ? d.schemaTypes.join(",") : "none"}`);
  out.push(`  IMAGES total=${d.imagesTotal} missing_alt=${d.imagesMissingAlt}`);
  const l = d.links;
  out.push(
    `  LINKS internal_out=${l.internalOut} external_out=${l.externalOut} internal_in=${l.internalIn} in_sitemap=${l.inSitemap ? "yes" : "no"}${l.pageRank !== null ? ` pagerank=${l.pageRank}` : ""}`,
  );
  if (d.hreflang.length) out.push(`  HREFLANG ${d.hreflang.map((h) => `${h.lang}=${relativeTo(origin, h.url)}`).join(" ")}`);
  out.push(`  ISSUES count=${d.issues.length}`);
  for (const i of d.issues) {
    out.push(`    ISSUE ${i.code} severity=${i.severity}${i.pillar ? ` pillar=${i.pillar}` : ""} ${quoted(i.message)}`);
    out.push(`      FIX ${oneLine(i.fix)}`);
  }
  if (d.gsc) out.push(`  GSC clicks=${d.gsc.clicks} impressions=${d.gsc.impressions} ctr=${d.gsc.ctr} position=${d.gsc.position}`);
  if (d.ga4) out.push(`  GA4 sessions=${d.ga4.sessions} views=${d.ga4.screenPageViews} users=${d.ga4.totalUsers} engagement_rate=${d.ga4.engagementRate}`);
  const lh = d.lighthouse;
  if (lh) {
    if (lh.error) out.push(`  LH_PAGE error=${quoted(lh.error)}`);
    else {
      const s = lh.scores;
      const m = lh.metrics;
      out.push(
        `  LH_PAGE performance=${s.performance ?? "n/a"} accessibility=${s.accessibility ?? "n/a"} best_practices=${s.bestPractices ?? "n/a"} seo=${s.seo ?? "n/a"}` +
          ` lcp_ms=${m.largestContentfulPaintMs ?? "n/a"} cls=${m.cumulativeLayoutShift ?? "n/a"} tbt_ms=${m.totalBlockingTimeMs ?? "n/a"} failing_audits=${lh.audits?.length ?? 0}`,
      );
    }
  }
  const gi = d.gscInspection;
  if (gi) {
    out.push(
      `  GSC_INSPECTION verdict=${gi.verdict ?? "n/a"} coverage=${q(gi.coverageState)} indexing=${gi.indexingState ?? "n/a"} fetch=${gi.pageFetchState ?? "n/a"}` +
        ` google_canonical=${gi.googleCanonical ?? "none"} last_crawl=${gi.lastCrawlTime ?? "never"}`,
    );
  }
  out.push("END");
  return out.join("\n");
}
