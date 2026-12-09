import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import dnsPromises from "node:dns/promises";

import type {
  AnalyzeLogsOptions,
  DnsResolver,
  Issue,
  LogAnalysisBaseline,
  LogAnalysisReport,
  SiteReport,
} from "../types.js";

import { detectLogFormat, parseLogLines, type LogFormat } from "./parse.js";
import { classifyBotFromUserAgent, createBotVerifier, probeDnsAvailable } from "./verify.js";
import { createAggregator, type VerifiedLogEntry } from "./aggregate.js";
import { findOrphans, findStalePriorities, findStatusMismatches } from "./findings.js";
import { recentCrawlsForUrl, loadCrawl } from "../persist.js";

type LogInput = string | Readable;

const PARSE_ERROR_SAMPLES = 5;
const PARSE_ERROR_SAMPLE_CHARS = 300;

const DEFAULT_RESOLVER: DnsResolver = {
  reverse: dnsPromises.reverse,
  resolve4: dnsPromises.resolve4,
  resolve6: dnsPromises.resolve6,
};

export async function analyzeLogs(
  input: LogInput,
  options: AnalyzeLogsOptions
): Promise<LogAnalysisReport> {
  const { site, format = "auto", verifyBots = true, since, until, onProgress } = options;
  if (typeof site !== "string" || site.length === 0) {
    throw new Error("analyzeLogs: 'site' is required");
  }
  const sinceMs = since !== undefined ? Date.parse(since) : null;
  const untilMs = until !== undefined ? Date.parse(until) : null;
  if (since !== undefined && Number.isNaN(sinceMs)) {
    throw new Error(`analyzeLogs: invalid --since: ${since}`);
  }
  if (until !== undefined && Number.isNaN(untilMs)) {
    throw new Error(`analyzeLogs: invalid --until: ${until}`);
  }

  const sourceLabel = typeof input === "string" ? input : "stdin";
  const initialStream = await openStream(input);

  const { stream: detectStream, format: resolvedFormat } =
    format === "auto" ? await detectFormatFromStream(initialStream) : { stream: initialStream, format };

  if (resolvedFormat === "unknown") {
    throw new Error("Could not auto-detect log format. Use --format to specify.");
  }
  onProgress?.({ phase: "parse-start", format: resolvedFormat });

  const dnsResolver = options.dnsResolver ?? DEFAULT_RESOLVER;
  const dnsAvailable = verifyBots ? await probeDnsAvailable(dnsResolver) : false;
  const verifier = dnsAvailable ? createBotVerifier({ dnsResolver }) : null;

  const aggregator = createAggregator();
  let totalLines = 0;
  let parseErrors = 0;
  let spoofedHits = 0;
  let unverifiedBotHits = 0;
  let lastReport = 0;
  let bytesRead = 0;
  detectStream.on("data", (chunk) => { bytesRead += (chunk as Buffer).length; });

  const parseErrorSamples: string[] = [];
  for await (const parsed of parseLogLines(detectStream, resolvedFormat)) {
    totalLines += 1;
    if (!parsed.ok) {
      parseErrors += 1;
      if (parseErrorSamples.length < PARSE_ERROR_SAMPLES) {
        parseErrorSamples.push(parsed.line.slice(0, PARSE_ERROR_SAMPLE_CHARS));
      }
      continue;
    }
    const entry = parsed.entry;
    // `"-"` request lines (e.g. 408 timeouts) carry no URL; they are valid lines, not errors.
    if (entry.method === "-" && entry.url === "") continue;
    if (entry.url === "" || entry.timestamp === "") {
      parseErrors += 1;
      if (parseErrorSamples.length < PARSE_ERROR_SAMPLES) {
        parseErrorSamples.push(`(missing url/timestamp) ${JSON.stringify(entry).slice(0, PARSE_ERROR_SAMPLE_CHARS)}`);
      }
      continue;
    }
    if (sinceMs !== null && Date.parse(entry.timestamp) < sinceMs) continue;
    if (untilMs !== null && Date.parse(entry.timestamp) >= untilMs) continue;

    const claimed = classifyBotFromUserAgent(entry.userAgent);
    if (claimed === null) continue;

    let bot: VerifiedLogEntry["bot"];
    let verified = false;
    if (verifier !== null) {
      const v = await verifier.verify(entry.ip, claimed);
      if (v.bot === null) {
        if (v.verified) spoofedHits += 1;
        else unverifiedBotHits += 1;
        continue;
      }
      bot = v.bot;
      verified = true;
    } else {
      bot = claimed;
      unverifiedBotHits += 1;
    }
    const resolvedUrl = resolveLogEntryUrl(entry.url, site);
    aggregator.add({ ...entry, url: resolvedUrl, bot, verified });

    if (totalLines - lastReport >= 5_000) {
      lastReport = totalLines;
      onProgress?.({ phase: "parse-progress", linesRead: totalLines, bytesRead });
    }
  }

  const aggResult = aggregator.finish();
  onProgress?.({ phase: "join-start" });

  let baselineCrawl: LogAnalysisBaseline | null = null;
  let crawl: SiteReport | null = null;
  try {
    const recent = await recentCrawlsForUrl(site, 1);
    if (recent.length > 0) {
      crawl = await loadCrawl(recent[0].path);
      const crawledAt = unsanitizeIsoTimestamp(recent[0].timestamp);
      const daysOld = Math.round((Date.now() - Date.parse(crawledAt)) / 86_400_000);
      baselineCrawl = { crawledAt, pages: crawl.pages.length, daysOld };
    }
  } catch {
    crawl = null;
    baselineCrawl = null;
  }

  const issues: Issue[] = [];
  let orphans: LogAnalysisReport["orphans"] = [];
  let stalePriorities: LogAnalysisReport["stalePriorities"] = [];
  let statusMismatches: LogAnalysisReport["statusMismatches"] = [];

  if (crawl !== null) {
    const o = findOrphans(aggResult, crawl, dnsAvailable);
    orphans = o.findings;
    issues.push(...o.issues);

    const s = findStalePriorities(
      aggResult,
      crawl,
      aggResult.timeWindow.latest === "" ? new Date().toISOString() : aggResult.timeWindow.latest
    );
    stalePriorities = s.findings;
    issues.push(...s.issues);

    const sm = findStatusMismatches(aggResult, crawl);
    statusMismatches = sm.findings;
    issues.push(...sm.issues);

    if (
      baselineCrawl !== null &&
      aggResult.timeWindow.earliest !== "" &&
      Date.parse(baselineCrawl.crawledAt) < Date.parse(aggResult.timeWindow.earliest)
    ) {
      issues.push({
        code: "LOG_BASELINE_STALE",
        severity: "low",
        message: "The persisted crawl predates the log window. Findings reflect a stale baseline.",
        recommendation: "Re-run a fresh `seo-audit` audit before trusting orphan/stale findings."
      });
    }
  }

  if (verifyBots && !dnsAvailable) {
    issues.push({
      code: "LOG_DNS_UNAVAILABLE",
      severity: "low",
      message: "Reverse-DNS verification was unavailable in this environment; bot identities are unverified.",
      recommendation: "Re-run from an environment with outbound DNS to verify bot attribution."
    });
  }

  onProgress?.({ phase: "complete" });
  return {
    source: sourceLabel,
    format: resolvedFormat,
    totalLines,
    parseErrors,
    parseErrorSamples,
    timeWindow: aggResult.timeWindow,
    bots: aggResult.bots,
    spoofedHits,
    unverifiedBotHits,
    baselineCrawl,
    orphans,
    stalePriorities,
    statusMismatches,
    issues
  };
}

async function openStream(input: LogInput): Promise<Readable> {
  if (input === "-") return process.stdin;
  if (typeof input === "string") return createReadStream(input);
  return input;
}

function unsanitizeIsoTimestamp(stamp: string): string {
  // persist.ts writes filenames like "2026-04-27T01-02-07-897Z" with `:` and `.`
  // both replaced by `-` for filesystem safety. Reverse the substitution so
  // Date.parse can read it.
  return stamp.replace(/T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z$/, "T$1:$2:$3.$4Z");
}

function resolveLogEntryUrl(rawUrl: string, site: string): string {
  // Log entries from Combined Log Format / Cloudflare / Fastly are usually paths
  // (e.g., "/index.html"). Crawls store full URLs. Normalize to full URLs against
  // the --site option so the join in findOrphans / findStatusMismatches works.
  try {
    return new URL(rawUrl, site).toString();
  } catch {
    return rawUrl;
  }
}

const DETECT_SAMPLE_LINES = 10;

async function detectFormatFromStream(input: Readable): Promise<{ stream: Readable; format: LogFormat }> {
  // Pull chunks through an explicit iterator. A `for await … break` would call
  // iterator.return(), which destroys the source stream, and the replay below
  // would then fail with AbortError on any file larger than one chunk (~64 KB).
  const iterator = input[Symbol.asyncIterator]() as AsyncIterator<Buffer | string>;
  const sample: string[] = [];
  const buffered: Buffer[] = [];
  let leftover = "";
  let exhausted = false;
  while (sample.length < DETECT_SAMPLE_LINES) {
    const next = await iterator.next();
    if (next.done === true) {
      exhausted = true;
      if (leftover.trim().length > 0) sample.push(leftover);
      break;
    }
    const chunk = next.value;
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    buffered.push(buf);
    leftover += buf.toString("utf8");
    const lines = leftover.split(/\r?\n/);
    leftover = lines.pop() ?? "";
    for (const l of lines) {
      if (l.trim().length > 0 && sample.length < DETECT_SAMPLE_LINES) sample.push(l);
    }
  }
  const format = detectLogFormat(sample);
  // Re-emit the buffered prefix + the rest of the original stream.
  const prefix = Buffer.concat(buffered);
  const rest = Readable.from((async function* () {
    if (prefix.length > 0) yield prefix;
    if (exhausted) return;
    while (true) {
      const next = await iterator.next();
      if (next.done === true) return;
      yield next.value;
    }
  })());
  return { stream: rest, format };
}
