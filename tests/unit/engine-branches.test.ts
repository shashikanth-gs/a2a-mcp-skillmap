/**
 * Targeted branch-coverage tests for BridgeEngine: task.result on completed /
 * failed / cancelled states, task.cancel error paths, and response-mode
 * variations.
 */

import { describe, it, expect, vi } from 'vitest';
import { createBridge } from '../../src/core/create-bridge.js';
import { AgentResolver } from '../../src/a2a/agent-resolver.js';
import type { A2ADispatcher, A2ADispatchResponse } from '../../src/core/invocation-runtime.js';
import type { BridgeConfig } from '../../src/config/schema.js';

const CARD = {
  name: 'agent-a',
  description: '',
  version: '1.0.0',
  url: 'https://agent-a.example.com',
  protocolVersion: '0.3.0',
  defaultInputModes: [],
  defaultOutputModes: [],
  skills: [
    {
      id: 'job',
      name: 'job',
      description: '',
      tags: [],
      inputSchema: { type: 'object', properties: {} },
    },
  ],
};

function baseConfig(overrides: Partial<BridgeConfig> = {}): BridgeConfig {
  return {
    agents: [{ url: 'https://agent-a.example.com', auth: { mode: 'none' } }],
    transport: 'stdio',
    responseMode: 'structured',
    syncBudgetMs: 5000,
    taskRetentionMs: 3_600_000,
    retry: { maxAttempts: 1, initialDelayMs: 0 },
    logging: { level: 'error' },
    ...overrides,
  };
}

class LongPathStub implements A2ADispatcher {
  async dispatch(): Promise<A2ADispatchResponse> {
    return { kind: 'task-handle', a2aTaskId: 'remote-1' };
  }
}

class ErrorStub implements A2ADispatcher {
  async dispatch(): Promise<A2ADispatchResponse> {
    return {
      kind: 'error',
      code: 'AGENT_BOOM',
      message: 'remote error',
      details: { trace: 'x' },
    };
  }
}

class ThrowingStub implements A2ADispatcher {
  async dispatch(): Promise<A2ADispatchResponse> {
    throw new Error('network down');
  }
}

async function makeBridge(dispatcher: A2ADispatcher, overrides: Partial<BridgeConfig> = {}) {
  const bridge = createBridge(baseConfig(overrides), {
    dispatcher,
    agentResolver: new AgentResolver({ fetcher: async () => CARD }),
  });
  await bridge.start();
  return bridge;
}

describe('BridgeEngine — task.result state branches', () => {
  it('returns the stored result when state=completed', async () => {
    const bridge = await makeBridge(new LongPathStub());
    const start = await bridge.engine.callTool('agent-a__job', {});
    const id = (start.structuredContent as Record<string, unknown>)['taskId'] as string;

    // Transition the task to completed via the TaskManager directly.
    const mgr = (
      bridge.engine as unknown as {
        taskManager: {
          updateTaskState: (id: string, p: { newState: string; result: unknown }) => void;
        };
      }
    ).taskManager;
    mgr.updateTaskState(id, {
      newState: 'completed',
      result: {
        status: 'success',
        artifacts: [{ type: 'application/json', data: { ok: true } }],
        metadata: {
          agentUrl: 'x',
          skillId: 's',
          durationMs: 0,
          correlationId: 'c',
        },
      },
    });

    const result = await bridge.engine.callTool('task_result', {
      taskId: id,
    });
    expect(result.isError).toBeUndefined();
    expect((result.structuredContent as Record<string, unknown>)['status']).toBe('success');
  });

  it('returns TASK_FAILED when state=failed without error', async () => {
    const bridge = await makeBridge(new LongPathStub());
    const start = await bridge.engine.callTool('agent-a__job', {});
    const id = (start.structuredContent as Record<string, unknown>)['taskId'] as string;

    const mgr = (
      bridge.engine as unknown as {
        taskManager: { updateTaskState: (id: string, p: { newState: string }) => void };
      }
    ).taskManager;
    mgr.updateTaskState(id, { newState: 'failed' });

    const result = await bridge.engine.callTool('task_result', {
      taskId: id,
    });
    expect(result.isError).toBe(true);
    expect(
      (result.structuredContent as Record<string, Record<string, unknown>>)['error']!['code'],
    ).toBe('TASK_FAILED');
  });

  it('returns TASK_CANCELLED when state=cancelled', async () => {
    const bridge = await makeBridge(new LongPathStub());
    const start = await bridge.engine.callTool('agent-a__job', {});
    const id = (start.structuredContent as Record<string, unknown>)['taskId'] as string;
    await bridge.engine.callTool('task_cancel', { taskId: id });

    const result = await bridge.engine.callTool('task_result', {
      taskId: id,
    });
    expect(result.isError).toBe(true);
    expect(
      (result.structuredContent as Record<string, Record<string, unknown>>)['error']!['code'],
    ).toBe('TASK_CANCELLED');
  });
});

describe('BridgeEngine — invocation error paths', () => {
  it('surfaces dispatcher returning error', async () => {
    const bridge = await makeBridge(new ErrorStub());
    const res = await bridge.engine.callTool('agent-a__job', {});
    expect(res.isError).toBe(true);
    expect(
      (res.structuredContent as Record<string, Record<string, unknown>>)['error']!['code'],
    ).toBe('AGENT_BOOM');
  });

  it('wraps thrown dispatcher errors as A2A_PROTOCOL_ERROR', async () => {
    const bridge = await makeBridge(new ThrowingStub());
    const res = await bridge.engine.callTool('agent-a__job', {});
    expect(res.isError).toBe(true);
    expect(
      (res.structuredContent as Record<string, Record<string, unknown>>)['error']!['code'],
    ).toBe('A2A_PROTOCOL_ERROR');
  });
});

describe('BridgeEngine — task.cancel on unknown / terminal', () => {
  it('returns error for task.cancel with empty taskId', async () => {
    const bridge = await makeBridge(new LongPathStub());
    const res = await bridge.engine.callTool('task_cancel', { taskId: '' });
    expect(res.isError).toBe(true);
    expect(
      (res.structuredContent as Record<string, Record<string, unknown>>)['error']!['code'],
    ).toBe('VALIDATION_FAILED');
  });
});

describe('BridgeEngine — response mode variations', () => {
  it('compact mode returns a bounded text summary', async () => {
    const bridge = await makeBridge(
      {
        async dispatch(): Promise<A2ADispatchResponse> {
          return {
            kind: 'final',
            artifacts: [{ type: 'text', data: 'ok' }],
          };
        },
      },
      { responseMode: 'compact' },
    );
    const res = await bridge.engine.callTool('agent-a__job', {});
    const text = (res.content[0] as { text: string }).text;
    expect(text.length).toBeLessThanOrEqual(280);
  });

  it('raw mode emits byte-equivalent payload', async () => {
    const bridge = await makeBridge(
      {
        async dispatch(): Promise<A2ADispatchResponse> {
          return {
            kind: 'final',
            artifacts: [{ type: 'text', data: { v: 1 } }],
          };
        },
      },
      { responseMode: 'raw' },
    );
    const res = await bridge.engine.callTool('agent-a__job', {});
    expect((res.content[0] as { text: string }).text).toBe(JSON.stringify({ v: 1 }));
  });
});

describe('BridgeEngine async remote lifecycle', () => {
  function deferredResponse() {
    let resolve!: (value: A2ADispatchResponse) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<A2ADispatchResponse>((onResolve, onReject) => {
      resolve = onResolve;
      reject = onReject;
    });
    return { promise, resolve, reject };
  }

  const tool = 'agent-a__job';
  const task = { kind: 'task-handle', a2aTaskId: 'remote', contextId: 'remote-context' } as const;
  const final = {
    kind: 'final',
    a2aTaskId: 'remote',
    contextId: 'remote-context',
    artifacts: [],
  } as const;
  const completed: A2ADispatchResponse = { ...final, artifacts: [] };
  const cancelled = {
    kind: 'error',
    code: 'A2A_TASK_CANCELLED',
    message: 'cancelled by agent',
    a2aTaskId: task.a2aTaskId,
  } as const;

  function tracked(
    output: Awaited<ReturnType<Awaited<ReturnType<typeof makeBridge>>['engine']['callTool']>>,
  ) {
    expect(output.isError).toBeUndefined();
    return output.structuredContent as { taskId: string; taskState: string };
  }

  it.each(['final', 'handle', 'error'] as const)('settles a deferred %s response', async (mode) => {
    const dispatch = deferredResponse();
    const getTask = vi.fn(async () => completed);
    const { engine } = await makeBridge(
      { dispatch: () => dispatch.promise, getTask },
      { syncBudgetMs: 1 },
    );
    const initial = tracked(await engine.callTool(tool, {}));
    expect(initial.taskState).toBe('running');

    if (mode === 'final') dispatch.resolve(completed);
    if (mode === 'handle') dispatch.resolve(task);
    if (mode === 'error') dispatch.reject(new Error('late transport failure'));

    const request = { taskId: initial.taskId };
    const result = () =>
      engine.callTool('task_result', request).then((value) => value.structuredContent);

    if (mode === 'error') {
      await expect.poll(result).toMatchObject({ error: { code: 'A2A_PROTOCOL_ERROR' } });
    } else {
      await expect.poll(result).toMatchObject({
        taskState: 'completed',
        sessionId: 'remote-context',
        ...request,
      });
    }
    if (mode === 'handle')
      expect(getTask).toHaveBeenCalledWith(expect.objectContaining({ a2aTaskId: 'remote' }));
  });

  it('queues cancellation before a streamed task is acknowledged and ignores its later outcome', async () => {
    const dispatch = deferredResponse();
    let acknowledge: Parameters<A2ADispatcher['dispatch']>[0]['onAcknowledged'];
    const cancelTask = vi.fn(async () => cancelled);
    const { engine } = await makeBridge(
      {
        dispatch: ({ onAcknowledged }) => {
          acknowledge = onAcknowledged;
          return dispatch.promise;
        },
        cancelTask,
      },
      { syncBudgetMs: 1 },
    );
    const started = tracked(await engine.callTool(tool, {}));
    const args = { taskId: started.taskId };
    const cancelling = engine.callTool('task_cancel', args);
    await Promise.resolve();
    expect(cancelTask).not.toHaveBeenCalled();

    acknowledge?.(task);
    await expect(cancelling).resolves.toMatchObject({
      structuredContent: { taskState: 'cancelled' },
    });
    expect(cancelTask).toHaveBeenCalledOnce();

    dispatch.resolve(completed);
    await expect
      .poll(() => engine.callTool('task_result', args))
      .toMatchObject({
        isError: true,
        structuredContent: { error: { code: 'A2A_TASK_CANCELLED' } },
      });
  });

  it('cancels a client-aborted call immediately after acknowledgement and only once', async () => {
    const dispatch = deferredResponse();
    let acknowledge: Parameters<A2ADispatcher['dispatch']>[0]['onAcknowledged'];
    const cancelTask = vi.fn(async () => cancelled);
    const { engine } = await makeBridge(
      {
        dispatch: ({ onAcknowledged }) => {
          acknowledge = onAcknowledged;
          return dispatch.promise;
        },
        cancelTask,
      },
      { syncBudgetMs: 0 },
    );
    const controller = new AbortController();
    const result = engine.callTool(tool, {}, { signal: controller.signal });
    await Promise.resolve();
    controller.abort();
    await expect(result).resolves.toMatchObject({
      isError: true,
      structuredContent: { error: { code: 'TASK_CANCELLED' } },
    });
    acknowledge?.(task);
    await expect
      .poll(() => cancelTask)
      .toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ a2aTaskId: 'remote' }));
    dispatch.resolve(task);
    await dispatch.promise;
    expect(cancelTask).toHaveBeenCalledOnce();
  });

  it('deduplicates concurrent cancellations and preserves completion when the task already settled', async () => {
    const cancelling = deferredResponse();
    const cancelTask = vi.fn(() => cancelling.promise);
    const { engine } = await makeBridge(
      { dispatch: async () => task, cancelTask },
      { syncBudgetMs: 0 },
    );
    const { taskId } = tracked(await engine.callTool(tool, {}));
    const first = engine.callTool('task_cancel', { taskId });
    const second = engine.callTool('task_cancel', { taskId });
    cancelling.resolve(completed);
    for (const response of await Promise.all([first, second])) {
      expect(response.structuredContent).toMatchObject({ taskId, taskState: 'completed' });
    }
    expect(cancelTask).toHaveBeenCalledOnce();
  });

  it('aborts the request of a task the agent never acknowledged when it is cancelled', async () => {
    const dispatch = deferredResponse();
    let signal: AbortSignal | undefined;
    const cancelTask = vi.fn(async () => cancelled);
    const { engine } = await makeBridge(
      {
        dispatch: (params) => {
          signal = params.signal;
          return dispatch.promise;
        },
        cancelTask,
      },
      { syncBudgetMs: 1 },
    );
    const started = tracked(await engine.callTool(tool, {}));
    const args = { taskId: started.taskId };
    expect(signal?.aborted).toBe(false);
    const result = await engine.callTool('task_cancel', args);
    expect(result.structuredContent).toMatchObject({ taskState: 'cancelled' });
    expect(signal?.aborted).toBe(true);
    expect(cancelTask).not.toHaveBeenCalled();

    // The late outcome of the aborted request does not revive the task.
    dispatch.resolve(completed);
    await dispatch.promise;
    await expect(engine.callTool('task_result', args)).resolves.toMatchObject({
      isError: true,
      structuredContent: { error: { code: 'TASK_CANCELLED' } },
    });
  });

  it('aborts the followed request once an acknowledged task is cancelled', async () => {
    let signal: AbortSignal | undefined;
    const { engine } = await makeBridge(
      {
        dispatch: (params) => {
          signal = params.signal;
          params.onAcknowledged?.({ ...task, streaming: true });
          return new Promise(() => {});
        },
        cancelTask: async () => cancelled,
      },
      { syncBudgetMs: 1 },
    );
    const started = tracked(await engine.callTool(tool, {}));
    await engine.callTool('task_cancel', { taskId: started.taskId });
    expect(signal?.aborted).toBe(true);
  });

  it('sends no progress for a call after its result was returned', async () => {
    let emit: ((message: string) => void) | undefined;
    const onProgress = vi.fn();
    const { engine } = await makeBridge(
      {
        dispatch: (params) => {
          emit = params.onProgress;
          emit?.('before the result');
          return new Promise(() => {});
        },
      },
      { syncBudgetMs: 1 },
    );
    tracked(await engine.callTool(tool, {}, { onProgress }));
    emit?.('after the result');
    expect(onProgress.mock.calls).toEqual([['before the result']]);
  });

  it('distinguishes input, authentication and invalid replies', async () => {
    const dispatch = vi
      .fn<A2ADispatcher['dispatch']>()
      .mockResolvedValueOnce({ ...task, state: 'auth-required', waiting: { message: 'Sign in' } })
      .mockResolvedValueOnce({
        ...task,
        state: 'input-required',
        waiting: { message: 'Which one?', messageId: 'question-1' },
      })
      .mockResolvedValueOnce(completed);
    const { engine } = await makeBridge({ dispatch }, { syncBudgetMs: 0 });

    const auth = tracked(await engine.callTool(tool, {}));
    expect(auth.taskState).toBe('auth-required');
    const wrong = await engine.callTool('task_reply', { taskId: auth.taskId, message: 'secret' });
    expect(wrong.structuredContent).toMatchObject({ error: { code: 'TASK_AUTH_REQUIRED' } });
    expect(dispatch).toHaveBeenCalledOnce();

    const input = tracked(await engine.callTool(tool, {}));
    for (const invalid of [{}, { message: '  ' }, { data: [1] }, { message: 'ok', data: 'no' }]) {
      const rejected = await engine.callTool('task_reply', { taskId: input.taskId, ...invalid });
      expect(rejected.structuredContent).toMatchObject({ error: { code: 'VALIDATION_FAILED' } });
    }
    const reply = await engine.callTool('task_reply', {
      taskId: input.taskId,
      message: 'the second',
      data: { choice: 2 },
    });
    expect(reply.structuredContent).toMatchObject({ taskId: input.taskId, taskState: 'completed' });
    expect(dispatch).toHaveBeenLastCalledWith(
      expect.objectContaining({
        contextId: 'remote-context',
        a2aTaskId: 'remote',
        reply: { message: 'the second', data: { choice: 2 } },
        replyMessageId: 'question-1',
      }),
    );
  });

  it('keeps active tasks through transient poll errors', async () => {
    const getTask = vi
      .fn<NonNullable<A2ADispatcher['getTask']>>()
      .mockResolvedValueOnce({
        kind: 'error',
        code: 'A2A_GET_TASK_FAILED',
        message: 'short interruption',
      })
      .mockResolvedValueOnce({
        ...task,
        state: 'input-required',
        waiting: { message: 'A question' },
      });
    const { engine } = await makeBridge(
      { dispatch: async () => task, getTask },
      { syncBudgetMs: 0 },
    );
    const { taskId } = tracked(await engine.callTool(tool, {}));
    expect(tracked(await engine.callTool('task_status', { taskId })).taskState).toBe('running');
    expect(tracked(await engine.callTool('task_result', { taskId })).taskState).toBe(
      'input-required',
    );
  });

  it('keeps a slow text reply on the same task and reads the live stream state', async () => {
    const pending = deferredResponse();
    const getTask = vi.fn(async () => completed);
    const onProgress = vi.fn();
    const dispatch = vi
      .fn<A2ADispatcher['dispatch']>()
      .mockResolvedValueOnce({
        ...task,
        state: 'input-required',
        waiting: { message: 'A question' },
      })
      .mockImplementationOnce(({ onAcknowledged, onProgress: emitProgress }) => {
        onAcknowledged?.({ ...task, streaming: true, statusMessage: 'reply underway' });
        emitProgress?.('reply underway');
        return pending.promise;
      });
    const { engine } = await makeBridge({ dispatch, getTask }, { syncBudgetMs: 5 });
    const { taskId } = tracked(await engine.callTool(tool, {}));
    const reply = await engine.callTool('task_reply', { taskId, message: 'yes' }, { onProgress });
    expect(reply.structuredContent).toMatchObject({ taskId, taskState: 'running' });
    expect(onProgress).toHaveBeenCalledWith('reply underway');
    const status = await engine.callTool('task_status', { taskId });
    expect(status.structuredContent).toMatchObject({ taskId, taskState: 'running' });
    expect(getTask).not.toHaveBeenCalled();
    pending.resolve(completed);
    await expect
      .poll(() => engine.callTool('task_result', { taskId }))
      .toMatchObject({
        structuredContent: { taskId, taskState: 'completed' },
      });
  });

  it('cancels the known remote task if the client aborts a reply', async () => {
    const cancelTask = vi.fn(async () => cancelled);
    const dispatch = vi
      .fn<A2ADispatcher['dispatch']>()
      .mockResolvedValueOnce({
        ...task,
        state: 'input-required',
        waiting: { message: 'A question' },
      })
      .mockImplementationOnce(
        ({ signal }) =>
          new Promise((_resolve, reject) => {
            signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
          }),
      );
    const { engine } = await makeBridge({ dispatch, cancelTask }, { syncBudgetMs: 0 });
    const { taskId } = tracked(await engine.callTool(tool, {}));
    const controller = new AbortController();
    const reply = engine.callTool(
      'task_reply',
      { taskId, message: 'yes' },
      { signal: controller.signal },
    );
    await expect.poll(() => dispatch.mock.calls.length).toBe(2);
    controller.abort();
    await expect(reply).resolves.toMatchObject({ isError: true });
    expect(cancelTask).toHaveBeenCalledWith(expect.objectContaining({ a2aTaskId: 'remote' }));
  });
});
