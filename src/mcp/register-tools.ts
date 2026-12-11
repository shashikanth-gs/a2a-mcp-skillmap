/**
 * Shared helpers for wiring a `BridgeEngine` into an `McpServer`.
 * Used by both stdio and HTTP transport adapters.
 *
 * @module mcp/register-tools
 */

import { z, ZodObject } from 'zod';
import type { McpServer, RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ProgressNotification, RequestId } from '@modelcontextprotocol/sdk/types.js';
import type { BridgeEngine } from '../core/engine.js';
import type { ToolDeclaration } from '../types/index.js';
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
  options: { elicitation?: boolean; watchChanges?: boolean } = {},
): void {
  const registrations = new Map<string, { declaration: ToolDeclaration; tool: RegisteredTool }>();
  const synchronize = () => {
    const declarations = engine.listTools();
    const names = new Set(declarations.map(({ name }) => name));
    for (const [name, entry] of registrations) {
      if (!names.has(name)) {
        entry.tool.remove();
        registrations.delete(name);
      }
    }
    for (const declaration of declarations) {
      const entry = registrations.get(declaration.name);
      if (entry?.declaration === declaration) continue;
      if (entry) {
        entry.tool.update({
          description: declaration.description,
          paramsSchema: toolInputShape(declaration),
        });
        entry.declaration = declaration;
      } else {
        const tool = register(declaration);
        registrations.set(declaration.name, { declaration, tool });
      }
    }
  };

  function register(decl: ToolDeclaration): RegisteredTool {
    return server.registerTool(
      decl.name,
      {
        description: decl.description,
        inputSchema: toolInputShape(decl),
        ...(decl.outputSchema ? { outputSchema: decl.outputSchema } : {}),
      },
      async (args: unknown, extra?: ToolExtra) => {
        const record =
          typeof args === 'object' && args !== null ? (args as Record<string, unknown>) : {};
        // The caller's W3C trace context: MCP `_meta.traceparent` (any transport)
        // or the HTTP `traceparent` header (Streamable HTTP).
        const trace = extractTraceContext({
          meta: extra?._meta as Record<string, unknown> | undefined,
          headers: extra?.requestInfo?.headers,
        });
        const progressToken = (extra?._meta as { progressToken?: unknown } | undefined)
          ?.progressToken;
        let progress = 0;
        // A progress notification that reaches the client after the tool
        // result refers to a token the client has already released, and the
        // SDK reports it as a protocol error. Background stream events can
        // still arrive after the call settles, so drop them once it has.
        let settled = false;
        const onProgress =
          typeof progressToken === 'number' || typeof progressToken === 'string'
            ? (message: string) => {
                if (settled) return;
                void extra
                  ?.sendNotification?.({
                    method: 'notifications/progress',
                    params: { progressToken, progress: ++progress, message },
                  })
                  .catch(() => {});
              }
            : undefined;
        return runWithInboundTrace(trace, async () => {
          try {
            const result = await engine.callTool(decl.name, record, {
              signal: extra?.signal,
              onProgress,
            });
            if (options.elicitation && extra?.requestId !== undefined) {
              return await elicitTaskInput(
                server,
                engine,
                result,
                extra.requestId,
                extra.signal,
                onProgress,
              );
            }
            return result;
          } finally {
            settled = true;
          }
        });
      },
    );
  }

  synchronize();
  if (options.watchChanges === false) return;
  const dispose = engine.onToolsChanged(synchronize);
  const onclose = server.server.onclose;
  server.server.onclose = () => {
    dispose();
    onclose?.();
  };
}

function toolInputShape(decl: ToolDeclaration): Record<string, z.ZodType> {
  return decl.inputSchema instanceof ZodObject
    ? (decl.inputSchema.shape as Record<string, z.ZodType>)
    : { args: decl.inputSchema };
}
