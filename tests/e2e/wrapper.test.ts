import { describe, expect, test } from 'vitest';
import { startHttpBridge, startStdioBridge, startWrapper } from './harness.js';

describe('built CLI against the real wrapper', () => {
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
        expect(JSON.stringify(result.content)).toContain('echo: hello from MCP');
        await expect
          .poll(() => wrapper.events)
          .toContainEqual(expect.objectContaining({ type: 'run', text: 'hello from MCP' }));
      } finally {
        await bridge.stop();
      }
    } finally {
      await wrapper.stop();
    }
  });
});
