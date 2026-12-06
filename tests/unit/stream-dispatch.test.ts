import { SendMessageRequest, StreamResponse, Task } from '@a2a-js/sdk';
import type { Client } from '@a2a-js/sdk/client';
import { describe, expect, it, vi } from 'vitest';
import { dispatchStreaming } from '../../src/a2a/stream-dispatch.js';

const request = SendMessageRequest.fromJSON({ message: { messageId: 'message' } });
const params = {
  agentUrl: 'https://agent.example.com',
  skillId: 'skill',
  args: {},
  correlationId: 'id',
};
const contextId = 'context';
const taskId = 'task';

function status(state: string, text?: string): StreamResponse {
  return StreamResponse.fromJSON({
    statusUpdate: {
      taskId,
      contextId,
      status: {
        state: 'TASK_STATE_' + state,
        ...(text ? { message: { parts: [{ text }] } } : {}),
      },
    },
  });
}

function artifact(
  artifactId: string,
  text: string,
  append = false,
  extensions: string[] = [],
): StreamResponse {
  return StreamResponse.fromJSON({
    artifactUpdate: {
      taskId,
      contextId,
      append,
      artifact: { artifactId, extensions, parts: [{ text }] },
    },
  });
}

async function* events(...items: StreamResponse[]) {
  yield* items;
}

describe('streaming task dispatch', () => {
  it('merges artifact chunks and reports distinct progress after acknowledgement', async () => {
    const onProgress = vi.fn();
    const onAcknowledged = vi.fn();
    const client = {
      sendMessageStream: () =>
        events(
          status('WORKING', 'step one'),
          status('WORKING', 'step one'),
          artifact('observability', 'trace', false, ['urn:x-a2a:trace:v1']),
          artifact('output', 'part 1'),
          artifact('output', 'part 2', true),
          status('WORKING', 'step two'),
          status('COMPLETED'),
        ),
    } as unknown as Client;

    const result = await dispatchStreaming(
      client,
      request,
      { ...params, onAcknowledged },
      onProgress,
    );
    expect(onProgress.mock.calls).toEqual([['step one'], ['step two']]);
    expect(onAcknowledged.mock.calls.map(([handle]) => handle.a2aTaskId)).toEqual([taskId, taskId]);
    expect(result).toMatchObject({
      kind: 'final',
      a2aTaskId: taskId,
      contextId,
      artifacts: [
        {
          data: { parts: [{ text: 'part 1' }, { text: 'part 2' }] },
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('observability');
  });

  it('resubscribes after interruption and gets the authoritative artifact', async () => {
    const sendMessageStream = vi.fn(async function* () {
      yield status('WORKING');
      throw new Error('subscription interrupted');
    });
    const resubscribeTask = vi.fn(() => events(status('COMPLETED')));
    const getTask = vi.fn(async () =>
      Task.fromJSON({
        id: taskId,
        contextId,
        status: { state: 'TASK_STATE_COMPLETED' },
        artifacts: [{ artifactId: 'recovered', parts: [{ text: 'authoritative answer' }] }],
      }),
    );
    const result = await dispatchStreaming(
      { sendMessageStream, resubscribeTask, getTask } as unknown as Client,
      request,
      params,
      vi.fn(),
    );
    expect(sendMessageStream).toHaveBeenCalledTimes(1);
    expect(resubscribeTask).toHaveBeenCalledExactlyOnceWith(
      { id: taskId, tenant: '' },
      { signal: undefined },
    );
    expect(result).toMatchObject({
      kind: 'final',
      artifacts: [{ data: { artifactId: 'recovered' } }],
    });
  });

  it('continues to expose the remote handle if reconnects and polling fail', async () => {
    const sendMessageStream = vi.fn(() => events(status('WORKING')));
    const resubscribeTask = vi.fn(() => events());
    const getTask = vi.fn(async () => {
      throw new Error('offline');
    });
    const result = await dispatchStreaming(
      { sendMessageStream, resubscribeTask, getTask } as unknown as Client,
      request,
      params,
      vi.fn(),
    );
    expect(sendMessageStream).toHaveBeenCalledTimes(1);
    expect(resubscribeTask).toHaveBeenCalledTimes(2);
    expect(getTask).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ kind: 'task-handle', a2aTaskId: taskId, contextId });
  });

  it('handles empty and unacknowledged streams without resending the invocation', async () => {
    await expect(
      dispatchStreaming(
        { sendMessageStream: () => events() } as unknown as Client,
        request,
        params,
        vi.fn(),
      ),
    ).resolves.toMatchObject({ kind: 'error', code: 'A2A_EMPTY_RESPONSE' });
    const sendMessageStream = vi.fn(async function* () {
      throw new Error('failed before acknowledgement');
    });
    await expect(
      dispatchStreaming({ sendMessageStream } as unknown as Client, request, params, vi.fn()),
    ).rejects.toThrow('failed before acknowledgement');
    expect(sendMessageStream).toHaveBeenCalledTimes(1);
  });
});
