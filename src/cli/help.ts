export const HELP_TEXT = `seo-audit — crawl-based SEO, AI search (AEO) and agent-readiness audit CLI

Usage:
  seo-audit <url> [more-urls] [options]
  seo-audit --urls-file <path|-> [options]
  seo-audit diff <url> [options]
  seo-audit diff <old.json> <new.json> [options]
  seo-audit logs <path|-> --site <url> [options]
  seo-audit issues (--last <url> | --from <report.json>) [filters]
  seo-audit recheck <url> [--code <CODE>]... [--url <page>]... [--max-pages <n>]
                             Re-audit only the pages with issues (or the given ones) against
                             the newest saved crawl: fixed / remaining / new per page.
  seo-audit report (--last <url> | --from <report.json>) [--format markdown|html|pdf|...]
  seo-audit explain <CODE>
  seo-audit codes [--format json]
  seo-audit mcp

Subcommands:
  diff <url>                  Compare the two most recent persisted crawls for <url>
                              (same start URL and same crawl scope)
  diff <old.json> <new.json>  Compare two report JSON files explicitly
  logs <path>                 Analyze a server/CDN access log. Use "-" for stdin.
                              Required: --site <url>.
  issues                      List issue instances from a saved crawl, no recrawl.
                              Filters: --code <CODE> (repeatable), --url <url|path|substring>,
                              --severity <high|medium|low|info> (minimum), --pillar <name>.
                              Output: --format text|json|agent|markdown|ndjson|csv|sarif.
  report                      Re-render a saved crawl, no recrawl. Default format: markdown.
                              --format html|pdf|markdown|agent|json|text|csv|sarif; pdf needs --output.
  explain <CODE>              What an issue code means, why it matters, how to fix it.
  codes                       List every issue code in the catalog (--pillar to filter).
  mcp                         Run as an MCP server on stdio (for Claude Code, Cursor, Codex...).

  --last <url> uses the newest saved crawl of that site; --from <file> reads a
  --format json output file or a saved crawl file.
  audit, issues, report, diff and recheck all take the ignore options below.

Audit options:
  --max-pages <number>       Maximum pages to crawl per site (1-1000000). Default: 10
  --urls-file <path|->       Audit exactly the URLs in this file (one per line, # comments; "-" = stdin)
                             as one site: no link following, no sitemap seeding. Every URL must be on
                             the first URL's origin (others are rejected; run one list per origin).
  --header "Name: value"     Extra request header for a protected staging/preview deploy (repeatable).
                             Sent only to the start URL's host and its www twin, never to other hosts.
  --basic-auth <user:pass>   HTTP basic auth for the audited site (same scoping as --header). Prefer the
                             SEO_AUDIT_BASIC_AUTH env var so the password stays out of shell history.
                             Header values and passwords are never printed, saved or echoed.
                             Not compatible with --lighthouse (Lighthouse sends headers to every host).
  --full-sitemap             Crawl every sitemap URL instead of stopping at --max-pages
  --sample-sitemap           Sample representative sitemap URLs up to --max-pages
  --timeout-ms <number>      Request timeout in milliseconds (1-600000). Default: 10000
  --concurrency <number>     Number of pages to fetch in parallel (1-256). Default: 6
  --retries <number>         Retry count for failed or retryable requests (0-20). Default: 2
  --include-path <regex>     Only crawl discovered URLs whose path matches the regex (repeatable)
  --exclude-path <regex>     Skip discovered URLs whose path matches the regex (repeatable)
  --no-sitemap-seed          Do not seed the crawl queue from sitemap URLs
  --lighthouse               Run Lighthouse (mobile, lab) on the start page and one page per
                             URL template; every failing audit becomes a finding
                             (requires the optional peer dependency: npm i lighthouse)
  --lighthouse-pages <n>     Number of pages to send through Lighthouse (1-100). Default: 3
  --crux                     Query Google's CrUX API for real-user Core Web Vitals (requires CRUX_API_KEY env var)
  --agent-readiness          (On by default since v0.9; accepted for compatibility.) AI crawler policy from robots.txt,
                             llms.txt depth and well-known agent endpoints, within the 25-request probe budget
  --gsc                      Enrich crawled pages with Google Search Console clicks/impressions/CTR/position (service-account auth)
  --gsc-property <url>       Override GSC property auto-detection (URL-prefix or sc-domain:example.com)
  --gsc-days <n>             Days of GSC data to query (1-486). Default: 90
  --gsc-service-account-key-file <path>  Path to service-account JSON for GSC (see "Google credentials" below)
  --gsc-inspect              Ask Google's URL Inspection API for the index status of the most important pages
                             (start page, top GSC clicks, one per URL template); same credentials and property as --gsc.
                             Findings: GSC_NOT_INDEXED, GSC_FETCH_FAILED, GSC_CANONICAL_MISMATCH, rich result issues
  --gsc-inspect-pages <n>    Pages to inspect (1-2000). Default: 20. Google allows about 2,000 per property per day
  --gsc-setup                Interactive wizard to create a GSC service account and print the next steps
                             (needs a terminal; fails fast when stdin/stdout is not a TTY)
  --ga4                      Enrich crawled pages with Google Analytics 4 sessions/pageviews/users/engagement (service-account auth; reuses --gsc-setup's SA)
  --ga4-property <id>        Override property auto-detection (e.g. properties/123456789)
  --ga4-days <n>             Days of GA4 data to query (1-3650). Default: 90
  --ga4-service-account-key-file <path>  Path to service-account JSON for GA4 (see "Google credentials" below)
  --render                   Render pages with headless Chromium (Playwright) instead of raw fetch — needed for SPAs and JS-challenge sites
                             (requires: npm i playwright && npx playwright install chromium)
  --render auto              The default: crawl without rendering, then re-crawl with rendering only
                             if pages look client-rendered (thin text plus SPA markers) and Playwright
                             is installed. Notes go to stderr.
  --no-render                Never render, even if pages look client-rendered.
  --render-timeout-ms <n>    Timeout per page render in milliseconds (100-600000). Default: 30000
  --keyword <term>           Search for this keyword in crawled pages (repeatable)
  --keyword-file <path>      Read keywords from a file, one per line
  --extract-terms            Extract and rank the most frequent terms on the site
  --top-terms <n>            Number of top terms to report (1-1000). Default: 20
  --from-directory <path>    Search local HTML files instead of crawling
  --extract <json>           Inline JSON of extraction rules (mutually exclusive with --extract-file)
  --extract-file <path>      JSON file of extraction rules
  --include-body-text        Keep each page's extracted body text in the JSON report (large)
  --hard-max-pages <n>       Absolute page cap, even with --full-sitemap
  --max-body-bytes <n>       Stop reading a response body after <n> bytes
  --gsc-max-rows <n>         Cap on GSC rows fetched (default 100000); when hit, report.gsc.truncated is true
  --experimental             Run checks marked experimental (results may change between versions)
  --no-probes                Skip the default origin probes (soft-404 baseline, well-known agent endpoints,
                             markdown negotiation; at most 25 extra requests per origin)
  --probe-ai-user-agents     Opt-in. Sends a few requests identifying as AI crawlers to check whether your
                             CDN/WAF blocks them. Use only on sites you own or are authorized to test.
  --no-progress              Disable the interactive stderr crawl progress line
  --no-persist               Skip saving the crawl to the seo-audit config directory
                             (~/.config/seo-audit, or %LOCALAPPDATA%\\seo-audit on Windows;
                             override with SEO_AUDIT_HOME).
                             Default: every successful audit is persisted.
                             Env: SEO_AUDIT_NO_PERSIST=1 sets the same.
  --no-content-dedup         Skip the near-duplicate content detection (MinHash).
  --no-link-graph            Skip the internal link-equity (PageRank) computation.
  --device <mobile|desktop>  Crawl as a phone (default, like Google's mobile-first indexing) or a
                             desktop browser. A few pages are also fetched as the other device and
                             compared (MOBILE_DESKTOP_MISMATCH); --no-probes skips that.
  --user-agent <string>      Override the HTTP User-Agent sent by the crawler (robots.txt is still
                             evaluated for Googlebot unless the user agent names a crawler)

Ignore options (audit, issues, report, diff, recheck):
  --ignore <CODE>            Leave a code out of findings, scores and --fail-on (repeatable).
  --ignore <CODE@url-regex>  Only where the page URL matches the regex (site-level findings are matched
                             against the start URL). A trailing * matches a code prefix (LH_*).
  --config <path>            Read ignore rules from this file instead of ./.seo-audit.json
                             ({ "ignore": ["CODE", "CODE@regex"] }; read from the current directory
                             when present).
  --no-ignore                Apply no ignore rules (not even ./.seo-audit.json).
                             Ignored instances are counted on one line (agent: IGNORED, json: "ignored",
                             stderr), never hidden silently. Saved crawls keep every instance.

Output options (audit and diff):
  --format <fmt>             Output format for stdout / --output. Default: text
                               text      scores and action plan first, then per-page detail
                               json      full report + assessment (schema/report.schema.json)
                               agent     compact, complete, line-tagged text for AI agents
                               markdown  client-ready deliverable
                               ndjson    one JSON line per issue instance, then a summary
                               csv       one row per issue instance: code,severity,pillar,url,message,scope,site
                               sarif     SARIF 2.1.0 for code scanning (github/codeql-action/upload-sarif):
                                         one rule per code, one result per instance at the page URL
                             diff supports text and json.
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
  --log-format <fmt>         Input log format: auto, combined, json, cloudflare, fastly. Default: auto
  --format <fmt>             Output format: text, json, agent, markdown, ndjson. Default: text
                             (a log format here still works for one version, with a warning)
  --no-verify-bots           Skip reverse-DNS / IP-range verification of bots
  --verify-concurrency <n>   Parallel bot verification lookups
  --since <date>             Only include log lines at or after this ISO date/time
  --until <date>             Only include log lines before this ISO date/time
  --json                     Alias for --format json
  --output <file>            Write the report to <file> (JSON unless --format is given)
  --html-report <file>       Write an HTML report to <file>
  --pdf-report <file>        Write a PDF report to <file> (requires Playwright, see above)
  --no-progress              Disable progress output
  --fail-on <severity>       Exit 1 if any log finding is at <severity> or above

General:
  -h, --help                 Show this help
  -v, --version              Print the version
  --debug                    Print stack traces for errors

Environment:
  SEO_AUDIT_BASIC_AUTH       user:password for --basic-auth (the flag wins when both are set)
  SEO_AUDIT_HEADERS          Extra request headers, one "Name: value" per line (--header wins per name)
  SEO_AUDIT_NO_PERSIST=1     Same as --no-persist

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
  stdout carries only the report in the chosen format. Progress, warnings and
  "written to" notes go to stderr. Nothing prompts when stdin is not a TTY.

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
  seo-audit https://example.com --format agent
  SEO_AUDIT_BASIC_AUTH=user:pass seo-audit https://staging.example.com --format agent
  seo-audit https://preview.example.com --header "x-vercel-protection-bypass: $TOKEN"
  seo-audit --urls-file changed-urls.txt --format agent
  seo-audit https://example.com --ignore TITLE_TOO_LONG --ignore 'LH_*@/blog/' --fail-on high
  seo-audit https://example.com --format sarif --output seo.sarif
  seo-audit issues --last https://example.com --format csv --output issues.csv
  seo-audit issues --last https://example.com --code TITLE_MISSING
  seo-audit recheck https://example.com --code TITLE_MISSING --format agent
  seo-audit report --last https://example.com --format html --output report.html
  seo-audit explain HEADER_HSTS_MISSING
  seo-audit logs access.log --site https://example.com --log-format cloudflare
  seo-audit --from-directory ./site_backup --keyword-file keywords.txt`;
