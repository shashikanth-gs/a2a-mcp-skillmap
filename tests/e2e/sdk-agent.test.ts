import { describe, expect, test } from 'vitest';
import { ElicitRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { startSdkAgent, startStdioBridge } from './harness.js';

/**
 * Interoperability with an A2A server that is not a2a-wrapper: an agent built
 * on the official `@a2a-js/sdk` server alone. Everything the bridge does here
 * rests on the A2A specification, nothing on one server's habits.
 */

const TOOL = 'Reference_SDK_Agent__chat';
const structured = (result: unknown) =>
  (result as CallToolResult).structuredContent as {
    taskId: string;
    taskState: string;
    sessionId: string;
    a2aTaskId: string;
    requestId: string;
    text: string;
    waiting: { message: string; messageId: string; parts: unknown[] };
  };

describe('an agent served by the official A2A SDK', () => {
  test.each([
    ['A2A 1.0 over JSON-RPC', {}, {}],
    ['A2A 1.0 over REST', { restOnly: true }, {}],
    ['A2A 0.3 over JSON-RPC', {}, { protocolVersion: '0.3' }],
    [
      'A2A 0.3 over REST, from a card that offers nothing else',
      { restOnly: true, legacyOnly: true },
      {},
    ],
    ['A2A 1.0 without streaming', { streaming: false }, {}],
  ] as const)('answers over %s', async (_name, agentOptions, agentConfig) => {
    const agent = await startSdkAgent(agentOptions);
    try {
      const bridge = await startStdioBridge(agent.url, {
        config: { agents: [{ url: agent.url, ...agentConfig }] },
      });
      try {
        const { tools } = await bridge.client.listTools();
        expect(tools.map((tool) => tool.name)).toContain(TOOL);
        const first = structured(
          await bridge.client.callTool({ name: TOOL, arguments: { message: 'hello there' } }),
        );
        expect(first.text).toBe('echo: hello there');

        // The same session continues on the agent's context.
        const second = structured(
          await bridge.client.callTool({
            name: TOOL,
            arguments: { message: 'again', sessionId: first.sessionId },
          }),
        );
        expect(second.sessionId).toBe(first.sessionId);
        await expect
          .poll(() => agent.events.map((event) => [event.text, event.contextId]))
          .toEqual([
            ['hello there', first.sessionId],
            ['again', first.sessionId],
          ]);
      } finally {
        await bridge.stop();
      }
    } finally {
      await agent.stop();
    }
  });

  test('offers a message tool for an agent whose card lists no skills', async () => {
    const agent = await startSdkAgent({ noSkills: true });
    try {
      const bridge = await startStdioBridge(agent.url);
      try {
        const { tools } = await bridge.client.listTools();
        expect(tools.map((tool) => tool.name)).toContain('Reference_SDK_Agent__message');
        const result = structured(
          await bridge.client.callTool({
            name: 'Reference_SDK_Agent__message',
            arguments: { message: 'no skills' },
          }),
        );
        expect(result.text).toBe('echo: no skills');
      } finally {
        await bridge.stop();
      }
    } finally {
      await agent.stop();
    }
  });

  test('returns a direct message answer', async () => {
    const agent = await startSdkAgent();
    try {
      const bridge = await startStdioBridge(agent.url);
      try {
        const result = structured(
          await bridge.client.callTool({ name: TOOL, arguments: { message: 'direct reply' } }),
        );
        expect(result.text).toBe('direct: direct reply');
        expect(result.taskId).toBeUndefined();
      } finally {
        await bridge.stop();
      }
    } finally {
      await agent.stop();
    }
  });

  test.each([{ streaming: true }, { streaming: false }])(
    'task_reply continues an input-required task with an ordinary message (%o)',
    async (agentOptions) => {
      const agent = await startSdkAgent(agentOptions);
      try {
        const bridge = await startStdioBridge(agent.url);
        try {
          const waiting = structured(
            await bridge.client.callTool({ name: TOOL, arguments: { message: 'ask me' } }),
          );
          expect(waiting).toMatchObject({
            taskState: 'input-required',
            waiting: {
              message: 'Which colour?',
              messageId: expect.any(String),
              parts: [{ kind: 'text', text: 'Which colour?' }],
            },
          });
          const reply = structured(
            await bridge.client.callTool({
              name: 'task_reply',
              arguments: {
                taskId: waiting.taskId,
                requestId: waiting.requestId,
                message: 'blue',
                data: { shade: 'navy' },
              },
            }),
          );
          expect(reply).toMatchObject({
            taskId: waiting.taskId,
            a2aTaskId: waiting.a2aTaskId,
            sessionId: waiting.sessionId,
            taskState: 'completed',
          });
          expect(reply.text).toContain('blue');
          // What the agent received: text and data parts on the task it had paused.
          expect(agent.events.at(-1)).toMatchObject({
            type: 'run',
            continued: true,
            taskId: waiting.a2aTaskId,
            contextId: waiting.sessionId,
            parts: [{ text: 'blue' }, { data: { shade: 'navy' } }],
          });
        } finally {
          await bridge.stop();
        }
      } finally {
        await agent.stop();
      }
    },
  );

  test('asks the person through MCP elicitation and sends the answer as the reply', async () => {
    const agent = await startSdkAgent();
    try {
      const bridge = await startStdioBridge(agent.url, {
        args: ['--approvals', 'elicit'],
        capabilities: { elicitation: { form: {} } },
      });
      try {
        const prompts: string[] = [];
        bridge.client.setRequestHandler(ElicitRequestSchema, async (request) => {
          prompts.push(request.params.message);
          return { action: 'accept', content: { message: 'green' } };
        });
        const result = structured(
          await bridge.client.callTool({ name: TOOL, arguments: { message: 'ask me' } }),
        );
        expect(prompts).toEqual(['The agent "Reference SDK Agent" asks:\nWhich colour?']);
        expect(result.taskState).toBe('completed');
        expect(result.text).toContain('green');
      } finally {
        await bridge.stop();
      }
    } finally {
      await agent.stop();
    }
  });

  test('reports auth-required and never answers it', async () => {
    const agent = await startSdkAgent();
    try {
      const bridge = await startStdioBridge(agent.url, {
        args: ['--approvals', 'elicit'],
        capabilities: { elicitation: { form: {} } },
      });
      try {
        let elicited = 0;
        bridge.client.setRequestHandler(ElicitRequestSchema, async () => {
          elicited++;
          return { action: 'accept', content: { message: 'a password' } };
        });
        const result = await bridge.client.callTool({
          name: TOOL,
          arguments: { message: 'sign-in needed' },
        });
        const waiting = structured(result);
        expect(waiting).toMatchObject({
          taskState: 'auth-required',
          waiting: { message: expect.stringContaining('https://login.example.test') },
        });
        expect(JSON.stringify(result.content)).toContain('https://login.example.test');
        expect(elicited).toBe(0);

        const reply = await bridge.client.callTool({
          name: 'task_reply',
          arguments: { taskId: waiting.taskId, requestId: 'req_none', message: 'a password' },
        });
        expect(reply).toMatchObject({
          isError: true,
          structuredContent: { error: { code: 'TASK_AUTH_REQUIRED' } },
        });
        expect(agent.events.filter(({ type }) => type === 'run')).toHaveLength(1);

        const status = structured(
          await bridge.client.callTool({
            name: 'task_status',
            arguments: { taskId: waiting.taskId },
          }),
        );
        expect(status.taskState).toBe('auth-required');
        const cancelled = structured(
          await bridge.client.callTool({
            name: 'task_cancel',
            arguments: { taskId: waiting.taskId },
          }),
        );
        expect(cancelled.taskState).toBe('cancelled');
      } finally {
        await bridge.stop();
      }
    } finally {
      await agent.stop();
    }
  });

  test('streams progress during the call and none after its result', async () => {
    const agent = await startSdkAgent();
    try {
      const bridge = await startStdioBridge(agent.url, { args: ['--sync-budget-ms', '500'] });
      try {
        const progress: string[] = [];
        let returned = false;
        const late: string[] = [];
        const started = structured(
          await bridge.client.callTool(
            { name: TOOL, arguments: { message: 'slow 1500' } },
            undefined,
            {
              onprogress: ({ message }) => {
                if (!message) return;
                (returned ? late : progress).push(message);
              },
            },
          ),
        );
        returned = true;
        expect(started.taskState).toBe('running');
        expect(progress.length).toBeGreaterThan(0);
        await expect
          .poll(
            async () =>
              structured(
                await bridge.client.callTool({
                  name: 'task_status',
                  arguments: { taskId: started.taskId },
                }),
              ).taskState,
            { timeout: 5_000 },
          )
          .toBe('completed');
        expect(late).toEqual([]);
        // The harness also fails the test on any client protocol error, which
        // is what a progress notification for a finished request produces.
        expect(bridge.errors).toEqual([]);
      } finally {
        await bridge.stop();
      }
    } finally {
      await agent.stop();
    }
  });
});
