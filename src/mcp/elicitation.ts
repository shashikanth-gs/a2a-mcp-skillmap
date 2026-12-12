import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ElicitRequestFormParams, RequestId } from '@modelcontextprotocol/sdk/types.js';
import { ElicitResultSchema } from '@modelcontextprotocol/sdk/types.js';
import type { BridgeEngine } from '../core/engine.js';

type ToolResult = Awaited<ReturnType<BridgeEngine['callTool']>>;

const waitingResult = z.object({
  taskState: z.literal('input-required'),
  taskId: z.string(),
  requestId: z.string(),
  agent: z.string().optional(),
  waiting: z.object({ message: z.string().optional() }),
});

const ELICITATION_TIMEOUT_MS = 60_000;
const activeElicitations = new WeakMap<BridgeEngine, Set<string>>();

/**
 * When a tool result is an A2A task waiting for input and the MCP client
 * declared the `elicitation` capability, ask the person at the client for the
 * answer (MCP form elicitation) and send it to the agent as the reply.
 *
 * The form shows the agent's question as A2A delivered it and has one text
 * field. The bridge never answers on its own: a declined, cancelled, empty or
 * timed-out elicitation returns the waiting result unchanged.
 */
export async function elicitTaskInput(
  server: McpServer,
  engine: BridgeEngine,
  result: ToolResult,
  mcpRequestId: RequestId,
  signal?: AbortSignal,
  onProgress?: (message: string) => void,
): Promise<ToolResult> {
  const capability = server.server.getClientCapabilities()?.elicitation;
  if (result.isError || signal?.aborted || !capability || (!capability.form && capability.url)) {
    return result;
  }
  const parsed = waitingResult.safeParse(result.structuredContent);
  if (!parsed.success) return result;
  const { taskId, requestId, agent, waiting } = parsed.data;

  const params: ElicitRequestFormParams = {
    mode: 'form',
    message: [
      (agent ? 'The agent "' + agent + '"' : 'A remote agent') + ' asks:',
      waiting.message ?? '(no text)',
    ]
      .join('\n')
      .slice(0, 4_000),
    requestedSchema: {
      type: 'object',
      properties: { message: { type: 'string', title: 'Answer', minLength: 1 } },
      required: ['message'],
    },
  };

  let active = activeElicitations.get(engine);
  if (!active) {
    active = new Set();
    activeElicitations.set(engine, active);
  }
  if (active.has(taskId)) return result;
  active.add(taskId);
  try {
    const requestOptions = {
      relatedRequestId: mcpRequestId,
      signal,
      timeout: ELICITATION_TIMEOUT_MS,
    };
    const response = capability.form
      ? server.server.elicitInput(params, requestOptions)
      : server.server.request(
          {
            method: 'elicitation/create',
            params: { message: params.message, requestedSchema: params.requestedSchema },
          },
          ElicitResultSchema,
          requestOptions,
        );
    const answer = await response.catch(() => undefined);
    const value = answer?.content?.['message'];
    if (
      answer?.action !== 'accept' ||
      typeof value !== 'string' ||
      !value.trim() ||
      signal?.aborted
    ) {
      return result;
    }
    return await engine.callTool(
      'task_reply',
      { taskId, requestId, message: value },
      { signal, onProgress },
    );
  } finally {
    active.delete(taskId);
  }
}
