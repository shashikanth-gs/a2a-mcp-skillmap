import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ElicitRequestFormParams, RequestId } from '@modelcontextprotocol/sdk/types.js';
import { ElicitResultSchema } from '@modelcontextprotocol/sdk/types.js';
import type { BridgeEngine } from '../core/engine.js';

type ToolResult = Awaited<ReturnType<BridgeEngine['callTool']>>;

const waitingResult = z.object({
  taskState: z.literal('input-required'),
  taskId: z.string(),
  waiting: z.object({
    interactionId: z.string().optional(),
    kind: z.string().optional(),
    message: z.string().optional(),
    title: z.string().optional(),
    risk: z.string().optional(),
    subject: z.record(z.string(), z.unknown()).optional(),
    expiresAt: z.string().optional(),
    options: z
      .array(z.object({ id: z.string(), label: z.string().optional() }))
      .max(64)
      .optional(),
  }),
});

const activeElicitations = new WeakMap<BridgeEngine, Set<string>>();

export async function elicitTaskInput(
  server: McpServer,
  engine: BridgeEngine,
  result: ToolResult,
  requestId: RequestId,
  signal?: AbortSignal,
  onProgress?: (message: string) => void,
): Promise<ToolResult> {
  const capability = server.server.getClientCapabilities()?.elicitation;
  if (result.isError || signal?.aborted || !capability || (!capability.form && capability.url)) {
    return result;
  }
  const parsed = waitingResult.safeParse(result.structuredContent);
  if (!parsed.success) return result;
  const { taskId, waiting } = parsed.data;
  const options = waiting.options ?? [];
  const isChoice = options.length > 0;
  if ((isChoice && !waiting.interactionId) || (!isChoice && waiting.kind === 'permission')) {
    return result;
  }
  if (new Set(options.map((option) => option.id)).size !== options.length) return result;

  const expires = waiting.expiresAt ? Date.parse(waiting.expiresAt) : NaN;
  const timeout = Number.isFinite(expires) ? Math.min(60_000, expires - Date.now()) : 60_000;
  if (timeout <= 0) return result;
  const field = isChoice ? 'optionId' : 'message';
  const message = [
    waiting.title ?? waiting.message ?? 'The agent requests input to continue.',
    waiting.subject && `Subject: ${JSON.stringify(waiting.subject).slice(0, 2_000)}`,
    waiting.risk && `Risk: ${waiting.risk}`,
  ]
    .filter(Boolean)
    .join('\n')
    .slice(0, 4_000);
  const params: ElicitRequestFormParams = {
    mode: 'form',
    message,
    requestedSchema: {
      type: 'object',
      properties: {
        [field]: isChoice
          ? {
              type: 'string',
              title: 'Choose a response',
              oneOf: options.map(({ id, label }) => ({ const: id, title: label ?? id })),
            }
          : { type: 'string', title: 'Answer', minLength: 1 },
      },
      required: [field],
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
      relatedRequestId: requestId,
      signal,
      timeout,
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
    const value = answer?.content?.[field];
    if (
      answer?.action !== 'accept' ||
      typeof value !== 'string' ||
      !value.trim() ||
      signal?.aborted
    ) {
      return result;
    }
    if (isChoice && !options.some(({ id }) => value === id)) return result;

    const reply = isChoice
      ? { taskId, interactionId: waiting.interactionId, optionId: value }
      : { taskId, message: value };
    return await engine.callTool('task_reply', reply, { signal, onProgress });
  } finally {
    active.delete(taskId);
  }
}
