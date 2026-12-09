import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLI = join(ROOT, "src", "cli.ts");

export interface CliResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Run the CLI from source in a child process (async, so an in-process test
 * HTTP server keeps serving while the child crawls it).
 */
export function runCli(
  args: string[],
  opts: { env?: Record<string, string | undefined>; cwd?: string; stdin?: string } = {},
): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", CLI, ...args], {
      cwd: opts.cwd ?? ROOT,
      env: {
        ...process.env,
        SEO_AUDIT_NO_PROGRESS: "1",
        ...opts.env,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c: Buffer) => { stdout += c.toString(); });
    child.stderr.on("data", (c: Buffer) => { stderr += c.toString(); });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    if (opts.stdin !== undefined) child.stdin.end(opts.stdin);
    else child.stdin.end();
  });
}

export async function withServer<T>(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
  run: (origin: string) => Promise<T>,
): Promise<T> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    return await run(origin);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/** A tiny two-page site. Pass `missingTitle` to make /about lose its <title>. */
export function tinySite(opts: { missingTitle?: boolean } = {}) {
  return (req: IncomingMessage, res: ServerResponse): void => {
    res.setHeader("content-type", "text/html; charset=utf-8");
    if (req.url === "/") {
      res.end(`<html lang="en"><head><title>Home page title here</title><meta name="description" content="Home"></head><body><h1>Home</h1><a href="/about">About us</a></body></html>`);
      return;
    }
    if (req.url === "/about") {
      const title = opts.missingTitle ? "" : "<title>About page title here</title>";
      res.end(`<html lang="en"><head>${title}<meta name="description" content="About"></head><body><h1>About</h1><a href="/">Home</a></body></html>`);
      return;
    }
    res.statusCode = 404;
    res.end("not found");
  };
}
