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
  isDeliveryReceipt,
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
  let resumeId = params.reply ? params.a2aTaskId : undefined;
  let previousText: string | undefined;
  const maxReconnects = 2;

  for (let attempt = 0; ; attempt++) {
    try {
      for await (const { payload } of events) {
        if (!payload) continue;
        if (payload.$case === 'message') {
          if (params.reply && resumeId && isDeliveryReceipt(payload.value)) {
            return normalizeRemoteTask(await client.getTask({ id: resumeId, tenant: '' }, options));
          }
          return normalizeRemoteResult(payload.value);
        }
        task = applyUpdate(task, payload);
        if (!task?.id) continue;
        if (resumeId && task.id !== resumeId) throw new Error('A2A stream changed task ID');
        resumeId = task.id;
        const current = normalizeRemoteTask(task);
        if (params.reply && current.kind === 'task-handle' && current.state === 'input-required') {
          const oldInteractionId =
            params.replyInteractionId ??
            ('interactionId' in params.reply ? params.reply.interactionId : undefined);
          const original = oldInteractionId
            ? current.waiting?.interactionId === oldInteractionId
            : !handle && payload.$case === 'task';
          // The initial snapshot can still describe the input we just answered.
          if (original) continue;
        }
        if (current.kind !== 'task-handle' || current.state) {
          // A continuation or resumed stream can end without replaying the
          // final artifacts. Read the authoritative task in that case.
          if (
            current.kind === 'final' &&
            (params.reply || attempt > 0 || task.artifacts.length === 0)
          ) {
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
          params.onAcknowledged?.({ ...current, streaming: true });
        handle = current;
        if (handle.statusMessage && handle.statusMessage !== previousText) {
          previousText = handle.statusMessage;
          onProgress(previousText);
        }
      }
    } catch (error) {
      if (!resumeId || params.signal?.aborted) throw error;
    }

    if (!resumeId) {
      return {
        kind: 'error',
        code: 'A2A_EMPTY_RESPONSE',
        message: 'A2A stream ended before acknowledging the task',
      };
    }
    if (attempt === maxReconnects) {
      try {
        return normalizeRemoteTask(await client.getTask({ id: resumeId, tenant: '' }, options));
      } catch (error) {
        params.signal?.throwIfAborted();
        if (!handle) throw error;
        return handle;
      }
    }
    await delay(100 * (attempt + 1), undefined, options);
    events = client.resubscribeTask({ id: resumeId, tenant: '' }, options);
  }
}
