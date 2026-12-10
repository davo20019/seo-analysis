# seo-audit for AI agents

`seo-audit` crawls a website and returns a finished audit: scores, a ranked
action plan, root causes with stack-specific fixes, and every finding with
every affected URL. Use its output as the analysis; you should not need to
re-derive priorities from raw issues.

This file is for agents that run the CLI. Contributors: see README.md.

## Run an audit

```bash
npx -y @davo20019/seo-audit https://example.com --format agent
```

- `--max-pages <n>` (default 10). Use 25-100 for a real audit.
- `--sample-sitemap` picks representative sitemap URLs up to `--max-pages`.
- Rendering is on "auto" by default: the crawl re-runs with headless Chromium
  only if pages look client-rendered (needs Playwright; otherwise it keeps the
  static crawl and says so on stderr). `--render` always renders,
  `--no-render` never does.
- The crawl identifies as a phone by default, because Google indexes the
  mobile version (`--device desktop` to crawl as a desktop browser).
  robots.txt is judged for Googlebot. A few pages are also fetched as the
  other device and compared (`MOBILE_DESKTOP_MISMATCH`, the `DEVICE` line).
- Agent readiness (AI-bot policy per vendor, llms.txt depth, well-known agent
  endpoints) runs by default within a budget of 25 extra requests per origin.
  `--agent-readiness` is accepted and has no effect.
- `--no-probes` skips the default origin probes (soft-404 baseline,
  well-known endpoints, markdown negotiation). The protocol inventory then
  says "not checked".
- `--probe-ai-user-agents` is opt-in. It sends a few requests identifying as
  AI crawlers to check whether the CDN/WAF blocks them. Use it only on sites
  the user owns or is authorized to test, and only when they ask. Without it,
  `EDGE_PROBE not-checked` is expected.
- `--experimental` adds checks marked experimental (render-blocking head
  scripts, `autocomplete`, WebMCP declarations, security-header baseline,
  discovery conformance). Results may change between versions.
- `--lighthouse` (needs `npm i lighthouse` and Chrome) runs Lighthouse on the
  start page and one page per URL template (`--lighthouse-pages`, default 3).
  Failing audits become `LH_*` findings with the resources involved; the
  `LIGHTHOUSE` block has per-page scores, metrics and the LCP element. Lab
  data varies between runs; `--crux` gives field data.
- `--gsc` / `--ga4` rank the plan by real traffic (needs a service account).
- `--gsc-inspect` (same service account) asks Search Console's URL Inspection
  API for Google's own index status of the start page, top-clicked pages and
  one page per template (`--gsc-inspect-pages`, default 20; Google allows
  about 2,000 a day per property). Problems are `GSC_*` findings
  (`GSC_NOT_INDEXED`, `GSC_FETCH_FAILED`, `GSC_CANONICAL_MISMATCH`...); the
  `GSC_INSPECTION` block lists every page. Without credentials the audit
  still runs and the block shows `error=`.
- Protected staging or preview deploy: `--header "Name: value"` (repeatable)
  or `--basic-auth user:pass`, or the `SEO_AUDIT_HEADERS` /
  `SEO_AUDIT_BASIC_AUTH` env vars (prefer env so the secret stays out of the
  command line). Sent only to the start host and its www twin; values are
  never printed or saved. Not compatible with `--lighthouse`.
- `--urls-file <path|->` audits exactly the listed same-origin URLs (no link
  following), e.g. the pages a change touched.
- `--ignore CODE`, `--ignore CODE@url-regex` or `--ignore PREFIX*`, or
  `{"ignore": [...]}` in `.seo-audit.json`, for findings the user accepted.
  Ignored instances leave findings, scores and `--fail-on`; the `IGNORED` line
  counts them, so say so when you report results. `--no-ignore` shows
  everything.

Time and cost: a static crawl runs about 6 pages in parallel; 25 pages usually
take well under a minute. `--render` is several times slower. The tool makes
no paid API calls; `--crux`, `--gsc` and `--ga4` use the user's own Google
credentials.

## Output formats

`--format text|json|agent|markdown|ndjson|sarif|csv` (`--json` = `--format json`).
`sarif` feeds GitHub code scanning; `csv` is one row per issue instance.

- `agent`: use this by default. Compact and complete. Every line starts with a
  stable tag; indented lines belong to the block above. Paths are relative to
  `ORIGIN`. `URLS <dir> [n]: a b` means `ORIGIN<dir>a` and `ORIGIN<dir>b`;
  `.` is the directory itself. Main tags: `TOOL`, `SITE`, `ORIGIN`,
  `PLATFORM`, `COVERAGE`, `TOTALS`, `SCORE`, `GATE`, `DEDUCT`, `PLAN`,
  `ACTION`, `ROOT_CAUSE`, `FINDING`, `MESSAGE`, `URLS`, `AT`, `SITE_WIDE`, `SOURCES`, `SOURCE`,
  `EXCEPT`, `POLICY`, `VENDOR`, `SIGNAL`, `PROTOCOL`, `EDGE_PROBE`,
  `PROBES`, `NEEDS_RENDER`, `RENDER`, `CANT_SEE`, `NEXT`, `PAGES`,
  `LIGHTHOUSE`, `LH_PAGE`, `LCP_ELEMENT`, `FAILED`, `GSC_INSPECTION`,
  `GSC_PAGE`, `GSC_NOT_INSPECTED`, `END`.
  `NEEDS_RENDER` marks checks that did not fully run because the crawl was not
  rendered (`RENDER_SEO_TAGS_CHANGED`, the full `CONTENT_JS_DEPENDENT`).
- `json`: an array, one entry per site: the full report plus `assessment`,
  `schemaVersion` ("1.0"), `tool`, `generatedAt`, `options`. Failed sites are
  `{startUrl, error, ...}`. Schema: `schema/report.schema.json`.
- `markdown`: a client-ready report.
- `ndjson`: one line per issue instance, then a `{"type":"summary"}` line.

A finding that fires with the same message on at least 80% of crawled HTML
pages is shown once as a site-wide root cause, with the pages that do not have
it listed as exceptions. It is one fix at the server, CDN or framework config.
JSON keeps every per-page instance.

## Scores

- `seo` (0-100): crawl, index and on-page basics, weighted by severity,
  evidence and share of pages affected.
- `aeo`: gates first (`indexable`, `ai-search-crawlers`, `snippets`,
  `js-content`, `log-ai-bots`, `robots-reachable`), then extractability. Any
  failed gate caps extractability at 40. It measures readiness for AI answer
  engines, not citations. Do not tell users it predicts citations.
- `agent_usability` (0-100): whether browser agents can read and operate the
  pages. Protocols (llms.txt, MCP, OAuth discovery...) are an unscored
  inventory.

Evidence levels: `official` (vendor docs), `emerging`, `practitioner`.
Practitioner findings are listed but cost no points. The AI usage policy panel
(`POLICY`, `VENDOR`) is unscored: blocking training crawlers or opting out of
snippets is a choice, not a defect. Do not tell users to undo an opt-out.

## Drill down without recrawling

Each audit is saved in the seo-audit config directory (`~/.config/seo-audit`,
or `%LOCALAPPDATA%\seo-audit` on Windows; override with `SEO_AUDIT_HOME`)
unless `--no-persist` is set.

```bash
seo-audit issues --last https://example.com --code TITLE_MISSING --format agent
seo-audit issues --last https://example.com --severity medium --pillar aeo
seo-audit issues --from report.json --url /blog/
seo-audit explain HEADER_HSTS_MISSING            # meaning, why, fix, per-platform fixes, sources
seo-audit codes --format json                    # the whole catalog
seo-audit report --last https://example.com --format markdown --output audit.md
seo-audit report --last https://example.com --format html --output audit.html
seo-audit diff https://example.com               # the two newest same-scope crawls
```

## Verify fixes without a full re-crawl

After you fix issues, re-audit only the affected pages against the newest
saved crawl:

```bash
seo-audit recheck https://example.com --format agent                 # every page with a page-level issue
seo-audit recheck https://example.com --code TITLE_MISSING --format agent
seo-audit recheck https://example.com --url https://example.com/pricing --format agent
```

Output: `RECHECK site=... fixed=N remaining=N new=N unverified=N`, then one
`PAGE <url> fixed=... remaining=... new=... unverified=...` line per page.
`unverified` codes compare pages with each other or need external data
(duplicates, sitemap, link targets, GSC, Lighthouse); confirm those with a
full audit. A recheck is not saved, so `diff` still compares full crawls.

## Logs

```bash
seo-audit logs access.log --site https://example.com --log-format combined --format agent
```

`--log-format auto|combined|json|cloudflare|fastly` picks the input;
`--format` picks the output. Fills the `log-ai-bots` gate the site audit
cannot check.

## Gating and exit codes

- `0` success
- `1` `--fail-on <high|medium|low>` tripped (`info` findings never count): new issues at or above that
  severity compared with the previous saved crawl of the same scope (audit) or
  the older report (diff), or any log finding at that level (logs). Reports are
  written first.
- `2` usage error (bad flag or argument). Nothing was crawled.
- `3` runtime error: a site could not be audited (other sites are still
  reported), I/O failure, missing optional dependency, no saved crawl.

## Conventions

- stdout carries only the report in the chosen format. Progress, warnings and
  "written to" notes go to stderr.
- Nothing prompts when stdin is not a TTY (`--gsc-setup` fails fast instead).
- Output is deterministic for the same crawl, apart from `generatedAt` and
  timing fields.

## MCP

`seo-audit mcp` runs an MCP server on stdio (protocol 2025-11-25). Tools:
`audit_site`, `list_issues`, `get_page`, `recheck_pages`, `explain_issue`,
`diff_crawls`, `analyze_logs`, `render_report`. `get_page` returns one saved
page in full (status, head tags, schema, links, issues with fixes, GSC/GA4 and
Lighthouse data) without re-crawling.

```bash
claude mcp add seo-audit -- npx -y @davo20019/seo-audit mcp
```

## Working on seo-audit

`tests/fixtures/site/` is a 45-page shop with planted problems;
`tests/fixtures/site/expected.json` lists every issue a crawl must report.
`tests/fixture-accuracy.test.ts` fails on a missed planted issue, on any
unexpected issue at low or above, and if two crawls differ. When it fails, fix
the tool, not the fixture, unless the fixture is unrealistic. To crawl it by
hand:

```bash
npm run fixture:serve   # https://127.0.0.1:4789/ with a self-signed cert
NODE_EXTRA_CA_CERTS=tests/fixtures/site/certs/cert.pem \
  npx tsx src/cli.ts https://127.0.0.1:4789/ --full-sitemap --format agent
```
