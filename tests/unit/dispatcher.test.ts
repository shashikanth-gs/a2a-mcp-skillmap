import { Message, Task, type Part, type SendMessageResult } from '@a2a-js/sdk';
import type { Client } from '@a2a-js/sdk/client';
import { fromJsonRpcErrorResponse } from '@a2a-js/sdk/errors';
import { describe, expect, it, vi } from 'vitest';
import { DefaultA2ADispatcher } from '../../src/a2a/dispatcher.js';

const args = { agentUrl: 'https://a.com', skillId: 's', args: {}, correlationId: 'c' };
const message = Message.fromJSON({
  messageId: 'm',
  contextId: 'remote-context',
  role: 'ROLE_AGENT',
  parts: [],
});
const running = Task.fromJSON({
  id: 'remote-1',
  contextId: 'remote-context',
  status: { state: 'TASK_STATE_WORKING' },
});
const completed = Task.fromJSON({
  id: 'remote-2',
  contextId: 'remote-context',
  status: { state: 'TASK_STATE_COMPLETED' },
  artifacts: [
    {
      artifactId: 'a',
      parts: [{ text: 'answer' }, { raw: 'aGk=', mediaType: 'image/png', filename: 'test.png' }],
    },
  ],
});

function stubClient(response: SendMessageResult | undefined): Client {
  return { sendMessage: async () => response } as unknown as Client;
}

describe('DefaultA2ADispatcher', () => {
  it('maps a running task to an acknowledged task handle', async () => {
    const dispatcher = new DefaultA2ADispatcher({ clientFactory: () => stubClient(running) });
    await expect(dispatcher.dispatch(args)).resolves.toEqual({
      kind: 'task-handle',
      a2aTaskId: 'remote-1',
      contextId: 'remote-context',
      statusMessage: undefined,
    });
  });

  it('maps a completed task with multimodal artifacts', async () => {
    const dispatcher = new DefaultA2ADispatcher({ clientFactory: () => stubClient(completed) });
    await expect(dispatcher.dispatch(args)).resolves.toMatchObject({
      kind: 'final',
      contextId: 'remote-context',
      artifacts: [
        {
          data: {
            parts: [
              { kind: 'text', text: 'answer' },
              { kind: 'file', file: { bytes: 'aGk=', mimeType: 'image/png', name: 'test.png' } },
            ],
          },
        },
      ],
    });
  });

  it('maps a message to a final result', async () => {
    const dispatcher = new DefaultA2ADispatcher({ clientFactory: () => stubClient(message) });
    await expect(dispatcher.dispatch(args)).resolves.toMatchObject({
      kind: 'final',
      contextId: 'remote-context',
    });
  });

  it('maps a rejected SDK request to a protocol error', async () => {
    const dispatcher = new DefaultA2ADispatcher({
      clientFactory: () =>
        ({
          sendMessage: async () => {
            throw fromJsonRpcErrorResponse({
              jsonrpc: '2.0',
              id: 1,
              error: { code: -32603, message: 'boom' },
            });
          },
        }) as unknown as Client,
    });
    await expect(dispatcher.dispatch(args)).resolves.toMatchObject({
      kind: 'error',
      code: '-32603',
      message: 'boom',
    });
  });

  it.each([
    [undefined, 'A2A_EMPTY_RESPONSE'],
    [{} as SendMessageResult, 'A2A_UNKNOWN_RESULT'],
  ])('handles an absent or malformed A2A result', async (result, code) => {
    const dispatcher = new DefaultA2ADispatcher({ clientFactory: () => stubClient(result) });
    await expect(dispatcher.dispatch(args)).resolves.toMatchObject({ kind: 'error', code });
  });

  it('passes agent credentials to the client factory and caches by URL', async () => {
    const clientFactory = vi.fn(() => stubClient(running));
    const dispatcher = new DefaultA2ADispatcher({ clientFactory });
    const auth = { applyAuth: () => {}, redactedDescription: () => 'none' };
    await dispatcher.dispatch({ ...args, auth });
    await dispatcher.dispatch({ ...args, auth });
    expect(clientFactory).toHaveBeenCalledExactlyOnceWith(args.agentUrl, auth);
  });

  it.each([
    [true, { message: 'hello' }, { $case: 'text', value: 'hello' }],
    [true, { query: 'lookup' }, { $case: 'text', value: '{"query":"lookup"}' }],
    [
      false,
      { message: 'hello' },
      { $case: 'data', value: { skillId: 's', args: { message: 'hello' } } },
    ],
    [undefined, {}, { $case: 'data', value: { skillId: 's', args: {} } }],
  ] as const)(
    'chooses a request part from the fallback option',
    async (fallback, input, expected) => {
      let parts: Part[] = [];
      const dispatcher = new DefaultA2ADispatcher({
        clientFactory: () =>
          ({
            sendMessage: async (request: { message: { parts: Part[] } }) => {
              parts = request.message.parts;
              return message;
            },
          }) as unknown as Client,
      });
      await dispatcher.dispatch({ ...args, args: input, fallback });
      expect(parts.map(({ content }) => content)).toEqual([expected]);
    },
  );
});

describe('A2A task operations', () => {
  const params = { agentUrl: 'https://worker.example', a2aTaskId: 'remote', correlationId: 'test' };
  const task = Task.fromJSON({
    id: 'remote',
    contextId: 'session',
    status: { state: 'TASK_STATE_WORKING' },
  });

  it('reads a parked authentication request from the task result', async () => {
    const parked = Task.fromJSON({
      id: 'remote',
      contextId: 'session',
      status: {
        state: 'TASK_STATE_AUTH_REQUIRED',
        message: { role: 'ROLE_AGENT', parts: [{ text: 'Sign in to the agent' }] },
      },
    });
    const client = {
      getTask: async () => parked,
    } as unknown as Client;
    const dispatcher = new DefaultA2ADispatcher({ clientFactory: () => client });
    await expect(dispatcher.getTask(params)).resolves.toMatchObject({
      state: 'auth-required',
      waiting: {
        message: 'Sign in to the agent',
        parts: [{ kind: 'text', text: 'Sign in to the agent' }],
      },
    });
  });

  it('distinguishes task lookup failures from remote task results', async () => {
    const client = {
      getTask: async () => {
        throw new Error('not available yet');
      },
    } as unknown as Client;
    const dispatcher = new DefaultA2ADispatcher({ clientFactory: () => client });
    await expect(dispatcher.getTask(params)).resolves.toMatchObject({
      kind: 'error',
      code: 'A2A_GET_TASK_FAILED',
    });
  });

  it('reports remote completion if cancellation loses the race', async () => {
    const client = {
      cancelTask: async () => {
        throw new Error('already terminal');
      },
      getTask: async () =>
        Task.fromJSON({
          id: 'remote',
          contextId: 'session',
          status: { state: 'TASK_STATE_COMPLETED' },
        }),
    } as unknown as Client;
    const dispatcher = new DefaultA2ADispatcher({ clientFactory: () => client });
    await expect(dispatcher.cancelTask(params)).resolves.toMatchObject({
      kind: 'final',
      a2aTaskId: 'remote',
    });
  });

  it('sends structured decisions as an A2A data part', async () => {
    const reply = { interactionId: 'choice', optionId: 'no' };
    const sendMessage = vi.fn(async () => task);
    const dispatcher = new DefaultA2ADispatcher({
      clientFactory: () => ({ sendMessage }) as unknown as Client,
    });
    await dispatcher.dispatch({
      ...params,
      skillId: 'job',
      args: {},
      contextId: task.contextId,
      reply,
    });
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.objectContaining({
          parts: [expect.objectContaining({ content: { $case: 'data', value: reply } })],
          contextId: 'session',
          taskId: 'remote',
        }),
      }),
      expect.any(Object),
    );
  });
});
