import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  LIGHTHOUSE_INSTALL_HINT,
  buildLighthouseCommand,
  resolveLighthouseCli,
  runLighthouseAudits,
} from "../src/lighthouse.js";

describe("lighthouse CLI resolution", () => {
  it("resolves the installed lighthouse bin without npx", () => {
    const cli = resolveLighthouseCli();
    expect(cli).toMatch(/lighthouse[\\/]cli[\\/]index\.js$/);
    expect(existsSync(cli)).toBe(true);
  });

  it("runs the bin with the current node executable (no shell, works on Windows)", () => {
    const cmd = buildLighthouseCommand("https://example.com/", "/x/lighthouse/cli/index.js");
    expect(cmd.command).toBe(process.execPath);
    expect(cmd.args[0]).toBe("/x/lighthouse/cli/index.js");
    expect(cmd.args[1]).toBe("https://example.com/");
    expect(cmd.args).toContain("--output=json");
  });

  it("reports a clear install hint when lighthouse is not installed", async () => {
    const reports = await runLighthouseAudits(["https://example.com/"], {
      resolveCli: () => {
        const err = new Error("Cannot find module 'lighthouse/cli/index.js'") as Error & { code: string };
        err.code = "MODULE_NOT_FOUND";
        throw err;
      },
    });
    expect(reports).toHaveLength(1);
    expect(reports[0].error).toContain(LIGHTHOUSE_INSTALL_HINT);
    expect(LIGHTHOUSE_INSTALL_HINT).toBe("Install with: npm i lighthouse");
  });
});
