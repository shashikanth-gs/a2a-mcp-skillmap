import { describe, expect, test } from 'vitest';
import { startCardGateway } from './card-gateway.js';
import { startStdioBridge, startWrapper } from './harness.js';

const skill = 'Fake_Coding_Agent__code';

describe('A2A streaming against the real wrapper', () => {
  test('updates progress and resubscribes to a slow task after an interrupted stream', async () => {
    const wrapper = await startWrapper();
    try {
      const gateway = await startCardGateway(wrapper.url, {
        restOnly: true,
        breakFirstStream: true,
      });
      try {
        const bridge = await startStdioBridge(gateway.url, { args: ['--sync-budget-ms', '850'] });
        try {
          const messages: string[] = [];
          const started = await bridge.client.callTool(
            { name: skill, arguments: { message: 'slow task' } },
            undefined,
            {
              onprogress: ({ message }) => {
                if (message) messages.push(message);
              },
            },
          );
          expect(started.structuredContent).toMatchObject({ taskState: 'running' });
          expect(messages.some((message) => message.startsWith('step '))).toBe(true);
          const taskId = started.structuredContent?.taskId;
          expect(taskId).toBeTypeOf('string');
          await expect
            .poll(
              async () =>
                bridge.client.callTool({
                  name: 'task_result',
                  arguments: { taskId },
                }),
              { timeout: 5000 },
            )
            .toMatchObject({ structuredContent: { taskState: 'completed' } });
          const result = await bridge.client.callTool({
            name: 'task_result',
            arguments: { taskId },
          });
          expect(JSON.stringify(result.content)).toContain('slow done');
          expect(
            gateway.requests.some(
              ({ path }) => path.includes('/tasks/') && path.includes('subscribe'),
            ),
          ).toBe(true);
          expect(wrapper.events.filter(({ type }) => type === 'run')).toHaveLength(1);
        } finally {
          await bridge.stop();
        }
      } finally {
        await gateway.stop();
      }
    } finally {
      await wrapper.stop();
    }
  });

  test('task_cancel reaches a running provider after returning a task handle', async () => {
    const wrapper = await startWrapper();
    try {
      const bridge = await startStdioBridge(wrapper.url, { args: ['--sync-budget-ms', '150'] });
      try {
        const started = await bridge.client.callTool({
          name: skill,
          arguments: { message: 'slow explicit cancel' },
        });
        const taskId = started.structuredContent?.taskId;
        expect(taskId).toBeTypeOf('string');
        await expect
          .poll(() => wrapper.events)
          .toContainEqual(expect.objectContaining({ type: 'run' }));
        const cancelled = await bridge.client.callTool({
          name: 'task_cancel',
          arguments: { taskId },
        });
        expect(cancelled.structuredContent?.taskState).toBe('cancelled');
        await expect
          .poll(() => wrapper.events)
          .toContainEqual(expect.objectContaining({ type: 'aborted' }));
      } finally {
        await bridge.stop();
      }
    } finally {
      await wrapper.stop();
    }
  });

  test('MCP request cancellation aborts a running provider', async () => {
    const wrapper = await startWrapper();
    try {
      const bridge = await startStdioBridge(wrapper.url, { args: ['--sync-budget-ms', '0'] });
      try {
        const caller = new AbortController();
        const call = bridge.client
          .callTool({ name: skill, arguments: { message: 'slow cancel' } }, undefined, {
            signal: caller.signal,
          })
          .catch((error: unknown) => error);
        await expect
          .poll(() => wrapper.events)
          .toContainEqual(expect.objectContaining({ type: 'run' }));
        caller.abort();
        expect(await call).toBeInstanceOf(Error);
        await expect
          .poll(() => wrapper.events)
          .toContainEqual(expect.objectContaining({ type: 'aborted' }));
      } finally {
        await bridge.stop();
      }
    } finally {
      await wrapper.stop();
    }
  });
});
