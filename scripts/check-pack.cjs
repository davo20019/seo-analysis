#!/usr/bin/env node
"use strict";
// Sanity-check the publish tarball: the bin entry and runtime files must be
// included, and dist/cli.js must start with a shebang. Run after `npm run build`.
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

// Prefer the npm that is running us (npm run / prepublishOnly); no shell needed.
const npmCli = process.env.npm_execpath;
const [cmd, args, opts] = npmCli && npmCli.endsWith(".js")
  ? [process.execPath, [npmCli, "pack", "--dry-run", "--json", "--ignore-scripts"], {}]
  : ["npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { shell: process.platform === "win32" }];

const out = execFileSync(cmd, args, { cwd: root, encoding: "utf8", ...opts });
const files = new Set(JSON.parse(out)[0].files.map((f) => f.path.replace(/\\/g, "/")));

const binPath = String(pkg.bin["seo-audit"]).replace(/^\.\//, "");
const required = ["package.json", "README.md", "LICENSE", binPath, "dist/index.js", "dist/index.d.ts", "dist/cli/version.js"];
const missing = required.filter((f) => !files.has(f));
const problems = missing.map((f) => `missing from tarball: ${f}`);

const binFile = path.join(root, binPath);
if (!fs.existsSync(binFile)) {
  problems.push(`${binPath} does not exist (run npm run build first)`);
} else if (!fs.readFileSync(binFile, "utf8").startsWith("#!/usr/bin/env node")) {
  problems.push(`${binPath} does not start with a #!/usr/bin/env node shebang`);
}

const leaked = [...files].filter((f) => /^(src|tests|scripts)\//.test(f));
if (leaked.length > 0) problems.push(`unexpected files in tarball: ${leaked.slice(0, 5).join(", ")}`);

if (problems.length > 0) {
  for (const p of problems) console.error(`check-pack: ${p}`);
  process.exit(1);
}
console.log(`check-pack: ok (${files.size} files, ${binPath} has a shebang)`);
