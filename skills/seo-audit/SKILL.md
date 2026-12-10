---
name: seo-audit
description: Audit a website for technical SEO, AI search readiness (AEO/GEO, llms.txt, AI crawler access) and agent usability with the seo-audit CLI. Use when the user asks to audit, check or fix a site's SEO, AI search visibility, robots.txt for AI bots, or to write an SEO report for a client.
---

# seo-audit

Run the audit and use its output as the analysis. It already scores the site,
ranks a fix-first plan, groups repeated findings into root causes and names
the file or setting to change for the detected stack.

## Steps

1. Audit (25 pages is a good default; agent readiness and the AI policy
   panel are on by default):

   ```bash
   npx -y @davo20019/seo-audit https://example.com --max-pages 25 --format agent
   ```

   JavaScript apps are re-crawled with rendering automatically when Playwright
   is installed (`--no-render` turns that off). The crawl identifies as a
   phone, like Google. `--no-probes` skips
   the default origin probes (at most 25 extra requests). `--experimental`
   adds checks that may change between versions.

   `--probe-ai-user-agents` sends a few requests identifying as AI crawlers to
   check whether the CDN/WAF blocks them. Use it only when the user asks and
   owns the site or is authorized to test it.

   If the user has a Search Console service account
   (`GOOGLE_APPLICATION_CREDENTIALS`), `--gsc-inspect` adds Google's own index
   status for the most important pages (`GSC_*` findings, `GSC_INSPECTION`
   block; about 2,000 inspections per property per day).

   For a password-protected staging or preview deploy, set
   `SEO_AUDIT_BASIC_AUTH=user:pass` or `SEO_AUDIT_HEADERS` (sent only to that
   site). Findings the user has accepted go in `.seo-audit.json`
   (`{"ignore": ["CODE", "CODE@url-regex"]}`); the `IGNORED` line counts them.

2. Read the output top-down: `SCORE` and `GATE` lines, then `PLAN` /
   `ACTION` (already ranked), then `ROOT_CAUSE`. Fix in that order. A
   `SITE_WIDE` finding is one change at the server, CDN or framework config,
   not one per page. Each `FINDING` block has the fix, the observed values
   (`MESSAGE`/`AT`) and every affected URL: use it as is instead of
   re-fetching pages to confirm it.

3. Drill down without crawling again:

   ```bash
   npx -y @davo20019/seo-audit issues --last https://example.com --code <CODE> --format agent
   npx -y @davo20019/seo-audit explain <CODE>
   ```

4. After making fixes (and deploying them), check only the pages you touched:

   ```bash
   npx -y @davo20019/seo-audit recheck https://example.com --code <CODE> --format agent
   ```

   It lists, per page, which codes are fixed, still present or new. For
   `unverified` codes (cross-page, sitemap, Search Console), re-run step 1 and
   compare with `npx -y @davo20019/seo-audit diff https://example.com`.

5. For a client deliverable:

   ```bash
   npx -y @davo20019/seo-audit report --last https://example.com --format markdown --output audit.md
   ```

## Rules

- Do not describe the AEO score as a prediction of AI citations. It measures
  whether AI answer engines can access, read and attribute the pages.
- `practitioner` evidence findings are suggestions, not requirements; say so.
- The audit only sees the crawled pages and public responses. Read the
  `CANT_SEE` and `COVERAGE_NOTE` lines before claiming site-wide results.
- `NEEDS_RENDER` lines mean a check did not fully run; don't report the site
  as clean on those points without `--render`.
- Opt-outs in the `POLICY` panel are choices, not defects. They cost no points.
- Exit code 1 means `--fail-on` tripped (info findings never count), 2 a usage
  error, 3 a runtime error.

See AGENTS.md in the package for every format, flag and tag.
