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

export const TRACE_EXTENSION_URI = 'urn:x-a2a:trace:v1';
const DELIVERY_RESULT_META_KEY = 'urn:a2a-wrapper:delivery-result:v1';

export function isDeliveryReceipt(result: SendMessageResult | undefined): boolean {
  return !!result && 'messageId' in result && !!result.metadata?.[DELIVERY_RESULT_META_KEY];
}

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

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function extractWaitingRequest(
  message: Message | undefined,
  text: string | undefined,
): WaitingRequest {
  const payload = (message?.parts ?? [])
    .flatMap(({ content }) => {
      const data = content?.$case === 'data' ? record(content.value) : undefined;
      return data ? [data] : [];
    })
    .find((data) => typeof data.interactionId === 'string' && record(data.interaction));
  const interaction = record(payload?.interaction);
  const subject = record(interaction?.subject);
  const options = Array.isArray(interaction?.options)
    ? interaction.options.flatMap((value: unknown) => {
        const option = record(value);
        if (typeof option?.id !== 'string') return [];
        return [
          {
            id: option.id,
            ...(typeof option.label === 'string' ? { label: option.label } : {}),
            ...(typeof option.kind === 'string' ? { kind: option.kind } : {}),
          },
        ];
      })
    : undefined;
  return {
    ...(text !== undefined ? { message: text } : {}),
    ...(message?.parts ? { parts: message.parts.flatMap(normalizePart) } : {}),
    ...(typeof payload?.interactionId === 'string' ? { interactionId: payload.interactionId } : {}),
    ...(typeof interaction?.kind === 'string' ? { kind: interaction.kind } : {}),
    ...(typeof interaction?.title === 'string' ? { title: interaction.title } : {}),
    ...(options !== undefined ? { options } : {}),
    ...(subject !== undefined ? { subject } : {}),
    ...(typeof subject?.risk === 'string' ? { risk: subject.risk } : {}),
    ...(typeof interaction?.expiresAt === 'string' ? { expiresAt: interaction.expiresAt } : {}),
  };
}

function answerArtifacts(task: Task): Record<string, unknown>[] {
  const artifacts = task.artifacts
    .filter((item) => !item.extensions?.includes(TRACE_EXTENSION_URI))
    .map(normalizeArtifact);
  if (artifacts.length > 0) return artifacts;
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
        message: statusMessage ?? 'Task was cancelled by the agent',
      };
    case TaskState.TASK_STATE_INPUT_REQUIRED:
    case TaskState.TASK_STATE_AUTH_REQUIRED:
      return {
        kind: 'task-handle',
        ...identity,
        statusMessage,
        state: state === TaskState.TASK_STATE_INPUT_REQUIRED ? 'input-required' : 'auth-required',
        waiting: extractWaitingRequest(message, statusMessage),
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
