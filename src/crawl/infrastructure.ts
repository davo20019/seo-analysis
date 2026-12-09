import type { InfrastructureReport, Issue } from "../types.js";
import {
  parseRobotsRules,
  type RobotsRules,
} from "../checks/robots-checks.js";
import {
  parseSitemapXml,
  parseSitemapIndex,
  checkSitemapLastmod,
  type SitemapEntry,
} from "../checks/sitemap-checks.js";
import { fetchTextWithRetry, type FetchOptions } from "./http.js";
import {
  LOCALE_SEGMENT_PATTERN,
  MAX_SITEMAP_FILES,
  getPrimaryLangTag,
  makeIssue,
  matchesPathFilters,
  normalizeUrl,
  pushIssue,
  shouldSkipUrl,
  type PathFilters,
} from "./util.js";

export interface InspectInfrastructureResult {
  crawlSeeds: string[];
  report: InfrastructureReport;
  robotsText: string | null;
  llmsText: string | null;
}

export interface CollectSitemapSeedsResult {
  coverageLimited: boolean;
  urls: string[];
}

export function parseRobotsTxt(text: string): { blocksAllCrawlers: boolean; sitemaps: string[]; rules: RobotsRules } {
  const lines = text.split(/\r?\n/);
  const sitemaps: string[] = [];
  let currentAppliesToAll = false;
  let blocksAllCrawlers = false;

  for (const rawLine of lines) {
    const line = rawLine.replace(/#.*$/, "").trim();

    if (!line) {
      currentAppliesToAll = false;
      continue;
    }

    const separatorIndex = line.indexOf(":");

    if (separatorIndex === -1) {
      continue;
    }

    const key = line.slice(0, separatorIndex).trim().toLowerCase();
    const value = line.slice(separatorIndex + 1).trim();

    if (key === "user-agent") {
      currentAppliesToAll = value === "*";
      continue;
    }

    if (key === "sitemap" && value) {
      sitemaps.push(value);
      continue;
    }

    if (currentAppliesToAll && key === "disallow" && value === "/") {
      blocksAllCrawlers = true;
    }
  }

  const rules = parseRobotsRules(text);

  return {
    blocksAllCrawlers,
    sitemaps: [...new Set(sitemaps)],
    rules,
  };
}

export function extractSitemapLocations(text: string, baseUrl: string): string[] {
  const matches = text.matchAll(/<loc\b[^>]*>([\s\S]*?)<\/loc>/gi);
  const locations = new Set<string>();

  for (const match of matches) {
    const rawLocation = match[1]?.replace(/<!\[CDATA\[|\]\]>/g, "").trim();

    if (!rawLocation) {
      continue;
    }

    try {
      locations.add(normalizeUrl(new URL(rawLocation, baseUrl).toString()));
    } catch {
      continue;
    }
  }

  return [...locations];
}

export async function collectSitemapSeeds(
  sitemapUrls: string[],
  options: FetchOptions,
  maxUrls: number
): Promise<CollectSitemapSeedsResult> {
  const queue = [...new Set(sitemapUrls.map(normalizeUrl))];
  const visitedSitemaps = new Set<string>();
  const seedUrls = new Set<string>();
  let coverageLimited = false;

  while (queue.length > 0) {
    if (visitedSitemaps.size >= MAX_SITEMAP_FILES || seedUrls.size >= maxUrls) {
      coverageLimited = true;
      break;
    }

    const sitemapUrl = queue.shift();

    if (!sitemapUrl || visitedSitemaps.has(sitemapUrl)) {
      continue;
    }

    visitedSitemaps.add(sitemapUrl);

    try {
      const response = await fetchTextWithRetry(sitemapUrl, options);

      if (response.status < 200 || response.status >= 300) {
        continue;
      }

      const locations = extractSitemapLocations(response.text, response.finalUrl);

      if (/<sitemapindex[\s>]/i.test(response.text)) {
        for (const location of locations) {
          if (!visitedSitemaps.has(location) && queue.length < MAX_SITEMAP_FILES * 4) {
            queue.push(location);
          }
        }

        continue;
      }

      for (const location of locations) {
        try {
          if (shouldSkipUrl(new URL(location))) {
            continue;
          }
        } catch {
          continue;
        }

        seedUrls.add(location);

        if (seedUrls.size >= maxUrls) {
          coverageLimited = true;
          break;
        }
      }
    } catch {
      continue;
    }
  }

  return {
    coverageLimited,
    urls: [...seedUrls]
  };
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

  const candidateUrls = [...new Set(seedUrls.map(normalizeUrl))]
    .filter((url) => !excludedUrls.has(url))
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

export async function inspectInfrastructure(
  startUrl: string,
  options: FetchOptions,
  collectSitemapUrls: boolean,
  maxSeedUrls: number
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
  };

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
  let llmsText: string | null = null;

  const [robotsResult, sitemapResult, llmsTxtResult] = await Promise.allSettled([
    fetchTextWithRetry(robotsUrl, options),
    fetchTextWithRetry(sitemapUrl, options),
    fetchTextWithRetry(llmsTxtUrl, options)
  ]);

  if (robotsResult.status === "fulfilled") {
    robotsTxt.status = robotsResult.value.status;

    if (robotsResult.value.status >= 200 && robotsResult.value.status < 300) {
      robotsTxt.present = true;
      robotsText = robotsResult.value.text;
      const parsed = parseRobotsTxt(robotsResult.value.text);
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

  if (sitemapResult.status === "fulfilled") {
    sitemap.status = sitemapResult.value.status;

    if (sitemapResult.value.status >= 200 && sitemapResult.value.status < 300) {
      sitemap.present = true;
      const xml = sitemapResult.value.text;
      sitemap.isIndex = /<sitemapindex[\s>]/i.test(xml);

      let allEntries: SitemapEntry[] = [];

      if (sitemap.isIndex) {
        const NESTED_CAP = 50;
        const nestedUrls = parseSitemapIndex(xml);
        const limited = nestedUrls.slice(0, NESTED_CAP);
        const nestedResults = await Promise.allSettled(
          limited.map((u) => fetchTextWithRetry(u, options))
        );
        for (const r of nestedResults) {
          if (r.status === "fulfilled" && r.value.status >= 200 && r.value.status < 300) {
            allEntries.push(...parseSitemapXml(r.value.text));
          }
        }
        sitemap.urlCount = allEntries.length;
        if (nestedUrls.length > NESTED_CAP) {
          sitemap.coverageLimited = true;
        }
      } else {
        allEntries = parseSitemapXml(xml);
        sitemap.urlCount = allEntries.length;
      }

      for (const issue of checkSitemapLastmod(allEntries)) {
        pushIssue(issues, issue);
      }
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
    } else {
      pushIssue(
        issues,
        makeIssue(
          "LLMSTXT_MISSING",
          "low",
          "llms.txt is missing or returns a non-success status.",
          "Publish llms.txt if you want to provide AI crawlers with a concise map of important content."
        )
      );
    }
  } else {
    pushIssue(
      issues,
      makeIssue(
        "LLMSTXT_UNREACHABLE",
        "low",
        "llms.txt could not be fetched.",
        "Verify that the file is publicly reachable if you want to support AI crawler guidance."
      )
    );
  }

  let crawlSeeds: string[] = [];

  if (collectSitemapUrls) {
    const sitemapTargets = [...new Set([sitemapUrl, ...robotsTxt.sitemaps])];
    const sitemapSeedResult = await collectSitemapSeeds(sitemapTargets, options, maxSeedUrls);
    crawlSeeds = sitemapSeedResult.urls;
    sitemap.knownUrls = crawlSeeds.length;
    sitemap.coverageLimited = sitemapSeedResult.coverageLimited;
  }

  return {
    crawlSeeds,
    report: {
      robotsTxt,
      sitemap,
      llmsTxt,
      issues
    },
    robotsText,
    llmsText
  };
}
