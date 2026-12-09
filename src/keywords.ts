import type {
  KeywordLocationCounts,
  KeywordMatch,
  KeywordSummary,
  PageReport,
  TermFrequency,
} from "./types.js";

// ---------------------------------------------------------------------------
// Stop words
// ---------------------------------------------------------------------------

export const STOP_WORDS = new Set<string>([
  "a", "about", "above", "after", "again", "against", "ain", "all", "also",
  "am", "an", "and", "any", "are", "aren", "as", "at", "be", "because",
  "been", "before", "being", "below", "between", "both", "but", "by",
  "can", "cannot", "could", "couldn", "d", "did", "didn", "do", "does",
  "doesn", "doing", "don", "down", "during", "each", "even", "few", "for",
  "from", "further", "get", "got", "had", "hadn", "has", "hasn", "have",
  "haven", "having", "he", "her", "here", "hers", "herself", "him",
  "himself", "his", "how", "i", "if", "in", "into", "is", "isn", "it",
  "its", "itself", "just", "let", "ll", "m", "ma", "may", "me", "mightn",
  "more", "most", "mustn", "my", "myself", "need", "needn", "no", "nor",
  "not", "now", "o", "of", "off", "on", "once", "only", "or", "other",
  "our", "ours", "ourselves", "out", "over", "own", "re", "s", "same",
  "shan", "she", "should", "shouldn", "so", "some", "such", "t", "than",
  "that", "the", "their", "theirs", "them", "themselves", "then", "there",
  "these", "they", "this", "those", "through", "to", "too", "under",
  "until", "up", "us", "ve", "very", "was", "wasn", "we", "were", "weren",
  "what", "when", "where", "which", "while", "who", "whom", "why", "will",
  "with", "won", "would", "wouldn", "y", "you", "your", "yours",
  "yourself", "yourselves", "been", "being", "having", "doing",
  // Extra common web/content stop words
  "ago", "already", "always", "another", "anything", "around", "back",
  "come", "coming", "else", "everything", "find", "first", "follow",
  "give", "go", "going", "good", "great", "home", "however", "include",
  "keep", "know", "last", "like", "look", "make", "many", "might",
  "much", "must", "new", "next", "old", "one", "part", "place", "right",
  "said", "say", "see", "set", "since", "still", "sure", "take", "tell",
  "thing", "think", "though", "three", "time", "two", "use", "used",
  "using", "via", "want", "way", "well", "whole", "within", "work",
  "year", "yet",
]);

// ---------------------------------------------------------------------------
// PageTextContent interface
// ---------------------------------------------------------------------------

export interface PageTextContent {
  title: string;
  metaDescription: string;
  h1Text: string;
  bodyText: string;
}

// ---------------------------------------------------------------------------
// countOccurrences
// ---------------------------------------------------------------------------

const keywordRegexCache = new Map<string, RegExp>();

function keywordRegex(keyword: string): RegExp | null {
  const kw = keyword.normalize("NFC").trim();
  if (!kw) return null;
  let re = keywordRegexCache.get(kw);
  if (!re) {
    const body = kw
      .split(/\s+/)
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("\\s+");
    // Whole-word match: no letter/number/combining mark directly before or after.
    re = new RegExp(`(?<![\\p{L}\\p{N}\\p{M}])${body}(?![\\p{L}\\p{N}\\p{M}])`, "giu");
    if (keywordRegexCache.size > 1000) keywordRegexCache.clear();
    keywordRegexCache.set(kw, re);
  }
  re.lastIndex = 0;
  return re;
}

/**
 * Count non-overlapping, case-insensitive, whole-word occurrences of `keyword`
 * in `text`. Unicode-aware (NFC-normalised; "car" doesn't match "card";
 * accent-sensitive, so "informacion" doesn't match "información").
 */
export function countOccurrences(text: string, keyword: string): number {
  const re = keywordRegex(keyword);
  if (!re || !text) return 0;
  const matches = text.normalize("NFC").match(re);
  return matches ? matches.length : 0;
}

// ---------------------------------------------------------------------------
// matchKeywordsOnPage
// ---------------------------------------------------------------------------

/**
 * For each keyword, count occurrences in each page location and return
 * a `KeywordMatch` array.
 */
export function matchKeywordsOnPage(
  keywords: string[],
  content: PageTextContent,
): KeywordMatch[] {
  return keywords.map((keyword) => {
    const title = countOccurrences(content.title, keyword);
    const h1 = countOccurrences(content.h1Text, keyword);
    const metaDescription = countOccurrences(content.metaDescription, keyword);
    const body = countOccurrences(content.bodyText, keyword);
    const locations: KeywordLocationCounts = { title, h1, metaDescription, body };
    return {
      keyword,
      locations,
      totalOccurrences: title + h1 + metaDescription + body,
    };
  });
}

// ---------------------------------------------------------------------------
// buildKeywordSummary
// ---------------------------------------------------------------------------

/**
 * Aggregate keyword matches across all pages.
 * Sort: 0-match keywords first, then ascending by page count.
 */
export function buildKeywordSummary(
  keywords: string[],
  pages: PageReport[],
): KeywordSummary[] {
  // Build a map: keyword -> accumulated summary data
  const summaryMap = new Map<
    string,
    { pages: number; totalOccurrences: number; locations: KeywordLocationCounts; urls: string[] }
  >();

  for (const kw of keywords) {
    summaryMap.set(kw, {
      pages: 0,
      totalOccurrences: 0,
      locations: { title: 0, h1: 0, metaDescription: 0, body: 0 },
      urls: [],
    });
  }

  for (const page of pages) {
    if (!page.keywordMatches) continue;
    for (const match of page.keywordMatches) {
      const entry = summaryMap.get(match.keyword);
      if (!entry) continue;
      if (match.totalOccurrences > 0) {
        entry.pages++;
        entry.totalOccurrences += match.totalOccurrences;
        entry.locations.title += match.locations.title;
        entry.locations.h1 += match.locations.h1;
        entry.locations.metaDescription += match.locations.metaDescription;
        entry.locations.body += match.locations.body;
        entry.urls.push(page.finalUrl);
      }
    }
  }

  const summaries: KeywordSummary[] = keywords.map((kw) => {
    const entry = summaryMap.get(kw)!;
    return { keyword: kw, ...entry };
  });

  // Sort: 0-match keywords first, then ascending by page count
  summaries.sort((a, b) => {
    if (a.totalOccurrences === 0 && b.totalOccurrences > 0) return -1;
    if (b.totalOccurrences === 0 && a.totalOccurrences > 0) return 1;
    return a.pages - b.pages;
  });

  return summaries;
}

// ---------------------------------------------------------------------------
// extractTermFrequencies — internal helpers
// ---------------------------------------------------------------------------

interface TermAccumulator {
  occurrences: number;
  pages: Set<string>;
  locations: KeywordLocationCounts;
  urls: Set<string>;
}

// Small high-frequency stopword lists (3+ letters; shorter tokens are dropped anyway).
const STOP_WORDS_BY_LANG: Record<string, Set<string>> = {
  es: new Set([
    "para", "por", "con", "una", "uno", "unos", "unas", "los", "las", "del", "que", "qué", "como", "cómo",
    "más", "mas", "pero", "sus", "este", "esta", "estos", "estas", "ese", "esa", "eso", "son", "sobre",
    "entre", "cuando", "muy", "sin", "también", "hasta", "desde", "donde", "dónde", "todo", "todos", "nos",
    "ser", "está", "están", "hay", "fue", "han", "sólo", "solo", "nuestro", "nuestra", "nuestros",
    "nuestras", "puede", "pueden", "tiene", "tienen", "cada", "otro", "otra", "aquí", "así", "les",
  ]),
  fr: new Set([
    "les", "des", "une", "pour", "avec", "dans", "sur", "par", "est", "sont", "pas", "plus", "que", "qui",
    "ces", "ses", "aux", "nous", "vous", "ils", "elles", "elle", "leur", "leurs", "mais", "comme", "cette",
    "cet", "été", "être", "tout", "tous", "très", "aussi", "sans", "sous", "notre", "nos", "votre", "vos",
    "son", "faire", "peut", "entre", "même",
  ]),
  pt: new Set([
    "para", "com", "uma", "uns", "umas", "por", "dos", "das", "nos", "nas", "que", "como", "mais", "mas",
    "seu", "sua", "seus", "suas", "este", "esta", "isso", "isto", "são", "está", "também", "pelo", "pela",
    "você", "vocês", "nosso", "nossa", "sobre", "entre", "quando", "muito", "sem", "até", "ser", "tem",
    "têm", "foi", "todo", "todos", "aqui", "onde",
  ]),
  de: new Set([
    "der", "die", "das", "und", "ist", "mit", "für", "von", "den", "dem", "des", "ein", "eine", "einer",
    "eines", "einem", "einen", "auf", "aus", "bei", "nach", "wie", "auch", "sich", "sie", "wir", "ihr",
    "ihre", "nicht", "oder", "aber", "wenn", "dass", "als", "noch", "mehr", "nur", "sind", "wird",
    "werden", "kann", "können", "über", "unter", "durch", "zum", "zur", "vom", "hier", "sehr", "alle",
    "unsere", "unser", "diese", "dieser", "dieses",
  ]),
};

const ALL_STOP_WORDS = new Set<string>([
  ...STOP_WORDS,
  ...Object.values(STOP_WORDS_BY_LANG).flatMap((s) => [...s]),
]);

/**
 * Stopwords for a page language: English always, plus the page language's
 * list; when the language is unknown, every supported list.
 */
function stopWordsFor(lang: string | null | undefined): Set<string> {
  const primary = (lang ?? "").trim().toLowerCase().split(/[-_]/)[0];
  if (!primary) return ALL_STOP_WORDS;
  const extra = STOP_WORDS_BY_LANG[primary];
  if (!extra) return STOP_WORDS;
  return new Set([...STOP_WORDS, ...extra]);
}

const stopWordCache = new Map<string, Set<string>>();

const TERM_RE = /[\p{L}\p{N}\p{M}]+(?:['\-][\p{L}\p{N}\p{M}]+)*/gu;

/**
 * Unicode-aware tokenizer for term extraction: NFC, lowercase, letters/numbers
 * (incl. accents, CJK, Cyrillic), internal hyphens/apostrophes kept, tokens
 * shorter than 3 characters and stopwords for `lang` dropped.
 */
export function tokenizeTerms(text: string, lang: string | null | undefined): string[] {
  const key = lang ?? "";
  let stops = stopWordCache.get(key);
  if (!stops) {
    stops = stopWordsFor(lang);
    stopWordCache.set(key, stops);
  }
  const normalized = text.normalize("NFC").toLowerCase().replace(/[’‘]/g, "'");
  const tokens = normalized.match(TERM_RE) ?? [];
  return tokens.filter((t) => [...t].length >= 3 && !stops.has(t));
}

/**
 * Add tokens from `text` into the accumulator map, tracking the page URL
 * and which location the text came from.
 */
function addTokensToAccumulator(
  text: string,
  location: keyof KeywordLocationCounts,
  pageUrl: string,
  acc: Map<string, TermAccumulator>,
  lang: string | null = null,
): void {
  const tokens = tokenizeTerms(text, lang);
  for (const token of tokens) {
    let entry = acc.get(token);
    if (!entry) {
      entry = {
        occurrences: 0,
        pages: new Set<string>(),
        locations: { title: 0, h1: 0, metaDescription: 0, body: 0 },
        urls: new Set<string>(),
      };
      acc.set(token, entry);
    }
    entry.occurrences++;
    entry.locations[location]++;
    entry.pages.add(pageUrl);
    entry.urls.add(pageUrl);
  }
}

// ---------------------------------------------------------------------------
// extractTermFrequencies
// ---------------------------------------------------------------------------

/**
 * Tokenize text from all pages, filter stop words and short words,
 * count frequency across the site, return top N as `TermFrequency[]`
 * sorted by occurrences descending. Stopwords follow each page's `htmlLang`.
 */
export function extractTermFrequencies(
  pages: PageReport[],
  topN: number,
): TermFrequency[] {
  const acc = new Map<string, TermAccumulator>();

  for (const page of pages) {
    const url = page.finalUrl;
    const checks = page.checks;

    const lang = checks.htmlLang ?? null;
    addTokensToAccumulator(checks.title ?? "", "title", url, acc, lang);
    addTokensToAccumulator(checks.metaDescription ?? "", "metaDescription", url, acc, lang);
    addTokensToAccumulator(checks.h1s.join(" "), "h1", url, acc, lang);
    addTokensToAccumulator(checks.bodyText ?? "", "body", url, acc, lang);
  }

  const results: TermFrequency[] = [];
  for (const [term, entry] of acc.entries()) {
    results.push({
      term,
      occurrences: entry.occurrences,
      pages: entry.pages.size,
      locations: entry.locations,
      urls: Array.from(entry.urls),
    });
  }

  results.sort((a, b) => b.occurrences - a.occurrences);
  return results.slice(0, topN);
}
