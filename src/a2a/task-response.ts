import type { Message, Task } from '@a2a-js/sdk';
import type { A2ADispatchResponse } from '../core/invocation-runtime.js';
import type { WaitingRequest } from '../types/index.js';

/** URI identifying A2A trace/telemetry sideband artifacts. */
const TRACE_EXTENSION_URI = 'urn:x-a2a:trace:v1';

/**
 * Returns true for artifacts tagged as observability sideband.
 * These should be forwarded to telemetry sinks, never to the MCP caller / LLM.
 */
function isTraceArtifact(artifact: unknown): boolean {
  if (!artifact || typeof artifact !== 'object') return false;
  const exts = (artifact as Record<string, unknown>)['extensions'];
  return Array.isArray(exts) && exts.includes(TRACE_EXTENSION_URI);
}

/**
 * Extract a plain-text status hint from an A2A task status message.
 * Returns `undefined` when there is nothing useful to surface.
 */
function extractStatusMessage(statusMsg: unknown): string | undefined {
  if (!statusMsg || typeof statusMsg !== 'object') return undefined;
  const parts = (statusMsg as Record<string, unknown>)['parts'];
  if (!Array.isArray(parts)) return undefined;
  const texts: string[] = [];
  for (const p of parts) {
    if (p && typeof p === 'object' && (p as Record<string, unknown>)['kind'] === 'text') {
      const t = (p as Record<string, unknown>)['text'];
      if (typeof t === 'string' && t.trim()) texts.push(t.trim());
    }
  }
  return texts.length > 0 ? texts.join(' ') : undefined;
}

/**
 * Build a `final` dispatch response from a completed A2A task, applying
 * trace-artifact filtering and the history-fallback heuristic.
 * Shared by `dispatch()` and `getTask()`.
 */
function buildCompletedResponse(result: Task): A2ADispatchResponse {
  const allArtifacts: unknown[] = result.artifacts ?? [];

  const answerArtifacts = allArtifacts.filter((a) => !isTraceArtifact(a));

  let finalArtifacts = answerArtifacts;
  if (finalArtifacts.length === 0) {
    const history = result.history ?? [];
    const lastAgentMsg = [...history].reverse().find((m) => m.role === 'agent');
    if (lastAgentMsg) {
      finalArtifacts = [lastAgentMsg];
    }
  }

  return {
    kind: 'final',
    a2aTaskId: result.id,
    contextId: result.contextId,
    artifacts: finalArtifacts.map((a) => ({
      type: 'application/json',
      data: a,
    })),
  };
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
    .flatMap((part) => (part.kind === 'data' && record(part.data) ? [part.data] : []))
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
    ...(message?.parts ? { parts: message.parts } : {}),
    ...(typeof payload?.interactionId === 'string' ? { interactionId: payload.interactionId } : {}),
    ...(typeof interaction?.kind === 'string' ? { kind: interaction.kind } : {}),
    ...(typeof interaction?.title === 'string' ? { title: interaction.title } : {}),
    ...(options !== undefined ? { options } : {}),
    ...(subject !== undefined ? { subject } : {}),
    ...(typeof subject?.risk === 'string' ? { risk: subject.risk } : {}),
    ...(typeof interaction?.expiresAt === 'string' ? { expiresAt: interaction.expiresAt } : {}),
  };
}

export function normalizeRemoteTask(task: Task): A2ADispatchResponse {
  const { state, message } = task.status ?? {};
  const identity = { a2aTaskId: task.id, contextId: task.contextId };
  const statusMessage = extractStatusMessage(message);
  if (state === 'completed') return buildCompletedResponse(task);
  if (state === 'failed' || state === 'rejected' || state === 'canceled') {
    return {
      kind: 'error',
      ...identity,
      code:
        state === 'canceled'
          ? 'A2A_TASK_CANCELLED'
          : state === 'failed'
            ? 'A2A_TASK_FAILED'
            : 'A2A_TASK_REJECTED',
      message:
        statusMessage ??
        (state === 'canceled' ? 'Task was cancelled by the agent' : 'Task ' + state),
    };
  }
  if (state === 'input-required' || state === 'auth-required') {
    return {
      kind: 'task-handle',
      ...identity,
      statusMessage,
      state,
      waiting: extractWaitingRequest(message, statusMessage),
    };
  }
  return { kind: 'task-handle', ...identity, statusMessage };
}
