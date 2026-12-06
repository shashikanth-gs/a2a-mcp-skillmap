import { Task, type Artifact, type SendMessageRequest, type StreamResponse } from '@a2a-js/sdk';
import type { Client } from '@a2a-js/sdk/client';
import { setTimeout as delay } from 'node:timers/promises';
import type {
  A2ADispatcher,
  A2ADispatchResponse,
  A2ADispatchTaskHandle,
} from '../core/invocation-runtime.js';
import {
  normalizeRemoteResult,
  normalizeRemoteTask,
  TRACE_EXTENSION_URI,
} from './task-response.js';

type DispatchRequest = Parameters<A2ADispatcher['dispatch']>[0];

function mergeArtifact(artifacts: Artifact[], artifact: Artifact, append: boolean): void {
  if (artifact.extensions?.includes(TRACE_EXTENSION_URI)) return;
  const index = artifacts.findIndex(({ artifactId }) => artifactId === artifact.artifactId);
  if (index === -1) {
    artifacts.push(artifact);
  } else {
    artifacts[index] = append
      ? { ...artifact, parts: [...artifacts[index].parts, ...artifact.parts] }
      : artifact;
  }
}

function applyUpdate(
  previous: Task | undefined,
  payload: NonNullable<StreamResponse['payload']>,
): Task | undefined {
  if (payload.$case === 'task') {
    if (previous && previous.id !== payload.value.id) throw new Error('A2A stream changed task ID');
    return { ...payload.value, artifacts: [...payload.value.artifacts] };
  }
  if (payload.$case === 'message') return previous;

  const update = payload.value;
  const task = previous ?? Task.fromJSON({ id: update.taskId, contextId: update.contextId });
  if (task.id !== update.taskId) throw new Error('A2A stream changed task ID');
  if (payload.$case === 'statusUpdate') task.status = payload.value.status;
  if (payload.$case === 'artifactUpdate' && payload.value.artifact) {
    mergeArtifact(task.artifacts, payload.value.artifact, payload.value.append);
  }
  return task;
}

export async function dispatchStreaming(
  client: Client,
  request: SendMessageRequest,
  params: DispatchRequest,
  onProgress: (message: string) => void,
): Promise<A2ADispatchResponse> {
  const options = { signal: params.signal };
  let events = client.sendMessageStream(request, options);
  let task: Task | undefined;
  let handle: A2ADispatchTaskHandle | undefined;
  let previousText: string | undefined;
  const maxReconnects = 2;

  for (let attempt = 0; ; attempt++) {
    try {
      for await (const { payload } of events) {
        if (!payload) continue;
        if (payload.$case === 'message') return normalizeRemoteResult(payload.value);
        task = applyUpdate(task, payload);
        if (!task?.id) continue;
        const current = normalizeRemoteTask(task);
        if (current.kind !== 'task-handle' || current.state) {
          // After reconnecting, get the authoritative result when possible. A
          // resumed server may omit parts of an already emitted artifact.
          if (attempt > 0 && current.kind === 'final') {
            try {
              const latest = normalizeRemoteTask(
                await client.getTask({ id: task.id, tenant: '' }, options),
              );
              if (latest.kind === 'final') return latest;
            } catch {
              // The current stream result remains usable if lookup fails.
            }
          }
          return current;
        }

        if (!handle || current.statusMessage !== handle.statusMessage)
          params.onAcknowledged?.(current);
        handle = current;
        if (handle.statusMessage && handle.statusMessage !== previousText) {
          previousText = handle.statusMessage;
          onProgress(previousText);
        }
      }
    } catch (error) {
      if (!handle || params.signal?.aborted) throw error;
    }

    if (!handle) {
      return {
        kind: 'error',
        code: 'A2A_EMPTY_RESPONSE',
        message: 'A2A stream ended before acknowledging the task',
      };
    }
    if (attempt === maxReconnects) {
      try {
        return normalizeRemoteTask(
          await client.getTask({ id: handle.a2aTaskId, tenant: '' }, options),
        );
      } catch {
        params.signal?.throwIfAborted();
        return handle;
      }
    }
    await delay(100 * (attempt + 1), undefined, options);
    events = client.resubscribeTask({ id: handle.a2aTaskId, tenant: '' }, options);
  }
}
