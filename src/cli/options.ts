export interface CliOptions {
  agentReadiness: boolean;
  concurrency: number | null;
  crux: boolean;
  gsc: boolean;
  gscProperty: string | null;
  gscDays: number | null;
  gscServiceAccountKeyFile: string | null;
  gscSetup: boolean;
  ga4: boolean;
  ga4Property: string | null;
  ga4Days: number | null;
  ga4ServiceAccountKeyFile: string | null;
  excludePathPatterns: string[];
  extract: string | null;
  extractFile: string | null;
  fullSitemap: boolean;
  htmlReportPath: string | null;
  includePathPatterns: string[];
  json: boolean;
  lighthouse: boolean;
  lighthousePages: number;
  noContentDedup: boolean;
  noLinkGraph: boolean;
  noPersist: boolean;
  noProgress: boolean;
  maxPages: number;
  outputPath: string | null;
  pdfReportPath: string | null;
  keywords: string[];
  keywordFile: string | null;
  extractTerms: boolean;
  topTerms: number;
  fromDirectory: string | null;
  render: boolean;
  renderTimeoutMs: number | null;
  retries: number;
  sampleSitemap: boolean;
  seedSitemap: boolean;
  timeoutMs: number;
  urls: string[];
  userAgent: string | null;
  diffMode: boolean;
  diffOldPath: string | null;
  diffNewPath: string | null;
  diffAutoUrl: string | null;
  failOnSeverity: "high" | "medium" | "low" | null;
}

export function printHelp(): void {
  console.log(`SEO Analysis CLI

Subcommands:
  diff <url>                  Compare the two most recent persisted crawls for <url>
  diff <old.json> <new.json>  Compare two report JSON files explicitly
  logs <path>                 Analyze a server/CDN access log. Use "-" for stdin.
                              Required: --site <url>.

Usage:
  npm run dev -- <url> [more-urls] [options]

Options:
  --max-pages <number>       Maximum pages to crawl per site. Default: 10
  --full-sitemap             Crawl every sitemap URL instead of stopping at --max-pages
  --sample-sitemap           Sample representative sitemap URLs up to --max-pages
  --timeout-ms <number>      Request timeout in milliseconds. Default: 10000
  --concurrency <number>     Number of pages to fetch in parallel. Default: 6
  --retries <number>         Retry count for failed or retryable requests. Default: 2
  --include-path <regex>     Only crawl discovered URLs whose path matches the regex
  --exclude-path <regex>     Skip discovered URLs whose path matches the regex
  --no-sitemap-seed          Do not seed the crawl queue from sitemap URLs
  --lighthouse               Run optional Lighthouse audits on a small set of crawled pages
  --lighthouse-pages <n>     Number of crawled pages to send through Lighthouse. Default: 1
  --crux                     Query Google's CrUX API for real-user Core Web Vitals (requires CRUX_API_KEY env var)
  --agent-readiness          Score how prepared the site is for AI agent crawlers (llms.txt depth, AI-bot rules, well-known endpoints)
  --gsc                      Enrich crawled pages with Google Search Console clicks/impressions/CTR/position (service-account auth)
  --gsc-property <url>       Override GSC property auto-detection (URL-prefix or sc-domain:example.com)
  --gsc-days <n>             Days of GSC data to query. Default: 90
  --gsc-service-account-key-file <path>  Path to service-account JSON (overrides GOOGLE_APPLICATION_CREDENTIALS env var)
  --gsc-setup                Interactive wizard to create a GSC service account and print the next steps
  --ga4                      Enrich crawled pages with Google Analytics 4 sessions/pageviews/users/engagement (service-account auth; reuses --gsc-setup's SA)
  --ga4-property <id>        Override property auto-detection (e.g. properties/123456789)
  --ga4-days <n>             Days of GA4 data to query. Default: 90
  --ga4-service-account-key-file <path>  Path to service-account JSON (overrides GOOGLE_APPLICATION_CREDENTIALS env var)
  --render                   Render pages with headless Chromium (Playwright) instead of raw fetch — needed for SPAs and JS-challenge sites
  --render-timeout-ms <n>    Timeout per page render in milliseconds (default: 30000)
  --keyword <term>          Search for this keyword in crawled pages (repeatable)
  --keyword-file <path>     Read keywords from a file, one per line
  --extract-terms           Extract and rank the most frequent terms on the site
  --top-terms <n>           Number of top terms to report. Default: 20
  --from-directory <path>   Search local HTML files instead of crawling
  --extract <json>          Inline JSON of extraction rules (mutually exclusive with --extract-file)
  --extract-file <path>     JSON file of extraction rules
  --json                     Print raw JSON instead of a text report
  --output <file>            Write the final report to a file
  --no-progress              Disable the interactive stderr crawl progress line
  --no-persist               Skip persisting the crawl to ~/.config/seo-audit/crawls/.
                             Default: every successful audit is persisted.
                             Env: SEO_AUDIT_NO_PERSIST=1 sets the same.
  --no-content-dedup         Skip the near-duplicate content detection (MinHash).
  --no-link-graph            Skip the internal link-equity (PageRank) computation.
  --fail-on <severity>       Exit non-zero if issues at <severity> increased.
                             Fresh-audit mode: compares to the previous persisted crawl.
                             Diff mode: compares the two passed report files.
                             One of: high, medium, low.
  --html-report <file>       Write a polished HTML report to <file>
  --pdf-report <file>        Write a PDF report to <file> (uses Playwright/Chromium)
  --user-agent <string>      Override the HTTP User-Agent sent by the crawler
  --help                     Show this help

Examples:
  npm run dev -- https://example.com
  npm run dev -- https://example.com --max-pages 25 --concurrency 6
  npm run dev -- https://example.com --full-sitemap --concurrency 12
  npm run dev -- https://example.com --sample-sitemap --max-pages 25
  npm run dev -- https://example.com --include-path '^/blog' --exclude-path '/tag/'
  npm run dev -- https://example.com --lighthouse --lighthouse-pages 3
  npm run dev -- https://example.com https://example.org --json --output report.json
  npm run dev -- https://example.com --keyword "seo" --keyword "site audit"
  npm run dev -- https://example.com --keyword-file keywords.txt --extract-terms
  npm run dev -- --from-directory ./site_backup --keyword-file keywords.txt`);
}

function requireValue(args: string[], index: number, flag: string): string {
  const value = args[index + 1];

  if (!value || value.startsWith("--")) {
    throw new Error(`Missing value for ${flag}.`);
  }

  return value;
}

function parseNumberValue(rawValue: string, flag: string): number {
  const parsed = Number.parseInt(rawValue, 10);

  if (!Number.isFinite(parsed)) {
    throw new Error(`${flag} must be a valid integer.`);
  }

  return parsed;
}

export function isHttpUrl(s: string): boolean {
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

function validatePatterns(patterns: string[], flag: string): void {
  for (const pattern of patterns) {
    try {
      new RegExp(pattern);
    } catch (error) {
      const message = error instanceof Error ? error.message : "unknown regex error";
      throw new Error(`Invalid ${flag} pattern "${pattern}": ${message}`);
    }
  }
}

export function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    agentReadiness: false,
    concurrency: null,
    crux: false,
    gsc: false,
    gscProperty: null,
    gscDays: null,
    gscServiceAccountKeyFile: null,
    gscSetup: false,
    ga4: false,
    ga4Property: null,
    ga4Days: null,
    ga4ServiceAccountKeyFile: null,
    excludePathPatterns: [],
    extract: null,
    extractFile: null,
    fullSitemap: false,
    htmlReportPath: null,
    includePathPatterns: [],
    json: false,
    lighthouse: false,
    lighthousePages: 1,
    noContentDedup: false,
    noLinkGraph: false,
    noPersist: false,
    noProgress: false,
    maxPages: 10,
    outputPath: null,
    pdfReportPath: null,
    keywords: [],
    keywordFile: null,
    extractTerms: false,
    topTerms: 20,
    fromDirectory: null,
    render: false,
    renderTimeoutMs: null,
    retries: 2,
    sampleSitemap: false,
    seedSitemap: true,
    timeoutMs: 10_000,
    urls: [],
    userAgent: null,
    diffMode: false,
    diffOldPath: null,
    diffNewPath: null,
    diffAutoUrl: null,
    failOnSeverity: null
  };

  if (argv[0] === "diff") {
    options.diffMode = true;
    const arg1 = argv[1];
    const arg2 = argv[2];
    if (arg1 && isHttpUrl(arg1) && (!arg2 || arg2.startsWith("--"))) {
      options.diffAutoUrl = arg1;
    } else if (arg1 && arg2) {
      options.diffOldPath = arg1;
      options.diffNewPath = arg2;
    }

    const flagLoopStart = options.diffAutoUrl ? 2 : 3;
    for (let index = flagLoopStart; index < argv.length; index += 1) {
      const arg = argv[index];
      if (arg === "--json") { options.json = true; continue; }
      if (arg === "--output") {
        options.outputPath = requireValue(argv, index, "--output");
        index += 1; continue;
      }
      if (arg.startsWith("--output=")) { options.outputPath = arg.split("=").slice(1).join("="); continue; }
      if (arg === "--fail-on") {
        const v = requireValue(argv, index, "--fail-on");
        if (v !== "high" && v !== "medium" && v !== "low") {
          throw new Error("--fail-on must be high|medium|low");
        }
        options.failOnSeverity = v;
        index += 1; continue;
      }
      if (arg.startsWith("--fail-on=")) {
        const v = arg.split("=").slice(1).join("=");
        if (v !== "high" && v !== "medium" && v !== "low") {
          throw new Error("--fail-on must be high|medium|low");
        }
        options.failOnSeverity = v as "high" | "medium" | "low";
        continue;
      }
      if (arg === "--help" || arg === "-h") {
        printHelp();
        process.exit(0);
      }
      throw new Error(`Unknown option in diff mode: ${arg}`);
    }
    return options;
  }

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === "--help") {
      printHelp();
      process.exit(0);
    }

    if (arg === "--json") {
      options.json = true;
      continue;
    }

    if (arg === "--full-sitemap") {
      options.fullSitemap = true;
      continue;
    }

    if (arg === "--sample-sitemap") {
      options.sampleSitemap = true;
      continue;
    }

    if (arg === "--no-sitemap-seed") {
      options.seedSitemap = false;
      continue;
    }

    if (arg === "--crux") {
      options.crux = true;
      continue;
    }

    if (arg === "--agent-readiness") {
      options.agentReadiness = true;
      continue;
    }

    if (arg === "--gsc") {
      options.gsc = true;
      continue;
    }

    if (arg === "--gsc-setup") {
      options.gscSetup = true;
      continue;
    }

    if (arg === "--gsc-property") {
      options.gscProperty = requireValue(argv, index, "--gsc-property");
      index += 1;
      continue;
    }

    if (arg.startsWith("--gsc-property=")) {
      options.gscProperty = arg.split("=").slice(1).join("=");
      continue;
    }

    if (arg === "--gsc-days") {
      options.gscDays = parseNumberValue(requireValue(argv, index, "--gsc-days"), "--gsc-days");
      index += 1;
      continue;
    }

    if (arg.startsWith("--gsc-days=")) {
      options.gscDays = parseNumberValue(arg.split("=")[1] ?? "", "--gsc-days");
      continue;
    }

    if (arg === "--gsc-service-account-key-file") {
      options.gscServiceAccountKeyFile = requireValue(argv, index, "--gsc-service-account-key-file");
      index += 1;
      continue;
    }

    if (arg.startsWith("--gsc-service-account-key-file=")) {
      options.gscServiceAccountKeyFile = arg.split("=").slice(1).join("=");
      continue;
    }

    if (arg === "--ga4") {
      options.ga4 = true;
      continue;
    }
    if (arg === "--ga4-property") {
      options.ga4Property = requireValue(argv, index, "--ga4-property");
      index += 1;
      continue;
    }
    if (arg.startsWith("--ga4-property=")) {
      options.ga4Property = arg.split("=").slice(1).join("=");
      continue;
    }
    if (arg === "--ga4-days") {
      options.ga4Days = parseNumberValue(requireValue(argv, index, "--ga4-days"), "--ga4-days");
      index += 1;
      continue;
    }
    if (arg.startsWith("--ga4-days=")) {
      options.ga4Days = parseNumberValue(arg.split("=")[1] ?? "", "--ga4-days");
      continue;
    }
    if (arg === "--ga4-service-account-key-file") {
      options.ga4ServiceAccountKeyFile = requireValue(argv, index, "--ga4-service-account-key-file");
      index += 1;
      continue;
    }
    if (arg.startsWith("--ga4-service-account-key-file=")) {
      options.ga4ServiceAccountKeyFile = arg.split("=").slice(1).join("=");
      continue;
    }

    if (arg === "--lighthouse") {
      options.lighthouse = true;
      continue;
    }

    if (arg === "--max-pages") {
      options.maxPages = parseNumberValue(requireValue(argv, index, "--max-pages"), "--max-pages");
      index += 1;
      continue;
    }

    if (arg.startsWith("--max-pages=")) {
      options.maxPages = parseNumberValue(arg.split("=")[1] ?? "", "--max-pages");
      continue;
    }

    if (arg === "--timeout-ms") {
      options.timeoutMs = parseNumberValue(
        requireValue(argv, index, "--timeout-ms"),
        "--timeout-ms"
      );
      index += 1;
      continue;
    }

    if (arg.startsWith("--timeout-ms=")) {
      options.timeoutMs = parseNumberValue(arg.split("=")[1] ?? "", "--timeout-ms");
      continue;
    }

    if (arg === "--concurrency") {
      options.concurrency = parseNumberValue(
        requireValue(argv, index, "--concurrency"),
        "--concurrency"
      );
      index += 1;
      continue;
    }

    if (arg.startsWith("--concurrency=")) {
      options.concurrency = parseNumberValue(arg.split("=")[1] ?? "", "--concurrency");
      continue;
    }

    if (arg === "--retries") {
      options.retries = parseNumberValue(requireValue(argv, index, "--retries"), "--retries");
      index += 1;
      continue;
    }

    if (arg.startsWith("--retries=")) {
      options.retries = parseNumberValue(arg.split("=")[1] ?? "", "--retries");
      continue;
    }

    if (arg === "--include-path") {
      options.includePathPatterns.push(requireValue(argv, index, "--include-path"));
      index += 1;
      continue;
    }

    if (arg.startsWith("--include-path=")) {
      options.includePathPatterns.push(arg.split("=")[1] ?? "");
      continue;
    }

    if (arg === "--exclude-path") {
      options.excludePathPatterns.push(requireValue(argv, index, "--exclude-path"));
      index += 1;
      continue;
    }

    if (arg.startsWith("--exclude-path=")) {
      options.excludePathPatterns.push(arg.split("=")[1] ?? "");
      continue;
    }

    if (arg === "--lighthouse-pages") {
      options.lighthousePages = parseNumberValue(
        requireValue(argv, index, "--lighthouse-pages"),
        "--lighthouse-pages"
      );
      index += 1;
      continue;
    }

    if (arg.startsWith("--lighthouse-pages=")) {
      options.lighthousePages = parseNumberValue(
        arg.split("=")[1] ?? "",
        "--lighthouse-pages"
      );
      continue;
    }

    if (arg === "--render") {
      options.render = true;
      continue;
    }

    if (arg === "--no-persist") {
      options.noPersist = true;
      continue;
    }

    if (arg === "--no-progress") {
      options.noProgress = true;
      continue;
    }

    if (arg === "--no-content-dedup") {
      options.noContentDedup = true;
      continue;
    }

    if (arg === "--no-link-graph") {
      options.noLinkGraph = true;
      continue;
    }

    if (arg === "--render-timeout-ms") {
      options.renderTimeoutMs = parseNumberValue(
        requireValue(argv, index, "--render-timeout-ms"),
        "--render-timeout-ms"
      );
      index += 1;
      continue;
    }

    if (arg.startsWith("--render-timeout-ms=")) {
      options.renderTimeoutMs = parseNumberValue(
        arg.split("=")[1] ?? "",
        "--render-timeout-ms"
      );
      continue;
    }

    if (arg === "--output") {
      options.outputPath = requireValue(argv, index, "--output");
      index += 1;
      continue;
    }

    if (arg.startsWith("--output=")) {
      options.outputPath = arg.split("=")[1] ?? null;
      continue;
    }

    if (arg === "--fail-on") {
      const v = requireValue(argv, index, "--fail-on");
      if (v !== "high" && v !== "medium" && v !== "low") {
        throw new Error("--fail-on must be high|medium|low");
      }
      options.failOnSeverity = v;
      index += 1;
      continue;
    }

    if (arg.startsWith("--fail-on=")) {
      const v = arg.split("=").slice(1).join("=");
      if (v !== "high" && v !== "medium" && v !== "low") {
        throw new Error("--fail-on must be high|medium|low");
      }
      options.failOnSeverity = v as "high" | "medium" | "low";
      continue;
    }

    if (arg === "--user-agent") {
      options.userAgent = requireValue(argv, index, "--user-agent");
      index += 1;
      continue;
    }

    if (arg.startsWith("--user-agent=")) {
      options.userAgent = arg.split("=").slice(1).join("=");
      continue;
    }

    if (arg === "--html-report") {
      options.htmlReportPath = requireValue(argv, index, "--html-report");
      index += 1;
      continue;
    }

    if (arg.startsWith("--html-report=")) {
      options.htmlReportPath = arg.split("=").slice(1).join("=");
      continue;
    }

    if (arg === "--pdf-report") {
      options.pdfReportPath = requireValue(argv, index, "--pdf-report");
      index += 1;
      continue;
    }

    if (arg.startsWith("--pdf-report=")) {
      options.pdfReportPath = arg.split("=").slice(1).join("=");
      continue;
    }

    if (arg === "--keyword") {
      options.keywords.push(requireValue(argv, index, "--keyword"));
      index += 1;
      continue;
    }

    if (arg.startsWith("--keyword=")) {
      options.keywords.push(arg.split("=").slice(1).join("="));
      continue;
    }

    if (arg === "--keyword-file") {
      options.keywordFile = requireValue(argv, index, "--keyword-file");
      index += 1;
      continue;
    }

    if (arg.startsWith("--keyword-file=")) {
      options.keywordFile = arg.split("=").slice(1).join("=");
      continue;
    }

    if (arg === "--extract-terms") {
      options.extractTerms = true;
      continue;
    }

    if (arg === "--top-terms") {
      options.topTerms = parseNumberValue(requireValue(argv, index, "--top-terms"), "--top-terms");
      index += 1;
      continue;
    }

    if (arg.startsWith("--top-terms=")) {
      options.topTerms = parseNumberValue(arg.split("=")[1] ?? "", "--top-terms");
      continue;
    }

    if (arg === "--from-directory") {
      options.fromDirectory = requireValue(argv, index, "--from-directory");
      index += 1;
      continue;
    }

    if (arg.startsWith("--from-directory=")) {
      options.fromDirectory = arg.split("=").slice(1).join("=");
      continue;
    }

    if (arg === "--extract") {
      options.extract = requireValue(argv, index, "--extract");
      index += 1;
      continue;
    }

    if (arg.startsWith("--extract=")) {
      options.extract = arg.split("=").slice(1).join("=");
      continue;
    }

    if (arg === "--extract-file") {
      options.extractFile = requireValue(argv, index, "--extract-file");
      index += 1;
      continue;
    }

    if (arg.startsWith("--extract-file=")) {
      options.extractFile = arg.split("=").slice(1).join("=");
      continue;
    }

    if (arg.startsWith("--")) {
      throw new Error(`Unknown option: ${arg}`);
    }

    options.urls.push(arg);
  }

  if (options.gscSetup) {
    // Setup wizard short-circuits before crawl validation; URL is optional.
  } else if (options.fromDirectory) {
    if (options.keywords.length === 0 && !options.keywordFile && !options.extractTerms) {
      throw new Error(
        "Use --from-directory with --keyword, --keyword-file, or --extract-terms."
      );
    }
  } else if (options.urls.length === 0) {
    throw new Error("Provide at least one website URL to analyze.");
  }

  if (!Number.isFinite(options.topTerms) || options.topTerms < 1) {
    throw new Error("--top-terms must be a positive integer.");
  }

  if (!options.fullSitemap && (!Number.isFinite(options.maxPages) || options.maxPages < 1)) {
    throw new Error("--max-pages must be a positive integer.");
  }

  if (options.fullSitemap && options.sampleSitemap) {
    throw new Error("--sample-sitemap cannot be combined with --full-sitemap.");
  }

  if (options.sampleSitemap && !options.seedSitemap) {
    throw new Error("--sample-sitemap cannot be combined with --no-sitemap-seed.");
  }

  if (!Number.isFinite(options.timeoutMs) || options.timeoutMs < 1) {
    throw new Error("--timeout-ms must be a positive integer.");
  }

  if (options.concurrency !== null && (!Number.isFinite(options.concurrency) || options.concurrency < 1)) {
    throw new Error("--concurrency must be a positive integer.");
  }

  if (!Number.isFinite(options.retries) || options.retries < 0) {
    throw new Error("--retries must be zero or a positive integer.");
  }

  if (!Number.isFinite(options.lighthousePages) || options.lighthousePages < 1) {
    throw new Error("--lighthouse-pages must be a positive integer.");
  }

  validatePatterns(options.includePathPatterns, "--include-path");
  validatePatterns(options.excludePathPatterns, "--exclude-path");

  return options;
}
