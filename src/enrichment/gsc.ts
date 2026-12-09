import type { GscPageMetrics } from "../types.js";
import type { EnrichmentSource } from "./index.js";
import type { GoogleAccessTokenProvider } from "./google-auth.js";
import { canonicalizeForMatch, indexByCanonicalUrl } from "./url-match.js";

export const GSC_SCOPE = "https://www.googleapis.com/auth/webmasters.readonly";
export const GSC_API_BASE = "https://searchconsole.googleapis.com/v1";

interface SiteEntry {
  siteUrl: string;
  permissionLevel?: string;
}

interface SearchAnalyticsRow {
  keys?: string[];
  clicks?: number;
  impressions?: number;
  ctr?: number;
  position?: number;
}

export interface GscFetchResult {
  property: string;
  startDate: string;
  endDate: string;
  totalRows: number;
  /** True when more rows existed than `maxRows`; the extra pages got no GSC data. */
  truncated: boolean;
  maxRows: number;
  metrics: Map<string, GscPageMetrics>;
}

export const DEFAULT_GSC_MAX_ROWS = 100_000;

export interface GscOptions {
  property?: string;
  days?: number;
  /**
   * Anything that produces a Google access token for the GSC scope. Today the
   * CLI passes a `GoogleServiceAccountAuth`; a future SaaS will pass an OAuth
   * refresh-token-backed provider without touching this adapter.
   */
  auth: GoogleAccessTokenProvider;
  fetcher?: typeof fetch;
  /** Row cap across all pages of searchAnalytics.query. Default 100,000. */
  maxRows?: number;
  /** Receives non-fatal warnings (e.g. truncation). Default: write to stderr. */
  onWarning?: (message: string) => void;
}

export class GscEnrichmentSource implements EnrichmentSource<GscPageMetrics> {
  name = "gsc";
  lastResult: GscFetchResult | null = null;

  constructor(private opts: GscOptions) {}

  async fetch(origin: string, _startUrl: string): Promise<Map<string, GscPageMetrics>> {
    const fetcher = this.opts.fetcher ?? fetch;
    const accessToken = await this.opts.auth.getAccessToken([GSC_SCOPE]);

    const property = this.opts.property
      ? this.opts.property
      : await resolveProperty(origin, accessToken, fetcher);

    if (!property) {
      throw new Error(
        `No accessible GSC property matched origin ${origin}. Pass --gsc-property or grant the service account access in Search Console.`,
      );
    }

    const days = Math.max(1, this.opts.days ?? 90);
    const endDate = formatDate(new Date());
    const startDate = formatDate(new Date(Date.now() - days * 24 * 60 * 60 * 1000));

    const maxRows = Math.max(1, Math.floor(this.opts.maxRows ?? DEFAULT_GSC_MAX_ROWS));
    const { rows, truncated } = await queryAllPages(property, startDate, endDate, accessToken, fetcher, maxRows);
    const metrics = buildMetricsMap(rows);
    if (truncated) {
      const warn = this.opts.onWarning ?? ((m: string) => process.stderr.write(`Warning: ${m}\n`));
      warn(
        `GSC data for ${property} was truncated at ${maxRows} rows; pages beyond the cap have no GSC metrics. ` +
          "Raise the row cap or shorten the date range to get complete data.",
      );
    }
    this.lastResult = {
      property,
      startDate,
      endDate,
      totalRows: rows.length,
      truncated,
      maxRows,
      metrics,
    };
    return metrics;
  }
}

/** The accessible Search Console property that best matches `origin` (sites.list + pickBestProperty). */
export async function resolveProperty(
  origin: string,
  accessToken: string,
  fetcher: typeof fetch,
): Promise<string | null> {
  const response = await fetcher(`${GSC_API_BASE}/sites`, {
    headers: { authorization: `Bearer ${accessToken}` },
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`GSC sites.list failed (${response.status}): ${text}`);
  }
  const body = (await response.json()) as { siteEntry?: SiteEntry[] };
  const entries = body.siteEntry ?? [];

  return pickBestProperty(origin, entries);
}

export function pickBestProperty(origin: string, entries: SiteEntry[]): string | null {
  let host: string;
  try {
    host = new URL(origin).hostname.toLowerCase();
  } catch {
    return null;
  }

  const accessible = entries.filter(
    (entry) => (entry.permissionLevel ?? "").toLowerCase() !== "siteunverifieduser",
  );

  for (const entry of accessible) {
    if (entry.siteUrl.startsWith("sc-domain:")) {
      const domain = entry.siteUrl.slice("sc-domain:".length).toLowerCase();
      if (host === domain || host.endsWith(`.${domain}`)) {
        return entry.siteUrl;
      }
    }
  }

  let bestPrefix: { siteUrl: string; length: number } | null = null;
  const normalizedOrigin = origin.replace(/\/+$/, "") + "/";
  for (const entry of accessible) {
    if (entry.siteUrl.startsWith("sc-domain:")) continue;
    const prefix = entry.siteUrl.endsWith("/") ? entry.siteUrl : `${entry.siteUrl}/`;
    if (normalizedOrigin === prefix || normalizedOrigin.startsWith(prefix)) {
      if (!bestPrefix || prefix.length > bestPrefix.length) {
        bestPrefix = { siteUrl: entry.siteUrl, length: prefix.length };
      }
    }
  }
  return bestPrefix?.siteUrl ?? null;
}

async function queryAllPages(
  property: string,
  startDate: string,
  endDate: string,
  accessToken: string,
  fetcher: typeof fetch,
  maxRows: number,
): Promise<{ rows: SearchAnalyticsRow[]; truncated: boolean }> {
  const PAGE_SIZE = 25_000;
  const allRows: SearchAnalyticsRow[] = [];
  let startRow = 0;
  let lastPageFull = false;

  const query = async (rowStart: number, rowLimit: number): Promise<SearchAnalyticsRow[]> => {
    const url = `${GSC_API_BASE}/sites/${encodeURIComponent(property)}/searchAnalytics/query`;
    const response = await fetcher(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        startDate,
        endDate,
        dimensions: ["page"],
        rowLimit,
        startRow: rowStart,
      }),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(`GSC searchAnalytics.query failed (${response.status}): ${text}`);
    }
    const body = (await response.json()) as { rows?: SearchAnalyticsRow[] };
    return body.rows ?? [];
  };

  while (allRows.length < maxRows) {
    const limit = Math.min(PAGE_SIZE, maxRows - allRows.length);
    const rows = await query(startRow, limit);
    allRows.push(...rows.slice(0, limit));
    lastPageFull = rows.length >= limit;
    if (!lastPageFull) break;
    startRow += rows.length;
  }

  let truncated = false;
  if (allRows.length >= maxRows && lastPageFull) {
    // Cap reached on a full page: probe one row past the cap to tell "exactly
    // maxRows rows" apart from "more rows were left behind".
    truncated = (await query(startRow, 1)).length > 0;
  }
  return { rows: allRows, truncated };
}

function buildMetricsMap(rows: SearchAnalyticsRow[]): Map<string, GscPageMetrics> {
  const entries: Array<[string, GscPageMetrics]> = [];
  for (const row of rows) {
    const url = row.keys?.[0];
    if (!url) continue;
    entries.push([
      url,
      {
        clicks: row.clicks ?? 0,
        impressions: row.impressions ?? 0,
        ctr: row.ctr ?? 0,
        position: row.position ?? 0,
      },
    ]);
  }
  return indexByCanonicalUrl(entries, mergeGscMetrics);
}

/**
 * Combine two GSC rows for the same page: clicks/impressions add up, CTR is
 * recomputed, position is the impression-weighted average.
 */
export function mergeGscMetrics(a: GscPageMetrics, b: GscPageMetrics): GscPageMetrics {
  const clicks = a.clicks + b.clicks;
  const impressions = a.impressions + b.impressions;
  return {
    clicks,
    impressions,
    ctr: impressions > 0 ? clicks / impressions : 0,
    position:
      impressions > 0
        ? (a.position * a.impressions + b.position * b.impressions) / impressions
        : (a.position + b.position) / 2,
  };
}

function formatDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export { canonicalizeForMatch };
