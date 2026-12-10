// `seo-audit mcp`: a Model Context Protocol server over stdio.
//
// Hand-written JSON-RPC 2.0 (no SDK: the official one pulls in express, hono,
// zod and more). Implements the lifecycle (initialize, notifications/initialized),
// ping, tools/list and tools/call, plus notifications/progress for long crawls
// when the client sends a progressToken. Messages are newline-delimited JSON on
// stdin/stdout; logs go to stderr only.

import { createInterface } from "node:readline";

import { toolInfo } from "../cli/version.js";
import { EXIT_OK } from "../cli/args.js";
import { DEFAULT_TOOL_CONTEXT, TOOLS, type ToolContext } from "./tools.js";

/** Protocol revision this server implements. */
export const MCP_PROTOCOL_VERSION = "2025-11-25";
/** Older revisions we also accept (the tool surface is the same). */
export const SUPPORTED_PROTOCOL_VERSIONS = [MCP_PROTOCOL_VERSION, "2025-06-18", "2025-03-26", "2024-11-05"];

export const JSONRPC = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
} as const;

type Id = string | number;

interface JsonRpcMessage {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

export type Send = (message: Record<string, unknown>) => void;

const INSTRUCTIONS = [
  "seo-audit crawls a website and returns a finished SEO / AI-search (AEO) / agent-readiness audit.",
  "Call audit_site once per site: it returns scorecards, a prioritized action plan with root causes and stack-specific fixes, and every finding with every affected URL.",
  "Use list_issues, get_page, explain_issue and render_report to drill into or re-render the saved crawl without crawling again; recheck_pages or diff_crawls after fixes to confirm what changed.",
].join(" ");

function isId(v: unknown): v is Id {
  return typeof v === "string" || (typeof v === "number" && Number.isFinite(v));
}

export interface McpServerOptions {
  send: Send;
  /** Overrides for tests. */
  toolContext?: Partial<ToolContext>;
}

export class McpServer {
  private initialized = false;
  private readonly inflight = new Map<Id, AbortController>();

  constructor(private readonly opts: McpServerOptions) {}

  private reply(id: Id, result: unknown): void {
    this.opts.send({ jsonrpc: "2.0", id, result });
  }

  private error(id: Id | null, code: number, message: string, data?: unknown): void {
    this.opts.send({ jsonrpc: "2.0", id, error: { code, message, ...(data !== undefined ? { data } : {}) } });
  }

  /** Handle one raw line from stdin. */
  async handleLine(line: string): Promise<void> {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      this.error(null, JSONRPC.PARSE_ERROR, "Parse error: not valid JSON");
      return;
    }
    if (Array.isArray(parsed)) {
      // JSON-RPC batches were removed from MCP in 2025-06-18.
      this.error(null, JSONRPC.INVALID_REQUEST, "Batch requests are not supported");
      return;
    }
    await this.handleMessage(parsed as JsonRpcMessage);
  }

  async handleMessage(msg: JsonRpcMessage): Promise<void> {
    if (typeof msg !== "object" || msg === null || msg.jsonrpc !== "2.0") {
      this.error(isId(msg?.id) ? msg.id : null, JSONRPC.INVALID_REQUEST, "Invalid request: jsonrpc must be \"2.0\"");
      return;
    }
    const hasId = isId(msg.id);
    if (typeof msg.method !== "string") {
      // A response from the client (we never send requests): ignore.
      if (!hasId) this.error(null, JSONRPC.INVALID_REQUEST, "Invalid request: missing method");
      return;
    }
    const params = (msg.params ?? {}) as Record<string, unknown>;

    if (!hasId) {
      // Notifications: never answered.
      if (msg.method === "notifications/initialized") this.initialized = true;
      if (msg.method === "notifications/cancelled") {
        const target = params.requestId;
        if (isId(target)) this.inflight.get(target)?.abort();
      }
      return;
    }
    const id = msg.id as Id;

    switch (msg.method) {
      case "initialize": {
        const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : MCP_PROTOCOL_VERSION;
        const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : MCP_PROTOCOL_VERSION;
        const tool = toolInfo();
        this.reply(id, {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "seo-audit", title: "seo-audit", version: tool.version },
          instructions: INSTRUCTIONS,
        });
        return;
      }
      case "ping":
        this.reply(id, {});
        return;
      case "tools/list":
        this.reply(id, {
          tools: TOOLS.map((t) => ({
            name: t.name,
            title: t.title,
            description: t.description,
            inputSchema: t.inputSchema,
            ...(t.annotations ? { annotations: t.annotations } : {}),
          })),
        });
        return;
      case "tools/call":
        await this.callTool(id, params);
        return;
      default:
        this.error(id, JSONRPC.METHOD_NOT_FOUND, `Method not found: ${msg.method}`);
    }
  }

  private async callTool(id: Id, params: Record<string, unknown>): Promise<void> {
    const name = params.name;
    const tool = TOOLS.find((t) => t.name === name);
    if (!tool) {
      this.error(id, JSONRPC.INVALID_PARAMS, `Unknown tool: ${String(name)}`);
      return;
    }
    const args = (params.arguments ?? {}) as Record<string, unknown>;
    if (typeof args !== "object" || args === null || Array.isArray(args)) {
      this.error(id, JSONRPC.INVALID_PARAMS, "arguments must be an object");
      return;
    }
    const meta = (params._meta ?? {}) as Record<string, unknown>;
    const progressToken = meta.progressToken;
    const controller = new AbortController();
    this.inflight.set(id, controller);
    let lastProgress = -1;
    const ctx: ToolContext = {
      signal: controller.signal,
      progress: (progress, total, message) => {
        if (!(typeof progressToken === "string" || typeof progressToken === "number")) return;
        if (progress <= lastProgress) return; // must increase
        lastProgress = progress;
        this.opts.send({
          jsonrpc: "2.0",
          method: "notifications/progress",
          params: { progressToken, progress, ...(total !== undefined ? { total } : {}), ...(message ? { message } : {}) },
        });
      },
      ...DEFAULT_TOOL_CONTEXT,
      ...this.opts.toolContext,
    };
    try {
      const missing = (tool.inputSchema.required ?? []).filter((k) => args[k] === undefined || args[k] === null || args[k] === "");
      if (missing.length > 0) {
        this.error(id, JSONRPC.INVALID_PARAMS, `Missing required argument(s): ${missing.join(", ")}`);
        return;
      }
      const text = await tool.run(args, ctx);
      if (controller.signal.aborted) return; // cancelled: no response
      this.reply(id, { content: [{ type: "text", text }], isError: false });
    } catch (err) {
      if (controller.signal.aborted) return;
      // Tool failures are results with isError so the model can see and react to them.
      this.reply(id, { content: [{ type: "text", text: `Error: ${(err as Error).message ?? String(err)}` }], isError: true });
    } finally {
      this.inflight.delete(id);
    }
  }

  get isInitialized(): boolean {
    return this.initialized;
  }
}

export async function runMcpServer(): Promise<number> {
  const send: Send = (m) => {
    process.stdout.write(`${JSON.stringify(m)}\n`);
  };
  const server = new McpServer({ send });
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const pending = new Set<Promise<void>>();
  process.stderr.write(`seo-audit MCP server (protocol ${MCP_PROTOCOL_VERSION}) on stdio\n`);
  for await (const line of rl) {
    // Handle requests concurrently so ping/cancel work during a long crawl.
    const p = server.handleLine(line).catch((err) => {
      process.stderr.write(`mcp: ${(err as Error).message}\n`);
    });
    pending.add(p);
    void p.finally(() => pending.delete(p));
  }
  await Promise.all(pending);
  return EXIT_OK;
}
