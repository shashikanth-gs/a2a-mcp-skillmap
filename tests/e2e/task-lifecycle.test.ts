import { describe, expect, test } from 'vitest';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { startStdioBridge, startWrapper } from './harness.js';

const SKILL = 'Fake_Coding_Agent__code';

async function withBridge(
  args: string[],
  run: (
    bridge: Awaited<ReturnType<typeof startStdioBridge>>,
    wrapper: Awaited<ReturnType<typeof startWrapper>>,
  ) => Promise<void>,
) {
  const wrapper = await startWrapper();
  try {
    const bridge = await startStdioBridge(wrapper.url, { args });
    try {
      await run(bridge, wrapper);
    } finally {
      await bridge.stop();
    }
  } finally {
    await wrapper.stop();
  }
}

function identity(result: CallToolResult) {
  expect(result.isError).not.toBe(true);
  return result.structuredContent as {
    taskId: string;
    taskState: string;
    sessionId: string;
    a2aTaskId: string;
    waiting: { interactionId: string };
  };
}

describe('A2A task lifecycle through the built CLI', () => {
  test('observes the wrapper failing an unanswered approval after expiry', async () => {
    const wrapper = await startWrapper({ interactionTimeoutMs: 1_500 });
    try {
      const bridge = await startStdioBridge(wrapper.url);
      try {
        const waiting = identity(
          await bridge.client.callTool({
            name: SKILL,
            arguments: { message: 'approve expires' },
          }),
        );
        expect(waiting.taskState).toBe('input-required');
        await expect
          .poll(
            () =>
              bridge.client.callTool({
                name: 'task_result',
                arguments: { taskId: waiting.taskId },
              }),
            { timeout: 5_000 },
          )
          .toMatchObject({
            isError: true,
            structuredContent: { error: { code: 'A2A_TASK_FAILED' } },
          });
      } finally {
        await bridge.stop();
      }
    } finally {
      await wrapper.stop();
    }
  });

  test.each(['artifact', 'structured', 'compact', 'raw'])(
    'uses the remote session ID in %s mode',
    async (mode) => {
      await withBridge(
        ['--response-mode', mode, '--log-level', 'debug'],
        async ({ client, errors, getStderr }, wrapper) => {
          const first = identity(
            await client.callTool({ name: SKILL, arguments: { message: 'session first' } }),
          );
          expect(first.sessionId).toBeTruthy();
          const second = identity(
            await client.callTool({
              name: SKILL,
              arguments: { message: 'session second', sessionId: first.sessionId },
            }),
          );
          expect(second.sessionId).toBe(first.sessionId);
          await expect
            .poll(() => wrapper.events.map((event) => [event.text, event.contextId]))
            .toEqual([
              ['session first', first.sessionId],
              ['session second', first.sessionId],
            ]);
          expect(errors).toEqual([]);
          await expect.poll(getStderr).toContain('Sending A2A message');
          expect(getStderr()).not.toContain('session first');
        },
      );
    },
  );

  test.each(['once', 'no'])(
    'sends an explicit %s reply on the same waiting task',
    async (optionId) => {
      await withBridge([], async ({ client }) => {
        const waiting = identity(
          await client.callTool({ name: SKILL, arguments: { message: 'approve fixture' } }),
        );
        expect(waiting).toMatchObject({
          taskState: 'input-required',
          waiting: {
            kind: 'permission',
            risk: 'medium',
            options: expect.arrayContaining([expect.objectContaining({ id: optionId })]),
          },
        });
        const reply = await client.callTool({
          name: 'task_reply',
          arguments: {
            taskId: waiting.taskId,
            interactionId: waiting.waiting.interactionId,
            optionId,
          },
        });
        expect(identity(reply)).toMatchObject({
          taskId: waiting.taskId,
          sessionId: waiting.sessionId,
          a2aTaskId: waiting.a2aTaskId,
          taskState: 'completed',
        });
        expect(JSON.stringify(reply.content)).toContain('approval outcome:');
      });
    },
  );

  test('attaches a deferred task, cancels it on the wrapper, and expires the bridge record', async () => {
    await withBridge(
      ['--sync-budget-ms', '1', '--task-retention-ms', '150'],
      async ({ client }, wrapper) => {
        const started = identity(
          await client.callTool({ name: SKILL, arguments: { message: 'approve deferred' } }),
        );
        expect(started.taskState).toBe('running');
        const waitForTask = () =>
          client
            .callTool({ name: 'task_status', arguments: { taskId: started.taskId } })
            .then(identity);
        await expect
          .poll(waitForTask)
          .toMatchObject({ taskState: 'input-required', sessionId: started.sessionId });
        const waiting = await waitForTask();
        const cancelled = identity(
          await client.callTool({ name: 'task_cancel', arguments: { taskId: started.taskId } }),
        );
        expect(cancelled.taskState).toBe('cancelled');
        const card = (await fetch(wrapper.url + '/.well-known/agent-card.json').then((res) =>
          res.json(),
        )) as { url: string };
        const remote = await fetch(card.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'A2A-Version': '0.3' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tasks/get',
            params: { id: waiting.a2aTaskId },
          }),
        });
        expect(await remote.json()).toMatchObject({ result: { status: { state: 'canceled' } } });
        await expect
          .poll(() =>
            client.callTool({ name: 'task_status', arguments: { taskId: started.taskId } }),
          )
          .toMatchObject({
            isError: true,
            structuredContent: { error: { code: 'TASK_EXPIRED' } },
          });
      },
    );
  });
});
