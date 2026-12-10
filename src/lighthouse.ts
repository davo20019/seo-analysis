import { spawn } from "node:child_process";
import { createRequire } from "node:module";

import type { LighthouseMetrics, LighthouseReport, LighthouseScores } from "./types.js";
import { lighthouseDetails } from "./lighthouse-parse.js";

const LIGHTHOUSE_CATEGORIES = ["performance", "accessibility", "best-practices", "seo"];
const LIGHTHOUSE_TIMEOUT_MS = 120_000;

/** Lighthouse is an optional peer dependency; this is shown when it is missing. */
export const LIGHTHOUSE_INSTALL_HINT = "Install with: npm i lighthouse";

/**
 * Absolute path of the installed Lighthouse CLI entry point. Throws
 * (MODULE_NOT_FOUND) when the optional lighthouse package is not installed.
 */
export function resolveLighthouseCli(): string {
  return createRequire(import.meta.url).resolve("lighthouse/cli/index.js");
}

/**
 * Lighthouse is run as `node <lighthouse/cli/index.js> ...` with the current
 * Node executable: no npx (which would download an unpinned version) and no
 * shell (spawn("npx") fails on Windows).
 */
export function buildLighthouseCommand(url: string, cliPath: string): { command: string; args: string[] } {
  return {
    command: process.execPath,
    args: [
      cliPath,
      url,
      "--quiet",
      `--only-categories=${LIGHTHOUSE_CATEGORIES.join(",")}`,
      "--output=json",
      "--output-path=stdout",
      "--chrome-flags=--headless=new --no-sandbox --disable-dev-shm-usage"
    ]
  };
}

/** Human-readable reason when Lighthouse cannot be resolved, or null when it can. */
export function lighthouseUnavailableReason(resolveCli: () => string = resolveLighthouseCli): string | null {
  try {
    resolveCli();
    return null;
  } catch (error) {
    const detail = error instanceof Error ? error.message.split("\n")[0] : String(error);
    return `Lighthouse is not installed (needed for --lighthouse). ${LIGHTHOUSE_INSTALL_HINT}. (${detail})`;
  }
}

function createEmptyScores(): LighthouseScores {
  return {
    performance: null,
    accessibility: null,
    bestPractices: null,
    seo: null
  };
}

function createEmptyMetrics(): LighthouseMetrics {
  return {
    firstContentfulPaintMs: null,
    largestContentfulPaintMs: null,
    totalBlockingTimeMs: null,
    cumulativeLayoutShift: null,
    speedIndexMs: null,
    interactiveMs: null
  };
}

function normalizeScore(value: unknown): number | null {
  if (typeof value !== "number" || Number.isNaN(value)) {
    return null;
  }

  return Math.round(value * 100);
}

function normalizeMetric(value: unknown): number | null {
  if (typeof value !== "number" || Number.isNaN(value)) {
    return null;
  }

  return Math.round(value * 100) / 100;
}

export function buildErrorReport(requestedUrl: string, message: string): LighthouseReport {
  return {
    requestedUrl,
    finalUrl: requestedUrl,
    fetchTime: null,
    scores: createEmptyScores(),
    metrics: createEmptyMetrics(),
    error: message
  };
}

export function parseLighthouseReport(requestedUrl: string, rawJson: string): LighthouseReport {
  const parsed = JSON.parse(rawJson) as {
    finalDisplayedUrl?: unknown;
    fetchTime?: unknown;
    categories?: Record<string, { score?: unknown }>;
    audits?: Record<string, { numericValue?: unknown }>;
  };

  return {
    requestedUrl,
    finalUrl:
      typeof parsed.finalDisplayedUrl === "string" && parsed.finalDisplayedUrl.length > 0
        ? parsed.finalDisplayedUrl
        : requestedUrl,
    fetchTime: typeof parsed.fetchTime === "string" ? parsed.fetchTime : null,
    scores: {
      performance: normalizeScore(parsed.categories?.performance?.score),
      accessibility: normalizeScore(parsed.categories?.accessibility?.score),
      bestPractices: normalizeScore(parsed.categories?.["best-practices"]?.score),
      seo: normalizeScore(parsed.categories?.seo?.score)
    },
    metrics: {
      firstContentfulPaintMs: normalizeMetric(parsed.audits?.["first-contentful-paint"]?.numericValue),
      largestContentfulPaintMs: normalizeMetric(parsed.audits?.["largest-contentful-paint"]?.numericValue),
      totalBlockingTimeMs: normalizeMetric(parsed.audits?.["total-blocking-time"]?.numericValue),
      cumulativeLayoutShift: normalizeMetric(parsed.audits?.["cumulative-layout-shift"]?.numericValue),
      speedIndexMs: normalizeMetric(parsed.audits?.["speed-index"]?.numericValue),
      interactiveMs: normalizeMetric(parsed.audits?.interactive?.numericValue)
    },
    error: null,
    ...lighthouseDetails(parsed as Record<string, unknown>)
  };
}

async function runSingleLighthouseAudit(url: string, cliPath: string): Promise<LighthouseReport> {
  return new Promise((resolve) => {
    const { command, args } = buildLighthouseCommand(url, cliPath);
    const child = spawn(command, args, {
      stdio: ["ignore", "pipe", "pipe"]
    });
    let settled = false;
    const finish = (report: LighthouseReport): void => {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(timeout);
      resolve(report);
    };
    const timeout = setTimeout(() => {
      child.kill("SIGTERM");
      finish(
        buildErrorReport(
          url,
          `Lighthouse timed out after ${Math.round(LIGHTHOUSE_TIMEOUT_MS / 1000)} seconds.`
        )
      );
    }, LIGHTHOUSE_TIMEOUT_MS);

    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk: Buffer | string) => {
      stdout += chunk.toString();
    });

    child.stderr.on("data", (chunk: Buffer | string) => {
      stderr += chunk.toString();
    });

    child.on("error", (error) => {
      finish(buildErrorReport(url, error.message));
    });

    child.on("close", (code) => {
      if (code !== 0) {
        const details = stderr.trim() || `Lighthouse exited with status ${code}.`;
        finish(buildErrorReport(url, details));
        return;
      }

      try {
        finish(parseLighthouseReport(url, stdout));
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unable to parse Lighthouse JSON.";
        finish(buildErrorReport(url, message));
      }
    });
  });
}

export interface RunLighthouseOptions {
  /** Injected in tests; defaults to resolveLighthouseCli. */
  resolveCli?: () => string;
}

export async function runLighthouseAudits(
  urls: string[],
  options: RunLighthouseOptions = {}
): Promise<LighthouseReport[]> {
  const uniqueUrls = [...new Set(urls)];

  if (uniqueUrls.length === 0) {
    return [];
  }

  const resolveCli = options.resolveCli ?? resolveLighthouseCli;
  const unavailable = lighthouseUnavailableReason(resolveCli);
  if (unavailable) {
    return uniqueUrls.map((url) => buildErrorReport(url, unavailable));
  }
  const cliPath = resolveCli();

  const reports: LighthouseReport[] = [];

  for (const url of uniqueUrls) {
    reports.push(await runSingleLighthouseAudit(url, cliPath));
  }

  return reports;
}
