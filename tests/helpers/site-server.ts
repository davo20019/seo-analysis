import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export type RouteHandler = (req: IncomingMessage, res: ServerResponse, origin: string) => void;

export interface RouteSpec {
  status?: number;
  headers?: Record<string, string>;
  body?: string | Buffer;
}

export type Routes = Record<string, RouteSpec | RouteHandler>;

/**
 * Starts a local HTTP server for the duration of `run`. Routes are matched on
 * the exact request path + query. Unknown paths return 404.
 */
export async function withSite(
  routes: Routes | RouteHandler,
  run: (origin: string) => Promise<void>,
): Promise<void> {
  let origin = "";
  const server = createServer((req, res) => {
    if (typeof routes === "function") {
      routes(req, res, origin);
      return;
    }
    const route = routes[req.url ?? "/"];
    if (!route) {
      res.statusCode = 404;
      res.setHeader("content-type", "text/plain");
      res.end("not found");
      return;
    }
    if (typeof route === "function") {
      route(req, res, origin);
      return;
    }
    res.statusCode = route.status ?? 200;
    const headers = { "content-type": "text/html; charset=utf-8", ...(route.headers ?? {}) };
    for (const [key, value] of Object.entries(headers)) {
      res.setHeader(key, value.replace(/\{origin\}/g, origin));
    }
    const body = typeof route.body === "string" ? route.body.replace(/\{origin\}/g, origin) : route.body;
    res.end(body ?? "");
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  origin = `http://127.0.0.1:${address.port}`;

  try {
    await run(origin);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

export function html(body: string, head = "<title>Test page title here ok</title>"): string {
  return `<!doctype html><html lang="en"><head>${head}</head><body>${body}</body></html>`;
}

export const FAST = {
  retries: 0,
  timeoutMs: 3000,
  contentDedup: false,
  linkGraph: false,
} as const;
