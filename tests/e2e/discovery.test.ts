import { createServer } from 'node:http';
import { describe, expect, test } from 'vitest';
import { startStdioBridge, startWrapper } from './harness.js';

describe('agent startup and names against the real wrapper', () => {
  test('serves the aliased healthy agent and reports the unavailable agent', async () => {
    const unavailable = createServer((_request, response) => response.writeHead(503).end());
    const wrapper = await startWrapper();
    try {
      await new Promise<void>((resolve, reject) => {
        unavailable.once('error', reject);
        unavailable.listen(0, '127.0.0.1', resolve);
      });
      const address = unavailable.address();
      if (!address || typeof address === 'string') throw new Error('Missing TCP address');
      const offline = 'http://127.0.0.1:' + address.port;
      const config = {
        agents: [
          { url: offline, name: 'offline' },
          { url: wrapper.url, name: 'coding' },
        ],
        retry: { maxAttempts: 1 },
      };
      const bridge = await startStdioBridge(wrapper.url, { config });
      try {
        const { tools } = await bridge.client.listTools();
        expect(tools.map(({ name }) => name).sort()).toEqual([
          'coding__code',
          'coding__review',
          'task_cancel',
          'task_result',
          'task_status',
        ]);
        await expect.poll(bridge.getStderr).toContain('503');
        expect(bridge.getStderr()).toContain('offline');
      } finally {
        await bridge.stop();
      }

      const strict = await startStdioBridge(wrapper.url, { args: ['--require-all'], config }).then(
        async (bridge) => {
          await bridge.stop();
          return undefined;
        },
        (error: unknown) => error,
      );
      expect(strict).toBeInstanceOf(Error);
      expect(String(strict)).toContain('Some configured agents did not resolve');
    } finally {
      unavailable.close();
      await wrapper.stop();
    }
  });
});
