import { test, expect } from 'vitest';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { startHttpBridge, startStdioBridge, startWrapper } from './harness.js';

test.each([
  ['stdio', startStdioBridge, 'once', { form: {} }],
  ['stateful HTTP', startHttpBridge, 'no', { form: {} }],
  ['legacy stdio', startStdioBridge, 'once', {}],
] as const)(
  'elicits an explicit approval choice over %s',
  async (_name, startBridge, optionId, elicitation) => {
    const wrapper = await startWrapper({ mode: 'ask' });
    try {
      const bridge = await startBridge(wrapper.url, {
        config: { http: { stateful: true } },
        capabilities: { elicitation },
      });
      try {
        const prompts: string[] = [];
        bridge.client.setRequestHandler(ElicitRequestSchema, async (request) => {
          prompts.push(request.params.message);
          if (request.params.mode === 'url') throw new Error('Expected form elicitation');
          expect(request.params.requestedSchema.properties.optionId).toMatchObject({
            oneOf: [
              { const: 'once', title: 'Allow once' },
              { const: 'no', title: 'Reject' },
            ],
          });
          return { action: 'accept', content: { optionId } };
        });
        const result = await bridge.client.callTool(
          {
            name: 'Fake_Coding_Agent__code',
            arguments: { message: 'approve fixture via elicitation' },
          },
          undefined,
          { timeout: 10_000 },
        );
        expect(prompts).toHaveLength(1);
        expect(prompts[0]).toContain('Allow updating the fixture?');
        expect(prompts[0]).toContain('Risk: medium');
        expect(result.isError).not.toBe(true);
        const outcome = Array.isArray(result.content)
          ? result.content.find(
              (part) => part.type === 'text' && part.text.startsWith('approval outcome: '),
            )
          : undefined;
        expect(outcome).toMatchObject({
          type: 'text',
          text: expect.stringContaining(`"optionId":"${optionId}"`),
        });
      } finally {
        await bridge.stop();
      }
    } finally {
      await wrapper.stop();
    }
  },
);

test('a declined elicitation leaves the permission request waiting for an explicit reply', async () => {
  const wrapper = await startWrapper({ mode: 'ask' });
  try {
    const bridge = await startStdioBridge(wrapper.url, {
      capabilities: { elicitation: { form: {} } },
    });
    try {
      bridge.client.setRequestHandler(ElicitRequestSchema, async () => ({ action: 'decline' }));
      const result = await bridge.client.callTool({
        name: 'Fake_Coding_Agent__code',
        arguments: { message: 'approve fixture via elicitation' },
      });
      expect(result.structuredContent).toMatchObject({
        taskState: 'input-required',
        waiting: { kind: 'permission', interactionId: expect.any(String) },
      });
    } finally {
      await bridge.stop();
    }
  } finally {
    await wrapper.stop();
  }
});
