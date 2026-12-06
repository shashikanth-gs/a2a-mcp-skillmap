import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { describe, expect, test } from 'vitest';
import { startCardGateway } from './card-gateway.js';
import { getFreePort, startStdioBridge, startWrapper } from './harness.js';

const options = { timeout: 5000 };

describe('refreshing real wrapper cards', () => {
  test('adds tools and notifies the client when a late wrapper starts', async () => {
    const first = await startWrapper();
    try {
      const port = await getFreePort();
      const lateUrl = 'http://127.0.0.1:' + port;
      const bridge = await startStdioBridge(first.url, {
        config: {
          agents: [
            { url: first.url, name: 'active' },
            { url: lateUrl, name: 'late' },
          ],
          retry: { maxAttempts: 1, initialDelayMs: 50 },
        },
      });
      try {
        let notifications = 0;
        bridge.client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
          notifications++;
        });
        const names = async () => (await bridge.client.listTools()).tools.map(({ name }) => name);
        expect(await names()).toContain('active__code');
        expect(await names()).not.toContain('late__code');

        const late = await startWrapper({ port });
        try {
          await expect.poll(() => notifications, options).toBeGreaterThan(0);
          expect(await names()).toContain('late__code');
          const result = await bridge.client.callTool({
            name: 'late__code',
            arguments: { message: 'late wrapper' },
          });
          expect(result.isError).not.toBe(true);
          expect(JSON.stringify(result.content)).toContain('late wrapper');
          await expect
            .poll(() => late.events)
            .toContainEqual(expect.objectContaining({ type: 'run' }));
        } finally {
          await late.stop();
        }
      } finally {
        await bridge.stop();
      }
    } finally {
      await first.stop();
    }
  });

  test('uses conditional requests and removes skills from changed cards', async () => {
    const wrapper = await startWrapper();
    try {
      const gateway = await startCardGateway(wrapper.url);
      try {
        const bridge = await startStdioBridge(gateway.url, {
          config: { agents: [{ url: gateway.url, name: 'coding' }], cardRefreshMs: 120 },
        });
        try {
          let notifications = 0;
          bridge.client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
            notifications++;
          });
          const names = async () => (await bridge.client.listTools()).tools.map(({ name }) => name);
          expect(await names()).toContain('coding__review');
          await expect
            .poll(
              () =>
                gateway.requests.some(({ headers }) => headers['if-none-match'] === '"fixture-0"'),
              options,
            )
            .toBe(true);
          expect(notifications).toBe(0);

          gateway.exposeSkills(['code']);
          await expect.poll(() => notifications, options).toBeGreaterThan(0);
          expect(await names()).toContain('coding__code');
          expect(await names()).not.toContain('coding__review');
          await expect
            .poll(
              () =>
                gateway.requests.some(({ headers }) => headers['if-none-match'] === '"fixture-1"'),
              options,
            )
            .toBe(true);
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
});
