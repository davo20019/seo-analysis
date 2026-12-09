import { createRequire } from "node:module";

/**
 * Read the package version at runtime. This file lives at src/cli/version.ts
 * (tsx) and dist/cli/version.js (built / installed), so package.json is two
 * directories up in both layouts.
 */
export function readPackageVersion(): string {
  const require = createRequire(import.meta.url);
  const pkg = require("../../package.json") as { version?: string };
  return pkg.version ?? "unknown";
}

export const TOOL_NAME = "@davo20019/seo-audit";

export function toolInfo(): { name: string; version: string } {
  return { name: TOOL_NAME, version: readPackageVersion() };
}
