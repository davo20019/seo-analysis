import type { Assessment } from "../assess/index.js";
import { relativeTo } from "./common.js";

const BUCKET_TITLE = { "fix-first": "Fix first", next: "Next", later: "Later" } as const;

/** The block printed at the top of the default text report. */
export function formatAssessmentSummary(a: Assessment): string[] {
  const { seo, aeo, agent } = a.scorecards;
  const lines = [
    `Scores: SEO ${seo.score}/100 | AI search readiness: ${aeo.status}, extractability ${aeo.score}/100${aeo.capped ? " (capped by a failing gate)" : ""} | Agent usability ${agent.score}/100`,
    `  AEO: ${aeo.caption}`,
  ];
  for (const g of aeo.gates.filter((x) => x.status === "fail")) lines.push(`  Gate failed: ${g.label}. ${g.detail}`);
  if (a.platform) lines.push(`Platform: ${a.platform.id}${a.platform.alsoDetected.length ? ` (+ ${a.platform.alsoDetected.join(", ")})` : ""}`);
  for (const n of a.coverage.notes) lines.push(`Coverage: ${n}`);

  lines.push("", "Action plan:");
  if (a.actionPlan.length === 0) lines.push("  Nothing to fix.");
  let bucket = "";
  for (const x of a.actionPlan) {
    if (x.bucket !== bucket) {
      bucket = x.bucket;
      lines.push(`  ${BUCKET_TITLE[x.bucket]}:`);
    }
    const where = x.scope === "site" ? "site-wide" : x.scope === "site-wide" ? `site-wide, ${x.pages} pages` : `${x.pages} page(s)`;
    lines.push(`    ${x.rank}. [${x.severity}] ${x.code}: ${x.title} (${where})`);
    lines.push(`       Fix: ${x.fix}`);
    if (x.rootCauses.length) lines.push(`       Root cause: ${x.rootCauses.join(", ")}`);
  }

  if (a.rootCauses.length > 0) {
    lines.push("", "Root causes:");
    for (const g of a.rootCauses) {
      lines.push(`  ${g.id} [${g.kind}] ${g.label}: ${g.cause}`);
      lines.push(`     Fix: ${g.fix}`);
      if (g.kind === "site-wide") {
        const ex = g.exceptions ?? [];
        lines.push(`     Exceptions (${ex.length}): ${ex.length ? ex.map((u) => relativeTo(a.origin, u)).join(" ") : "none"}`);
      }
    }
  }
  if (a.render.suggested) {
    lines.push("", `Likely client-rendered (re-run with --render): ${a.render.candidates.map((u) => relativeTo(a.origin, u)).join(" ")}`);
  }
  return lines;
}
