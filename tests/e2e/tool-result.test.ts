import { describe, expect, test } from 'vitest';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { startHttpBridge, startSdkAgent, startStdioBridge, startWrapper } from './harness.js';

/**
 * The 1.0 tool-result contract: the answer is in `content` AND in
 * `structuredContent`, in every response mode. MCP clients differ in which
 * field they hand to the model, so each reader below looks at one field only.
 */

/** A client that gives the model `structuredContent` and ignores `content`. */
function readStructuredOnly(result: CallToolResult) {
  const { structuredContent } = result;
  if (!structuredContent) throw new Error('The result has no structuredContent');
  return structuredContent as {
    status: string;
    text: string;
    sessionId?: string;
    taskId?: string;
    taskState?: string;
    waiting?: { message?: string };
  };
}

/** A client that gives the model the text of `content` and ignores `structuredContent`. */
function readContentOnly(result: CallToolResult) {
  return result.content.map((block) => (block.type === 'text' ? block.text : '')).join('\n');
}

const MODES = ['artifact', 'compact', 'structured', 'raw'] as const;
const AGENTS = [
  ['a2a-wrapper agent', startWrapper, 'Fake_Coding_Agent__code', 'approve the change'],
  ['official SDK agent', startSdkAgent, 'Reference_SDK_Agent__chat', 'ask me'],
] as const;

describe.each(AGENTS)('tool results from an %s', (_agent, startAgent, tool, question) => {
  test.each(MODES)('%s mode: the answer reaches both kinds of client', async (mode) => {
    const agent = await startAgent();
    try {
      const bridge = await startStdioBridge(agent.url, { args: ['--response-mode', mode] });
      try {
        const result = (await bridge.client.callTool({
          name: tool,
          arguments: { message: 'marker-7421' },
        })) as CallToolResult;
        expect(result.isError).not.toBe(true);

        const structured = readStructuredOnly(result);
        expect(structured.status).toBe('success');
        expect(structured.text).toContain('echo: marker-7421');
        expect(structured.sessionId).toEqual(expect.any(String));

        const content = readContentOnly(result);
        expect(content).toContain('echo: marker-7421');
        expect(content).toContain(structured.sessionId);
      } finally {
        await bridge.stop();
      }
    } finally {
      await agent.stop();
    }
  });

  test.each(MODES)('%s mode: a waiting task reaches both kinds of client', async (mode) => {
    const agent = await startAgent();
    try {
      const bridge = await startStdioBridge(agent.url, { args: ['--response-mode', mode] });
      try {
        const result = (await bridge.client.callTool({
          name: tool,
          arguments: { message: question },
        })) as CallToolResult;
        const structured = readStructuredOnly(result);
        expect(structured).toMatchObject({
          status: 'success',
          taskState: 'input-required',
          taskId: expect.any(String),
          waiting: { message: expect.any(String) },
        });
        expect(structured.text).toContain('task_reply');
        const content = readContentOnly(result);
        expect(content).toContain(structured.taskId);
        expect(content).toContain('input-required');
        expect(content).toContain('task_reply');
      } finally {
        await bridge.stop();
      }
    } finally {
      await agent.stop();
    }
  });
});

test('a deferred task returns its answer in both fields over HTTP', async () => {
  const agent = await startSdkAgent();
  try {
    const bridge = await startHttpBridge(agent.url, { args: ['--sync-budget-ms', '200'] });
    try {
      const started = readStructuredOnly(
        (await bridge.client.callTool({
          name: 'Reference_SDK_Agent__chat',
          arguments: { message: 'slow 600' },
        })) as CallToolResult,
      );
      expect(started.taskState).toBe('running');
      await expect
        .poll(
          async () =>
            readStructuredOnly(
              (await bridge.client.callTool({
                name: 'task_result',
                arguments: { taskId: started.taskId },
              })) as CallToolResult,
            ).taskState,
          { timeout: 5_000 },
        )
        .toBe('completed');
      const final = (await bridge.client.callTool({
        name: 'task_result',
        arguments: { taskId: started.taskId },
      })) as CallToolResult;
      expect(readStructuredOnly(final).text).toBe('slow done');
      expect(readContentOnly(final)).toContain('slow done');
    } finally {
      await bridge.stop();
    }
  } finally {
    await agent.stop();
  }
});

test('an error result names the error in both fields', async () => {
  const agent = await startSdkAgent();
  try {
    const bridge = await startStdioBridge(agent.url);
    try {
      const result = (await bridge.client.callTool({
        name: 'task_result',
        arguments: { taskId: 'no-such-task' },
      })) as CallToolResult;
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error: { code: 'TASK_NOT_FOUND' } });
      expect(readContentOnly(result)).toContain('TASK_NOT_FOUND');
    } finally {
      await bridge.stop();
    }
  } finally {
    await agent.stop();
  }
});
