/**
 * Shared helpers for wiring a `BridgeEngine` into an `McpServer`.
 * Used by both stdio and HTTP transport adapters.
 *
 * @module mcp/register-tools
 */

import { z, ZodObject } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ProgressNotification, RequestId } from '@modelcontextprotocol/sdk/types.js';
import type { BridgeEngine } from '../core/engine.js';
import { extractTraceContext, runWithInboundTrace } from '../core/trace-context.js';
import { elicitTaskInput } from './elicitation.js';

/** The parts of the MCP request handler context this module reads. */
interface ToolExtra {
  _meta?: unknown;
  signal?: AbortSignal;
  requestId?: RequestId;
  sendNotification?: (notification: ProgressNotification) => Promise<void>;
  requestInfo?: { headers?: Record<string, string | string[] | undefined> };
}

/**
 * Register every declared tool on the engine with the supplied `McpServer`.
 * `registerTool` expects a Zod object shape; when a tool's input schema is
 * not a ZodObject (e.g., a primitive), we wrap the value under an `args` key.
 */
export function registerBridgeTools(
  server: McpServer,
  engine: BridgeEngine,
  options: { elicitation?: boolean } = {},
): void {
  for (const decl of engine.listTools()) {
    const shape =
      decl.inputSchema instanceof ZodObject
        ? (decl.inputSchema.shape as Record<string, z.ZodType>)
        : { args: decl.inputSchema };

    server.registerTool(
      decl.name,
      {
        description: decl.description,
        inputSchema: shape,
      },
      async (args: unknown, extra?: ToolExtra) => {
        const record =
          typeof args === 'object' && args !== null ? (args as Record<string, unknown>) : {};
        // The caller's trace context: MCP `_meta.traceparent` (Copilot, any
        // transport) or the HTTP `traceparent` header (Claude Code, HTTP only).
        const trace = extractTraceContext({
          meta: extra?._meta as Record<string, unknown> | undefined,
          headers: extra?.requestInfo?.headers,
        });
        const progressToken = (extra?._meta as { progressToken?: unknown } | undefined)?.progressToken;
        let progress = 0;
        const onProgress = typeof progressToken === 'number' || typeof progressToken === 'string'
          ? (message: string) => {
              void extra?.sendNotification?.({
                method: 'notifications/progress',
                params: { progressToken, progress: ++progress, message },
              }).catch(() => {});
            }
          : undefined;
        return runWithInboundTrace(trace, async () => {
          const result = await engine.callTool(decl.name, record, { signal: extra?.signal, onProgress });
          if (options.elicitation && extra?.requestId !== undefined) {
            return elicitTaskInput(server, engine, result, extra.requestId, extra.signal);
          }
          return result;
        });
      },
    );
  }
}
