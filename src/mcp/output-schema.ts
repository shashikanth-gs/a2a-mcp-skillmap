/**
 * MCP `outputSchema` of the task tools: the shape of `structuredContent` in
 * the tool-result contract (`docs/tool-results.md`). Every field is optional
 * because one schema covers results in every response mode and error results;
 * MCP clients validate error results against it as well.
 *
 * @module mcp/output-schema
 */

import { z } from 'zod';

export const toolResultShape = {
  status: z.string().optional().describe('"success" for a result that is not an error'),
  text: z.string().optional().describe('The answer, or what to do next for an unfinished task'),
  sessionId: z.string().optional().describe('The A2A contextId; pass it back to continue'),
  taskId: z.string().optional(),
  taskState: z
    .enum(['running', 'input-required', 'auth-required', 'completed', 'failed', 'cancelled'])
    .optional(),
  a2aTaskId: z.string().optional(),
  agent: z.string().optional().describe('The agent that asks, on a waiting task'),
  requestId: z.string().optional().describe('Pass to task_reply to answer this request'),
  waiting: z
    .looseObject({})
    .optional()
    .describe('The status message of the paused task, from the remote agent, unchanged'),
  artifacts: z.array(z.looseObject({})).optional(),
  metadata: z.looseObject({}).optional(),
  raw: z.unknown().optional(),
  error: z
    .looseObject({ code: z.string(), message: z.string(), correlationId: z.string() })
    .optional()
    .describe('Present on an error result (isError: true)'),
};
