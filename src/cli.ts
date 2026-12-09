import { parseArgs } from "./cli/options.js";
import { runAudit } from "./commands/audit.js";
import { runDiff } from "./commands/diff.js";
import { runLogsSubcommand } from "./commands/logs.js";

async function main(): Promise<void> {
  try {
    if (process.argv[2] === "logs") {
      await runLogsSubcommand(process.argv.slice(3));
      return;
    }

    const options = parseArgs(process.argv.slice(2));

    if (options.gscSetup) {
      const { runGscSetup } = await import("./gsc-setup.js");
      await runGscSetup(options.urls[0]);
      return;
    }

    if (options.diffMode) {
      await runDiff(options);
      return;
    }

    await runAudit(options);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown CLI error";
    console.error(`Error: ${message}`);
    process.exitCode = 1;
  }
}

await main();
