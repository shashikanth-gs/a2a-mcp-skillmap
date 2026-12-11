import { test, expect } from 'vitest';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { startHttpBridge, startStdioBridge, startWrapper } from './harness.js';

test.each([
  ['stdio', startStdioBridge, undefined, 'once', { form: {} }],
  ['stateful HTTP', startHttpBridge, 'Reject', 'no', { form: {} }],
  ['legacy stdio', startStdioBridge, undefined, 'once', {}],
] as const)(
  'asks the person for an approval over %s',
  async (_name, startBridge, answer, optionId, elicitation) => {
    const wrapper = await startWrapper({ mode: 'ask' });
    try {
      const bridge = await startBridge(wrapper.url, {
        config: { http: { stateful: true }, approvals: 'elicit' },
        capabilities: { elicitation },
      });
      try {
        const prompts: string[] = [];
        bridge.client.setRequestHandler(ElicitRequestSchema, async (request) => {
          prompts.push(request.params.message);
          if (request.params.mode === 'url') throw new Error('Expected form elicitation');
          expect(request.params.requestedSchema).toMatchObject({
            properties: { message: { type: 'string' } },
            required: ['message'],
          });
          // To approve, the person copies the reply the agent's question asks for.
          const approval = /for example `([^`]+)`/.exec(request.params.message)?.[1];
          return { action: 'accept', content: { message: answer ?? approval } };
        });
        const result = await bridge.client.callTool(
          {
            name: 'Fake_Coding_Agent__code',
            arguments: { message: 'approve fixture via elicitation' },
          },
          undefined,
          { timeout: 10_000 },
        );
        // The person sees the agent's own question, options included.
        expect(prompts).toHaveLength(1);
        expect(prompts[0]).toContain('Allow updating the fixture?');
        expect(prompts[0]).toContain('Allow once');
        expect(result.isError).not.toBe(true);
        expect(result.structuredContent).toMatchObject({
          taskState: 'completed',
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
      args: ['--approvals', 'elicit'],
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
        waiting: { message: expect.stringContaining('Allow updating the fixture?') },
      });
    } finally {
      await bridge.stop();
    }
  } finally {
    await wrapper.stop();
  }
});
