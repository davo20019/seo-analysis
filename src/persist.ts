import { configDir } from "./config-dir.js";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { mkdir, readdir, readFile, writeFile, stat } from "node:fs/promises";
import type { SiteReport } from "./types.js";

/**
 * The one place that decides where crawls are saved. SEO_AUDIT_CRAWLS_DIR
 * overrides it (tests, CI). Everything else must call this.
 */
export function crawlsDir(): string {
  const override = process.env.SEO_AUDIT_CRAWLS_DIR;
  if (override && override.trim().length > 0) return override;
  return join(configDir(), "crawls");
}

/** @deprecated Use crawlsDir(). */
export const resolveCrawlsDir = crawlsDir;

export function hostKeyFromUrl(url: string): string {
  const parsed = new URL(url);
  let host = parsed.hostname.toLowerCase();
  if (host.startsWith("www.")) host = host.slice(4);

  const port = parsed.port;
  const isDefaultPort =
    port === "" ||
    (parsed.protocol === "http:" && port === "80") ||
    (parsed.protocol === "https:" && port === "443");

  return isDefaultPort ? host : `${host}_${port}`;
}

/**
 * Normalize a start URL for crawl identity: host key (lowercase, no leading
 * www., no default port) + path without trailing slash + query. Scheme and
 * fragment are ignored (http→https redirects crawl the same site).
 */
export function normalizeStartUrl(url: string): string {
  const parsed = new URL(url);
  let path = parsed.pathname;
  if (path !== "/" && path.endsWith("/")) path = path.replace(/\/+$/, "");
  return `${hostKeyFromUrl(url)}${path}${parsed.search}`;
}

/** Crawl options that change which pages get crawled. Saved with every persisted crawl. */
export interface CrawlScopeOptions {
  includePathPatterns?: string[];
  excludePathPatterns?: string[];
  /** null when --full-sitemap removes the page cap. */
  maxPages?: number | null;
  fullSitemap?: boolean;
  sampleSitemap?: boolean;
  seedSitemap?: boolean;
  render?: boolean;
  /** --urls-file: the exact URL list (a list-mode crawl only compares with the same list). */
  urlList?: string[];
}

export interface CrawlScope {
  /** normalizeStartUrl() of the report's start URL. */
  startUrl: string;
  includePathPatterns: string[];
  excludePathPatterns: string[];
  maxPages: number | null;
  fullSitemap: boolean;
  sampleSitemap: boolean;
  seedSitemap: boolean;
  render: boolean;
  /** Present only for --urls-file crawls: the sorted URL list. */
  urlList?: string[];
}

export function buildCrawlScope(startUrl: string, opts: CrawlScopeOptions = {}): CrawlScope {
  const fullSitemap = opts.fullSitemap ?? false;
  return {
    startUrl: normalizeStartUrl(startUrl),
    includePathPatterns: [...(opts.includePathPatterns ?? [])].sort(),
    excludePathPatterns: [...(opts.excludePathPatterns ?? [])].sort(),
    maxPages: fullSitemap ? null : (opts.maxPages ?? null),
    fullSitemap,
    sampleSitemap: opts.sampleSitemap ?? false,
    seedSitemap: opts.seedSitemap ?? true,
    render: opts.render ?? false,
    ...(opts.urlList && opts.urlList.length > 0 ? { urlList: [...new Set(opts.urlList)].sort() } : {}),
  };
}

function shortHash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 8);
}

/**
 * `<urlHash>-<scopeHash>`: 8 hex chars for the normalized start URL, 8 for
 * the remaining scope options. Crawls only compare against crawls with the
 * same key.
 */
export function crawlScopeKey(scope: CrawlScope): string {
  const { startUrl, ...rest } = scope;
  return `${shortHash(startUrl)}-${shortHash(JSON.stringify(rest))}`;
}

function urlHashOf(scopeKey: string): string {
  return scopeKey.split("-")[0] ?? "";
}

/** Fields of a scope that differ between two crawls (empty when the same). */
export function diffCrawlScopes(a: CrawlScope, b: CrawlScope): string[] {
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])] as Array<keyof CrawlScope>;
  return keys.filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
}

/** On-disk shape: the SiteReport plus the scope it was crawled with. */
export type PersistedCrawl = SiteReport & { crawlScope?: CrawlScope };

export interface PersistResult {
  path: string;
  isFirstForHost: boolean;
  /** Newest earlier crawl with the same start URL and scope, or null. */
  previousPath: string | null;
  scopeKey: string;
}

export interface PersistOptions {
  now?: () => Date;
  /** Scope-affecting crawl options; defaults describe a plain `seo-audit <url>` run. */
  scope?: CrawlScopeOptions;
}

export async function persistCrawl(
  report: SiteReport,
  opts: PersistOptions = {},
): Promise<PersistResult> {
  const host = hostKeyFromUrl(report.startUrl);
  const hostDir = join(crawlsDir(), host);
  const scope = buildCrawlScope(report.startUrl, opts.scope);
  const scopeKey = crawlScopeKey(scope);

  // Track whether the host directory existed before we touched it.
  let hostExisted = true;
  try {
    await stat(hostDir);
  } catch {
    hostExisted = false;
  }

  await mkdir(hostDir, { recursive: true, mode: 0o700 });

  // Find the latest existing crawl with the same scope BEFORE we add ours.
  const existingEntries = hostExisted ? await listCrawlsInDir(hostDir, host) : [];
  const previousPath = existingEntries.find((e) => e.scopeKey === scopeKey)?.path ?? null;
  const isFirstForHost = existingEntries.length === 0;

  // Build the filename. Use atomic exclusive-create with flag "wx" to avoid TOCTOU race.
  // On EEXIST, advance by 1 millisecond and retry. Cap at 1000 attempts for safety.
  const nowFn = opts.now ?? (() => new Date());
  let when = nowFn();
  const persisted: PersistedCrawl = { ...report, crawlScope: scope };
  const body = JSON.stringify(persisted, null, 2);
  let path = "";
  let lastErr: NodeJS.ErrnoException | null = null;
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    path = filenameFor(hostDir, when, scopeKey);
    try {
      await writeFile(path, body, { encoding: "utf8", mode: 0o600, flag: "wx" });
      lastErr = null;
      break;
    } catch (err) {
      const ioErr = err as NodeJS.ErrnoException;
      if (ioErr.code !== "EEXIST") throw err;
      lastErr = ioErr;
      when = new Date(when.getTime() + 1);
    }
  }
  if (lastErr) {
    throw new Error(`persistCrawl: could not find an unused filename after 1000 attempts (last: ${path})`);
  }

  return { path, isFirstForHost, previousPath, scopeKey };
}

/** Load a persisted crawl (or any report JSON) as a plain SiteReport. */
export async function loadCrawl(path: string): Promise<SiteReport> {
  return (await loadCrawlWithScope(path)).report;
}

/** Load a persisted crawl plus the scope it was saved with (null for pre-0.9 files). */
export async function loadCrawlWithScope(
  path: string,
): Promise<{ report: SiteReport; scope: CrawlScope | null }> {
  const raw = await readFile(path, "utf8");
  const parsed = JSON.parse(raw) as PersistedCrawl;
  const { crawlScope, ...report } = parsed;
  return { report: report as SiteReport, scope: crawlScope ?? null };
}

const SCOPE_SEPARATOR = "__";

function filenameFor(hostDir: string, when: Date, scopeKey: string): string {
  // ISO with `:` and `.` swapped to `-` for filesystem safety on Windows.
  // Example: 2026-04-25T19-34-56-789Z__1a2b3c4d-5e6f7a8b.json
  const iso = when.toISOString().replace(/[:.]/g, "-");
  return join(hostDir, `${iso}${SCOPE_SEPARATOR}${scopeKey}.json`);
}

async function listCrawlsInDir(hostDir: string, host: string): Promise<CrawlEntry[]> {
  let names: string[];
  try {
    names = await readdir(hostDir);
  } catch {
    return [];
  }
  const entries: CrawlEntry[] = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const full = join(hostDir, name);
    let info: Awaited<ReturnType<typeof stat>>;
    try {
      info = await stat(full);
    } catch {
      continue;
    }
    if (!info.isFile()) continue;
    const base = name.slice(0, -".json".length);
    const sep = base.indexOf(SCOPE_SEPARATOR);
    entries.push({
      path: full,
      // Legacy (pre-scope) files are just `<timestamp>.json`.
      timestamp: sep === -1 ? base : base.slice(0, sep),
      scopeKey: sep === -1 ? null : base.slice(sep + SCOPE_SEPARATOR.length),
      host,
      size: info.size,
      mtime: info.mtime,
    });
  }
  // Newest-first by timestamp (lexicographic-sortable ISO strings).
  entries.sort((a, b) => (a.timestamp < b.timestamp ? 1 : a.timestamp > b.timestamp ? -1 : 0));
  return entries;
}

export async function listCrawls(host: string): Promise<CrawlEntry[]> {
  const hostDir = join(crawlsDir(), host);
  return listCrawlsInDir(hostDir, host);
}

/**
 * The N newest crawls of the URL's host, whatever their start URL or scope
 * (includes legacy files). Used where "latest crawl of this site" is enough,
 * e.g. the log-analysis baseline.
 */
export async function recentCrawlsForUrl(
  url: string,
  count: number,
): Promise<CrawlEntry[]> {
  const host = hostKeyFromUrl(url);
  const all = await listCrawls(host);
  return all.slice(0, Math.max(0, count));
}

/** The N newest crawls with exactly this start URL + scope. */
export async function recentCrawlsForScope(
  url: string,
  scope: CrawlScopeOptions,
  count: number,
): Promise<CrawlEntry[]> {
  const key = crawlScopeKey(buildCrawlScope(url, scope));
  const all = await listCrawls(hostKeyFromUrl(url));
  return all.filter((e) => e.scopeKey === key).slice(0, Math.max(0, count));
}

export interface DiffPairSelection {
  older: CrawlEntry;
  newer: CrawlEntry;
  /** Human-readable notes about how the pair was chosen (scope mismatches, legacy files). */
  warnings: string[];
}

/**
 * Pick the two crawls `seo-audit diff <url>` should compare: the newest crawl
 * of this start URL and the newest earlier crawl with the same scope. Falls
 * back to the two newest crawls of the host (legacy behavior) with a warning
 * when no same-scope pair exists. Returns null with fewer than two crawls.
 */
export async function selectDiffPair(url: string): Promise<DiffPairSelection | null> {
  const all = await listCrawls(hostKeyFromUrl(url));
  const urlHash = shortHash(normalizeStartUrl(url));
  const sameUrl = all.filter((e) => e.scopeKey !== null && urlHashOf(e.scopeKey) === urlHash);
  const warnings: string[] = [];

  if (sameUrl.length >= 1) {
    const newer = sameUrl[0];
    const older = sameUrl.slice(1).find((e) => e.scopeKey === newer.scopeKey);
    if (older) {
      if (sameUrl[1] !== older) {
        warnings.push(
          `Skipped crawl(s) of ${url} made with different scope options; comparing the two most recent crawls with the same scope.`,
        );
      }
      return { older, newer, warnings };
    }
    if (sameUrl.length >= 2) {
      warnings.push(
        `No earlier crawl of ${url} used the same scope options as the latest one; comparing crawls with different scope.`,
      );
      return { older: sameUrl[1], newer, warnings };
    }
  }

  if (all.length < 2) return null;
  warnings.push(
    `Not enough crawls of ${url} with recorded scope; comparing the two most recent crawls of host ${hostKeyFromUrl(url)} (start URL and scope may differ).`,
  );
  return { older: all[1], newer: all[0], warnings };
}

export interface CrawlEntry {
  path: string;
  timestamp: string;
  /** `<urlHash>-<scopeHash>`; null for legacy files written before scope keys existed. */
  scopeKey: string | null;
  host: string;
  size: number;
  mtime: Date;
}

/**
 * Newest persisted crawl for this start URL (any scope). Falls back to the
 * newest crawl of the host when none recorded this start URL. Null when the
 * host has no crawls.
 */
export async function latestCrawlForUrl(url: string): Promise<CrawlEntry | null> {
  const all = await listCrawls(hostKeyFromUrl(url));
  const urlHash = shortHash(normalizeStartUrl(url));
  const same = all.find((e) => e.scopeKey !== null && urlHashOf(e.scopeKey) === urlHash);
  return same ?? all[0] ?? null;
}
