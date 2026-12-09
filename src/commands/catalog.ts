import { listIssueDefinitions, getIssueDefinition, type IssueDefinition } from "../issues/catalog.js";
import { EXIT_OK, UsageError, type OutputFormat } from "../cli/args.js";
import { platformName } from "../assess/hints.js";

export function renderDefinition(d: IssueDefinition, format: OutputFormat): string {
  if (format === "json") return JSON.stringify(d, null, 2);
  const lines = [
    `${d.code}: ${d.title}`,
    `Severity: ${d.severity}  Pillar: ${d.pillar}  Evidence: ${d.evidence}  Scope: ${d.scope}`,
    "",
    `Why it matters: ${d.why}`,
    "",
    `Fix: ${d.fix}`,
  ];
  const pf = Object.entries(d.platformFixes ?? {}).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  if (pf.length > 0) {
    lines.push("", "Stack-specific fixes:");
    for (const [id, text] of pf) lines.push(`  ${platformName(id)}: ${text}`);
  }
  if (d.sources.length > 0) {
    lines.push("", "Sources:");
    for (const s of d.sources) lines.push(`  ${s}`);
  }
  return lines.join("\n");
}

export function renderCodes(defs: IssueDefinition[], format: OutputFormat): string {
  if (format === "json") return JSON.stringify(defs, null, 2);
  if (defs.length === 0) return "No issue codes in the catalog.";
  const width = Math.max(...defs.map((d) => d.code.length));
  const rows = defs.map((d) => `${d.code.padEnd(width)}  ${d.severity.padEnd(6)}  ${d.pillar.padEnd(13)}  ${d.evidence.padEnd(12)}  ${d.title}`);
  return [...rows, "", `${defs.length} code${defs.length === 1 ? "" : "s"}`].join("\n");
}

export function runExplain(code: string, format: OutputFormat, lookup = getIssueDefinition): number {
  const def = lookup(code);
  if (!def) throw new UsageError(`Unknown issue code "${code}". Run \`seo-audit codes\` to list the catalog.`);
  process.stdout.write(`${renderDefinition(def, format)}\n`);
  return EXIT_OK;
}

export function runCodes(format: OutputFormat, pillar: string | null, list = listIssueDefinitions): number {
  const defs = list().filter((d) => (pillar ? d.pillar === pillar : true));
  process.stdout.write(`${renderCodes(defs, format)}\n`);
  return EXIT_OK;
}
