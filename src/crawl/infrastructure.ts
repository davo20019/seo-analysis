import type { InfrastructureReport, Issue } from "../types.js";
import {
  groupsToRules,
  isAllowed,
  parseRobotsTxt,
  type RobotsGroup,
  type RobotsRules,
} from "../checks/robots-checks.js";
import {
  checkSitemapLastmod,
  parseSitemap,
  type ParsedSitemap,
  type SitemapEntry,
} from "../checks/sitemap-checks.js";
import { checkSitemapLastmodReliability } from "../checks/site-checks-v09.js";
import { extractRobotsLicenses, lintRobotsTxt } from "../checks/robots-syntax.js";
import { checkSitemapFiles, sitemapFormatProblem, type SitemapFileStat } from "../checks/sitemap-validity.js";
import { fetchTextWithRetry, type FetchOptions } from "./http.js";
import {
  LOCALE_SEGMENT_PATTERN,
  MAX_SITEMAP_FILES,
  getPrimaryLangTag,
  makeIssue,
  matchesPathFilters,
  normalizeUrl,
  stripHash,
  pushIssue,
  shouldSkipUrl,
  type PathFilters,
} from "./util.js";

export interface InspectInfrastructureResult {
  crawlSeeds: string[];
  /** Every page URL declared in the walked sitemaps (not capped by seeding). */
  sitemapPageUrls: string[];
  /** hreflang alternates declared in the sitemaps, by page URL (only URLs that have some). */
  sitemapHreflang: Map<string, Array<{ lang: string; url: string }>>;
  report: InfrastructureReport;
  robotsText: string | null;
  robotsGroups: RobotsGroup[];
  llmsText: string | null;
}

export interface RobotsSummary {
  blocksAllCrawlers: boolean;
  sitemaps: string[];
  rules: RobotsRules;
  groups: RobotsGroup[];
}

export function summarizeRobotsTxt(text: string): RobotsSummary {
  const parsed = parseRobotsTxt(text);
  const hasWildcardGroup = parsed.groups.some((group) => group.userAgents.includes("*"));

  return {
    blocksAllCrawlers: hasWildcardGroup && !isAllowed(parsed.groups, "*", "/"),
    sitemaps: parsed.sitemaps,
    rules: groupsToRules(parsed.groups),
    groups: parsed.groups,
  };
}

export interface SitemapWalkResult {
  /** Unique page URLs declared across all walked sitemaps, in discovery order. */
  entries: SitemapEntry[];
  /** Declared URLs that look like pages (skippable file types removed). */
  pageUrls: string[];
  /** Fetched responses by sitemap URL (first fetch only). */
  fetched: Map<string, { status: number; kind: ParsedSitemap["kind"] } | null>;
  /** Format and size facts for every 2xx sitemap file. */
  files: SitemapFileStat[];
  coverageLimited: boolean;
}

const SITEMAP_FETCH_CONCURRENCY = 6;
const MAX_SITEMAP_ENTRIES = 500_000;
/** Sitemaps may be up to 50 MB uncompressed per the protocol. */
const SITEMAP_MAX_BYTES = 50 * 1024 * 1024;

function resolveLocation(raw: string, baseUrl: string): string | null {
  try {
    return stripHash(new URL(raw, baseUrl).toString());
  } catch {
    return null;
  }
}

/**
 * Walks sitemap files breadth-first: nested indexes and every declared
 * sitemap share one file budget, gzipped files are inflated, and URLs are
 * de-duplicated so counts are consistent.
 */
export async function walkSitemaps(
  sitemapUrls: string[],
  options: FetchOptions,
  maxFiles: number = MAX_SITEMAP_FILES,
  maxEntries: number = MAX_SITEMAP_ENTRIES,
  /** URLs fetched only as a guess (/sitemap.xml not declared anywhere). */
  guessedUrls: Set<string> = new Set()
): Promise<SitemapWalkResult> {
  const queue = [...new Set(sitemapUrls.map((url) => resolveLocation(url, url)).filter((url): url is string => !!url))];
  const queued = new Set(queue);
  const fetched: SitemapWalkResult["fetched"] = new Map();
  const entries: SitemapEntry[] = [];
  const seenEntries = new Set<string>();
  const pageUrls: string[] = [];
  const files: SitemapFileStat[] = [];
  let coverageLimited = false;
  const sitemapOptions: FetchOptions = {
    ...options,
    maxBodyBytes: Math.max(options.maxBodyBytes ?? 0, SITEMAP_MAX_BYTES)
  };

  while (queue.length > 0) {
    const remainingFiles = maxFiles - fetched.size;

    if (remainingFiles <= 0) {
      coverageLimited = true;
      break;
    }

    const wave = queue.splice(0, Math.min(SITEMAP_FETCH_CONCURRENCY, remainingFiles));
    const results = await Promise.allSettled(
      wave.map((url) => fetchTextWithRetry(url, sitemapOptions, { gunzip: true }))
    );

    results.forEach((result, index) => {
      const sitemapUrl = wave[index];

      if (result.status !== "fulfilled") {
        fetched.set(sitemapUrl, null);
        return;
      }

      const response = result.value;

      if (response.status < 200 || response.status >= 300) {
        fetched.set(sitemapUrl, { status: response.status, kind: "unknown" });
        return;
      }

      const parsed = parseSitemap(response.text);
      fetched.set(sitemapUrl, { status: response.status, kind: parsed.kind });
      const truncated = response.truncated === true;
      files.push({
        url: sitemapUrl,
        declared: !guessedUrls.has(sitemapUrl),
        kind: parsed.kind,
        bytes: response.bodyBytes ?? Buffer.byteLength(response.text),
        truncated,
        entryCount: parsed.kind === "sitemapindex" ? parsed.sitemaps.length : parsed.entries.length,
        problem: sitemapFormatProblem(response.text, parsed.kind, truncated),
      });

      for (const child of parsed.sitemaps) {
        const location = resolveLocation(child, response.finalUrl);

        if (location && !queued.has(location)) {
          queued.add(location);
          queue.push(location);
        }
      }

      for (const entry of parsed.entries) {
        const location = resolveLocation(entry.url, response.finalUrl);

        if (!location || seenEntries.has(location)) {
          continue;
        }

        if (entries.length >= maxEntries) {
          coverageLimited = true;
          break;
        }

        seenEntries.add(location);
        const alternates = (entry.alternates ?? [])
          .map((alt) => ({ lang: alt.lang, url: resolveLocation(alt.url, response.finalUrl) }))
          .filter((alt): alt is { lang: string; url: string } => alt.url !== null);
        entries.push(alternates.length > 0 ? { url: location, lastmod: entry.lastmod, alternates } : { url: location, lastmod: entry.lastmod });

        if (shouldSkipUrl(new URL(location))) {
          continue;
        }

        pageUrls.push(location);
      }
    });
  }

  return { entries, pageUrls, fetched, files, coverageLimited };
}

export function compareUrls(left: string, right: string): number {
  return left.localeCompare(right);
}

export function getSitemapBucketKey(url: string): string {
  const segments = new URL(url).pathname
    .split("/")
    .filter(Boolean)
    .map((segment) => segment.toLowerCase());

  if (segments.length === 0) {
    return "/";
  }

  const bucketSegments: string[] = [];
  let index = 0;

  if (LOCALE_SEGMENT_PATTERN.test(segments[0] ?? "")) {
    bucketSegments.push(getPrimaryLangTag(segments[0]) ?? segments[0]);
    index = 1;
  }

  bucketSegments.push(segments[index] ?? "(root)");
  return bucketSegments.join("/");
}

export function pickRepresentativeUrls(urls: string[], count: number): string[] {
  const sortedUrls = [...urls].sort(compareUrls);

  if (count >= sortedUrls.length) {
    return sortedUrls;
  }

  const selected: string[] = [];
  const usedIndexes = new Set<number>();

  for (let slot = 0; slot < count; slot += 1) {
    let index = Math.min(
      sortedUrls.length - 1,
      Math.floor(((slot + 0.5) * sortedUrls.length) / count)
    );

    if (usedIndexes.has(index)) {
      for (let offset = 1; offset < sortedUrls.length; offset += 1) {
        const forward = index + offset;

        if (forward < sortedUrls.length && !usedIndexes.has(forward)) {
          index = forward;
          break;
        }

        const backward = index - offset;

        if (backward >= 0 && !usedIndexes.has(backward)) {
          index = backward;
          break;
        }
      }
    }

    if (usedIndexes.has(index)) {
      continue;
    }

    usedIndexes.add(index);
    selected.push(sortedUrls[index]);
  }

  return selected;
}

export function sampleSitemapSeeds(
  seedUrls: string[],
  sampleSize: number,
  filters: PathFilters,
  excludedUrls: Set<string>
): string[] {
  if (sampleSize < 1) {
    return [];
  }

  const seenKeys = new Set<string>();
  const candidateUrls = seedUrls
    .map(stripHash)
    .filter((url) => {
      const key = normalizeUrl(url);
      if (seenKeys.has(key)) return false;
      seenKeys.add(key);
      return true;
    })
    .filter((url) => !excludedUrls.has(normalizeUrl(url)))
    .filter((url) => matchesPathFilters(url, filters));

  if (candidateUrls.length <= sampleSize) {
    return candidateUrls.sort(compareUrls);
  }

  const buckets = new Map<string, string[]>();

  for (const url of candidateUrls) {
    const bucketKey = getSitemapBucketKey(url);
    const bucketUrls = buckets.get(bucketKey);

    if (bucketUrls) {
      bucketUrls.push(url);
      continue;
    }

    buckets.set(bucketKey, [url]);
  }

  const bucketEntries = [...buckets.entries()]
    .map(([key, urls]) => ({
      key,
      urls: urls.sort(compareUrls)
    }))
    .sort((left, right) => {
      if (right.urls.length !== left.urls.length) {
        return right.urls.length - left.urls.length;
      }

      return left.key.localeCompare(right.key);
    });
  const bucketEntriesByKey = new Map(bucketEntries.map((entry) => [entry.key, entry]));

  const quotas = new Map<string, number>();

  if (sampleSize < bucketEntries.length) {
    for (const entry of bucketEntries.slice(0, sampleSize)) {
      quotas.set(entry.key, 1);
    }
  } else {
    let remaining = sampleSize;

    for (const entry of bucketEntries) {
      quotas.set(entry.key, 1);
      remaining -= 1;
    }

    const totalExtraCapacity = bucketEntries.reduce(
      (total, entry) => total + Math.max(0, entry.urls.length - 1),
      0
    );

    if (remaining > 0 && totalExtraCapacity > 0) {
      const rankedBuckets = bucketEntries
        .map((entry) => {
          const capacity = Math.max(0, entry.urls.length - 1);

          if (capacity === 0) {
            return null;
          }

          const exactShare = (remaining * capacity) / totalExtraCapacity;
          const baseShare = Math.min(capacity, Math.floor(exactShare));

          quotas.set(entry.key, (quotas.get(entry.key) ?? 0) + baseShare);

          return {
            key: entry.key,
            remainder: exactShare - baseShare,
            size: entry.urls.length
          };
        })
        .filter((entry): entry is { key: string; remainder: number; size: number } => entry !== null)
        .sort((left, right) => {
          if (right.remainder !== left.remainder) {
            return right.remainder - left.remainder;
          }

          if (right.size !== left.size) {
            return right.size - left.size;
          }

          return left.key.localeCompare(right.key);
        });

      let allocated = 0;

      for (const entry of bucketEntries) {
        allocated += Math.max(0, (quotas.get(entry.key) ?? 0) - 1);
      }

      let leftovers = remaining - allocated;

      while (leftovers > 0) {
        let progressed = false;

        for (const rankedEntry of rankedBuckets) {
          const bucket = bucketEntriesByKey.get(rankedEntry.key);

          if (!bucket) {
            continue;
          }

          const currentQuota = quotas.get(rankedEntry.key) ?? 0;

          if (currentQuota >= bucket.urls.length) {
            continue;
          }

          quotas.set(rankedEntry.key, currentQuota + 1);
          leftovers -= 1;
          progressed = true;

          if (leftovers === 0) {
            break;
          }
        }

        if (!progressed) {
          break;
        }
      }
    }
  }

  const selectedUrls: string[] = [];

  for (const entry of bucketEntries) {
    const quota = quotas.get(entry.key) ?? 0;

    if (quota < 1) {
      continue;
    }

    selectedUrls.push(...pickRepresentativeUrls(entry.urls, quota));
  }

  return selectedUrls.slice(0, sampleSize);
}

export interface InspectInfrastructureOptions {
  /** Report llms.txt state (only under --agent-readiness; C9). */
  agentReadiness?: boolean;
  /** Delay before retrying a 5xx/429 robots.txt. Default 2000 ms. */
  robotsRetryDelayMs?: number;
}

/** RFC 9309: crawlers must parse at least 500 KiB. Google ignores the rest. */
export const ROBOTS_TXT_PARSE_LIMIT = 500 * 1024;

function isRobotsServerError(status: number): boolean {
  return status >= 500 || status === 429;
}

async function fetchRobotsTxt(url: string, options: FetchOptions, retryDelayMs: number) {
  const first = await fetchTextWithRetry(url, options);
  if (!isRobotsServerError(first.status)) return first;
  await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
  try {
    return await fetchTextWithRetry(url, options);
  } catch {
    return first;
  }
}

function truncateUtf8(text: string, maxBytes: number): string {
  const bytes = Buffer.from(text);
  if (bytes.byteLength <= maxBytes) return text;
  return bytes.subarray(0, maxBytes).toString("utf8");
}

export async function inspectInfrastructure(
  startUrl: string,
  options: FetchOptions,
  collectSitemapUrls: boolean,
  maxSeedUrls: number,
  infraOptions: InspectInfrastructureOptions = {}
): Promise<InspectInfrastructureResult> {
  const origin = new URL(startUrl).origin;
  const robotsUrl = new URL("/robots.txt", origin).toString();
  const sitemapUrl = new URL("/sitemap.xml", origin).toString();
  const llmsTxtUrl = new URL("/llms.txt", origin).toString();
  const issues: Issue[] = [];

  const robotsTxt = {
    url: robotsUrl,
    present: false,
    status: null as number | null,
    sitemaps: [] as string[],
    blocksAllCrawlers: false,
    rules: {} as RobotsRules,
  } as InfrastructureReport["robotsTxt"];

  const sitemap = {
    url: sitemapUrl,
    present: false,
    status: null as number | null,
    urlCount: 0,
    knownUrls: 0,
    coverageLimited: false,
    isIndex: false
  };

  const llmsTxt = {
    url: llmsTxtUrl,
    present: false,
    status: null as number | null,
    isEmpty: false
  };

  let robotsText: string | null = null;
  let robotsGroups: RobotsGroup[] = [];
  let llmsText: string | null = null;

  const [robotsResult, llmsTxtResult] = await Promise.allSettled([
    fetchRobotsTxt(robotsUrl, options, infraOptions.robotsRetryDelayMs ?? 2000),
    fetchTextWithRetry(llmsTxtUrl, options)
  ]);

  if (robotsResult.status === "fulfilled") {
    robotsTxt.status = robotsResult.value.status;

    if (robotsResult.value.status >= 200 && robotsResult.value.status < 300) {
      robotsTxt.present = true;
      const fullBytes = robotsResult.value.bodyBytes ?? Buffer.byteLength(robotsResult.value.text);
      robotsText = truncateUtf8(robotsResult.value.text, ROBOTS_TXT_PARSE_LIMIT);
      if (fullBytes > ROBOTS_TXT_PARSE_LIMIT || robotsResult.value.truncated) {
        pushIssue(
          issues,
          makeIssue(
            "ROBOTS_TXT_TRUNCATED",
            "low",
            `robots.txt is ${Math.round(fullBytes / 1024)} KiB. Google reads only the first 500 KiB, so rules after that are ignored.`,
            "Shorten robots.txt: consolidate rules and remove comments or long lists so everything fits in 500 KiB."
          )
        );
      }
      for (const issue of lintRobotsTxt(robotsText, robotsResult.value.contentType)) pushIssue(issues, issue);
      const licenses = extractRobotsLicenses(robotsText);
      if (licenses.length > 0) robotsTxt.licenses = licenses;
      const parsed = summarizeRobotsTxt(robotsText);
      robotsGroups = parsed.groups;
      robotsTxt.sitemaps = parsed.sitemaps;
      robotsTxt.blocksAllCrawlers = parsed.blocksAllCrawlers;
      robotsTxt.rules = parsed.rules;

      if (parsed.blocksAllCrawlers) {
        pushIssue(
          issues,
          makeIssue(
            "ROBOTS_BLOCKS_ALL",
            "high",
            "robots.txt blocks all crawlers with `Disallow: /` for `User-agent: *`.",
            "Confirm whether the site should actually be blocked from search engines."
          )
        );
      }

      if (parsed.sitemaps.length === 0) {
        pushIssue(
          issues,
          makeIssue(
            "ROBOTS_NO_SITEMAP",
            "low",
            "robots.txt does not list a sitemap.",
            "Add at least one `Sitemap:` directive so crawlers can discover important URLs faster."
          )
        );
      }
    } else if (isRobotsServerError(robotsResult.value.status)) {
      pushIssue(
        issues,
        makeIssue(
          "ROBOTS_TXT_SERVER_ERROR",
          "high",
          `robots.txt returns ${robotsResult.value.status}. Under RFC 9309 crawlers must treat a 5xx as complete disallow, and Google treats 429 the same way.`,
          "Fix the server so robots.txt returns 200, or 404 if you have none."
        )
      );
    } else {
      pushIssue(
        issues,
        makeIssue(
          "ROBOTS_MISSING",
          "medium",
          "robots.txt is missing or returns a non-success status.",
          "Publish a valid robots.txt file, even if it only allows all crawling and lists the sitemap."
        )
      );
    }
  } else {
    pushIssue(
      issues,
      makeIssue(
        "ROBOTS_UNREACHABLE",
        "medium",
        "robots.txt could not be fetched.",
        "Verify that the site is reachable and serving infrastructure files consistently."
      )
    );
  }

  // One walk over /sitemap.xml and every sitemap declared in robots.txt.
  // The /sitemap.xml fetch is shared with the walk (first in the queue).
  const declaredSitemaps = new Set(robotsTxt.sitemaps.map((url) => resolveLocation(url, url)));
  const walk = await walkSitemaps(
    [sitemapUrl, ...robotsTxt.sitemaps],
    options,
    MAX_SITEMAP_FILES,
    MAX_SITEMAP_ENTRIES,
    declaredSitemaps.has(sitemapUrl) ? new Set() : new Set([sitemapUrl])
  );
  const rootSitemap = walk.fetched.get(sitemapUrl);

  if (rootSitemap) {
    sitemap.status = rootSitemap.status;

    if (rootSitemap.status >= 200 && rootSitemap.status < 300) {
      sitemap.present = true;
      sitemap.isIndex = rootSitemap.kind === "sitemapindex";
    } else if (robotsTxt.sitemaps.length === 0) {
      pushIssue(
        issues,
        makeIssue(
          "SITEMAP_MISSING",
          "medium",
          "sitemap.xml is missing or returns a non-success status.",
          "Publish a sitemap.xml file or ensure the sitemap declared in robots.txt is accessible."
        )
      );
    }
  } else if (robotsTxt.sitemaps.length === 0) {
    pushIssue(
      issues,
      makeIssue(
        "SITEMAP_UNREACHABLE",
        "medium",
        "sitemap.xml could not be fetched.",
        "Verify that the site exposes a sitemap and that the file is publicly reachable."
      )
    );
  }

  sitemap.urlCount = walk.entries.length;
  sitemap.coverageLimited = walk.coverageLimited;

  for (const issue of [
    ...checkSitemapLastmod(walk.entries),
    ...checkSitemapLastmodReliability(walk.entries),
    ...checkSitemapFiles(walk.files),
  ]) {
    pushIssue(issues, issue);
  }

  if (llmsTxtResult.status === "fulfilled") {
    llmsTxt.status = llmsTxtResult.value.status;

    if (llmsTxtResult.value.status >= 200 && llmsTxtResult.value.status < 300) {
      llmsTxt.present = true;
      llmsText = llmsTxtResult.value.text;
      llmsTxt.isEmpty = llmsTxtResult.value.text.trim().length === 0;

      if (llmsTxt.isEmpty) {
        pushIssue(
          issues,
          makeIssue(
            "LLMSTXT_EMPTY",
            "low",
            "llms.txt is present but empty.",
            "Add guidance that helps AI systems understand your canonical docs, product areas, or key content."
          )
        );
      }
    } else if (llmsTxtResult.value.status >= 500 && infraOptions.agentReadiness) {
      pushIssue(
        issues,
        makeIssue(
          "LLMSTXT_UNREACHABLE",
          "low",
          `llms.txt returns ${llmsTxtResult.value.status}. Tools that read it (such as Lighthouse's experimental agentic audit) treat a server error as a failure; a 404 just means not applicable.`,
          "Return 200 with the file, or 404 if you don't publish one."
        )
      );
    } else if (infraOptions.agentReadiness) {
      pushIssue(
        issues,
        makeIssue(
          "LLMSTXT_MISSING",
          "info",
          "No llms.txt. It's optional: Google Search doesn't use llms.txt; some agent tools and Chrome's experimental Lighthouse Agentic Browsing audit read it.",
          "Publish llms.txt only if you want to give agent tools a curated map of your key content."
        )
      );
    }
  } else if (infraOptions.agentReadiness) {
    pushIssue(
      issues,
      makeIssue(
        "LLMSTXT_UNREACHABLE",
        "low",
        "llms.txt could not be fetched.",
        "Check that the server answers requests for /llms.txt (200 with the file, or 404 if you don't publish one)."
      )
    );
  }

  // knownUrls counts every declared page URL (urlCount minus non-page files);
  // crawl seeds are a capped prefix of them.
  sitemap.knownUrls = walk.pageUrls.length;
  const crawlSeeds = collectSitemapUrls ? walk.pageUrls.slice(0, maxSeedUrls) : [];

  return {
    crawlSeeds,
    sitemapPageUrls: walk.pageUrls,
    sitemapHreflang: new Map(walk.entries.filter((e) => e.alternates).map((e) => [e.url, e.alternates ?? []])),
    report: {
      robotsTxt,
      sitemap,
      llmsTxt,
      issues
    },
    robotsText,
    robotsGroups,
    llmsText
  };
}
