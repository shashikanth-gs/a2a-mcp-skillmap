import type { SendMessageRequest, SendMessageResult } from '@a2a-js/sdk';
import type { Client } from '@a2a-js/sdk/client';
import { setTimeout as delay } from 'node:timers/promises';
import type { A2ADispatcher, A2ADispatchResponse } from '../core/invocation-runtime.js';
import { runWithoutRequestDeadline } from './agent-fetch.js';
import { normalizeRemoteResult, normalizeRemoteTask } from './task-response.js';

type DispatchRequest = Parameters<A2ADispatcher['dispatch']>[0];

const FIRST_POLL_MS = 200;
const MAX_POLL_MS = 2_000;
const MAX_POLL_FAILURES = 5;
/** How long a reply may keep showing the request it answered before that request counts as asked again. */
const ANSWERED_REQUEST_GRACE_MS = 5_000;

/**
 * A `Message` answering a message that continued an existing task does not
 * say what happened to the task. The task itself is the authority, so read it.
 */
export async function resolveReplyMessage(
  client: Client,
  taskId: string,
  message: SendMessageResult,
  signal?: AbortSignal,
): Promise<A2ADispatchResponse> {
  const direct = normalizeRemoteResult(message);
  try {
    const task = normalizeRemoteTask(await client.getTask({ id: taskId, tenant: '' }, { signal }));
    // A finished task without content of its own is answered by the message.
    if (task.kind === 'final' && task.artifacts.length === 0 && direct.kind === 'final') {
      return { ...task, artifacts: direct.artifacts };
    }
    return task;
  } catch {
    signal?.throwIfAborted();
    return direct;
  }
}

/** True when a reply still shows the request that the reply answered. */
export function isAnsweredRequest(current: A2ADispatchResponse, params: DispatchRequest): boolean {
  return (
    !!params.reply &&
    current.kind === 'task-handle' &&
    current.state === 'input-required' &&
    !!params.replyMessageId &&
    current.waiting?.messageId === params.replyMessageId
  );
}

/**
 * Non-streaming dispatch. The message is sent with `returnImmediately`
 * (A2A 1.0; `blocking: false` in 0.3), then the task is followed with
 * `tasks/get` until it finishes or needs input. An agent that answers the
 * send only when the task is done is supported as well: the send itself has
 * no time limit, only the caller's cancellation ends it.
 */
export async function dispatchPolling(
  client: Client,
  request: SendMessageRequest,
  params: DispatchRequest,
  onProgress: (message: string) => void,
): Promise<A2ADispatchResponse> {
  const options = { signal: params.signal };
  const sent = await runWithoutRequestDeadline(() =>
    client.sendMessage(
      {
        ...request,
        configuration: {
          acceptedOutputModes: [],
          taskPushNotificationConfig: undefined,
          historyLength: undefined,
          ...request.configuration,
          returnImmediately: true,
        },
      },
      options,
    ),
  );
  let current =
    params.reply && params.a2aTaskId && sent && 'messageId' in sent
      ? await resolveReplyMessage(client, params.a2aTaskId, sent, params.signal)
      : normalizeRemoteResult(sent);

  const answeredUntil = Date.now() + ANSWERED_REQUEST_GRACE_MS;
  let announced: string | undefined | null = null;
  let wait = FIRST_POLL_MS;
  let failures = 0;
  for (;;) {
    const answered = isAnsweredRequest(current, params) && Date.now() < answeredUntil;
    if (current.kind !== 'task-handle' || (current.state && !answered)) return current;
    const running = answered
      ? { ...current, state: undefined, waiting: undefined, statusMessage: undefined }
      : current;
    if (announced === null || running.statusMessage !== announced) {
      announced = running.statusMessage;
      params.onAcknowledged?.({ ...running, streaming: true });
      if (running.statusMessage) onProgress(running.statusMessage);
    }
    await delay(wait, undefined, options);
    wait = Math.min(Math.round(wait * 1.5), MAX_POLL_MS);
    try {
      current = normalizeRemoteTask(
        await client.getTask({ id: current.a2aTaskId, tenant: '' }, options),
      );
      failures = 0;
    } catch (error) {
      params.signal?.throwIfAborted();
      // The task keeps running remotely; later task reads look it up again.
      if (++failures >= MAX_POLL_FAILURES) return running;
      void error;
    }
  }
}
