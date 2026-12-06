/**
 * Default A2A dispatcher backed by `@a2a-js/sdk`'s `A2AClient`. Translates
 * MCP tool invocations into A2A `message/send` requests and normalizes the
 * response into an {@link A2ADispatchResponse}.
 *
 * The dispatcher is transport-agnostic — it speaks JSON-RPC via the SDK.
 *
 * ### Card URL resolution
 *
 * The upstream SDK's `A2AClient.fromCardUrl()` expects the *full* card URL,
 * not the base URL. The bridge may be configured with either — and different
 * A2A deployments publish the card under different well-known paths. We
 * delegate to `resolveCardUrl()`, which probes `.well-known/agent-card.json`
 * then `.well-known/agent.json` (or accepts an explicit card URL as-is).
 *
 * @module a2a/dispatcher
 */

import { randomUUID } from 'node:crypto';
import { A2AClient } from '@a2a-js/sdk/client';
import type { AgentCard, Part } from '@a2a-js/sdk';
import type {
  A2ADispatcher,
  A2ADispatchResponse,
  TaskRequest,
} from '../core/invocation-runtime.js';
import type { AgentAuthProvider } from '../types/index.js';
import { resolveCardUrl } from './card-url.js';
import { createLogger, type Logger } from '../core/logger.js';
import {
  currentInboundTrace,
  currentOutboundTrace,
  runWithOutboundTrace,
  sanitizePropagatedMetadata,
} from '../core/trace-context.js';
import { startClientSpan } from '../core/telemetry.js';

import { normalizeRemoteTask } from './task-response.js';

// ---------------------------------------------------------------------------
// Client cache
// ---------------------------------------------------------------------------

/** What the bridge tells a sub-agent about the call it is serving. */
export interface DispatcherPropagation {
  /**
   * Forward the caller's trace context (from MCP `_meta.traceparent` or the HTTP
   * `traceparent` header) to the sub-agent as an HTTP `traceparent` header and
   * message metadata. Default: true.
   */
  forwardTraceContext?: boolean;
  /** Id of the calling agent, sent as `metadata.parent_agent_id`. */
  parentAgentId?: string;
  /** Static caller metadata, sent as `metadata.propagated_metadata` (bounded and redacted). */
  propagatedMetadata?: Record<string, unknown>;
}

interface DispatcherOptions {
  logger?: Logger;
  /** Trace-context forwarding and caller attribution. */
  propagation?: DispatcherPropagation;
  /** Optional cache of pre-built A2AClient instances keyed by agent URL. */
  clientFactory?: (agentUrl: string, auth?: AgentAuthProvider) => Promise<A2AClient> | A2AClient;
}

export class DefaultA2ADispatcher implements A2ADispatcher {
  private readonly cache = new Map<string, Promise<A2AClient>>();
  private readonly clientFactory: (
    agentUrl: string,
    auth?: AgentAuthProvider,
  ) => Promise<A2AClient> | A2AClient;

  private readonly propagation: DispatcherPropagation;
  private readonly log: Logger;

  constructor(options: DispatcherOptions = {}) {
    this.clientFactory = options.clientFactory ?? defaultClientFactory;
    this.propagation = options.propagation ?? {};
    this.log = options.logger ?? createLogger();
  }

  async dispatch(params: Parameters<A2ADispatcher['dispatch']>[0]): Promise<A2ADispatchResponse> {
    params.signal?.throwIfAborted();
    const client = await this.getClient(params.agentUrl, params.auth);

    const messageId = randomUUID();
    // Fallback skill / text-only skill: send a plain-text part.
    // Use the `message` field if present; otherwise JSON-serialize all args.
    // Normal skill: send a data part carrying skillId + args.
    const parts = this.buildParts(params);
    this.log.debug(
      { correlationId: params.correlationId, skillId: params.skillId },
      'Sending A2A message',
    );
    // Trace context: join the caller's trace (or the bridge's own client span).
    const forward = this.propagation.forwardTraceContext !== false;
    const clientSpan = await startClientSpan(forward ? currentInboundTrace() : undefined, {
      'a2a.method.name': 'message/send',
      'a2a.agent.url': params.agentUrl,
      'a2a.skill.id': params.skillId,
      'a2a.bridge.correlation_id': params.correlationId,
    });
    const carrier = forward ? clientSpan.carrier : undefined;
    const propagated = sanitizePropagatedMetadata(this.propagation.propagatedMetadata);
    const metadata: Record<string, unknown> = {
      ...(carrier ? { traceparent: carrier.traceparent } : {}),
      ...(carrier?.tracestate ? { tracestate: carrier.tracestate } : {}),
      ...(this.propagation.parentAgentId
        ? { parent_agent_id: this.propagation.parentAgentId }
        : {}),
      ...(propagated ? { propagated_metadata: propagated } : {}),
    };

    let response: Awaited<ReturnType<A2AClient['sendMessage']>>;
    try {
      response = await runWithOutboundTrace(carrier, () =>
        client.sendMessage({
          message: {
            kind: 'message',
            messageId,
            role: 'user',
            parts,
            ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
            ...(params.contextId ? { contextId: params.contextId } : {}),
            ...(params.a2aTaskId ? { taskId: params.a2aTaskId } : {}),
          },
        }),
      );
    } catch (err) {
      clientSpan.end(err);
      throw err;
    }
    clientSpan.end(
      'error' in response && response.error
        ? new Error(response.error.message ?? 'A2A error')
        : undefined,
    );

    // SendMessageResponse is either { result: Message | Task } or { error: JSONRPCError }
    if ('error' in response && response.error) {
      this.log.warn(
        { correlationId: params.correlationId, code: response.error.code },
        'A2A message returned an error',
      );
      return {
        kind: 'error',
        code: String(response.error.code),
        message: response.error.message ?? 'A2A error',
      };
    }
    if (!('result' in response) || !response.result) {
      return { kind: 'error', code: 'A2A_EMPTY_RESPONSE', message: 'empty response' };
    }
    const result = response.result;
    if (result.kind === 'task') return normalizeRemoteTask(result);

    // Message: immediate reply treated as a fast-path final artifact.
    if (result.kind === 'message') {
      return {
        kind: 'final',
        contextId: result.contextId,
        a2aTaskId: result.taskId,
        artifacts: [
          {
            type: 'application/json',
            data: result,
          },
        ],
      };
    }

    return { kind: 'error', code: 'A2A_UNKNOWN_RESULT', message: 'unknown result kind' };
  }

  // -------------------------------------------------------------------------
  // Task re-query (tasks/get)
  // -------------------------------------------------------------------------

  async getTask(params: TaskRequest): Promise<A2ADispatchResponse> {
    try {
      const client = await this.getClient(params.agentUrl, params.auth);
      const response = await client.getTask({ id: params.a2aTaskId });
      if ('error' in response && response.error) {
        return { kind: 'error', code: 'A2A_GET_TASK_FAILED', message: response.error.message };
      }
      if (!('result' in response) || !response.result) {
        return { kind: 'error', code: 'A2A_EMPTY_RESPONSE', message: 'empty tasks/get response' };
      }
      return normalizeRemoteTask(response.result);
    } catch (err) {
      this.log.warn({ correlationId: params.correlationId }, 'A2A task lookup failed');
      return {
        kind: 'error',
        code: 'A2A_GET_TASK_FAILED',
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async cancelTask(params: TaskRequest): Promise<A2ADispatchResponse> {
    const client = await this.getClient(params.agentUrl, params.auth);
    const response = await client.cancelTask({ id: params.a2aTaskId });
    if ('result' in response && response.result) return normalizeRemoteTask(response.result);
    // If the task completed between the cancel request and its execution, report its actual state.
    const actual = await this.getTask(params);
    if (actual.kind !== 'task-handle' && actual.a2aTaskId) return actual;
    return {
      kind: 'error',
      code: 'A2A_CANCEL_TASK_FAILED',
      message:
        'error' in response && response.error
          ? response.error.message
          : 'A2A task cancellation failed',
    };
  }

  private buildParts(params: Parameters<A2ADispatcher['dispatch']>[0]): Part[] {
    if (params.reply) {
      if ('message' in params.reply) return [{ kind: 'text', text: params.reply.message }];
      return [{ kind: 'data', data: params.reply }];
    }
    if (params.fallback) {
      return [
        {
          kind: 'text',
          text:
            typeof params.args['message'] === 'string'
              ? params.args['message']
              : JSON.stringify(params.args),
        },
      ];
    }
    return [{ kind: 'data', data: { skillId: params.skillId, args: params.args } }];
  }

  private async getClient(agentUrl: string, auth?: AgentAuthProvider): Promise<A2AClient> {
    let existing = this.cache.get(agentUrl);
    if (!existing) {
      existing = Promise.resolve(this.clientFactory(agentUrl, auth));
      this.cache.set(agentUrl, existing);
    }
    return existing;
  }
}

async function defaultClientFactory(
  agentUrl: string,
  auth?: AgentAuthProvider,
): Promise<A2AClient> {
  const fetchImpl: typeof fetch = (async (input, init) => {
    const headers = new Headers(init?.headers ?? {});
    if (auth) {
      const bag: Record<string, string> = {};
      auth.applyAuth(bag);
      for (const [k, v] of Object.entries(bag)) headers.set(k, v);
    }
    // Per-request trace context (set around sendMessage); clients are cached,
    // so this is read at call time rather than at construction.
    const trace = currentOutboundTrace();
    if (trace && !headers.has('traceparent')) {
      headers.set('traceparent', trace.traceparent);
      if (trace.tracestate) headers.set('tracestate', trace.tracestate);
    }
    return fetch(input, { ...init, headers });
  }) as typeof fetch;

  // Probe well-known paths (or use the explicit URL if the caller supplied one).
  const { cardText } = await resolveCardUrl(agentUrl, fetchImpl);
  const agentCard = JSON.parse(cardText) as AgentCard;
  return new A2AClient(agentCard, { fetchImpl });
}
