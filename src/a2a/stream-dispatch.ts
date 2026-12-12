import { Task, type Artifact, type SendMessageRequest, type StreamResponse } from '@a2a-js/sdk';
import type { Client } from '@a2a-js/sdk/client';
import { setTimeout as delay } from 'node:timers/promises';
import type {
  A2ADispatcher,
  A2ADispatchResponse,
  A2ADispatchTaskHandle,
} from '../core/invocation-runtime.js';
import { isAnsweredRequest, resolveReplyMessage } from './poll-dispatch.js';
import { normalizeRemoteResult, normalizeRemoteTask } from './task-response.js';

type DispatchRequest = Parameters<A2ADispatcher['dispatch']>[0];

function mergeArtifact(artifacts: Artifact[], artifact: Artifact, append: boolean): void {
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
  // A reply counts as delivered once its own stream produced an event.
  let delivered = !params.reply;
  const maxReconnects = 2;

  for (let attempt = 0; ; attempt++) {
    try {
      for await (const { payload } of events) {
        delivered = true;
        if (!payload) continue;
        if (payload.$case === 'message') {
          if (!(params.reply && resumeId)) return normalizeRemoteResult(payload.value);
          const resolved = await resolveReplyMessage(
            client,
            resumeId,
            payload.value,
            params.signal,
          );
          // The task carries on: follow it on a new subscription.
          if (resolved.kind === 'task-handle' && !resolved.state) break;
          return resolved;
        }
        task = applyUpdate(task, payload);
        if (!task?.id) continue;
        if (resumeId && task.id !== resumeId) throw new Error('A2A stream changed task ID');
        resumeId = task.id;
        const current = normalizeRemoteTask(task);
        if (params.reply && current.kind === 'task-handle' && current.state === 'input-required') {
          // The first snapshot can still show the request that was just answered.
          const answered = params.replyMessageId
            ? isAnsweredRequest(current, params)
            : !handle && payload.$case === 'task';
          if (answered) continue;
        }
        if (current.kind !== 'task-handle' || current.state) {
          // The task as the agent stores it is the authority on the answer:
          // a stream can end without replaying artifacts (continuation,
          // resubscription), and chunked artifacts are assembled by the agent.
          if (current.kind === 'final') {
            try {
              const latest = normalizeRemoteTask(
                await client.getTask({ id: task.id, tenant: '' }, options),
              );
              if (
                latest.kind === 'final' &&
                (latest.artifacts.length > 0 || current.artifacts.length === 0)
              )
                return latest;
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
      // The send itself failed: report it. Subscribing to the task instead
      // would hide the failure and count the reply as sent.
      if (!resumeId || !delivered || params.signal?.aborted) throw error;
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
