import type { AnalyzeProgressEvent, AnalyzeProgressStage } from "../types.js";

export interface CliProgressReporter {
  onProgress?: (event: AnalyzeProgressEvent) => void;
  finish: () => void;
}

function isTruthyEnv(value: string | undefined): boolean {
  return value === "1" || value?.toLowerCase() === "true";
}

export function createCliProgressReporter(options: { noProgress: boolean }): CliProgressReporter {
  const disabled =
    options.noProgress ||
    isTruthyEnv(process.env.SEO_AUDIT_NO_PROGRESS) ||
    isTruthyEnv(process.env.CI) ||
    !process.stderr.isTTY;

  if (disabled) {
    return { finish: () => undefined };
  }

  let wroteLine = false;

  return {
    onProgress(event) {
      const columns = process.stderr.columns ?? 120;
      const text = truncateMiddle(formatCliProgress(event), Math.max(20, columns - 1));
      process.stderr.write(`\r\x1b[2K${text}`);
      wroteLine = true;
    },
    finish() {
      if (!wroteLine) {
        return;
      }

      process.stderr.write("\r\x1b[2K");
      wroteLine = false;
    }
  };
}

function formatCliProgress(event: AnalyzeProgressEvent): string {
  const pages = formatProgressPages(event);
  const queue = `queued: ${event.queuedUrls}`;
  const active = event.activePages > 0 ? ` | active: ${event.activePages}` : "";

  if (event.phase === "crawl-start") {
    return `Crawling ${formatProgressUrl(event.url)} | ${pages} | ${queue}`;
  }

  if (event.phase === "page-start" || event.phase === "page-complete") {
    const current = formatProgressUrl(event.finalUrl ?? event.url);
    return `Crawling ${current} | ${pages} | ${queue}${active}`;
  }

  if (event.phase === "crawl-complete") {
    return `Crawled | ${pages} | finalizing report...`;
  }

  const stage = formatProgressStage(event.stage);
  if (event.phase === "analysis-start") {
    return `Crawled | ${pages} | ${stage}...`;
  }

  return `Crawled | ${pages} | completed ${stage}`;
}

function formatProgressPages(event: AnalyzeProgressEvent): string {
  if (event.maxPages === null) {
    return `pages: ${event.crawledPages}`;
  }

  return `pages: ${event.crawledPages}/${event.maxPages}`;
}

function formatProgressStage(stage: AnalyzeProgressStage | undefined): string {
  switch (stage) {
    case "lighthouse":
      return "running Lighthouse";
    case "agent-readiness":
      return "checking agent readiness";
    case "device-parity":
      return "comparing mobile and desktop";
    case "gsc":
      return "enriching from GSC";
    case "gsc-inspect":
      return "inspecting URLs in GSC";
    case "ga4":
      return "enriching from GA4";
    default:
      return "working";
  }
}

function formatProgressUrl(value: string | undefined): string {
  if (!value) {
    return "";
  }

  try {
    const url = new URL(value);
    return `${url.hostname}${url.pathname}${url.search}`;
  } catch {
    return value;
  }
}

function truncateMiddle(value: string, maxLength: number): string {
  if (value.length <= maxLength) {
    return value;
  }

  if (maxLength <= 3) {
    return value.slice(0, maxLength);
  }

  const keep = maxLength - 3;
  const startLength = Math.ceil(keep / 2);
  const endLength = Math.floor(keep / 2);
  return `${value.slice(0, startLength)}...${value.slice(value.length - endLength)}`;
}
