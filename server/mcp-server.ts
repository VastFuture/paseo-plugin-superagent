import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { z } from "zod";
import type { DispatchInput } from "./engine";
import { t } from "./i18n";

const MAX_BODY_BYTES = 1_000_000;

export type DispatchOutcome = { threadId: string; triggerId: string; directDelivered: boolean; note: string | null };
export type ToolOutcome = { ok: true; note: string } | { ok: false; error: string };

export interface DispatchMcpEngine {
  dispatch(input: DispatchInput): Promise<DispatchOutcome>;
  workerUnsubscribe?(ticketId: string, threadId?: string): Promise<ToolOutcome>;
  workerHandback?(ticketId: string, text: string, options?: { unsubscribe?: boolean }): Promise<ToolOutcome>;
}

export interface SuperagentMcpEndpoint {
  urlFor(agentId: string): string;
  workerUrl(ticketId: string): string;
  stop(): Promise<void>;
}

export const DISPATCH_MCP_SERVER_NAME = "superagent";
export const DISPATCH_TOOL_NAME = "superagent_dispatch";
export const UNSUBSCRIBE_TOOL_NAME = "superagent_unsubscribe";
export const HANDBACK_TOOL_NAME = "superagent_handback";

const DISPATCH_INSTRUCTIONS =
  "Delegate substantial, self-contained work (implementation, investigation, review) to the super-agent orchestrator: " +
  "the router evaluates the request and a dedicated worker executes it in an isolated workspace; " +
  "the router's final answer is delivered back into this conversation. " +
  "Call the tool superagent_dispatch with {title, task}; task must be complete and self-contained.";

const WORKER_INSTRUCTIONS =
  "Session control for the super-agent orchestration layer (your ticket): " +
  "superagent_unsubscribe — stop routing future follow-up messages directly to you; the Router evaluates them instead. " +
  "Call it when later messages are no longer yours to answer (for example a one-shot task once its report is delivered); pass {threadId} to leave only one followed conversation. " +
  "superagent_handback — return a message you received to the Router because it belongs elsewhere (off-topic for your ticket, another worker's domain, or needs a human-facing reply); " +
  "call it with {text, unsubscribe} quoting or summarizing the message, then continue with your own ticket.";

const toolError = (message: string) => ({ isError: true, content: [{ type: "text" as const, text: message }] });
const toolOk = (text: string, structuredContent?: Record<string, unknown>) =>
  ({ content: [{ type: "text" as const, text }], ...(structuredContent ? { structuredContent } : {}) });

function runWorkerTool(name: string, fn: (() => Promise<ToolOutcome>) | undefined) {
  if (!fn) return Promise.resolve(toolError(`${name} is not available`));
  return fn().then(
    (out) => (out.ok ? toolOk(out.note) : toolError(out.error)),
    (err) => toolError(`${name} failed: ${err instanceof Error ? err.message : String(err)}`),
  );
}

function registerTools(mcp: McpServer, engine: DispatchMcpEngine, caller: { agentId: string | null; workerTicket: string | null }) {
  if (caller.workerTicket) {
    const ticketId = caller.workerTicket;
    mcp.registerTool(UNSUBSCRIBE_TOOL_NAME, {
      title: t("server.mcp.unsubscribeTitle"),
      description: 'Stop delivering future follow-up messages directly into your session; the Router evaluates them again instead. Without `threadId` you leave every conversation you follow; with it (the thr_… id from a "[thread …]" prefix) only that one.',
      inputSchema: z.object({ threadId: z.string().min(3).max(80).optional().describe("Leave only this followed thread (thr_…)") }),
    }, ({ threadId }) => runWorkerTool(UNSUBSCRIBE_TOOL_NAME, engine.workerUnsubscribe && (() => engine.workerUnsubscribe!(ticketId, threadId))));
    mcp.registerTool(HANDBACK_TOOL_NAME, {
      title: t("server.mcp.handbackTitle"),
      description: "Return a message you received to the Router because it should not be handled by you. Quote or summarize it in `text`; set `unsubscribe` to also stop future direct deliveries.",
      inputSchema: z.object({
        text: z.string().min(1).max(8000).describe("The returned message (quote or summarize), plus any routing hint"),
        unsubscribe: z.boolean().optional().describe("Also stop future direct deliveries to this session"),
      }),
    }, ({ text, unsubscribe }) => runWorkerTool(HANDBACK_TOOL_NAME, engine.workerHandback && (() => engine.workerHandback!(ticketId, text, { unsubscribe }))));
    return;
  }
  mcp.registerTool(DISPATCH_TOOL_NAME, {
    title: t("server.mcp.dispatchTitle"),
    description: "Delegate a task to the super-agent orchestrator. A router agent evaluates the request and a dedicated worker agent executes it in an isolated workspace. The router's final answer is delivered back into this conversation.",
    inputSchema: z.object({
      title: z.string().min(1).max(120).describe("Short task title"),
      task: z.string().min(1).max(16000).describe("Complete, self-contained task description"),
    }),
  }, async ({ title, task }) => {
    try {
      const result = await engine.dispatch({
        title, task, kind: "agent",
        sender: caller.agentId ? `agent:${caller.agentId}` : "agent",
        replyToAgentId: caller.agentId ?? undefined,
      });
      return toolOk(
        result.directDelivered
          ? `Delivered directly to the subscribed worker on thread ${result.threadId}.`
          : `Queued on thread ${result.threadId}; the router will evaluate it shortly.`,
        result,
      );
    } catch (error) {
      return toolError(`superagent dispatch failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
}

function listen(server: Server, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, () => {
      server.off("error", reject);
      const addr = server.address();
      if (!addr || typeof addr === "string") reject(new Error("unexpected listener address"));
      else resolve(addr.port);
    });
  });
}

export async function startDispatchMcpServer(engine: DispatchMcpEngine, options: { host?: string } = {}): Promise<SuperagentMcpEndpoint> {
  const host = options.host ?? "127.0.0.1";
  const path = `/${randomBytes(24).toString("hex")}/mcp`;
  const onerror = (error: Error) => console.error("[superagent] dispatch mcp transport error", error);
  const handler = createMcpHandler(({ requestInfo }) => {
    if (!requestInfo) throw new Error("MCP HTTP request context is missing");
    const url = new URL(requestInfo.url);
    const workerTicket = url.searchParams.get("role") === "worker" ? url.searchParams.get("ticket") : null;
    const mcp = new McpServer(
      { name: "superagent-dispatch", version: "1.0.0" },
      { instructions: workerTicket ? WORKER_INSTRUCTIONS : DISPATCH_INSTRUCTIONS },
    );
    registerTools(mcp, engine, { agentId: url.searchParams.get("callerAgentId"), workerTicket });
    return mcp;
  }, { legacy: "stateless", maxRequestBodySize: MAX_BODY_BYTES, onerror });
  const serveMcp = toNodeHandler(handler, { maxRequestBodySize: MAX_BODY_BYTES, onerror });

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      const url = new URL(req.url ?? "/", `http://${host}`);
      if (url.pathname !== path || (url.searchParams.has("role") && url.searchParams.get("role") !== "worker")) {
        res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "not found" }));
        return;
      }
      if (req.method !== "POST") {
        res.writeHead(405, { "content-type": "application/json" })
          .end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null }));
        return;
      }
      await serveMcp(req, res);
    })().catch((error) => {
      console.error("[superagent] dispatch mcp request failed", error);
      if (!res.headersSent) {
        res.writeHead(400, { "content-type": "application/json" })
          .end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32700, message: "Parse error" }, id: null }));
      } else {
        res.end();
      }
    });
  });

  const port = await listen(server, host);
  let stopped = false;
  console.log(`[superagent] dispatch mcp listening on ${host}:${port}`);

  return {
    urlFor: (agentId) => `http://${host}:${port}${path}?callerAgentId=${encodeURIComponent(agentId)}`,
    workerUrl: (ticketId) => `http://${host}:${port}${path}?role=worker&ticket=${encodeURIComponent(ticketId)}`,
    async stop() {
      if (stopped) return;
      stopped = true;
      try { await handler.close(); } finally {
        await new Promise<void>((resolve, reject) => {
          server.close((err) => (err ? reject(err) : resolve()));
          server.closeAllConnections();
        });
      }
    },
  };
}
