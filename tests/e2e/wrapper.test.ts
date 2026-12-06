import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { startHttpBridge, startStdioBridge, startWrapper } from './harness.js';

describe('built CLI against the real wrapper', () => {
  test('advertises the package version and validates browser origins', async () => {
    const wrapper = await startWrapper();
    try {
      const bridge = await startHttpBridge(wrapper.url);
      try {
        const manifest = JSON.parse(
          readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
        ) as { version: string };
        expect(bridge.client.getServerVersion()?.version).toBe(manifest.version);
        const response = await fetch(bridge.endpoint, {
          headers: { origin: 'https://console.example' },
        });
        expect(response.status).toBe(403);
        await expect(response.json()).resolves.toMatchObject({
          error: { code: 'ORIGIN_NOT_ALLOWED' },
        });
      } finally {
        await bridge.stop();
      }
    } finally {
      await wrapper.stop();
    }
  });

  test.each([
    ['stdio', startStdioBridge, {}, true],
    ['stateful HTTP', startHttpBridge, { http: { stateful: true } }, true],
    ['stateless HTTP', startHttpBridge, {}, false],
  ] as const)(
    'advertises tools.listChanged over %s only where it can be delivered',
    async (_name, startBridge, config, listChanged) => {
      const wrapper = await startWrapper();
      try {
        const bridge = await startBridge(wrapper.url, { config });
        try {
          expect(bridge.client.getServerCapabilities()?.tools?.listChanged).toBe(listChanged);
        } finally {
          await bridge.stop();
        }
      } finally {
        await wrapper.stop();
      }
    },
  );

  test.each([
    ['stdio', startStdioBridge],
    ['HTTP', startHttpBridge],
  ] as const)('discovers and calls a wrapper skill over %s', async (_name, startBridge) => {
    const wrapper = await startWrapper();
    try {
      const bridge = await startBridge(wrapper.url, {
        // The bridge's default diagnostic output is covered by the logging fix.
        args: ['--log-level', 'fatal'],
      });
      try {
        const { tools } = await bridge.client.listTools(undefined, { timeout: 5_000 });
        const names = tools.map((tool) => tool.name);
        expect(names).toContain('Fake_Coding_Agent__code');
        expect(names).toContain('Fake_Coding_Agent__review');

        const result = await bridge.client.callTool(
          {
            name: 'Fake_Coding_Agent__code',
            arguments: { message: 'hello from MCP' },
          },
          undefined,
          { timeout: 5_000 },
        );
        expect(result.isError).not.toBe(true);
        expect(JSON.stringify(result.content)).toContain('echo:');
        expect(JSON.stringify(result.content)).toContain('hello from MCP');
        await expect
          .poll(() => wrapper.events)
          .toContainEqual(
            expect.objectContaining({
              type: 'run',
              text: expect.stringContaining('hello from MCP'),
            }),
          );
      } finally {
        await bridge.stop();
      }
    } finally {
      await wrapper.stop();
    }
  });
});
