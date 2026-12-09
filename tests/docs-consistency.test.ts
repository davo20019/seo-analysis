import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { HELP_TEXT } from "../src/cli/help.js";
import { renderCodes } from "../src/commands/catalog.js";
import { listIssueDefinitions } from "../src/issues/catalog.js";

const read = (path: string) => readFileSync(path, "utf8");
const REMOVED = ["SNIPPET_RESTRICTED", "SNIPPET_LIMITED", "HEADER_X_ROBOTS_NOINDEX_OTHER_BOT", "AGENT_AI_SEARCH_BOTS_BLOCKED", "AGENT_TRAINING_OPTOUT_BLOCKS_SEARCH"];

describe("docs consistency", () => {
  const total = listIssueDefinitions().length;

  it("README and `seo-audit codes` agree on the number of codes", () => {
    const m = read("README.md").match(/The catalog has (\d+) issue codes/);
    expect(m?.[1]).toBe(String(total));
    expect(read("README.md")).toContain(`an issue catalog of ${total} codes`);
    expect(renderCodes(listIssueDefinitions(), "text").trimEnd().split("\n").at(-1)).toBe(`${total} codes`);
  });

  it("AGENTS.md, SKILL.md, README and --help document the probe flags", () => {
    for (const doc of [read("AGENTS.md"), read("skills/seo-audit/SKILL.md"), read("README.md"), HELP_TEXT]) {
      for (const flag of ["--probe-ai-user-agents", "--no-probes", "--experimental"]) expect(doc).toContain(flag);
      expect(doc).toMatch(/identifying as\s+AI\s+crawlers/);
      expect(doc).toMatch(/authorized\s+to\s+test/);
    }
  });

  it("only the changelog mentions removed codes", () => {
    const readme = read("README.md");
    const beforeChangelog = readme.slice(0, readme.indexOf("## CHANGELOG"));
    for (const text of [beforeChangelog, read("AGENTS.md"), read("skills/seo-audit/SKILL.md"), read("schema/report.schema.json")]) {
      for (const code of REMOVED) expect(text).not.toContain(code);
    }
  });
});
