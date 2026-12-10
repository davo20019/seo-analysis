# SEO Analysis Tool

This project is a crawl-based SEO CLI for auditing websites.

It focuses on technical SEO issues that can be derived from the crawl itself, with optional headless-Chromium rendering (`--render`), Google CrUX field data (`--crux`), and Lighthouse audits for a small set of pages. Optional traffic enrichment from Google Search Console (`--gsc`) and Google Analytics 4 (`--ga4`) ranks issues by real-world impact.

Every successful audit is auto-persisted to the seo-audit config directory (`~/.config/seo-audit`, or `%LOCALAPPDATA%\seo-audit` on Windows; override with `SEO_AUDIT_HOME`); `seo-audit diff <url>` compares the two most recent crawls of a host, and `--fail-on <severity>` gates CI/cron jobs against regressions vs. the previous persisted crawl. Opt out of persistence with `--no-persist` or `SEO_AUDIT_NO_PERSIST=1`.

## Use with AI agents

The tool does the analysis an agent would otherwise do by hand: it scores the
site, groups repeated findings into root causes, ranks a fix-first plan and
names the file or setting to change for the detected stack. Every finding and
every affected URL is still in the output; nothing is sampled or truncated.

```bash
# Compact, line-tagged output for agents (complete, stable tags, no timestamps)
npx -y @davo20019/seo-audit https://example.com --format agent

# Drill into the saved crawl without crawling again
seo-audit issues --last https://example.com --code TITLE_MISSING
seo-audit explain HEADER_HSTS_MISSING
seo-audit report --last https://example.com --format markdown > audit.md
```

**MCP server.** `seo-audit mcp` speaks the Model Context Protocol (revision
2025-11-25) over stdio. Tools: `audit_site`, `list_issues`, `explain_issue`,
`diff_crawls`, `analyze_logs`, `render_report`. `audit_site` returns the agent
format by default (`format: "json"` or `"markdown"` on request) and sends
progress notifications when the client asks for them.

Claude Code:

```bash
claude mcp add seo-audit -- npx -y @davo20019/seo-audit mcp
```

Claude Desktop (`claude_desktop_config.json`) and Cursor (`.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "seo-audit": { "command": "npx", "args": ["-y", "@davo20019/seo-audit", "mcp"] }
  }
}
```

Codex (`~/.codex/config.toml`):

```toml
[mcp_servers.seo-audit]
command = "npx"
args = ["-y", "@davo20019/seo-audit", "mcp"]
```

On Windows, if `npx` is not found by the client, use `"command": "cmd"` with
`"args": ["/c", "npx", "-y", "@davo20019/seo-audit", "mcp"]`.

There is also an agent skill in [`skills/seo-audit/SKILL.md`](skills/seo-audit/SKILL.md)
and a command reference for agents in [`AGENTS.md`](AGENTS.md).

### Scores

Each audit has three scorecards. They are separate on purpose.

- **Search foundations (SEO), 0-100.** Deductions weighted by severity, by how
  well the guidance is backed (official vendor docs count fully, emerging
  guidance half, practitioner advice not at all), and by the share of pages
  affected. A header missing site-wide counts once, as a site issue.
- **AI search readiness (AEO).** First a set of gates (indexable, AI search
  crawlers allowed, snippets allowed, content present without JavaScript,
  robots.txt reachable), then an extractability score. Any failed gate caps
  extractability at 40. This measures whether AI answer engines can access,
  read and attribute your pages. It does not measure or predict how often you
  are cited.
- **Agent usability, 0-100.** Accessibility-tree and interaction issues that
  stop browser agents from using the page. Protocol support (llms.txt, MCP,
  OAuth discovery and so on) is listed as an inventory and is not scored.

The report also has an AI usage policy panel (training / search / user-fetch
per vendor, from robots.txt and Content-Signal; not scored), the action plan
(fix first / next / later, boosted by GSC/GA4 traffic when available), root
causes (template, shared value, site-wide) and a list of what an outside crawl
cannot see.

## What It Checks

The catalog has 322 issue codes (`seo-audit codes` lists them; `seo-audit
explain <CODE>` prints why it matters, the fix, stack-specific fixes and
sources). Each code belongs to one pillar and carries an evidence level.

**Evidence levels.** `official`: stated by the platform that consumes the
signal (Google, Bing, OpenAI, Anthropic, W3C, an IETF RFC). `emerging`: a draft
standard, pre-1.0 protocol or origin trial. `practitioner`: consensus or
correlational studies. Scores weight official 1.0, emerging 0.5 and
practitioner 0, so practitioner findings are listed as opportunities without
points. Opt-outs (blocking training crawlers, `nosnippet`, `ai-train=no`) are
choices, not defects: they appear in the policy panel and cost nothing.

### Search foundations (SEO)

- titles and meta descriptions: missing, short, long, duplicate, multiple, and
  suspicious values like `[object Object]` or `undefined`
- canonicals: missing, invalid, cross-host, URL mismatch, multiple, HTTP
  `Link: rel="canonical"` conflicts with the HTML tag, and targets that
  redirect, are noindex, chain or are blocked by robots.txt
- SEO tags Google ignores because they sit in `<body>` or after an element
  that ends `<head>` early; missing doctype, late charset, meta refresh
- indexing: meta robots and `X-Robots-Tag` noindex/nofollow, bot-specific
  noindex (`ROBOTS_META_BOT_NOINDEX`), `unavailable_after` (invalid or past),
  URLs disallowed by robots.txt
- robots.txt: missing, blocking everything, no sitemap line, invalid lines,
  `noindex:` rules, `Crawl-delay`, HTML served as robots.txt, a 5xx response
  that makes crawlers treat the whole site as disallowed
  (`ROBOTS_TXT_SERVER_ERROR`, retried once), files over Google's 500 KiB parse
  limit (`ROBOTS_TXT_TRUNCATED`)
- sitemaps: missing or unreachable, invalid XML, over 50,000 URLs or 50 MB,
  URLs on another host, nested indexes, crawled pages missing from the
  sitemap, listed URLs that error, redirect, are noindex or are blocked,
  sitemap-vs-canonical mismatches, stale and unreliable `lastmod`
- hosts and TLS: http:// not redirecting to https://, www/non-www not
  consolidated, expired, expiring or mismatched certificates, TLS below 1.2;
  favicon missing, broken, blocked or not square
- status and redirects: HTTP errors, redirect chains, temporary internal
  redirects, internal links that redirect or break (including up to 30 link
  targets the crawl didn't fetch), soft 404s (per page and a site-wide catch-all probe), and
  internal URLs that redirect off-site (reported once per site as info, not
  per page)
- headings, word count, `html lang` and locale, hreflang (duplicates,
  `x-default`, self and return links, redirecting or mismatched targets,
  targets that error, are noindex or not canonical; sitemap hreflang counts),
  invalid `html lang` values
- internal linking: no crawlable links, internal nofollow, click depth,
  `javascript:` and localhost links, missing `#fragment` targets, http://
  internal links, empty or generic anchors, weak incoming
  links, orphan candidates, PageRank and under-linked important pages,
  near-duplicate content (MinHash)
- structured data: JSON-LD parse errors and required properties for Product,
  Article, FAQPage, BreadcrumbList, Organization (including `sameAs`),
  LocalBusiness, Event, JobPosting, Recipe, Review, Video and more; Microdata
  and RDFa types are detected; retired rich results are reported as info;
  merchant return/shipping policy for product pages
- HTML, CSS or JS larger than the 2 MB Googlebot reads, CSS/JS/images that are
  broken or blocked by robots.txt (bounded sample of 40), slow median TTFB
- mobile-first: crawled as a phone by default, robots.txt evaluated for
  Googlebot, and up to 3 pages compared against desktop
  (`MOBILE_DESKTOP_MISMATCH`)
- crawl traps: indexable search results, parameter variants, paginated pages
  canonicalized to page 1; placeholder text and over-escaped JSON-LD
- spam policies: back-button hijacking (`SPAM_BACK_BUTTON_HIJACK`)
- Open Graph fields, mobile viewport
- with `--render`: JavaScript that changes the title, canonical, robots or
  hreflang (`RENDER_SEO_TAGS_CHANGED`)

### AI search readiness (AEO)

- gates: key pages indexable, AI search crawlers not blocked
  (`AI_SEARCH_CRAWLERS_BLOCKED`: high when a search bot inherits a `*` block,
  medium when its own group blocks it), no snippet opt-out on key pages
  (`AI_SNIPPET_OPTOUT`), main content present without JavaScript
  (`CONTENT_JS_DEPENDENT`: a static heuristic by default, the full
  raw-vs-rendered comparison with `--render`), robots.txt reachable, and no AI
  bots refused in server logs (`LOG_AI_BOT_BLOCKED`, from `seo-audit logs`)
- extractability: visible dates and bylines, consistent schema dates,
  Organization `sameAs`, trust pages (about/contact/privacy), heading
  structure, HTML size and valid JSON-LD
- AI preference signals: `data-nosnippet` on most of the page, Bing's legacy
  `noarchive`/`nocache` (with the 2027-02-01 and 2027-03-01 dates), and
  contradictions between Content-Signal (in robots.txt or on markdown
  responses), Content-Usage and robots.txt (`AI_PREFERENCE_CONFLICT`), and
  conflicting robots.txt groups for the same AI crawler
  (`AI_ROBOTS_GROUPS_MERGED`)
- hidden instructions aimed at AI systems (`AI_HIDDEN_PROMPT_TEXT`)

### Agent readiness (on by default)

- robots.txt AI policy per vendor and purpose (training, search, user fetch,
  agent), Content-Signal, IETF AIPREF Content-Usage, `__usage_ai-training`
- AI user-fetchers blocked, non-standard AI directives in `X-Robots-Tag`
- llms.txt and `llms-full.txt`: present, empty, unreachable, structure, broken
  links (missing llms.txt is info only; Google Search does not use it)
- protocol inventory, not scored: markdown negotiation and alternates, API
  catalog (RFC 9727), OAuth discovery (RFC 8414 / RFC 9728), MCP server card,
  AI Catalog, ARD (validated, `AGENT_ARD_INVALID`), A2A agent card (pre-1.0
  flagged), agent skills index, UCP, ACP, WebMCP, RSL `License:` lines and
  HTTP 402 pay-per-crawl responses. A
  missing emerging protocol is neutral; a 2xx that is not a valid document
  (for example a catch-all HTML page) is reported as broken
- opt-in with `--probe-ai-user-agents`: whether your CDN/WAF refuses requests
  that identify as AI crawlers (`AGENT_EDGE_BLOCKS_AI_UA`), and whether they
  get different content (`AGENT_UA_CONTENT_DIFFERS`)

### Accessibility for agents

- controls and form fields without accessible names or labels, clickable
  non-semantic elements, focusable content inside `aria-hidden`, image links
  with empty alt, missing alt text, zoom-blocking viewports; `autocomplete`
  hints with `--experimental`

### Performance

- real-user Core Web Vitals from CrUX (`--crux`, needs `CRUX_API_KEY`) and lab
  CLS from Lighthouse (`--lighthouse`)
- lazy-loaded LCP image, excessive DOM size, images without dimensions, lazy
  loading or modern formats, compression, `Vary: Accept-Encoding`, overly
  defensive `Cache-Control`; render-blocking head scripts with `--experimental`

### Security

- HTTPS, mixed content, HSTS (missing, disabled, invalid, short `max-age`,
  preload eligibility); a security-header baseline with `--experimental`

### Site-wide collapse and platform fixes

Header findings such as HSTS, `Cache-Control` or `Vary` that fire on at least
80% of crawled HTML pages are reported once as a site-wide cause with the
exceptions listed. When the platform is detected (WordPress, Shopify, Next.js,
Webflow, Squarespace, Wix, Drupal and others; also Cloudflare, Vercel and
Netlify layers), fixes name the file, plugin or setting for that stack.

### Data sources and extras

- Google Search Console (`--gsc`) and GA4 (`--ga4`) enrichment rank fixes by
  traffic; `--gsc-max-rows` caps the GSC query and sets `gsc.truncated`.
  Pages that get search traffic but are noindex, broken, redirecting or
  orphaned are flagged (`SEARCH_TRAFFIC_*`); GA4 and log files count AI
  assistant referrals
- Google's own index status for the most important pages from Search
  Console URL Inspection (`--gsc-inspect`)
- crawl persistence and `seo-audit diff`; `--fail-on <severity>` gates CI on
  new issues (info findings never count)
- custom extractions, keyword search and term extraction

## Install

Run instantly with `npx` (no install needed):

```bash
npx @davo20019/seo-audit https://example.com
```

Install globally:

```bash
npm install -g @davo20019/seo-audit
seo-audit https://example.com --max-pages 25
```

Requires Node.js >= 20.18.1.

**Optional dependencies.** The core audit only needs `cheerio`. Two features
use optional peer dependencies that are *not* installed automatically:

| Feature | Install |
|---|---|
| `--render`, `--pdf-report` (headless Chromium) | `npm i playwright && npx playwright install chromium` |
| `--lighthouse` | `npm i lighthouse` |

Install them next to the CLI (globally with `-g` if the CLI is global). If one
is missing, the CLI stops before crawling with the exact install command.
`--html-report` does not need Playwright.

Add to a project (use as a library too):

```bash
npm install @davo20019/seo-audit
```

```ts
import { analyzeSite } from "@davo20019/seo-audit";

const report = await analyzeSite("https://example.com", {
  maxPages: 50,
  onProgress: (event) => {
    // Structured progress events for agents, jobs, and custom UIs.
    if (event.phase === "page-complete") {
      console.error(`crawled ${event.crawledPages}/${event.maxPages ?? "all"}`);
    }
  },
});
```

## Quick Start (from source)

```bash
git clone https://github.com/davo20019/seo-analysis.git
cd seo-analysis
npm install
npm run dev -- https://example.com
```

Build the CLI:

```bash
npm run build
node dist/cli.js https://example.com --max-pages 20
```

The examples below use the installed `seo-audit` command; from a source
checkout, `npm run dev -- <args>` is equivalent.

Write JSON output to a file:

```bash
seo-audit https://example.com --json --output report.json
```

Interactive terminal runs show a single updating crawl progress line on stderr.
It is hidden automatically in CI/non-TTY runs and can be disabled with
`--no-progress` or `SEO_AUDIT_NO_PROGRESS=1`, so JSON/stdout output remains
machine-readable for agents and scripts.

## Useful Options

| Flag | Description |
|---|---|
| `--format <text\|json>` | Output format. `--json` is an alias for `--format json`. |
| `--output <path>` | Write the report to a file instead of stdout. stdout stays empty; a one-line `Report written to …` note goes to stderr. |
| `--extract <json>` | Inline JSON of extraction rules. Mutually exclusive with `--extract-file`. |
| `--extract-file <path>` | JSON file of extraction rules. |
| `--no-progress` | Disable the interactive stderr crawl progress line. |
| `--no-persist` | Skip persisting the crawl to `~/.config/seo-audit/crawls/`. Default: every successful audit is persisted. Set `SEO_AUDIT_NO_PERSIST=1` to default the same. |
| `--fail-on <severity>` | Exit 1 if **new** issue instances at `<severity>` or above appeared (pre-existing issues never fail). Audit mode: compares to the previous persisted crawl of the same start URL and crawl scope. Diff mode: compares the two report files. One of: `high`, `medium`, `low`. All reports are written before exiting. |
| `--html-report <path>` | HTML report. Multi-URL runs produce one document with a section per site. |
| `--device <mobile\|desktop>` | Crawl as a phone (default, matching Google's mobile-first indexing) or a desktop browser. |
| `--render auto\|on`, `--no-render` | `auto` (default) renders with Chromium only when pages look JavaScript-dependent and Playwright is installed; `--no-render` never renders. |
| `--header "Name: value"`, `--basic-auth user:pass` | Audit a protected staging or preview deploy. Sent only to the start host and its www twin, never to other hosts; values are never printed or saved. Env: `SEO_AUDIT_HEADERS`, `SEO_AUDIT_BASIC_AUTH`. Not compatible with `--lighthouse`. |
| `--urls-file <path\|->` | Audit exactly the same-origin URLs in this file (one per line; `-` reads stdin). |
| `--ignore <CODE\|CODE@url-regex\|PREFIX*>` | Leave matching findings out of findings, scores and `--fail-on`; each ignored instance is counted on an `IGNORED` line. Also read from `.seo-audit.json` (`{"ignore": [...]}`, or `--config <path>`); `--no-ignore` turns it off. |
| `-v`, `--version` | Print the version. |
| `-h`, `--help` | Show all flags, the credential lookup order and exit codes. |

Flag values can be given as `--flag value` or `--flag=value` (values may contain
`=`). Integer flags are strict and range-checked. A value that starts with `-`
must use the `=` form, e.g. `--exclude-path=-draft`.

**Exit codes:** `0` success, `1` `--fail-on` tripped, `2` usage error (bad
flag/argument, nothing crawled), `3` runtime error (a site could not be audited,
network/IO failure, missing optional dependency). In a multi-URL run a failing
site does not stop the others: its JSON entry is `{ "startUrl": …, "error": … }`
and the run exits `3` at the end.

**Google credentials (GSC/GA4), first match wins:** `--gsc-service-account-key-file`
/ `--ga4-service-account-key-file`, then `GOOGLE_APPLICATION_CREDENTIALS` (file
path), then inline JSON in `GOOGLE_APPLICATION_CREDENTIALS_JSON` or
`GSC_SERVICE_ACCOUNT_KEY`.

```bash
# Faster crawl with retries and sitemap seeding
seo-audit https://example.com --max-pages 50 --concurrency 6 --retries 2

# Crawl every URL surfaced by discovered sitemap files
seo-audit https://example.com --full-sitemap --concurrency 12

# Sample representative sitemap URLs up to --max-pages
seo-audit https://example.com --sample-sitemap --max-pages 25

# Limit the crawl to a site section
seo-audit https://example.com --include-path '^/blog'

# Skip utility or archive paths
seo-audit https://example.com --exclude-path '/tag/' --exclude-path '/page/[0-9]+'

# Add Lighthouse: the start page plus one page per URL template (3 by default).
# Every failing audit becomes a finding (LH_* codes) with the resources or
# elements involved, estimated savings and a stack-specific fix; the LCP
# element and its phases are reported per page.
seo-audit https://example.com --lighthouse --lighthouse-pages 5

# Override the User-Agent string sent by the crawler
seo-audit https://example.com --user-agent "Mozilla/5.0 (compatible; MyCrawler/1.0)"
```

```bash
# Render pages with headless Chromium (Playwright) — needed for SPAs,
# JS-challenge sites (Cloudflare turnstile), and pages whose final DOM
# depends on JS. Slower and heavier than the default static fetch.
seo-audit https://example.com --render --max-pages 5
```

Notes on `--render`:
- Playwright is an optional peer dependency and is not installed with this package. Install it and its Chromium build (~150MB download) with `npm i playwright && npx playwright install chromium`.
- Rendering is slower than raw fetch (typical: 2–10s per page). Use `--max-pages` to scope.
- Render uses `--retries` (default 3) with exponential backoff on transient failures (navigation timeouts, ad-script hangs).
- Known limitation: `redirectChain` is not captured for rendered pages in v1. The `finalUrl` is still accurate.

### Custom extractions

Define CSS-selector-based field extractions and pull them off every crawled
page — useful for content audits, schema/data validation at scale, migration
QA, and competitive teardowns.

```bash
seo-audit https://example.com \
  --extract '{"h1":"h1","price":"[itemprop=price]@content"}' \
  --json --output report.json
```

Or with a config file (recommended for repeatable audits):

```bash
echo '{"h1":"h1","author":"meta[name=author]@content"}' > extractions.json
seo-audit https://example.com --extract-file extractions.json --json
```

**Selector grammar** (suffix optional):

| Suffix    | Returns                                       |
|-----------|-----------------------------------------------|
| *(none)*  | Trimmed text content                          |
| `@attr`   | Attribute value (e.g. `meta[name=author]@content`) |
| `#html`   | Inner HTML                                    |

**Object form** unlocks `all` (multi-match → array) and `required` (emits a
low-severity `EXTRACTION_MISSING_REQUIRED` issue if no match — integrates
with `--fail-on low`):

```json
{
  "h1": "h1",
  "price": "[itemprop=price]@content",
  "intro": "article > p:first-of-type#html",
  "faqQuestions": { "selector": ".faq h3", "all": true },
  "title": { "selector": "title", "required": true }
}
```

Per-page values appear under `pages[].extracted` in the JSON report.
A summary appears at `extractionSummary`. The HTML/text/PDF reports show
match coverage and missing-required counts only — full per-page detail
stays in JSON for downstream tools (jq, spreadsheets, CI gates).

### Log-file analysis (`seo-audit logs`)

Parse a web-server / CDN access log, verify bot identities via reverse-DNS,
and join the results against the most recent persisted crawl. No server
access required — point the tool at a log file or pipe one in.

```bash
# Local file
seo-audit logs ./access.log --site https://example.com

# Stdin
zcat cloudflare-logs-*.gz | seo-audit logs - --site https://example.com --log-format cloudflare

# JSON output for downstream agents / scripts
seo-audit logs ./access.log --site https://example.com --json --output logs.json

# Agent or markdown output
seo-audit logs ./access.log --site https://example.com --format agent
```

**Findings (when a persisted crawl exists for the host):**

- **Orphan pages** — bot-visited URLs not in your internal link graph.
- **Stale priorities** — top-PageRank URLs that bots haven't crawled in 30+ days.
- **Status mismatches** — pages your audit recorded as 200 that bots saw return 4xx/5xx.

**Supported formats:** Apache/Nginx Combined Log Format, generic JSON
(one object per line), Cloudflare Logpush JSON, Fastly Real-Time JSON.
Auto-detected; override with `--log-format`. (`--format <log format>` still
works in v0.9 with a deprecation note on stderr; `--format` now picks the
output format: text, json, agent, markdown, ndjson.) Text and HTML output
include per-bot verification results, AI crawler vs AI user-fetch traffic, and
samples of lines that failed to parse. `--verify-concurrency <n>` sets how many
verification lookups run in parallel.

**Bot verification** is on by default and uses reverse-DNS → forward-DNS
suffix matching with an in-memory cache. Disable with `--no-verify-bots`.
In sandboxed/air-gapped environments without DNS, the tool emits a
`LOG_DNS_UNAVAILABLE` issue and continues with all hits flagged as
unverified instead of stalling.

**Privacy:** no raw IPs are written to any output; the DNS cache is
in-memory only; no telemetry.

```bash
# Query Google's CrUX API for real-user Core Web Vitals (requires CRUX_API_KEY env var)
CRUX_API_KEY=your-google-api-key seo-audit https://example.com --crux --max-pages 5
```

Agent readiness (AI crawler policy, llms.txt depth, well-known agent
endpoints) runs by default within a budget of 25 extra requests per origin.

```bash
# Skip the default origin probes (soft-404 baseline, well-known endpoints, markdown negotiation)
seo-audit https://example.com --no-probes

# Opt-in: also check whether your CDN/WAF blocks AI crawler user agents.
# Sends a few requests identifying as AI crawlers to check whether your CDN/WAF
# blocks them. Use only on sites you own or are authorized to test.
seo-audit https://example.com --probe-ai-user-agents
```

```bash
# Enrich with Google Search Console traffic data (priority-rank issues by impressions)
GOOGLE_APPLICATION_CREDENTIALS=./gsc-service-account.json \
  seo-audit https://example.com --gsc --max-pages 100
```

The `--gsc` flag pulls clicks, impressions, CTR, and average position from Search Console for every crawled URL and adds a **Priority issues** section to the summary — high/medium-severity issues sorted by impressions, so the audit answers "which problem affects pages that actually get traffic?" rather than just "what problems exist?".

**Auth** uses a Google Cloud service account (no OAuth browser flow, no token caching). The fastest way to set it up is the bundled wizard:

```bash
seo-audit --gsc-setup https://your-site.com
```

The wizard:
- Detects `gcloud` and (if present) creates the service account, downloads the key to `~/.config/seo-audit/gsc-key.json`, and chmods it `600`.
- Falls back to printed step-by-step instructions if `gcloud` isn't available.
- Prints the service-account email to grant in Search Console (Settings → Users and permissions → Add user → Restricted).
- Verifies the credentials by exchanging them for a real access token before declaring success.

After setup, every subsequent run is silent:

```bash
export GOOGLE_APPLICATION_CREDENTIALS=~/.config/seo-audit/gsc-key.json
seo-audit https://your-site.com --gsc
```

If you prefer manual setup or are running in CI, the auth layer also accepts:
- `GOOGLE_APPLICATION_CREDENTIALS=/path/to/key.json` (file path)
- `GOOGLE_APPLICATION_CREDENTIALS_JSON='{...inline json...}'` (CI-friendly, one secret)
- `--gsc-service-account-key-file /path/to/key.json` (CLI override)

The same credentials work for any future Google integration (e.g. a future `--ga4`).

Optional flags: `--gsc-property` to override property auto-detection (URL-prefix or `sc-domain:example.com`), `--gsc-days` to change the lookback window (default 90).

### Google's index status (`--gsc-inspect`)

```bash
GOOGLE_APPLICATION_CREDENTIALS=~/.config/seo-audit/gsc-key.json \
  seo-audit https://your-site.com --gsc --gsc-inspect --gsc-inspect-pages 50
```

`--gsc-inspect` asks Search Console's URL Inspection API what Google itself
knows about the most important crawled pages, instead of inferring
indexability from the crawl. It uses the same service account and property as
`--gsc` (`--gsc-property` overrides the property; `--gsc` is not required).
Pages are picked in this order, up to `--gsc-inspect-pages` (default 20, max
2000): the start page, pages with the most GSC clicks (when `--gsc` ran), one
page per URL template, then the rest of the crawled 200 HTML pages.

Each inspected page gets Google's verdict, coverage state ("Crawled -
currently not indexed", "Duplicate, Google chose different canonical than
user"...), fetch state, last crawl time, Google's and the declared canonical,
and the crawler used (`report.gscInspection`, the `GSC_INSPECTION` block in
`--format agent`, a table in `--format markdown`). Problems become findings:

- `GSC_NOT_INDEXED` (high): not indexed although the crawl found the page
  indexable. When the crawl already explains it (noindex, robots.txt,
  canonical elsewhere, non-200), no finding is raised; the page is marked
  `crawlExplains` instead.
- `GSC_FETCH_FAILED` (high): Googlebot's last fetch failed (soft 404, 403,
  5xx, redirect error...) while the crawl got a 200, e.g. a CDN blocking
  Googlebot.
- `GSC_CANONICAL_MISMATCH` (medium): Google chose a different canonical.
- `GSC_RICH_RESULT_ERROR` (medium) / `GSC_RICH_RESULT_WARNING` (low).
- `GSC_NOT_CRAWLED_RECENTLY` (low): last crawl over 90 days ago, or never.
- `GSC_CRAWLED_AS_DESKTOP` (info).

Google allows about 2,000 inspections per property per day (600 a minute).
Requests run four at a time; an HTTP 429 stops further requests and the
remaining pages are listed as not inspected. Without credentials, or when the
property is not accessible, the audit still completes and the error is
recorded in `gscInspection.error` and printed to stderr.

### Google Analytics 4 enrichment (`--ga4`)

Merges per-page sessions, pageviews, users, and engagement rate from the GA4
Data API into the crawl report. Useful when you want to know which pages get
real traffic — not just search impressions — and prioritize technical-issue
remediation accordingly.

**Setup** (one-time, ~30 seconds if `--gsc-setup` has already run):

1. If you haven't already run `seo-audit --gsc-setup`, run it now. It creates
   a service account and downloads its JSON key. The same SA is reused for
   GA4 — no second key needed.
2. Open your GA4 property → **Admin → Property Access Management**.
3. Click **+** → **Add users**. Paste the service-account email
   (visible in `~/.config/seo-audit/gsc-key.json` under `client_email`).
4. Set **Direct roles** to **Viewer**. Save.
5. Run:

   ```sh
   GOOGLE_APPLICATION_CREDENTIALS=~/.config/seo-audit/gsc-key.json \
     seo-audit https://your-site.com --gsc --ga4
   ```

The CLI auto-detects the GA4 property by matching the crawl origin against
each accessible property's web data stream `defaultUri`. If multiple
properties match (e.g., separate prod/staging streams for the same domain),
the audit fails with the candidate list — pass `--ga4-property properties/N`
to disambiguate.

**Priority issues** are ranked by GSC impressions when `--gsc` is enabled,
with GA4 sessions as a fallback when GSC is unavailable. The HTML report
shows a "via GSC" / "via GA4" badge per row.

Agent readiness runs by default (since v0.9) and keeps the older rubric (inspired by [Cloudflare's agent-readiness framework](https://blog.cloudflare.com/agent-readiness/)) in the JSON for one more minor version. It covers four buckets:

- **Discoverability** — robots.txt, sitemap.xml, `Link:` HTTP headers (RFC 8288).
- **Content accessibility** — llms.txt presence and content depth (H1, sections, links, size), `llms-full.txt`, and markdown content negotiation (`Accept: text/markdown`).
- **Bot access control** — explicit rules for known AI user agents (GPTBot, ClaudeBot, PerplexityBot, Google-Extended, CCBot, Bytespider, Applebot-Extended, …), `Content-Signal` directives (`search`, `ai-train`, `ai-input`), and Web Bot Auth (`/.well-known/http-message-signatures-directory`).
- **Capabilities & protocols** — well-known endpoints (`/.well-known/agent-skills/index.json`, `/.well-known/api-catalog`, `/.well-known/mcp/server-card.json`, OAuth discovery) plus structured-data coverage from an agent perspective (Organization/WebSite on the homepage, Article schema on article-like paths).

Each bucket is scored 0–100 and averaged into a single `score`. That `score` and its `subscores` are deprecated: the agent usability scorecard and the protocol inventory replace them. The full breakdown, including which probes succeeded, is still in the JSON, text, and HTML reports as a separate `Agent Readiness` section.

```bash
# Generate a polished HTML report (open in any browser, email to a client)
seo-audit https://example.com --max-pages 25 --html-report report.html

# Generate a PDF report (needs: npm i playwright && npx playwright install chromium)
seo-audit https://example.com --max-pages 25 --pdf-report report.pdf

# Generate both at once
seo-audit https://example.com --max-pages 25 --html-report report.html --pdf-report report.pdf
```

## Output formats

`--format` applies to stdout and to `--output`:

| Format | What it is |
|---|---|
| `text` (default) | Scorecards and the action plan first, then per-page detail. |
| `json` | Array with one entry per site: the full report plus `assessment`, `schemaVersion` ("1.0"), `tool`, `generatedAt` and `options`. Schema: [`schema/report.schema.json`](schema/report.schema.json). Every per-page instance is kept. |
| `agent` | Compact text for AI agents. Each line starts with a stable tag (`SCORE`, `GATE`, `PLAN`, `ROOT_CAUSE`, `FINDING`, `URLS`, `SITE_WIDE`, `PAGES`, `POLICY`, `PROTOCOL`, `EDGE_PROBE`, `NEEDS_RENDER`, `END`...). URLs are relative to the site origin. Complete: every finding and every affected URL. |
| `markdown` | Client-ready deliverable: summary, scorecards, action plan, root causes, policy panel, appendices with every finding and page. |
| `ndjson` | One JSON line per issue instance, then a `summary` line. |
| `sarif` | SARIF 2.1.0, one result per issue instance, for GitHub code scanning and other SARIF tools. |
| `csv` | One row per issue instance (code, severity, pillar, URL, message) for spreadsheets. |

`--json` is an alias for `--format json`. A code that fires with the same
message on at least 80% of crawled HTML pages is shown once as a site-wide root
cause ("fix once at the server/CDN/framework config"), with the pages that do
not have it listed as exceptions. The JSON keeps every per-page instance.

The HTML and PDF reports (`--html-report`, `--pdf-report`) include the same
scorecards, action plan, root causes, policy panel and protocol inventory.

### New crawl flags in v0.9

- `--render auto` (the default since v0.9.1): crawl without rendering, then
  re-crawl with rendering only if pages look client-rendered (thin text plus
  SPA markers such as an empty root `div`). Notes go to stderr. `--no-render`
  turns it off.
- `--include-body-text`: keep each page's extracted text in the JSON (large).
  Also works with `--from-directory`.
- `--hard-max-pages <n>`: absolute page cap, even with `--full-sitemap`.
- `--max-body-bytes <n>`: stop reading a response body after `n` bytes.
- `--gsc-max-rows <n>`: cap on Search Console rows (default 100,000). When the
  cap is hit, a warning goes to stderr and `gsc.truncated` is `true`, since
  pages past it get no GSC data.
- `--experimental`: run checks marked experimental (render-blocking head
  scripts, `autocomplete`, WebMCP declarations, security-header baseline,
  discovery conformance).
- `--no-probes`: skip the default origin probes (soft-404 baseline,
  well-known agent endpoints, markdown negotiation). They make at most 25 extra
  requests per origin; agent readiness shares that budget.
- `--probe-ai-user-agents`: opt-in. Sends a few requests identifying as AI
  crawlers to check whether your CDN/WAF blocks them. Use only on sites you own
  or are authorized to test. The report says when it ran; otherwise the
  protocol inventory says it was not checked.
- `--agent-readiness` is now on by default and accepted for compatibility.

## Drill-down without recrawling

Each audit is saved, so you can query it again without crawling:

```bash
# Issue instances, filtered
seo-audit issues --last https://example.com --severity medium --format agent
seo-audit issues --from report.json --url /blog/ --pillar aeo

# Re-render as a deliverable
seo-audit report --last https://example.com --format markdown --output audit.md
seo-audit report --last https://example.com --format html --output audit.html
seo-audit report --from report.json --format pdf --output audit.pdf

# The catalog
seo-audit explain TITLE_MISSING
seo-audit codes --format json
```

`--last <url>` picks the newest saved crawl of that site. `--from <file>` reads
a `--format json` output file or a saved crawl file.

## Diff Reports

Compare two crawl reports to see what changed between runs:

```bash
# Compare the two most recent persisted crawls of a URL (same scope)
seo-audit diff https://example.com

# Compare last week's crawl to this week's
seo-audit diff old-report.json new-report.json

# Output as JSON for piping into another tool
seo-audit diff old.json new.json --json --output diff.json

# Exit 1 if new high-severity issues appeared — useful in CI
seo-audit diff old.json new.json --fail-on high
```

Issues are compared as instances: page issues by (page URL, issue code),
site-wide infrastructure issues by code. The diff shows:
- New / resolved / persisting issue instances per severity
- Each new and resolved issue with its page (or `site-wide`)
- HTTP status changes on common pages
- Pages crawled in each report, pages added or removed
- A warning when the start URL or crawl scope (include/exclude paths,
  max-pages, full/sample sitemap, sitemap seeding, render) differs, or when
  page coverage differs; issues on pages crawled only once count as new or
  resolved

`--fail-on <severity>` fails on new instances at that severity or above.
`diff <url>` compares the newest crawl with the newest earlier crawl that used
the same start URL and scope, and says so on stderr when it had to skip some.

## GitHub Action

Run SEO audits in CI without writing any glue code:

```yaml
# .github/workflows/seo.yml
name: SEO Audit
on: [pull_request]

jobs:
  audit:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: davo20019/seo-analysis@v1
        with:
          url: https://staging.mysite.com
          max-pages: 50
          fail-on: high   # fail if any high-severity issue exists
          exclude-paths: |
            ^/tag/
            ^/page/\d{1,3}$
```

Two gates are available:

- `fail-on` — absolute: fails if **any** issue at that severity or above
  exists in this audit.
- `fail-on-regression` — relative (the CLI's `--fail-on`): fails only if
  **new** issues at that severity or above appeared since the previous
  persisted crawl of the same URL and scope. Runners start empty, so keep
  the crawl history between runs, for example:

```yaml
      - uses: actions/cache@v4
        with:
          path: .seo-crawls
          key: seo-crawls-${{ github.ref_name }}-${{ github.run_id }}
          restore-keys: seo-crawls-${{ github.ref_name }}-
      - uses: davo20019/seo-analysis@v1
        with:
          url: https://staging.mysite.com
          crawls-dir: .seo-crawls
          fail-on-regression: medium
```

### Inputs

| Input | Default | Description |
|---|---|---|
| `url` | (required) | URL to crawl |
| `max-pages` | `50` | Maximum pages to crawl |
| `concurrency` | (CLI default) | Pages fetched in parallel |
| `node-version` | `22` | Node.js version used to run the audit (>= 20.18.1) |
| `render` | `false` | Use Playwright for JS rendering (installs Chromium only when set) |
| `fail-on` | (none) | Fail if any issue at this severity or above exists (`high`, `medium`, `low`; `info` findings never count) |
| `fail-on-regression` | (none) | Fail only on new issues at this severity or above vs. the previous persisted crawl |
| `crawls-dir` | `~/.config/seo-audit/crawls` | Crawl history directory for `fail-on-regression`; cache it between runs |
| `crux` | `false` | Query Google CrUX for real-user Core Web Vitals |
| `crux-api-key` | (none) | API key for CrUX (use a repo secret) |
| `agent-readiness` | `false` | Ignored since v0.9: agent readiness (llms.txt depth, AI-bot rules, well-known endpoints) runs by default |
| `gsc` | `false` | Enrich crawled pages with Google Search Console clicks/impressions/CTR/position |
| `gsc-property` | (auto-detect) | Override GSC property (URL-prefix or `sc-domain:example.com`) |
| `gsc-days` | `90` | Days of GSC history to query |
| `gsc-inspect` | `false` | Check Google's own index status of important pages (URL Inspection API); uses `gsc-service-account-key` |
| `gsc-inspect-pages` | `20` | Pages to inspect with `gsc-inspect` (1-2000) |
| `device` | `mobile` | Crawl as `mobile` (like Google) or `desktop` |
| `headers` | (none) | Extra request headers for a protected staging/preview deploy, one `Name: value` per line (use secrets). Sent only to the audited host and its www twin; masked |
| `basic-auth` | (none) | HTTP basic auth as `user:password` for the audited site (use a secret); same scoping as `headers` |
| `gsc-service-account-key` | (none) | Service-account JSON for GSC (use a repo secret); the SA email needs Restricted access on the property |
| `ga4` | `false` | Enrich crawled pages with Google Analytics 4 metrics (sessions, pageviews, users, engagement rate) |
| `ga4-property` | (auto-detect) | Override property auto-detection (e.g. `properties/123456789`) |
| `ga4-days` | `90` | Days of GA4 data to query |
| `ga4-service-account-key` | (none) | Service-account JSON for GA4 (use a repo secret); the SA email needs Viewer role on the property |
| `user-agent` | (default) | Override the crawler's User-Agent |
| `include-paths` | (none) | Regex patterns, one per line; only crawl matching URLs. A single line without newlines is split on commas (legacy), so use one-per-line for patterns containing commas such as `{1,3}` |
| `exclude-paths` | (none) | Regex patterns, one per line; skip matching URLs (same comma rule) |
| `output-json` | `seo-report.json` | Where to write the JSON report |
| `output-html` | (none) | Optional path for the HTML report |
| `output-pdf` | (none) | Optional path for a PDF report (installs Chromium) |
| `output-sarif` | (none) | Optional path for a SARIF 2.1.0 file, for `github/codeql-action/upload-sarif` |

Service-account keys are written to a temporary file and passed with the
explicit `--*-service-account-key-file` flags, so they win over any
`GOOGLE_APPLICATION_CREDENTIALS` already set on the runner. Inputs are
validated before dependencies are installed.

### Outputs

| Output | Description |
|---|---|
| `high-issues` | Count of high-severity issues |
| `medium-issues` | Count of medium-severity issues |
| `low-issues` | Count of low-severity issues |
| `pages-crawled` | Number of pages successfully crawled |
| `report-path` | Path to the JSON report (use with `actions/upload-artifact`) |
| `sarif-path` | Path to the SARIF file when `output-sarif` is set |

## Keyword Search

Search for specific keywords across a site:

```bash
# Search for keywords
seo-audit https://example.com --keyword "seo audit" --keyword "site speed"

# Load keywords from a file (one per line, # comments supported)
seo-audit https://example.com --keyword-file keywords.txt

# Combine keyword search with term extraction
seo-audit https://example.com --keyword-file keywords.txt --extract-terms --top-terms 30
```

## Offline Search

Search pre-downloaded HTML files for faster repeated searches:

```bash
# Download a site with httrack
httrack "https://example.com" -O "./site_backup"

# Search the local copy (no network requests)
seo-audit --from-directory ./site_backup --keyword-file keywords.txt
seo-audit --from-directory ./site_backup --extract-terms
```

## Crawl Behavior

- crawls up to `--max-pages` pages, or the full sitemap with `--full-sitemap`
- fetches pages in parallel with `--concurrency` (run `--help` for the default)
- retries slow or retryable requests with exponential backoff (also applies to `--render` on transient navigation failures)
- deduplicates redirected pages by final URL
- seeds the crawl queue from `sitemap.xml` automatically
- walks one level of nested sitemap-index files (capped at 50 children)
- supports `--include-path` and `--exclude-path` regex filters
- samples representative sitemap URLs with `--sample-sitemap`
- captures response headers per page for `X-Robots-Tag`, HSTS, Cache-Control, and Content-Type checks
- optionally renders pages with headless Chromium via `--render` (Playwright) for SPAs and JS-challenge sites

## Notes And Limits

- `--sample-sitemap` is useful when you want representative sitemap coverage quickly, but link-graph findings are less complete because the crawl is intentionally sampled.
- Sitemap reconciliation relies on the set of sitemap URLs the CLI was able to collect. The report marks sitemap coverage as partial when that set was truncated.
- JSON-LD validation covers Google's rich-result requirements for Product, Article (BlogPosting/NewsArticle), FAQPage, BreadcrumbList, Organization, and LocalBusiness. Other schema types are still presence-only.
- `--render` (Playwright/Chromium) handles SPAs and JS-challenge sites (Cloudflare turnstile, JS-rendered DOM) but `redirectChain` is not captured for rendered pages.

## Privacy

This tool does not collect telemetry. No analytics, no phone-home, no install tracking. Crawl reports stay on your machine. The only outbound network traffic is:

- HTTP fetches to the URLs you ask the tool to crawl
- Optional: Google's CrUX API when you pass `--crux` (sends an origin string + your API key)
- Optional: Chromium downloads from Microsoft's Playwright CDN when you run `npx playwright install chromium` yourself

If a future version ever adds opt-in telemetry, it will be exactly that — opt-in, with explicit disclosure.

### Persistence

Every successful audit is auto-saved under the seo-audit config directory
(`~/.config/seo-audit`, or `%LOCALAPPDATA%\seo-audit` on Windows; override with
`SEO_AUDIT_HOME`) as `crawls/<host>/<timestamp>__<url-hash>-<scope-hash>.json`
(mode `0700`, alongside the existing `gsc-key.json`; override just the crawls
directory with `SEO_AUDIT_CRAWLS_DIR`). The file also records the crawl scope (`crawlScope`:
normalized start URL, include/exclude paths, max-pages, full/sample sitemap,
sitemap seeding, render). Crawls are only compared with crawls of the same start
URL and scope, so auditing `/blog` and `/docs` of one host, or the same URL with
different `--max-pages`, never compare against each other. Files written by
older versions (`<timestamp>.json`) are still read by `diff <url>` as a
fallback and by `seo-audit logs`, but are not used as a `--fail-on` baseline.
This enables:

- `seo-audit diff <url>` — compare the two most recent same-scope crawls
  without having to remember file paths.
- `seo-audit <url> --fail-on <severity>` — gate cron / CI runs on new issues
  vs. the previous persisted crawl.

**The persisted JSON contains everything the audit captured**, including page
metadata, GSC/GA4 traffic data when enriched (`--gsc` / `--ga4`), and body
text per page when `--include-body-text` is set. Treat the directory as you would any other client-data
artifact.

**Opt out** with `--no-persist` per run, or `SEO_AUDIT_NO_PERSIST=1` (or
`SEO_AUDIT_NO_PERSIST=true`) in your environment.

**Override the location** with `SEO_AUDIT_CRAWLS_DIR=<path>` — useful when the
default config directory doesn't fit (sandboxed CI runners, separate volume, XDG
preferences).

**Retention:** none. Crawls accumulate forever. At ~5 MB per crawl × 250 weekly
crawls × 5 years per host, the footprint is around 1.3 GB per host long-term —
manageable. Delete the `crawls/<host>/` folder in the config directory if you
ever want to reset.

## CHANGELOG

### v0.9.1 (2026-12-09)

- **Changed:** `--lighthouse` keeps everything Lighthouse finds, not just the
  scores. Every failing audit in performance, accessibility, best practices and
  SEO becomes a finding with the resources or elements involved and the
  estimated savings: 23 performance audits get their own code and fix (e.g.
  `LH_RENDER_BLOCKING_RESOURCES`, `LH_UNUSED_JAVASCRIPT`), the rest fall back
  to one code per category. Lab LCP, FCP, TBT and CLS over Google's thresholds
  are findings too (`LH_LAB_*`), with the LCP element and its phases and the
  elements that shifted most.
- **Changed:** `--lighthouse` runs on the start page plus one page per URL
  template, biggest templates first, and defaults to 3 pages (was the first
  crawled page only).
- **Changed:** an issue catalog of 322 codes (was 214): 32 `LH_*` codes, 7
  `GSC_*` codes, `MOBILE_DESKTOP_MISMATCH`, `CRAWL_RATE_LIMITED`, and the
  indexability, site infrastructure, resource, search data and AI/agent codes
  below.
- **Added:** indexability and link checks. SEO tags Google ignores because an
  invalid element ends `<head>` early or they sit in `<body>`; conflicting
  canonicals and meta descriptions; canonicals that redirect, are noindex,
  chain or loop, or are blocked by robots.txt; noindex on robots-blocked pages;
  internal nofollow (including pages reached only through nofollow links);
  click depth (new `page.depth` field); meta refresh and temporary internal
  redirects; localhost and file links, `javascript:` navigation, missing
  `#fragment` targets and http:// internal links. Up to 30 internal link
  targets the crawl didn't fetch are status-checked for broken links. Plus
  og:url vs canonical, missing doctype and late charset declarations.
- **Added:** site infrastructure checks. Sitemap URLs that return errors,
  redirect, are noindex or are blocked for Googlebot; sitemap files that
  aren't valid XML, exceed 50,000 URLs or 50 MB, or list URLs on another host
  or on http://. Small probes (skipped with `--no-probes`) check that http://
  redirects to https:// and www/non-www are consolidated, that the TLS
  certificate isn't expired, about to expire or on the wrong hostname, and
  that the home page favicon exists, loads, isn't blocked and is square.
  robots.txt is linted for invalid lines, rules before any User-agent,
  `noindex:` lines and HTML served as robots.txt. The protocol inventory lists
  RSL `License:` lines and HTTP 402 pay-per-crawl responses.
- **Added:** resource and data checks. Internal CSS, JS and images are checked
  against robots.txt for Googlebot, and a sample of 40 is status-checked
  (HEAD, then GET), flagging broken resources and JS/CSS over Googlebot's 2 MB
  limit. Hreflang targets are checked for errors, noindex and non-canonical
  pages; hreflang declared only in the XML sitemap now counts; invalid
  `html lang` values are flagged. Per-page TTFB and HTML size, a site median
  on the agent `COVERAGE` line and `SITE_RESPONSE_SLOW`. With `--gsc`/`--ga4`,
  pages that still get traffic but are noindex, broken, redirecting or
  orphaned (`SEARCH_TRAFFIC_*`). GA4 and log-based AI assistant referral
  counts. Low-severity checks for crawl traps, over-escaped JSON-LD and
  placeholder contact details.
- **Changed:** AI and agent checks match current vendor docs: crawler user
  agents, IP lists and doc links updated (Google-GeminiNotebook and
  Meta-ExternalAds added). Applebot follows your Googlebot rules when it has
  no group of its own; Bing's ai-training/ai-grounding directives are read
  only from bingbot-scoped tags; a markdown Content-Signal that contradicts
  robots.txt is reported. Homepage checks follow a `/` → `/en` redirect, and
  blog index, tag and pagination pages no longer count as articles.
- **Added:** `SPAM_BACK_BUTTON_HIJACK`, `AI_HIDDEN_PROMPT_TEXT`,
  `AGENT_UA_CONTENT_DIFFERS` (with `--probe-ai-user-agents`, no extra
  requests), `AGENT_ARD_INVALID` and `AI_ROBOTS_GROUPS_MERGED`. Discovery
  accepts either `ai-catalog.json` or ARD's `ard.json`, and pre-1.0 A2A cards
  are flagged.
- **Added:** audit protected staging and preview deploys with `--header` /
  `--basic-auth` (or `SEO_AUDIT_HEADERS` / `SEO_AUDIT_BASIC_AUTH`; Action
  `headers` / `basic-auth`; MCP `headers`). They are sent only to the site's
  own origins, redirect by redirect, and never printed or saved.
- **Added:** `--ignore` and `.seo-audit.json` suppress findings by code, code
  plus URL regex, or prefix, across audit, issues, report, diff and recheck.
  Ignored instances leave findings, scores and `--fail-on` and are counted on
  an `IGNORED` line.
- **Added:** `--urls-file <path|->` (MCP `pageUrls`) audits a fixed list of
  URLs; `--format sarif|csv` exports issues, and the Action's `output-sarif`
  input feeds GitHub code scanning. New MCP tool `get_page` returns one saved
  page in full.
- **Fixed:** false positives found by comparing against other tools on real
  sites: lazy LCP image below the fold or a video-host thumbnail facade,
  Lighthouse findings with no savings costing points, Lighthouse's robots-txt
  audit failing on `Content-Signal`, `sameAs` reported twice, lab CLS from one
  page deducting a full high, the crawl spending its budget in one section
  (queued URLs are now picked across templates). Messages now include the
  observed values (redirect hops, canonical and URL, description length, form
  field name, image src).
- **Added:** `seo-audit recheck <url>` (MCP `recheck_pages`): after fixing
  issues, re-audit only the affected pages of the newest saved crawl and get,
  per page, which codes are fixed, still present or new. Pick pages with
  `--url` or `--code`; by default every page with a page-level issue (up to
  `--max-pages`, default 25). Codes a partial crawl can't confirm (duplicates
  across pages, sitemap, link targets, Search Console, Lighthouse) are listed as
  unverified. Nothing is saved.
- **Changed:** the crawler honors `Retry-After` (up to 30 s), and a 429 or 503
  slows every worker for that site. A page that stays throttled is reported as
  `CRAWL_RATE_LIMITED` (not checked) instead of a broken page, with a coverage
  note.
- **Added:** `--gsc-inspect` (`--gsc-inspect-pages`, default 20; MCP
  `gscInspect` / `gscInspectPages`): Google Search Console URL Inspection for
  the start page, top-clicked pages and one page per template, with the same
  credentials and property as `--gsc`. Google's verdict, coverage, fetch
  state, canonical and last crawl go to `report.gscInspection` and the
  `GSC_INSPECTION` agent block; problems become `GSC_NOT_INDEXED`,
  `GSC_FETCH_FAILED`, `GSC_CANONICAL_MISMATCH`, `GSC_RICH_RESULT_ERROR`,
  `GSC_RICH_RESULT_WARNING`, `GSC_NOT_CRAWLED_RECENTLY` and
  `GSC_CRAWLED_AS_DESKTOP`. HTTP 429 stops further requests; missing
  credentials are recorded, not fatal.
- **Changed:** the crawl identifies as a phone (Chrome on Android) instead of
  desktop Firefox, because Google indexes the mobile version of pages.
  `--device desktop` crawls as a desktop browser; when rendering, the browser
  emulates the device's viewport.
- **Added:** `MOBILE_DESKTOP_MISMATCH`: the start page and the two biggest
  templates are also fetched as the other device and compared (status,
  noindex, canonical, title, description, h1, structured data types, text,
  internal links, hreflang). Six extra requests; `--no-probes` skips it.
- **Changed:** robots.txt is judged for Googlebot (its own group if the file
  has one) instead of the crawler's browser user agent, unless `--user-agent`
  names a crawler.
- **Changed:** rendering is on "auto" by default: pages that look
  client-rendered are re-crawled with headless Chromium when Playwright is
  installed. `--no-render` turns it off. MCP `audit_site` does the same and
  takes `device`.
- **Added:** a `LIGHTHOUSE` block in `--format agent` and a Lighthouse section
  in `--format markdown` with per-page scores, metrics, the LCP element and
  the failing audit ids.

### v0.9.0 — 2026-12-08

- **Added:** assessment layer on every audit: three scorecards (search
  foundations, AI search readiness with gates, agent usability), a fix first /
  next / later action plan (boosted by GSC/GA4 traffic), root causes (template,
  shared value, site-wide), stack-specific fixes, an AI usage policy panel and
  a protocol inventory (both unscored), and a list of what an outside crawl
  cannot see.
- **Added:** `--format agent|markdown|ndjson` alongside `text` and `json`.
  JSON entries now carry `schemaVersion`, `tool`, `generatedAt`, `options` and
  `assessment`; schema published in `schema/report.schema.json`.
- **Changed:** findings that fire with the same message on at least 80% of
  crawled HTML pages collapse into one site-wide entry in text, agent, markdown
  and HTML output, and count once toward the score. JSON keeps every instance.
- **Added:** `seo-audit issues`, `report`, `explain` and `codes` for drill-down
  and re-rendering without recrawling.
- **Added:** `seo-audit mcp`, an MCP server on stdio (protocol 2025-11-25).
- **Added:** `--render auto`, `--include-body-text`, `--hard-max-pages`,
  `--max-body-bytes`, `--gsc-max-rows` (sets `gsc.truncated` when hit),
  `--experimental`, `--no-probes`, `--probe-ai-user-agents`.
- **Changed:** `seo-audit logs` uses `--log-format` for the input format and
  `--format` for the output format. `--format <log format>` still works for
  this version with a deprecation note. Logs output shows bot verification, AI
  crawler vs user-fetch traffic and unparsed line samples.
- **Added:** `AGENTS.md` and an agent skill in `skills/seo-audit/`.
- **Added:** an issue catalog of 214 codes, each with a pillar, an evidence
  level (official / emerging / practitioner), why it matters, a generic fix,
  stack-specific fixes for detected platforms and primary sources. Scores use
  the catalog's pillar and evidence weight.
- **Added:** platform detection (`report.platform`) from headers and HTML,
  including hosting/CDN layers such as Cloudflare and Vercel.
- **Added:** classic SEO checks: robots.txt 5xx (`ROBOTS_TXT_SERVER_ERROR`,
  retried once) and over 500 KiB, bot-specific noindex and
  `unavailable_after`, HTML over Googlebot's 2 MB, site-wide soft 404s, stale
  or unreliable sitemap `lastmod`, Organization `sameAs`, merchant policies,
  Microdata/RDFa detection; retired rich results are reported as info.
- **Added:** AEO checks: AI search crawlers blocked in robots.txt
  (`AI_SEARCH_CRAWLERS_BLOCKED`), snippet opt-outs, broad `data-nosnippet`,
  content that needs JavaScript (static heuristic; full check with `--render`),
  JavaScript that changes SEO tags (`--render`), dates, bylines, trust pages,
  flat structure, Bing legacy AI directives and `AI_PREFERENCE_CONFLICT`.
- **Added:** agentic and accessibility checks: validated well-known endpoints
  (a catch-all 2xx is broken, not adopted), markdown negotiation, llms.txt
  links, discovery conformance and WebMCP (`--experimental`), accessible names
  and labels, `aria-hidden` focus traps; performance and security checks for
  lazy LCP images, DOM size, render-blocking scripts (`--experimental`) and
  mixed content. `LOG_AI_BOT_BLOCKED` in `seo-audit logs` for verified AI bots
  refused at the edge.
- **Added:** `report.aiPolicy` (per-bot robots.txt state, Content-Signal,
  Content-Usage, `__usage_ai-training`, Bing ai-training/ai-grounding, snippet
  opt-out pages). The policy panel renders it and stays unscored.
- **Added:** default origin probes (`infrastructure.originProbes`): a soft-404
  baseline, well-known agent endpoints and markdown negotiation, at most 25
  extra requests per origin. `--no-probes` skips them. The protocol inventory
  renders them as Adopted (valid) / Broken / Not present.
- **Added:** `report.offsiteRedirects`: internal URLs that redirect off-site
  are reported once per site as info (`URL_REDIRECTS_OFFSITE`) instead of on
  every linking page.
- **Added:** `--probe-ai-user-agents` (opt-in, MCP `probeAiUserAgents`). It
  sends a few requests identifying as AI crawlers to check whether your
  CDN/WAF blocks them (`AGENT_EDGE_BLOCKS_AI_UA`). Use only on sites you own or
  are authorized to test. The output says when it ran.
- **Changed:** agent readiness and the AI policy evaluation run by default
  within the probe budget; `--agent-readiness` is accepted and has no effect.
  The old `agentReadiness.score` and `subscores` are deprecated.
- **Changed:** render-only checks (`RENDER_SEO_TAGS_CHANGED`, the full mode of
  `CONTENT_JS_DEPENDENT`) are labeled "needs --render" when the crawl was not
  rendered, and the JavaScript gate does not pass on a static hint alone.
- **Changed:** `info` findings never count toward `--fail-on`, in audits,
  diffs, logs or the GitHub Action.
- **Changed:** reports are deterministic: issue and page ordering is stable,
  and the soft-404 probe path is derived from the origin.
- **Added:** `CANONICAL_TARGET_BROKEN` for a same-site canonical that returns
  an error (uncrawled targets are fetched, at most 20).
- **Fixed:** redirects that only add or drop a trailing slash are no longer
  reported; links to a URL that redirects to an already-crawled page now get
  `INTERNAL_LINK_REDIRECTS` / `INTERNAL_LINK_REDIRECT_CHAIN`; pages that
  canonicalize elsewhere or are noindex no longer count as duplicate titles,
  descriptions or orphans.
- **Removed:** codes replaced in v0.9: `AGENT_AI_SEARCH_BOTS_BLOCKED` (now
  `AI_SEARCH_CRAWLERS_BLOCKED`), `AGENT_TRAINING_OPTOUT_BLOCKS_SEARCH`,
  `SNIPPET_RESTRICTED`, `SNIPPET_LIMITED` (now `AI_SNIPPET_OPTOUT`) and
  `HEADER_X_ROBOTS_NOINDEX_OTHER_BOT` (now `ROBOTS_META_BOT_NOINDEX`).
- **Added:** library exports: `assessReport` and its types, `renderResults`,
  `renderAgent`, `renderMarkdown`, `renderNdjson`, `buildJsonEntries`,
  `SCHEMA_VERSION`, `latestCrawlForUrl`, `crawlsDir`, `McpServer`,
  `MCP_PROTOCOL_VERSION`, `configDir`. `schema/report.schema.json` covers the
  new report fields.
- **Added:** Windows support. Saved crawls and keys live in
  `%LOCALAPPDATA%\seo-audit` on Windows and `$XDG_CONFIG_HOME/seo-audit`
  elsewhere (an existing `~/.config/seo-audit` keeps being used;
  `SEO_AUDIT_HOME` overrides). CI runs on Linux, macOS and Windows with Node
  20, 22 and 24.
- **Fixed:** repeated `X-Robots-Tag` header lines stay separate on Node 20.
- **Fixed:** llms.txt links to crawled pages are judged from the crawl, so the
  probe budget goes to uncrawled links, and links are checked in a fixed order
  (results no longer depend on timing).
- **Fixed:** the lazy-loaded LCP image check no longer picks icons or footer
  logos under 100px.
- **Changed:** when the start URL redirects (for example apex to www), paths
  in the reports are relative to the origin most pages were served from.
- **Changed:** `--format agent` no longer repeats each fix in the action plan
  and lists shared sources once (`SOURCES` ids, `SOURCE` lines at the end).
- **Fixed:** Special announcement's retirement date (July 31, 2025); Dataset
  markup is reported as phased out of Google Search (it is still checked for
  Dataset Search).
- **Added:** a 45-page fixture site with planted problems
  (`tests/fixtures/site/`, `npm run fixture:serve`) and an accuracy test:
  every planted issue found, no unexpected issues, byte-identical output on two
  crawls.

### v0.8.0 — 2026-04-27

- **Added:** `seo-audit logs <path>` subcommand. Parses Apache/Nginx
  Combined Log Format, generic JSON, Cloudflare Logpush, and Fastly
  Real-Time logs. Verifies Googlebot/Bingbot/Applebot/DuckDuckBot/AI
  bots via reverse-DNS with in-memory caching. Auto-falls-back to
  unverified mode when DNS is unavailable.
- **Added:** Joined-to-crawl findings — orphan pages
  (`LOG_ORPHAN_PAGE`), stale priorities (`LOG_STALE_PRIORITY_PAGE`),
  status mismatches (`LOG_STATUS_MISMATCH`). All low severity,
  integrate with `--fail-on`.
- **Added:** `analyzeLogs(input, options)` library API accepting a
  path or `Readable` stream. `LogAnalysisReport` shape stable from v0.8.
- **Added:** Structured `LogAnalysisProgressEvent` callback for
  long-running log analyses.
- **Privacy:** no raw IPs in any output, DNS cache in-memory only,
  no telemetry.

### v0.7.0 — 2026-04-26

- **Added:** custom extraction rules. Define CSS-selector-based field
  extractions with `--extract '<json>'` or `--extract-file <path>`. Selector
  grammar: `selector` (text), `selector@attr` (attribute), `selector#html`
  (inner HTML). Object form supports `all: true` (multi-match) and
  `required: true` (low-severity `EXTRACTION_MISSING_REQUIRED` issue,
  integrates with `--fail-on`).
- **Added:** `AnalyzeOptions.extract` for library consumers, plus
  `PageReport.extracted` and `SiteReport.extractionSummary` in the JSON
  report.
- **Added:** "Custom extractions" summary section in HTML/text/PDF reports.
  Full per-page detail remains in JSON.

### v0.6.0 — 2026-04-26

- **Added:** interactive crawl progress for CLI runs. The indicator writes to
  stderr only, is enabled only for TTY sessions, and is disabled in CI/non-TTY
  contexts. Use `--no-progress` or `SEO_AUDIT_NO_PROGRESS=1` to opt out.
- **Added:** `AnalyzeOptions.onProgress`, a structured progress callback for
  library, job-runner, and agent integrations that need status updates without
  parsing terminal output.

### v0.5.0 — 2026-04-26

- **Added:** near-duplicate content detection. Audits now include a
  `report.contentDedup` summary with clusters of pages whose body text
  exceeds 85% Jaccard similarity. Each cluster member gets a new
  medium-severity `CONTENT_NEAR_DUPLICATE` issue. Skip via
  `--no-content-dedup`.
- **Added:** internal link-equity (PageRank) computation. Audits now
  include a `report.linkGraph` summary with the top 10 pages by
  PageRank and an "underlinked important pages" list (high content,
  low rank — the "your money page gets 1 internal link" finding).
  Each `PageReport` gains a `linkGraph.pageRank` field. Skip via
  `--no-link-graph`.
- **Changed:** the HTML report Pages table grows a conditional
  `PageRank` column when any page has link-graph metrics, sortable
  alongside the existing Title / Status / Issues columns.
- **Note for `--fail-on` cron users:** the new
  `CONTENT_NEAR_DUPLICATE` issue is medium severity and will surface
  on most e-commerce / programmatic-SEO sites. **If you have an existing
  persisted baseline from v0.4 (or earlier),** the first v0.5 run may
  exit non-zero because the new check wasn't running when the baseline
  was recorded — the new findings look like a regression to the diff
  comparison. Recovery: run the audit once with `--no-content-dedup`
  to refresh a clean baseline, then re-enable it; or raise
  `--fail-on high`; or pass `--no-content-dedup` permanently to opt
  out. Users on a fresh install (no prior crawl) are unaffected — the
  first run skips the regression check entirely with a "No prior crawl
  found" warning and exits 0.

### v0.4.0 — 2026-04-26

- **Added:** every successful audit is now persisted to
  `~/.config/seo-audit/crawls/<host>/<timestamp>.json` (mode `0700`).
  Opt out via `--no-persist` or `SEO_AUDIT_NO_PERSIST=1`.
- **Added:** `seo-audit diff <url>` auto-picks the two most recent
  persisted crawls of the host. The existing
  `seo-audit diff <old.json> <new.json>` form still works for
  explicit comparisons.
- **Added:** `SEO_AUDIT_CRAWLS_DIR` env var overrides the default
  crawls directory location.
- **Added:** `evaluateFailOn` helper exported from `dist/diff.js`
  for programmatic consumers.
- **Changed:** `--fail-on <severity>` now applies in fresh-audit mode
  too. It compares the new audit against the previous persisted crawl
  and exits non-zero if issues at the named severity increased. On the
  first run for a host, prints a "skipping regression check" warning
  and exits `0`. (Diff-mode behavior is unchanged.)

### v0.3.0 — 2026-04-25

- **Added:** `--ga4` flag and supporting `--ga4-property`, `--ga4-days`,
  `--ga4-service-account-key-file` options. Enriches each crawled page with
  GA4 sessions, pageviews, users, and engagement rate; reuses the
  service-account workflow set up by `--gsc-setup`.
- **Added:** `ga4`, `ga4-property`, `ga4-days`, and `ga4-service-account-key`
  inputs on the GitHub Action. The `ga4-service-account-key` input falls back
  to `gsc-service-account-key` when blank, since the same SA can read both.
- **Added:** `report.ga4` enrichment-result summary alongside `report.gsc`.
- **Added:** `page.metrics.ga4` per-page GA4 metrics alongside
  `page.metrics.gsc`.
- **Changed:** `summary.priorityIssues[]` entries now carry `rankedBy`,
  `rankValue`, and `metrics` fields; the GSC-specific `impressions`, `clicks`,
  and `position` fields are kept populated for one minor cycle (deprecated).
- **Changed:** `summary.priorityIssues` is now built whenever GSC **or** GA4
  enrichment succeeds (previously only when GSC succeeded).
- **Changed:** HTML report now renders `<h2>Analytics</h2>` (when GA4 is
  enabled) and `<h2>Priority issues</h2>` as top-level sections; the priority
  list previously rendered nested under `<h2>Search Console</h2>`, which hid
  it on GA4-only audits.

## License

[MIT](LICENSE)
