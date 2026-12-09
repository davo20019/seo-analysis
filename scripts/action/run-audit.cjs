#!/usr/bin/env node
"use strict";
// Driver for the composite GitHub Action (action.yml). Inputs arrive as
// SEO_INPUT_* environment variables (never interpolated into shell code).
//
//   node run-audit.cjs --validate-only   validate inputs, nothing else
//   node run-audit.cjs                   run the audit, write step outputs, apply gates
//
// Exit codes: 0 pass, 1 a fail-on / fail-on-regression gate tripped,
// 2 invalid inputs, 3 the audit itself failed.
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const SEVERITIES = ["high", "medium", "low"];
const RANK = { high: 3, medium: 2, low: 1 };

function isTrue(v) {
  return String(v ?? "").trim().toLowerCase() === "true";
}

function value(env, name) {
  return String(env[name] ?? "").trim();
}

/**
 * Split an include/exclude input into regex patterns. One pattern per line;
 * comma-separated only when the input has no newline (legacy form, breaks
 * regexes that contain commas such as `{1,3}`).
 */
function splitPatterns(raw) {
  const text = String(raw ?? "");
  const parts = /\r?\n/.test(text) ? text.split(/\r?\n/) : text.split(",");
  return parts.map((p) => p.trim()).filter((p) => p.length > 0);
}

function validateInputs(env) {
  const errors = [];
  if (!value(env, "SEO_INPUT_URL")) errors.push("url is required.");
  for (const name of ["FAIL_ON", "FAIL_ON_REGRESSION"]) {
    const v = value(env, `SEO_INPUT_${name}`);
    if (v && !SEVERITIES.includes(v)) {
      errors.push(`${name.toLowerCase().replace(/_/g, "-")} must be one of: high, medium, low (got "${v}").`);
    }
  }
  const device = value(env, "SEO_INPUT_DEVICE");
  if (device && !["mobile", "desktop"].includes(device)) errors.push(`device must be mobile or desktop (got "${device}").`);
  for (const name of ["MAX_PAGES", "CONCURRENCY", "GSC_DAYS", "GA4_DAYS", "GSC_INSPECT_PAGES"]) {
    const v = value(env, `SEO_INPUT_${name}`);
    if (v && !/^\d+$/.test(v)) errors.push(`${name.toLowerCase().replace(/_/g, "-")} must be a positive integer (got "${v}").`);
  }
  for (const name of ["INCLUDE_PATHS", "EXCLUDE_PATHS"]) {
    for (const p of splitPatterns(env[`SEO_INPUT_${name}`])) {
      try {
        new RegExp(p);
      } catch (e) {
        errors.push(`${name.toLowerCase().replace(/_/g, "-")}: invalid regex "${p}" (${e.message}).`);
      }
    }
  }
  return errors;
}

/** CLI arguments for dist/cli.js. `keyFiles` maps gsc/ga4 to service-account key paths. */
function buildCliArgs(env, keyFiles = {}) {
  const args = [value(env, "SEO_INPUT_URL"), "--json", "--output", value(env, "SEO_INPUT_OUTPUT_JSON") || "seo-report.json"];
  const pushIf = (flag, v) => { if (v) args.push(flag, v); };
  pushIf("--max-pages", value(env, "SEO_INPUT_MAX_PAGES"));
  pushIf("--concurrency", value(env, "SEO_INPUT_CONCURRENCY"));
  if (isTrue(env.SEO_INPUT_RENDER)) args.push("--render");
  if (isTrue(env.SEO_INPUT_CRUX)) args.push("--crux");
  if (isTrue(env.SEO_INPUT_AGENT_READINESS)) args.push("--agent-readiness");
  if (isTrue(env.SEO_INPUT_GSC)) args.push("--gsc");
  pushIf("--gsc-property", value(env, "SEO_INPUT_GSC_PROPERTY"));
  pushIf("--gsc-days", value(env, "SEO_INPUT_GSC_DAYS"));
  if (isTrue(env.SEO_INPUT_GSC_INSPECT)) args.push("--gsc-inspect");
  pushIf("--gsc-inspect-pages", value(env, "SEO_INPUT_GSC_INSPECT_PAGES"));
  pushIf("--gsc-service-account-key-file", keyFiles.gsc);
  pushIf("--device", value(env, "SEO_INPUT_DEVICE"));
  if (isTrue(env.SEO_INPUT_GA4)) args.push("--ga4");
  pushIf("--ga4-property", value(env, "SEO_INPUT_GA4_PROPERTY"));
  pushIf("--ga4-days", value(env, "SEO_INPUT_GA4_DAYS"));
  pushIf("--ga4-service-account-key-file", keyFiles.ga4);
  pushIf("--user-agent", value(env, "SEO_INPUT_USER_AGENT"));
  pushIf("--html-report", value(env, "SEO_INPUT_OUTPUT_HTML"));
  pushIf("--pdf-report", value(env, "SEO_INPUT_OUTPUT_PDF"));
  pushIf("--fail-on", value(env, "SEO_INPUT_FAIL_ON_REGRESSION"));
  for (const p of splitPatterns(env.SEO_INPUT_INCLUDE_PATHS)) args.push(`--include-path=${p}`);
  for (const p of splitPatterns(env.SEO_INPUT_EXCLUDE_PATHS)) args.push(`--exclude-path=${p}`);
  args.push("--no-progress");
  return args;
}

/** Sum of issue totals at or above `severity`. `info` never counts toward fail-on. */
function countAtOrAbove(totals, severity) {
  if (!(severity in RANK)) return 0;
  return SEVERITIES.filter((s) => RANK[s] >= RANK[severity]).reduce((n, s) => n + (Number(totals?.[s]) || 0), 0);
}

function appendOutput(name, val) {
  const file = process.env.GITHUB_OUTPUT;
  if (file) fs.appendFileSync(file, `${name}=${val}\n`);
}

function writeKeyFile(contents, label) {
  if (!contents) return undefined;
  const dir = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), "seo-audit-"));
  const file = path.join(dir, `${label}-service-account.json`);
  fs.writeFileSync(file, contents, { mode: 0o600 });
  return file;
}

function main(argv) {
  const env = process.env;
  const errors = validateInputs(env);
  if (errors.length > 0) {
    for (const e of errors) console.log(`::error::Invalid SEO Audit input: ${e}`);
    return 2;
  }
  if (argv.includes("--validate-only")) return 0;

  const gscKey = value(env, "SEO_INPUT_GSC_KEY");
  const ga4Key = value(env, "SEO_INPUT_GA4_KEY") || gscKey;
  const keyFiles = { gsc: writeKeyFile(gscKey, "gsc"), ga4: writeKeyFile(ga4Key, "ga4") };
  const reportPath = value(env, "SEO_INPUT_OUTPUT_JSON") || "seo-report.json";
  const cli = path.join(__dirname, "..", "..", "dist", "cli.js");

  let status;
  try {
    const result = spawnSync(process.execPath, [cli, ...buildCliArgs(env, keyFiles)], { stdio: "inherit" });
    status = result.status ?? 3;
  } finally {
    for (const f of Object.values(keyFiles)) if (f) fs.rmSync(path.dirname(f), { recursive: true, force: true });
  }

  appendOutput("report-path", reportPath);
  appendOutput("exit-code", status);
  if (status !== 0 && status !== 1) {
    console.log(`::error::SEO audit failed (exit ${status}).`);
    return status;
  }

  const raw = JSON.parse(fs.readFileSync(reportPath, "utf8"));
  const report = Array.isArray(raw) ? raw[0] : raw;
  const totals = report.summary.issueTotals;
  appendOutput("high", totals.high);
  appendOutput("medium", totals.medium);
  appendOutput("low", totals.low);
  appendOutput("pages", report.summary.crawledPages);

  let failed = false;
  const failOn = value(env, "SEO_INPUT_FAIL_ON");
  if (failOn) {
    const count = countAtOrAbove(totals, failOn);
    if (count > 0) {
      console.log(`::error::SEO audit failed: ${count} issue(s) at ${failOn} severity or above.`);
      failed = true;
    } else {
      console.log(`fail-on ${failOn}: 0 issues at ${failOn} or above — passing.`);
    }
  }
  if (status === 1) {
    console.log(`::error::SEO audit regression: new issues at ${value(env, "SEO_INPUT_FAIL_ON_REGRESSION")} severity or above since the previous crawl.`);
    failed = true;
  }
  return failed ? 1 : 0;
}

module.exports = { splitPatterns, validateInputs, buildCliArgs, countAtOrAbove };

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}
