import { randomUUID } from 'node:crypto';
import { Role, type AgentCard, type Part } from '@a2a-js/sdk';
import {
  ClientFactory,
  JsonRpcTransportFactory,
  RestTransportFactory,
  type Client,
} from '@a2a-js/sdk/client';
import { isJsonRpcError } from '@a2a-js/sdk/errors';
import type {
  A2ADispatcher,
  A2ADispatchResponse,
  TaskRequest,
} from '../core/invocation-runtime.js';
import type {
  AgentAuthProvider,
  AgentConfig,
  AgentConnectionPolicy,
  ResolvedAgent,
} from '../types/index.js';
import { createLogger, type Logger } from '../core/logger.js';
import {
  currentInboundTrace,
  runWithOutboundTrace,
  sanitizePropagatedMetadata,
} from '../core/trace-context.js';
import { startClientSpan } from '../core/telemetry.js';
import { defaultAgentCardFetcher, prepareAgentCard } from './agent-resolver.js';
import { createAgentFetch } from './agent-fetch.js';
import { normalizeRemoteResult, normalizeRemoteTask } from './task-response.js';

export interface DispatcherPropagation {
  /** Forward the caller's W3C trace context. Defaults to true. */
  forwardTraceContext?: boolean;
  /** Calling agent ID, sent as message metadata. */
  parentAgentId?: string;
  /** Bounded, redacted caller metadata. */
  propagatedMetadata?: Record<string, unknown>;
}

interface DispatcherOptions {
  agents?: AgentConfig[];
  logger?: Logger;
  propagation?: DispatcherPropagation;
  clientFactory?: (url: string, auth?: AgentAuthProvider) => Promise<Client> | Client;
}

export class DefaultA2ADispatcher implements A2ADispatcher {
  private readonly cache = new Map<string, Promise<Client>>();
  private readonly cards = new Map<string, AgentCard>();
  private readonly agents: Map<string, AgentConfig>;
  private readonly clientFactory: NonNullable<DispatcherOptions['clientFactory']>;
  private readonly propagation: DispatcherPropagation;
  private readonly log: Logger;

  constructor(options: DispatcherOptions = {}) {
    this.agents = new Map(options.agents?.map((agent) => [agent.url, agent]));
    this.clientFactory =
      options.clientFactory ??
      ((url, auth) => createClient(url, auth, this.agents.get(url), this.cards.get(url)));
    this.propagation = options.propagation ?? {};
    this.log = options.logger ?? createLogger({ destination: process.stderr });
  }

  updateAgent(agent: ResolvedAgent): void {
    if (!agent.a2aCard || this.cards.get(agent.url) === agent.a2aCard) return;
    this.cards.set(agent.url, agent.a2aCard);
    this.cache.delete(agent.url);
  }

  async dispatch(params: Parameters<A2ADispatcher['dispatch']>[0]): Promise<A2ADispatchResponse> {
    params.signal?.throwIfAborted();
    const client = await this.getClient(params.agentUrl, params.auth);
    this.log.debug(
      { correlationId: params.correlationId, skillId: params.skillId },
      'Sending A2A message',
    );
    const forward = this.propagation.forwardTraceContext !== false;
    const span = await startClientSpan(forward ? currentInboundTrace() : undefined, {
      'a2a.method.name': 'SendMessage',
      'a2a.skill.id': params.skillId,
      'a2a.bridge.correlation_id': params.correlationId,
    });
    const carrier = forward ? span.carrier : undefined;
    const propagated = sanitizePropagatedMetadata(this.propagation.propagatedMetadata);
    const metadata = {
      ...(carrier ? { traceparent: carrier.traceparent } : {}),
      ...(carrier?.tracestate ? { tracestate: carrier.tracestate } : {}),
      ...(this.propagation.parentAgentId
        ? { parent_agent_id: this.propagation.parentAgentId }
        : {}),
      ...(propagated ? { propagated_metadata: propagated } : {}),
    };

    try {
      const result = await runWithOutboundTrace(carrier, () =>
        client.sendMessage(
          {
            tenant: '',
            message: {
              messageId: randomUUID(),
              role: Role.ROLE_USER,
              parts: buildParts(params),
              metadata: Object.keys(metadata).length > 0 ? metadata : undefined,
              contextId: params.contextId ?? '',
              taskId: params.a2aTaskId ?? '',
              extensions: [],
              referenceTaskIds: [],
            },
            configuration: undefined,
            metadata: undefined,
          },
          { signal: params.signal },
        ),
      );
      span.end();
      return normalizeRemoteResult(result);
    } catch (error) {
      span.end(error);
      const code = isJsonRpcError(error) ? String(error.envelopeCode) : 'A2A_PROTOCOL_ERROR';
      this.log.warn({ correlationId: params.correlationId, code }, 'A2A message failed');
      return {
        kind: 'error',
        code,
        message: error instanceof Error ? error.message : 'A2A message failed',
      };
    }
  }

  async getTask(params: TaskRequest): Promise<A2ADispatchResponse> {
    try {
      const client = await this.getClient(params.agentUrl, params.auth);
      return normalizeRemoteTask(
        await client.getTask({ id: params.a2aTaskId, tenant: '' }, { signal: params.signal }),
      );
    } catch (error) {
      this.log.warn({ correlationId: params.correlationId }, 'A2A task lookup failed');
      return {
        kind: 'error',
        code: 'A2A_GET_TASK_FAILED',
        message: error instanceof Error ? error.message : 'A2A task lookup failed',
      };
    }
  }

  async cancelTask(params: TaskRequest): Promise<A2ADispatchResponse> {
    try {
      const client = await this.getClient(params.agentUrl, params.auth);
      return normalizeRemoteTask(
        await client.cancelTask(
          { id: params.a2aTaskId, tenant: '', metadata: undefined },
          { signal: params.signal },
        ),
      );
    } catch (error) {
      // A terminal response is authoritative if the task finished while cancellation was in flight.
      const actual = await this.getTask(params);
      if (actual.kind !== 'task-handle' && actual.a2aTaskId) return actual;
      return {
        kind: 'error',
        code: 'A2A_CANCEL_TASK_FAILED',
        message: error instanceof Error ? error.message : 'A2A task cancellation failed',
      };
    }
  }

  private getClient(url: string, auth?: AgentAuthProvider): Promise<Client> {
    const cached = this.cache.get(url);
    if (cached) return cached;
    const created = Promise.resolve().then(() => this.clientFactory(url, auth));
    this.cache.set(url, created);
    void created.catch(() => {
      if (this.cache.get(url) === created) this.cache.delete(url);
    });
    return created;
  }
}

function buildParts(params: Parameters<A2ADispatcher['dispatch']>[0]): Part[] {
  const part = (content: Part['content']): Part => ({
    content,
    metadata: undefined,
    filename: '',
    mediaType: '',
  });
  const text = (value: string) => part({ $case: 'text', value });
  const data = (value: Record<string, unknown>) => part({ $case: 'data', value });
  if (params.reply)
    return ['message' in params.reply ? text(params.reply.message) : data(params.reply)];
  if (params.fallback) {
    const message = params.args['message'];
    return [text(typeof message === 'string' ? message : JSON.stringify(params.args))];
  }
  return [data({ skillId: params.skillId, args: params.args })];
}

async function createClient(
  agentUrl: string,
  auth?: AgentAuthProvider,
  policy?: AgentConnectionPolicy,
  card?: AgentCard,
): Promise<Client> {
  if (!card) {
    const { raw, cardUrl } = await defaultAgentCardFetcher(agentUrl, auth, policy);
    card = prepareAgentCard(raw, agentUrl, cardUrl, policy);
  }
  const fetchImpl = createAgentFetch(agentUrl, { auth, policy, kind: 'request' });
  const legacyCompat = { enabled: true };
  return new ClientFactory({
    transports: [
      new JsonRpcTransportFactory({ fetchImpl, legacyCompat }),
      new RestTransportFactory({ fetchImpl, legacyCompat }),
    ],
    preferredTransports:
      policy?.transport === 'rest' ? ['HTTP+JSON', 'JSONRPC'] : ['JSONRPC', 'HTTP+JSON'],
  }).createFromAgentCard(card);
}
