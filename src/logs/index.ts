import { createReadStream } from "node:fs";
import { Readable } from "node:stream";

import type {
  AnalyzeLogsOptions,
  AiTrafficSplit,
  BotName,
  BotVerificationStats,
  Issue,
  LogAnalysisBaseline,
  LogAnalysisReport,
  SiteReport,
} from "../types.js";

import { detectLogFormat, parseLogLines, type LogFormat } from "./parse.js";
import {
  createBotVerifier,
  createSystemDnsResolver,
  probeDnsAvailable,
  type VerificationStatus,
} from "./verify.js";
import { BOT_DEFINITIONS, classifyBotFromUserAgent, getBotDefinition, verificationMethodOf } from "./bots.js";
import { createIpRangeRegistry, defaultIpRangeFetcher } from "./ip-ranges.js";
import { canonicalizeIp } from "./ip.js";
import { createTaskPool } from "./pool.js";
import { createAggregator, type VerifiedLogEntry } from "./aggregate.js";
import { findOrphans, findStalePriorities, findStatusMismatches } from "./findings.js";
import { findAiBotBlocked, isRefusedStatus } from "./ai-bot-blocked.js";
import { recentCrawlsForUrl, loadCrawl } from "../persist.js";
import { resolveLogUrl, urlJoinKey } from "./url-key.js";
import { createAiReferralCounter } from "./ai-referrals.js";

type LogInput = string | Readable;

const PARSE_ERROR_SAMPLES = 5;
const PARSE_ERROR_SAMPLE_CHARS = 300;

const DEFAULT_VERIFY_CONCURRENCY = 32;
const MAX_PENDING_VERIFICATIONS = 2_000;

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

  const dnsResolver = options.dnsResolver ?? createSystemDnsResolver();
  const dnsAvailable = verifyBots ? await probeDnsAvailable(dnsResolver) : false;
  const verifier = verifyBots
    ? createBotVerifier({
        dnsResolver,
        dnsAvailable,
        ipRanges: createIpRangeRegistry(options.ipRangeFetcher ?? defaultIpRangeFetcher),
      })
    : null;
  const pool = createTaskPool(options.verifyConcurrency ?? DEFAULT_VERIFY_CONCURRENCY);

  const aggregator = createAggregator();
  let totalLines = 0;
  let parseErrors = 0;
  let spoofedHits = 0;
  let unverifiedBotHits = 0;
  let transientUnknownHits = 0;
  let lastReport = 0;
  let bytesRead = 0;
  detectStream.on("data", (chunk) => { bytesRead += (chunk as Buffer).length; });

  const perBot = new Map<BotName, { verified: number; verifiedRefused: number; spoofed: number; unverifiable: number }>();
  const botStat = (bot: BotName) => {
    let st = perBot.get(bot);
    if (st === undefined) {
      st = { verified: 0, verifiedRefused: 0, spoofed: 0, unverifiable: 0 };
      perBot.set(bot, st);
    }
    return st;
  };

  const applyVerdict = (entry: VerifiedLogEntry, status: VerificationStatus | "skipped") => {
    const st = botStat(entry.bot);
    if (status === "spoofed") {
      spoofedHits += 1;
      st.spoofed += 1;
      return;
    }
    const verified = status === "verified";
    if (verified) {
      st.verified += 1;
      if (isRefusedStatus(entry.status)) st.verifiedRefused += 1;
    } else {
      st.unverifiable += 1;
      unverifiedBotHits += 1;
      if (status === "unknown") transientUnknownHits += 1;
    }
    aggregator.add({ ...entry, verified });
  };

  // Verdicts that are final for this run; "unknown" ones are re-asked (the verifier
  // keeps them only briefly) so a transient DNS failure doesn't poison an IP.
  const settled = new Map<string, VerificationStatus>();
  const waiting = new Map<string, VerifiedLogEntry[]>();
  const inFlight = new Set<Promise<void>>();

  const parseErrorSamples: string[] = [];
  const aiReferrals = createAiReferralCounter(site);
  for await (const parsed of parseLogLines(detectStream, resolvedFormat)) {
    totalLines += 1;
    if (totalLines - lastReport >= 5_000) {
      lastReport = totalLines;
      onProgress?.({ phase: "parse-progress", linesRead: totalLines, bytesRead });
    }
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
    if (claimed === null) {
      aiReferrals.add(entry);
      continue;
    }

    const resolvedUrl = resolveLogUrl(entry.url, site);
    const hit: VerifiedLogEntry = { ...entry, url: resolvedUrl, key: urlJoinKey(resolvedUrl), bot: claimed, verified: false };

    if (verifier === null) {
      applyVerdict(hit, "skipped");
      continue;
    }

    const vKey = `${canonicalizeIp(entry.ip) ?? entry.ip}|${claimed}`;
    const known = settled.get(vKey);
    if (known !== undefined) {
      applyVerdict(hit, known);
      continue;
    }
    const queue = waiting.get(vKey);
    if (queue !== undefined) {
      queue.push(hit);
      continue;
    }
    waiting.set(vKey, [hit]);
    const task: Promise<void> = pool
      .run(() => verifier.verify(entry.ip, claimed))
      .then((v) => {
        if (v.status !== "unknown") settled.set(vKey, v.status);
        const hits = waiting.get(vKey) ?? [];
        waiting.delete(vKey);
        for (const h of hits) applyVerdict(h, v.status);
      })
      .finally(() => { inFlight.delete(task); });
    inFlight.add(task);
    // Backpressure: don't let unverified hits pile up faster than DNS can answer.
    if (pool.size >= MAX_PENDING_VERIFICATIONS) await pool.drain();
  }
  await Promise.all([...inFlight]);
  await pool.drain();
  dnsResolver.cancel?.();

  const aggResult = aggregator.finish();
  for (const b of aggResult.bots) {
    const def = getBotDefinition(b.name);
    if (def !== undefined) b.category = def.category;
  }
  const botVerification: BotVerificationStats[] = [];
  const order = new Map(BOT_DEFINITIONS.map((d, i) => [d.name, i]));
  for (const [name, st] of [...perBot].sort((x, y) => (order.get(x[0]) ?? 99) - (order.get(y[0]) ?? 99))) {
    const def = getBotDefinition(name);
    botVerification.push({
      name,
      vendor: def?.vendor ?? "unknown",
      category: def?.category ?? "other",
      method: verifyBots ? verificationMethodOf(def) : "none",
      verifiedHits: st.verified,
      spoofedHits: st.spoofed,
      unverifiableHits: st.unverifiable,
    });
  }
  const aiTraffic: AiTrafficSplit = { crawlerHits: 0, crawlerVerifiedHits: 0, userFetchHits: 0, userFetchVerifiedHits: 0 };
  for (const s of botVerification) {
    if (s.category === "ai-crawler") {
      aiTraffic.crawlerHits += s.verifiedHits + s.unverifiableHits;
      aiTraffic.crawlerVerifiedHits += s.verifiedHits;
    } else if (s.category === "ai-user") {
      aiTraffic.userFetchHits += s.verifiedHits + s.unverifiableHits;
      aiTraffic.userFetchVerifiedHits += s.verifiedHits;
    }
  }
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

  issues.push(
    ...findAiBotBlocked(
      [...perBot].map(([bot, st]) => ({ bot, verifiedHits: st.verified, refusedHits: st.verifiedRefused }))
    )
  );

  if (verifyBots && !dnsAvailable) {
    issues.push({
      code: "LOG_DNS_UNAVAILABLE",
      severity: "low",
      message: "Reverse-DNS verification was unavailable in this environment; search-engine bots verified by reverse DNS are unverified (published IP lists are still used).",
      recommendation: "Re-run from an environment with outbound DNS to verify bot attribution."
    });
  }

  if (dnsAvailable && transientUnknownHits > 0) {
    issues.push({
      code: "LOG_BOT_VERIFICATION_INCOMPLETE",
      severity: "low",
      message: `${transientUnknownHits} bot hits could not be verified (DNS timeouts/failures or a vendor IP list was unreachable); they are kept but marked unverified.`,
      recommendation: "Re-run later or from a network with reliable DNS and HTTPS egress to confirm these bots."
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
    botVerification,
    aiTraffic,
    baselineCrawl,
    orphans,
    stalePriorities,
    statusMismatches,
    aiReferrals: aiReferrals.finish(),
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
