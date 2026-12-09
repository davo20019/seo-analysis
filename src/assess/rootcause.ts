import type { SiteReport } from "../types.js";
import { compareStrings } from "./collect.js";
import { headerPlace, isHeaderCode, templatePlace, type StackHint } from "./hints.js";
import type { Finding, RootCauseGroup } from "./types.js";
import { commonPattern, segments, underPattern } from "./urls.js";

const TEMPLATE_MIN_PAGES = 3;
const TEMPLATE_MIN_SHARE = 0.5;
const SAME_VALUE_MIN_PAGES = 2;
const TITLE_SEPARATORS = [" | ", " - ", " – ", " — ", " · ", " :: ", " » "];
const TITLE_CODES = ["TITLE_TOO_LONG", "TITLE_DUPLICATE_SITEWIDE"];

type Draft = Omit<RootCauseGroup, "id">;

function quote(s: string, max = 80): string {
  const t = s.length > max ? `${s.slice(0, max - 1)}…` : s;
  return `"${t}"`;
}

function stripPeriod(s: string): string {
  return s.replace(/[.\s]+$/, "");
}

function siteWideGroup(f: Finding, stack: StackHint): Draft {
  const sw = f.siteWide!;
  const header = isHeaderCode(f.code);
  const share = `${sw.affectedHtmlPages} of ${sw.htmlPages} crawled HTML pages`;
  const cause = header
    ? `${f.code} fires on ${share} with the same message (${quote(sw.message)}). The header is set on all responses, so this is one server/CDN/framework setting, not ${sw.affectedHtmlPages} separate problems.`
    : `${f.code} fires on ${share} with the same message (${quote(sw.message)}). It comes from the shared template or a site-wide setting, not from individual pages.`;
  const where = header ? headerPlace(stack) : templatePlace(stack);
  const fix = header
    ? `Fix once at the server/CDN/framework config: ${where}. ${f.fix}`
    : `Fix once in ${where}. ${f.fix}`;
  return {
    kind: "site-wide",
    codes: [f.code],
    label: "all pages",
    cause,
    fix,
    // Affected = every crawled HTML page except `exceptions`; the full list stays on the finding.
    urls: [],
    count: sw.affectedHtmlPages,
    exceptions: sw.exceptions,
  };
}

function templateGroups(f: Finding, htmlPages: string[], stack: StackHint): Draft[] {
  if (f.scope !== "page" || f.siteWide || f.urls.length < TEMPLATE_MIN_PAGES) return [];
  const byFirst = new Map<string, string[]>();
  for (const u of f.urls) {
    const segs = segments(u);
    if (segs.length < 2) continue;
    const list = byFirst.get(segs[0]) ?? [];
    list.push(u);
    byFirst.set(segs[0], list);
  }
  const out: Draft[] = [];
  for (const [, urls] of [...byFirst.entries()].sort((a, b) => compareStrings(a[0], b[0]))) {
    if (urls.length < TEMPLATE_MIN_PAGES) continue;
    const pattern = commonPattern(urls);
    if (!pattern) continue;
    const total = htmlPages.filter((u) => underPattern(u, pattern)).length;
    if (total === 0 || urls.length / total < TEMPLATE_MIN_SHARE) continue;
    out.push({
      kind: "template",
      codes: [f.code],
      label: pattern,
      cause: `${urls.length} of ${total} crawled pages under ${pattern} have ${f.code} (${stripPeriod(f.title)}). They likely share the ${pattern} template.`,
      fix: `Fix it once in the template that renders ${pattern} (${templatePlace(stack)}). ${f.fix}`,
      urls: [...urls].sort(compareStrings),
      count: urls.length,
    });
  }
  return out;
}

const URL_IN_TEXT = /https?:\/\/[^\s"'<>)\]]+/;
const QUOTED = /["“']([^"”']{3,200})["”']/;

/** Same code + same referenced value (a link target, a quoted string) on several pages. */
function sameValueGroups(f: Finding): Draft[] {
  if (f.scope !== "page" || f.siteWide || TITLE_CODES.includes(f.code) || f.code === "META_DESCRIPTION_DUPLICATE_SITEWIDE") {
    return [];
  }
  const byValue = new Map<string, Set<string>>();
  for (const m of f.messages) {
    const value = (URL_IN_TEXT.exec(m.message)?.[0] ?? QUOTED.exec(m.message)?.[1] ?? "").replace(/[.,;:]+$/, "");
    if (!value) continue;
    const set = byValue.get(value) ?? new Set<string>();
    for (const u of m.urls) if (u !== value) set.add(u);
    byValue.set(value, set);
  }
  const out: Draft[] = [];
  for (const [value, set] of [...byValue.entries()].sort((a, b) => compareStrings(a[0], b[0]))) {
    if (set.size < SAME_VALUE_MIN_PAGES) continue;
    const urls = [...set].sort(compareStrings);
    out.push({
      kind: "same-value",
      codes: [f.code],
      label: value,
      cause: `${urls.length} pages report ${f.code} for the same value: ${quote(value, 120)}. One change at the source fixes all of them.`,
      fix: f.fix,
      urls,
      count: urls.length,
    });
  }
  return out;
}

function duplicateValueGroups(report: SiteReport, findings: Finding[]): Draft[] {
  const out: Draft[] = [];
  const has = (code: string) => findings.some((f) => f.code === code);
  const add = (code: string, what: string, groups: SiteReport["summary"]["duplicateTitles"] | undefined, fix: string) => {
    for (const g of [...(groups ?? [])].sort((a, b) => b.count - a.count || compareStrings(a.value, b.value))) {
      if (g.urls.length < SAME_VALUE_MIN_PAGES) continue;
      out.push({
        kind: "same-value",
        codes: has(code) ? [code] : [],
        label: g.value,
        cause: `${g.urls.length} pages share the ${what} ${quote(g.value)}.`,
        fix,
        urls: [...g.urls].sort(compareStrings),
        count: g.urls.length,
      });
    }
  };
  add("TITLE_DUPLICATE_SITEWIDE", "title", report.summary?.duplicateTitles, "Give each page a title that describes its own content.");
  add(
    "META_DESCRIPTION_DUPLICATE_SITEWIDE",
    "meta description",
    report.summary?.duplicateMetaDescriptions,
    "Write a description per page, or leave it empty so search engines build the snippet from the page.",
  );
  return out.filter((d) => d.codes.length > 0);
}

/** A title suffix (" | Brand") shared by pages that are flagged for title problems. */
function titleSuffixGroups(report: SiteReport, findings: Finding[], stack: StackHint): Draft[] {
  const flagged = new Map<string, Set<string>>();
  for (const code of TITLE_CODES) {
    const f = findings.find((x) => x.code === code);
    if (f) flagged.set(code, new Set(f.urls));
  }
  if (flagged.size === 0) return [];

  const bySuffix = new Map<string, string[]>();
  for (const p of report.pages ?? []) {
    const title = p.checks?.title;
    if (!title) continue;
    let best = -1;
    let sep = "";
    for (const s of TITLE_SEPARATORS) {
      const i = title.lastIndexOf(s);
      if (i > best) {
        best = i;
        sep = s;
      }
    }
    if (best <= 0) continue;
    const suffix = title.slice(best);
    if (suffix.length - sep.length < 2) continue;
    const list = bySuffix.get(suffix) ?? [];
    list.push(p.finalUrl);
    bySuffix.set(suffix, list);
  }

  const out: Draft[] = [];
  for (const [suffix, pages] of [...bySuffix.entries()].sort((a, b) => compareStrings(a[0], b[0]))) {
    if (pages.length < 3) continue;
    const codes = [...flagged.keys()].filter((c) => pages.some((u) => flagged.get(c)!.has(u)));
    if (codes.length === 0) continue;
    const urls = [...new Set(pages.filter((u) => codes.some((c) => flagged.get(c)!.has(u))))].sort(compareStrings);
    if (urls.length < 3) continue;
    out.push({
      kind: "same-value",
      codes,
      label: suffix.trim(),
      cause: `${pages.length} page titles end with the same suffix ${quote(suffix)} (${suffix.length} characters); ${urls.length} of them are flagged for ${codes.join(", ")}.`,
      fix: `Shorten or drop the shared suffix in the title template (${templatePlace(stack)}), so the page-specific part fits.`,
      urls,
      count: urls.length,
    });
  }
  return out;
}

export function buildRootCauses(
  report: SiteReport,
  findings: Finding[],
  htmlPages: string[],
  stack: StackHint,
): RootCauseGroup[] {
  const drafts: Draft[] = [];
  for (const f of findings) if (f.siteWide) drafts.push(siteWideGroup(f, stack));
  for (const f of findings) drafts.push(...templateGroups(f, htmlPages, stack));
  drafts.push(...titleSuffixGroups(report, findings, stack));
  drafts.push(...duplicateValueGroups(report, findings));
  for (const f of findings) drafts.push(...sameValueGroups(f));

  const kindOrder = { "site-wide": 0, template: 1, "same-value": 2 } as const;
  drafts.sort(
    (a, b) =>
      kindOrder[a.kind] - kindOrder[b.kind] ||
      b.count - a.count ||
      compareStrings(a.codes.join(","), b.codes.join(",")) ||
      compareStrings(a.label, b.label),
  );
  return drafts.map((d, i) => ({ id: `RC${i + 1}`, ...d }));
}
