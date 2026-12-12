import { describe, expect, test } from 'vitest';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { startBlockingAgent } from './blocking-agent.js';
import { startCardGateway } from './card-gateway.js';
import { startSdkAgent, startStdioBridge, startWrapper } from './harness.js';

/**
 * Agents whose card says `capabilities.streaming: false`. The bridge sends
 * with `returnImmediately` (A2A 1.0) / `blocking: false` (0.3) and follows the
 * task with `tasks/get`, so a task may run longer than `requestTimeoutMs`.
 */

async function startNonStreamingWrapper() {
  const wrapper = await startWrapper();
  const gateway = await startCardGateway(wrapper.url, { streaming: false });
  return {
    url: gateway.url,
    events: wrapper.events,
    requests: gateway.requests,
    stop: async () => {
      await gateway.stop();
      await wrapper.stop();
    },
  };
}

const AGENTS = [
  ['official SDK agent', () => startSdkAgent({ streaming: false }), 'Reference_SDK_Agent__chat'],
  ['a2a-wrapper agent', startNonStreamingWrapper, 'Fake_Coding_Agent__code'],
] as const;

// The fixtures need about 2 s for this task; every A2A request may take 1 s.
const SLOW = 'slow 2000';
const config = (url: string) => ({ agents: [{ url, requestTimeoutMs: 1_000 }] });
const structured = (result: unknown) =>
  (result as CallToolResult).structuredContent as {
    taskId: string;
    taskState: string;
    a2aTaskId: string;
    text: string;
  };

describe.each(AGENTS)('non-streaming %s', (_name, startAgent, tool) => {
  test('a task longer than the request timeout returns its result in the call', async () => {
    const agent = await startAgent();
    try {
      const bridge = await startStdioBridge(agent.url, { config: config(agent.url) });
      try {
        const progress: string[] = [];
        const result = await bridge.client.callTool(
          { name: tool, arguments: { message: SLOW } },
          undefined,
          { onprogress: ({ message }) => message && progress.push(message) },
        );
        expect(result.isError).not.toBe(true);
        expect(structured(result).text).toBe('slow done');
        expect(JSON.stringify(result.content)).toContain('slow done');
        expect(progress.some((message) => message.startsWith('step '))).toBe(true);
        expect(agent.events.filter(({ type }) => type === 'run')).toHaveLength(1);
      } finally {
        await bridge.stop();
      }
    } finally {
      await agent.stop();
    }
  });

  test('a deferred task finishes in the background and task_result returns the answer', async () => {
    const agent = await startAgent();
    try {
      const bridge = await startStdioBridge(agent.url, {
        config: { ...config(agent.url), syncBudgetMs: 300 },
      });
      try {
        const started = structured(
          await bridge.client.callTool({ name: tool, arguments: { message: SLOW } }),
        );
        expect(started.taskState).toBe('running');
        const read = async () =>
          structured(
            await bridge.client.callTool({
              name: 'task_result',
              arguments: { taskId: started.taskId },
            }),
          );
        await expect
          .poll(async () => (await read()).taskState, { timeout: 8_000 })
          .toBe('completed');
        const done = await read();
        expect(done).toMatchObject({ taskState: 'completed', text: 'slow done' });
      } finally {
        await bridge.stop();
      }
    } finally {
      await agent.stop();
    }
  });

  test('task_cancel cancels the remote task and stops the provider', async () => {
    const agent = await startAgent();
    try {
      const bridge = await startStdioBridge(agent.url, {
        config: { ...config(agent.url), syncBudgetMs: 300 },
      });
      try {
        const started = structured(
          await bridge.client.callTool({ name: tool, arguments: { message: SLOW } }),
        );
        const cancelled = structured(
          await bridge.client.callTool({
            name: 'task_cancel',
            arguments: { taskId: started.taskId },
          }),
        );
        expect(cancelled.taskState).toBe('cancelled');
        expect(cancelled.a2aTaskId).toEqual(expect.any(String));
        await expect
          .poll(() => agent.events)
          .toContainEqual(expect.objectContaining({ type: 'aborted' }));
        // The task stays cancelled: the provider's work is not reported as an answer.
        await new Promise((resolve) => setTimeout(resolve, 2_300));
        await expect(
          bridge.client.callTool({ name: 'task_result', arguments: { taskId: started.taskId } }),
        ).resolves.toMatchObject({
          isError: true,
          structuredContent: { error: { code: 'A2A_TASK_CANCELLED' } },
        });
      } finally {
        await bridge.stop();
      }
    } finally {
      await agent.stop();
    }
  });

  test('MCP request cancellation cancels the remote task and stops the provider', async () => {
    const agent = await startAgent();
    try {
      const bridge = await startStdioBridge(agent.url, { config: config(agent.url) });
      try {
        const caller = new AbortController();
        const call = bridge.client
          .callTool({ name: tool, arguments: { message: SLOW } }, undefined, {
            signal: caller.signal,
          })
          .catch((error: unknown) => error);
        await expect
          .poll(() => agent.events)
          .toContainEqual(expect.objectContaining({ type: 'run' }));
        caller.abort();
        expect(await call).toBeInstanceOf(Error);
        await expect
          .poll(() => agent.events)
          .toContainEqual(expect.objectContaining({ type: 'aborted' }));
      } finally {
        await bridge.stop();
      }
    } finally {
      await agent.stop();
    }
  });
});

describe('an agent that answers message/send only when the task is done', () => {
  test('the answer arrives although the task outlasts the request timeout', async () => {
    const agent = await startBlockingAgent(2_500);
    try {
      const bridge = await startStdioBridge(agent.url, { config: config(agent.url) });
      try {
        const result = await bridge.client.callTool({
          name: 'Blocking_Agent__work',
          arguments: { message: 'work' },
        });
        expect(result.isError).not.toBe(true);
        expect(structured(result).text).toBe('blocking done');
      } finally {
        await bridge.stop();
      }
    } finally {
      await agent.stop();
    }
  });

  test.each(['task_cancel', 'MCP cancellation'])(
    '%s drops the request that is in flight',
    async (how) => {
      const agent = await startBlockingAgent(8_000);
      try {
        const bridge = await startStdioBridge(agent.url, {
          config: { ...config(agent.url), syncBudgetMs: how === 'task_cancel' ? 300 : 30_000 },
        });
        try {
          const caller = new AbortController();
          const call = bridge.client
            .callTool({ name: 'Blocking_Agent__work', arguments: { message: 'work' } }, undefined, {
              signal: caller.signal,
            })
            .catch((error: unknown) => error);
          await expect.poll(() => agent.events).toContain('message/send');
          if (how === 'task_cancel') {
            const started = structured(await call);
            const cancelled = await bridge.client.callTool(
              { name: 'task_cancel', arguments: { taskId: started.taskId } },
              undefined,
              { timeout: 10_000 },
            );
            expect(structured(cancelled).taskState).toBe('cancelled');
          } else {
            caller.abort();
            expect(await call).toBeInstanceOf(Error);
          }
          await expect
            .poll(() => agent.events, { timeout: 5_000 })
            .toContain('client dropped the request');
          expect(agent.events).not.toContain('answered');
        } finally {
          await bridge.stop();
        }
      } finally {
        await agent.stop();
      }
    },
  );
});
