import type { Issue } from "./types.js";

export interface CruxMetrics {
  lcpMs: number | null;
  /** Interaction to Next Paint p75 (INP replaced FID as a Core Web Vital in March 2024). */
  inpMs: number | null;
  cls: number | null;
  /** True when CrUX has no field data for the origin (API 404). */
  noData?: boolean;
}

export function parseCruxResponse(raw: unknown): CruxMetrics {
  const record = (raw as { record?: unknown })?.record as
    | { metrics?: Record<string, { percentiles?: { p75?: unknown } }> }
    | undefined;
  const m = record?.metrics ?? {};

  const num = (v: unknown): number | null => {
    if (typeof v === "number") return v;
    if (typeof v === "string" && v.trim() !== "") {
      const parsed = Number(v);
      return Number.isFinite(parsed) ? parsed : null;
    }
    return null;
  };

  return {
    lcpMs: num(m.largest_contentful_paint?.percentiles?.p75),
    inpMs: num(m.interaction_to_next_paint?.percentiles?.p75),
    cls: num(m.cumulative_layout_shift?.percentiles?.p75),
  };
}

export function checkCruxMetrics(metrics: CruxMetrics): Issue[] {
  const issues: Issue[] = [];

  if (metrics.noData === true) {
    issues.push({
      code: "CRUX_NO_DATA",
      severity: "low",
      message:
        "CrUX has no field data for this origin: not enough real-user traffic from Chrome users in the last 28 days (or the origin isn't publicly discoverable).",
      recommendation:
        "Use lab data (Lighthouse) for now. Field data appears once the origin has sufficient Chrome traffic; check the exact origin (http vs https, www vs non-www).",
    });
    return issues;
  }

  if (metrics.lcpMs !== null) {
    if (metrics.lcpMs > 4000) {
      issues.push({
        code: "CRUX_LCP_POOR",
        severity: "high",
        message: `Real-user LCP (p75) is ${Math.round(metrics.lcpMs)}ms — Google's "Poor" threshold is 4000ms.`,
        recommendation: "Optimize the largest contentful paint: preload the hero image, reduce render-blocking JS/CSS, improve server TTFB.",
      });
    } else if (metrics.lcpMs > 2500) {
      issues.push({
        code: "CRUX_LCP_NEEDS_IMPROVEMENT",
        severity: "medium",
        message: `Real-user LCP (p75) is ${Math.round(metrics.lcpMs)}ms — Google's "Good" threshold is 2500ms.`,
        recommendation: "Improve LCP toward 2500ms: faster server response, image optimization, fewer render-blocking resources.",
      });
    }
  }

  if (metrics.inpMs !== null) {
    if (metrics.inpMs > 500) {
      issues.push({
        code: "CRUX_INP_POOR",
        severity: "high",
        message: `Real-user INP (p75) is ${Math.round(metrics.inpMs)}ms — Google's "Poor" threshold is 500ms.`,
        recommendation: "Reduce JS execution time on interaction: break up long tasks, defer non-critical scripts, avoid expensive event handlers.",
      });
    } else if (metrics.inpMs > 200) {
      issues.push({
        code: "CRUX_INP_NEEDS_IMPROVEMENT",
        severity: "medium",
        message: `Real-user INP (p75) is ${Math.round(metrics.inpMs)}ms — Google's "Good" threshold is 200ms.`,
        recommendation: "Reduce input delay: profile long tasks during interaction, defer third-party scripts.",
      });
    }
  }

  if (metrics.cls !== null) {
    if (metrics.cls > 0.25) {
      issues.push({
        code: "CRUX_CLS_POOR",
        severity: "high",
        message: `Real-user CLS (p75) is ${metrics.cls.toFixed(3)} — Google's "Poor" threshold is 0.25.`,
        recommendation: "Reserve space for images/iframes (width+height attrs), avoid inserting content above existing layout, use font-display: optional.",
      });
    } else if (metrics.cls > 0.1) {
      issues.push({
        code: "CRUX_CLS_NEEDS_IMPROVEMENT",
        severity: "medium",
        message: `Real-user CLS (p75) is ${metrics.cls.toFixed(3)} — Google's "Good" threshold is 0.10.`,
        recommendation: "Reduce layout shifts: explicit image dimensions, no late-loaded ads in flow content, stable web fonts.",
      });
    }
  }

  return issues;
}

const CRUX_ENDPOINT = "https://chromeuxreport.googleapis.com/v1/records:queryRecord";

export async function queryCrux(
  origin: string,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<CruxMetrics> {
  // The key goes in a header, not the query string, so it can't end up in URLs
  // that get logged or echoed in error messages.
  const response = await fetchImpl(CRUX_ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify({ origin }),
  });

  if (response.status === 404) {
    return { lcpMs: null, inpMs: null, cls: null, noData: true };
  }

  if (!response.ok) {
    let detail = "";
    try {
      const body = (await response.json()) as { error?: { message?: unknown } };
      if (typeof body?.error?.message === "string") detail = `: ${body.error.message}`;
    } catch {
      // non-JSON error body
    }
    if (apiKey !== "") detail = detail.split(apiKey).join("[redacted]");
    throw new Error(`CrUX API returned ${response.status}${detail.slice(0, 300)}`);
  }

  const json = await response.json();
  return parseCruxResponse(json);
}
