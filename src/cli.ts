import { EXIT_OK, EXIT_RUNTIME, EXIT_USAGE, UsageError } from "./cli/args.js";
import { HELP_TEXT } from "./cli/help.js";
import { parseCommandLine, type Command } from "./cli/options.js";
import { readPackageVersion } from "./cli/version.js";

async function dispatch(command: Command): Promise<number> {
  switch (command.kind) {
    case "help":
      process.stdout.write(`${HELP_TEXT}\n`);
      return EXIT_OK;
    case "version":
      process.stdout.write(`${readPackageVersion()}\n`);
      return EXIT_OK;
    case "gsc-setup": {
      if (!process.stdin.isTTY || !process.stdout.isTTY) {
        throw new UsageError(
          "--gsc-setup is an interactive wizard and needs a terminal (stdin and stdout must be a TTY).",
        );
      }
      const { runGscSetup } = await import("./gsc-setup.js");
      await runGscSetup(command.url);
      return EXIT_OK;
    }
    case "diff": {
      const { runDiff } = await import("./commands/diff.js");
      return runDiff(command.options);
    }
    case "logs": {
      const { runLogs } = await import("./commands/logs.js");
      return runLogs(command.options);
    }
    case "recheck": {
      const { runRecheck } = await import("./commands/recheck.js");
      return runRecheck(command.options);
    }
    case "issues": {
      const { runIssues } = await import("./commands/issues.js");
      return runIssues(command.options);
    }
    case "explain": {
      const { runExplain } = await import("./commands/catalog.js");
      return runExplain(command.code, command.format);
    }
    case "codes": {
      const { runCodes } = await import("./commands/catalog.js");
      return runCodes(command.format, command.pillar);
    }
    case "report": {
      const { runReport } = await import("./commands/report.js");
      return runReport(command.options);
    }
    case "mcp": {
      const { runMcpServer } = await import("./mcp/server.js");
      return runMcpServer();
    }
    case "audit": {
      const { runAudit } = await import("./commands/audit.js");
      return runAudit(command.options);
    }
  }
}

async function main(argv: string[]): Promise<number> {
  const debug = argv.includes("--debug");
  try {
    return await dispatch(parseCommandLine(argv));
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`Error: ${error.message} See --help.\n`);
      if (debug && error.stack) process.stderr.write(`${error.stack}\n`);
      return EXIT_USAGE;
    }
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Error: ${message}\n`);
    if (debug && error instanceof Error && error.stack) process.stderr.write(`${error.stack}\n`);
    return EXIT_RUNTIME;
  }
}

process.exitCode = await main(process.argv.slice(2));
