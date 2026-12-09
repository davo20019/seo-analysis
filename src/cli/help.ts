export const HELP_TEXT = `seo-audit — crawl-based SEO audit CLI

Usage:
  seo-audit <url> [more-urls] [options]
  seo-audit diff <url> [options]
  seo-audit diff <old.json> <new.json> [options]
  seo-audit logs <path|-> --site <url> [options]

Subcommands:
  diff <url>                  Compare the two most recent persisted crawls for <url>
                              (same start URL and same crawl scope)
  diff <old.json> <new.json>  Compare two report JSON files explicitly
  logs <path>                 Analyze a server/CDN access log. Use "-" for stdin.
                              Required: --site <url>.

Audit options:
  --max-pages <number>       Maximum pages to crawl per site (1-1000000). Default: 10
  --full-sitemap             Crawl every sitemap URL instead of stopping at --max-pages
  --sample-sitemap           Sample representative sitemap URLs up to --max-pages
  --timeout-ms <number>      Request timeout in milliseconds (1-600000). Default: 10000
  --concurrency <number>     Number of pages to fetch in parallel (1-256). Default: 6
  --retries <number>         Retry count for failed or retryable requests (0-20). Default: 2
  --include-path <regex>     Only crawl discovered URLs whose path matches the regex (repeatable)
  --exclude-path <regex>     Skip discovered URLs whose path matches the regex (repeatable)
  --no-sitemap-seed          Do not seed the crawl queue from sitemap URLs
  --lighthouse               Run optional Lighthouse audits on a small set of crawled pages
                             (requires the optional peer dependency: npm i lighthouse)
  --lighthouse-pages <n>     Number of crawled pages to send through Lighthouse (1-100). Default: 1
  --crux                     Query Google's CrUX API for real-user Core Web Vitals (requires CRUX_API_KEY env var)
  --agent-readiness          Score how prepared the site is for AI agent crawlers (llms.txt depth, AI-bot rules, well-known endpoints)
  --gsc                      Enrich crawled pages with Google Search Console clicks/impressions/CTR/position (service-account auth)
  --gsc-property <url>       Override GSC property auto-detection (URL-prefix or sc-domain:example.com)
  --gsc-days <n>             Days of GSC data to query (1-486). Default: 90
  --gsc-service-account-key-file <path>  Path to service-account JSON for GSC (see "Google credentials" below)
  --gsc-setup                Interactive wizard to create a GSC service account and print the next steps
                             (needs a terminal; fails fast when stdin/stdout is not a TTY)
  --ga4                      Enrich crawled pages with Google Analytics 4 sessions/pageviews/users/engagement (service-account auth; reuses --gsc-setup's SA)
  --ga4-property <id>        Override property auto-detection (e.g. properties/123456789)
  --ga4-days <n>             Days of GA4 data to query (1-3650). Default: 90
  --ga4-service-account-key-file <path>  Path to service-account JSON for GA4 (see "Google credentials" below)
  --render                   Render pages with headless Chromium (Playwright) instead of raw fetch — needed for SPAs and JS-challenge sites
                             (requires: npm i playwright && npx playwright install chromium)
  --render-timeout-ms <n>    Timeout per page render in milliseconds (100-600000). Default: 30000
  --keyword <term>           Search for this keyword in crawled pages (repeatable)
  --keyword-file <path>      Read keywords from a file, one per line
  --extract-terms            Extract and rank the most frequent terms on the site
  --top-terms <n>            Number of top terms to report (1-1000). Default: 20
  --from-directory <path>    Search local HTML files instead of crawling
  --extract <json>           Inline JSON of extraction rules (mutually exclusive with --extract-file)
  --extract-file <path>      JSON file of extraction rules
  --no-progress              Disable the interactive stderr crawl progress line
  --no-persist               Skip persisting the crawl to ~/.config/seo-audit/crawls/.
                             Default: every successful audit is persisted.
                             Env: SEO_AUDIT_NO_PERSIST=1 sets the same.
  --no-content-dedup         Skip the near-duplicate content detection (MinHash).
  --no-link-graph            Skip the internal link-equity (PageRank) computation.
  --user-agent <string>      Override the HTTP User-Agent sent by the crawler

Output options (audit and diff):
  --format <text|json>       Output format for stdout / --output. Default: text
  --json                     Alias for --format json
  --output <file>            Write the report to <file> instead of stdout
                             (stdout stays empty; a one-line note goes to stderr)
  --html-report <file>       Write a polished HTML report to <file> (audit only; one
                             document with a section per site for multi-URL runs)
  --pdf-report <file>        Write a PDF report to <file> (audit only, single URL;
                             requires: npm i playwright && npx playwright install chromium)
  --fail-on <severity>       Exit 1 if NEW issue instances at <severity> or above appeared
                             (regression gate; pre-existing issues do not fail).
                             Audit: compares to the previous persisted crawl of the same
                             start URL and crawl scope. Diff: compares the two reports.
                             One of: high, medium, low. Reports are written before exiting.

Logs options:
  --site <url>               Site the log belongs to (required)
  --format <fmt>             Input log format: auto, combined, json, cloudflare, fastly. Default: auto
  --no-verify-bots           Skip reverse-DNS verification of search-engine bots
  --since <date>             Only include log lines at or after this ISO date/time
  --until <date>             Only include log lines before this ISO date/time
  --json                     Print the JSON report instead of text
  --output <file>            Write the JSON report to <file>
  --html-report <file>       Write an HTML report to <file>
  --pdf-report <file>        Write a PDF report to <file> (requires Playwright, see above)
  --no-progress              Disable progress output
  --fail-on <severity>       Exit 1 if any log finding is at <severity> or above

General:
  -h, --help                 Show this help
  -v, --version              Print the version
  --debug                    Print stack traces for errors

Google credentials (GSC / GA4), first match wins:
  1. --gsc-service-account-key-file / --ga4-service-account-key-file
  2. GOOGLE_APPLICATION_CREDENTIALS (path to a service-account JSON file)
  3. GOOGLE_APPLICATION_CREDENTIALS_JSON or GSC_SERVICE_ACCOUNT_KEY (inline JSON)

Exit codes:
  0  Success
  1  --fail-on tripped (reports are still written first)
  2  Usage error (bad flag or argument); nothing was crawled
  3  Runtime error: a site could not be audited (other sites are still
     reported), network/IO failure, missing optional dependency

Output conventions:
  stdout carries only the report (text or JSON). Progress, warnings and
  "written to" notes go to stderr.

Examples:
  seo-audit https://example.com
  seo-audit https://example.com --max-pages 25 --concurrency 6
  seo-audit https://example.com --full-sitemap --concurrency 12
  seo-audit https://example.com --sample-sitemap --max-pages 25
  seo-audit https://example.com --include-path '^/blog' --exclude-path '/tag/'
  seo-audit https://example.com --lighthouse --lighthouse-pages 3
  seo-audit https://example.com https://example.org --json --output report.json
  seo-audit https://example.com --keyword "seo" --keyword "site audit"
  seo-audit https://example.com --keyword-file keywords.txt --extract-terms
  seo-audit https://example.com --fail-on high --html-report report.html
  seo-audit diff https://example.com --fail-on medium
  seo-audit logs access.log --site https://example.com
  seo-audit --from-directory ./site_backup --keyword-file keywords.txt`;
