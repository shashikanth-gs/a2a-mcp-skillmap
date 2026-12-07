import {
  Role,
  TaskState,
  type Artifact,
  type Message,
  type Part,
  type SendMessageResult,
  type Task,
} from '@a2a-js/sdk';
import type { A2ADispatchResponse } from '../core/invocation-runtime.js';
import type { WaitingRequest } from '../types/index.js';

function normalizePart(part: Part): Record<string, unknown>[] {
  const metadata = part.metadata ? { metadata: part.metadata } : {};
  const content = part.content;
  if (!content) return [];
  switch (content.$case) {
    case 'text':
      return [{ kind: 'text', text: content.value, ...metadata }];
    case 'data':
      return [{ kind: 'data', data: content.value, ...metadata }];
    case 'raw':
    case 'url': {
      return [
        {
          kind: 'file',
          file: {
            ...(content.$case === 'raw'
              ? { bytes: content.value.toString('base64') }
              : { uri: content.value }),
            ...(part.filename ? { name: part.filename } : {}),
            ...(part.mediaType ? { mimeType: part.mediaType } : {}),
          },
          ...metadata,
        },
      ];
    }
  }
}

function normalizeMessage(message: Message): Record<string, unknown> {
  return {
    ...message,
    kind: 'message',
    role: message.role === Role.ROLE_AGENT ? 'agent' : 'user',
    parts: message.parts.flatMap(normalizePart),
  };
}

function normalizeArtifact(artifact: Artifact): Record<string, unknown> {
  return { ...artifact, parts: artifact.parts.flatMap(normalizePart) };
}

export function statusText(message?: Message): string | undefined {
  return (
    message?.parts
      .flatMap(({ content }) =>
        content?.$case === 'text' && content.value.trim() ? [content.value.trim()] : [],
      )
      .join(' ') || undefined
  );
}

/**
 * The request that paused a task, exactly as A2A carries it: the status
 * message of an `input-required` or `auth-required` task. The bridge passes
 * the text and the parts through and does not interpret them.
 */
function waitingRequest(
  message: Message | undefined,
  text: string | undefined,
  timestamp: string | undefined,
): WaitingRequest {
  return {
    ...(text !== undefined ? { message: text } : {}),
    ...(message?.parts ? { parts: message.parts.flatMap(normalizePart) } : {}),
    ...(message?.messageId ? { messageId: message.messageId } : {}),
    ...(timestamp ? { timestamp } : {}),
  };
}

/**
 * Identity of a waiting request on the wire. The `messageId` of the status
 * message identifies it. The status timestamp is not part of it when an id
 * exists: an agent may restamp the status on every read. Only a message
 * without an id falls back to its time and text.
 */
export function requestSignature(waiting: WaitingRequest | undefined): string {
  return waiting?.messageId
    ? JSON.stringify([waiting.messageId])
    : JSON.stringify(['', waiting?.timestamp ?? '', waiting?.message ?? '']);
}

/**
 * The artifacts that hold the answer. An artifact that lists extension URIs
 * (`Artifact.extensions`) carries data of an A2A extension. The bridge
 * activates no extensions, so the plain artifacts are the answer; extension
 * artifacts are used only when a task has no plain artifact.
 */
function answerArtifacts(task: Task): Record<string, unknown>[] {
  const plain = task.artifacts.filter((item) => !item.extensions?.length);
  if (plain.length > 0) return plain.map(normalizeArtifact);
  // Artifacts are the task's output; a history or status message is not.
  if (task.artifacts.length > 0) return task.artifacts.map(normalizeArtifact);
  const message = [...task.history].reverse().find((item) => item.role === Role.ROLE_AGENT);
  const fallback = message ?? task.status?.message;
  return fallback ? [normalizeMessage(fallback)] : [];
}

export function normalizeRemoteTask(task: Task): A2ADispatchResponse {
  const { state, message } = task.status ?? {};
  const identity = { a2aTaskId: task.id, contextId: task.contextId || undefined };
  const statusMessage = statusText(message);
  switch (state) {
    case TaskState.TASK_STATE_COMPLETED:
      return {
        kind: 'final',
        ...identity,
        artifacts: answerArtifacts(task).map((data) => ({ type: 'application/json', data })),
      };
    case TaskState.TASK_STATE_FAILED:
      return {
        kind: 'error',
        ...identity,
        code: 'A2A_TASK_FAILED',
        message: statusMessage ?? 'Task failed',
      };
    case TaskState.TASK_STATE_REJECTED:
      return {
        kind: 'error',
        ...identity,
        code: 'A2A_TASK_REJECTED',
        message: statusMessage ?? 'Task rejected',
      };
    case TaskState.TASK_STATE_CANCELED:
      return {
        kind: 'error',
        ...identity,
        code: 'A2A_TASK_CANCELLED',
        message: statusMessage ?? 'Task was cancelled',
      };
    case TaskState.TASK_STATE_INPUT_REQUIRED:
    case TaskState.TASK_STATE_AUTH_REQUIRED:
      return {
        kind: 'task-handle',
        ...identity,
        statusMessage,
        state: state === TaskState.TASK_STATE_INPUT_REQUIRED ? 'input-required' : 'auth-required',
        waiting: waitingRequest(message, statusMessage, task.status?.timestamp),
      };
    default:
      return { kind: 'task-handle', ...identity, statusMessage };
  }
}

export function normalizeRemoteResult(result: SendMessageResult | undefined): A2ADispatchResponse {
  if (!result) return { kind: 'error', code: 'A2A_EMPTY_RESPONSE', message: 'Empty A2A response' };
  if ('id' in result) return normalizeRemoteTask(result);
  if ('messageId' in result) {
    return {
      kind: 'final',
      contextId: result.contextId || undefined,
      a2aTaskId: result.taskId || undefined,
      artifacts: [{ type: 'application/json', data: normalizeMessage(result) }],
    };
  }
  return { kind: 'error', code: 'A2A_UNKNOWN_RESULT', message: 'Unknown A2A response' };
}
