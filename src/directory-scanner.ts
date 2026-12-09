import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative } from "node:path";

import { load } from "cheerio";

import { buildKeywordSummary, extractTermFrequencies, matchKeywordsOnPage } from "./keywords.js";
import type { PageTextContent } from "./keywords.js";
import { countWords, extractVisibleText } from "./crawl/text.js";
import type { KeywordSummary, PageReport, SiteReport, TermFrequency } from "./types.js";

const HTML_EXTENSIONS = new Set([".html", ".htm"]);
const DEFAULT_BATCH_SIZE = 20;

async function findHtmlFiles(directory: string): Promise<string[]> {
  const results: string[] = [];
  const entries = await readdir(directory, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = join(directory, entry.name);

    if (entry.isDirectory()) {
      results.push(...await findHtmlFiles(fullPath));
    } else if (entry.isFile()) {
      const extension = entry.name.slice(entry.name.lastIndexOf(".")).toLowerCase();

      if (HTML_EXTENSIONS.has(extension)) {
        results.push(fullPath);
      }
    }
  }

  return results;
}

function absoluteHttpUrl(value: string | undefined): URL | null {
  const trimmed = value?.trim();

  if (!trimmed) {
    return null;
  }

  try {
    const url = new URL(trimmed);
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

/**
 * Page identity comes from the file path (so paginated pages that canonicalize
 * to page 1 stay distinct). When the document declares an absolute URL
 * (og:url, <base href>, canonical), its origin is used to make it absolute.
 */
function detectPageUrl(html: string, filePath: string, baseDirectory: string): string {
  const $ = load(html);
  const relativePath = relative(baseDirectory, filePath);
  const path = "/" + relativePath.replace(/\\/g, "/").replace(/(^|\/)index\.html?$/i, "$1");
  const declared =
    absoluteHttpUrl($('meta[property="og:url"]').attr("content")) ??
    absoluteHttpUrl($("base").attr("href")) ??
    absoluteHttpUrl($('link[rel="canonical" i]').attr("href"));

  return declared ? new URL(path, declared.origin).toString() : path;
}

function parseLocalFile(
  html: string,
  pageUrl: string,
  keywords: string[]
): PageReport {
  const $ = load(html);

  const title =
    $("title")
      .filter((_, element) => $(element).closest("svg, math").length === 0)
      .first()
      .text()
      .replace(/\s+/g, " ")
      .trim() || null;
  const metaDescription =
    $('meta[name="description" i]').attr("content")?.replace(/\s+/g, " ").trim() || null;
  const h1s = $("h1")
    .map((_, element) => $(element).text().replace(/\s+/g, " ").trim())
    .get()
    .filter(Boolean);
  const bodyText = extractVisibleText($) || null;
  const wordCount = countWords(bodyText);

  const page: PageReport = {
    url: pageUrl,
    finalUrl: pageUrl,
    status: 200,
    contentType: "text/html",
    redirectChain: [],
    checks: {
      title,
      titleLength: title?.length ?? 0,
      metaDescription,
      metaDescriptionLength: metaDescription?.length ?? 0,
      canonical: $('link[rel="canonical" i]').attr("href")?.trim() || null,
      htmlLang: $("html").attr("lang")?.trim() || null,
      expectedLocale: null,
      hreflang: [],
      robotsMeta: null,
      h1s,
      wordCount,
      imagesTotal: $("img").length,
      imagesMissingAlt: 0,
      internalLinks: 0,
      incomingInternalLinks: 0,
      internalLinksWithoutAnchorText: 0,
      internalLinksWithNonDescriptiveAnchorText: 0,
      externalLinks: 0,
      inSitemap: false,
      openGraph: {
        title: $('meta[property="og:title"]').attr("content")?.trim() || null,
        description: $('meta[property="og:description"]').attr("content")?.trim() || null,
        image: $('meta[property="og:image"]').attr("content")?.trim() || null,
      },
      schemaTypes: [],
      bodyText,
    },
    issues: [],
    discoveredLinks: [],
  };

  if (keywords.length > 0) {
    const content: PageTextContent = {
      title: title ?? "",
      metaDescription: metaDescription ?? "",
      h1Text: h1s.join(" "),
      bodyText: bodyText ?? "",
    };

    page.keywordMatches = matchKeywordsOnPage(keywords, content);
  }

  return page;
}

export interface DirectoryScanOptions {
  keywords: string[];
  extractTerms: boolean;
  topTermsCount: number;
  /** Keep `checks.bodyText` in the returned report. Default false. */
  includeBodyText?: boolean;
}

export async function scanDirectory(
  directory: string,
  options: DirectoryScanOptions
): Promise<SiteReport> {
  const dirStat = await stat(directory);

  if (!dirStat.isDirectory()) {
    throw new Error(`"${directory}" is not a directory.`);
  }

  const htmlFiles = await findHtmlFiles(directory);

  if (htmlFiles.length === 0) {
    throw new Error(`No .html or .htm files found in "${directory}".`);
  }

  const pages: PageReport[] = [];

  for (let i = 0; i < htmlFiles.length; i += DEFAULT_BATCH_SIZE) {
    const batch = htmlFiles.slice(i, i + DEFAULT_BATCH_SIZE);
    const batchPages = await Promise.all(
      batch.map(async (filePath) => {
        const html = await readFile(filePath, "utf8");
        const pageUrl = detectPageUrl(html, filePath, directory);
        return parseLocalFile(html, pageUrl, options.keywords);
      })
    );
    pages.push(...batchPages);
  }

  const keywordSummary: KeywordSummary[] | undefined =
    options.keywords.length > 0 ? buildKeywordSummary(options.keywords, pages) : undefined;

  const topTerms: TermFrequency[] | undefined =
    options.extractTerms ? extractTermFrequencies(pages, options.topTermsCount) : undefined;

  if (!options.includeBodyText) {
    for (const page of pages) {
      page.checks.bodyText = null;
    }
  }

  return {
    startUrl: directory,
    infrastructure: {
      robotsTxt: {
        url: "",
        present: false,
        status: null,
        sitemaps: [],
        blocksAllCrawlers: false,
      },
      sitemap: {
        url: "",
        present: false,
        status: null,
        urlCount: 0,
        knownUrls: 0,
        coverageLimited: false,
        isIndex: false,
      },
      llmsTxt: {
        url: "",
        present: false,
        status: null,
        isEmpty: false,
      },
      issues: [],
    },
    summary: {
      crawledPages: pages.length,
      issueTotals: { high: 0, medium: 0, low: 0, info: 0 },
      pagesWithNoindex: 0,
      pagesMissingTitle: 0,
      pagesMissingDescription: 0,
      internalLinksChecked: 0,
      pagesWithBrokenInternalLinks: 0,
      pagesWithRedirectingInternalLinks: 0,
      pagesWithAnchorTextIssues: 0,
      pagesWithFewIncomingInternalLinks: 0,
      orphanCandidatePages: 0,
      pagesMissingFromSitemap: 0,
      pagesWithHreflangIssues: 0,
      topIssues: [],
      duplicateTitles: [],
      duplicateMetaDescriptions: [],
    },
    pages,
    lighthouse: [],
    keywordSummary,
    topTerms,
  };
}
