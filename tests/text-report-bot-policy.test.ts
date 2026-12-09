import { describe, expect, it } from "vitest";

import { formatTextReport } from "../src/text-report.js";
import { cannedReport } from "./fixtures/canned-report.js";

describe("text report: AI bot policy line", () => {
  it("lists only bots with their own robots.txt group", () => {
    const text = formatTextReport(cannedReport());
    const line = text.split("\n").find((l) => l.includes("AI bot policy:"))!;
    expect(line).toContain("GPTBot=blocked [training]");
    expect(line).toContain("ClaudeBot=allowed [training]");
    // `*` fallback and no-rule bots are not "explicit rules".
    expect(line).not.toContain("OAI-SearchBot");
    expect(line).not.toContain("ChatGPT-User");
    expect(line).not.toContain("Claude-SearchBot");
  });

  it("says there are no explicit rules when every bot falls back to * or has no group", () => {
    const r = cannedReport();
    for (const b of r.agentReadiness!.botAccessControl.aiBots) b.source = "wildcard";
    expect(formatTextReport(r)).toContain("AI bot policy: no explicit rules for known agents");
  });
});
