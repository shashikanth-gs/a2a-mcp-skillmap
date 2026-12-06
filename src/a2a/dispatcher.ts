import { randomUUID } from 'node:crypto';
import { Role, type AgentCard, type Part, type SendMessageRequest } from '@a2a-js/sdk';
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
import { isDeliveryReceipt, normalizeRemoteResult, normalizeRemoteTask } from './task-response.js';
import { dispatchStreaming } from './stream-dispatch.js';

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
  private readonly agents = new Map<string, AgentConfig>();
  private readonly clientFactory: NonNullable<DispatcherOptions['clientFactory']>;
  private readonly propagation: DispatcherPropagation;
  private readonly log: Logger;

  constructor(options: DispatcherOptions = {}) {
    this.configureAgents(options.agents ?? []);
    this.clientFactory =
      options.clientFactory ??
      (async (url, auth) => {
        const policy = this.agents.get(url);
        let card = this.cards.get(url);
        if (!card) {
          const fetched = await defaultAgentCardFetcher(url, auth, policy);
          card = this.cards.get(url) ?? prepareAgentCard(fetched.raw, url, fetched.cardUrl, policy);
          this.cards.set(url, card);
        }
        return createClient(url, auth, policy, card);
      });
    this.propagation = options.propagation ?? {};
    this.log = options.logger ?? createLogger({ destination: process.stderr });
  }

  configureAgents(agents: readonly AgentConfig[]): void {
    for (const agent of agents) {
      if (this.agents.get(agent.url) === agent) continue;
      this.agents.set(agent.url, agent);
      this.cards.delete(agent.url);
      this.cache.delete(agent.url);
    }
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

    const request: SendMessageRequest = {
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
    };
    try {
      const result = await runWithOutboundTrace(carrier, async () => {
        if (this.cards.get(params.agentUrl)?.capabilities?.streaming) {
          return dispatchStreaming(
            client,
            request,
            params,
            params.onProgress ??
              ((message) => {
                this.log.info(
                  { correlationId: params.correlationId, statusMessage: message },
                  'A2A progress',
                );
              }),
          );
        }
        const options = { signal: params.signal };
        const response = await client.sendMessage(request, options);
        if (params.reply && params.a2aTaskId && isDeliveryReceipt(response)) {
          return normalizeRemoteTask(
            await client.getTask({ id: params.a2aTaskId, tenant: '' }, options),
          );
        }
        return normalizeRemoteResult(response);
      });
      span.end();
      return result;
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
  auth: AgentAuthProvider | undefined,
  policy: AgentConnectionPolicy | undefined,
  card: AgentCard,
): Promise<Client> {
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
