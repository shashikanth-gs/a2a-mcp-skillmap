/**
 * AgentResolver — fetch an A2A agent card, validate its shape, and normalize
 * its skills into the canonical model.
 *
 * URL handling (see `./card-url.ts`):
 *   - If the caller passes an explicit card URL (`*.json`/`*.yaml`/`*.yml`),
 *     we use it as-is.
 *   - Otherwise we probe `.well-known/agent-card.json` first, then
 *     `.well-known/agent.json`, and use whichever responds with 2xx.
 *
 * The resolver is transport-agnostic: it depends on an injectable "card fetcher"
 * function. Tests inject a stub fetcher.
 *
 * @module a2a/agent-resolver
 */

import { z } from 'zod';
import { DefaultAgentCardResolver } from '@a2a-js/sdk/client';
import type { AgentCard } from '@a2a-js/sdk';
import type { Logger } from '../core/logger.js';
import type { AgentAuthProvider, AgentConnectionPolicy, ResolvedAgent } from '../types/index.js';
import { normalizeSkills, type A2AAgentMeta, type A2AInputSkill } from './skill-normalizer.js';
import {
  CardUrlResolutionError,
  parseAgentUrl,
  resolveCardUrl,
  type ResolvedCard,
} from './card-url.js';
import { createAgentFetch, validateAgentEndpoint } from './agent-fetch.js';

// ---------------------------------------------------------------------------
// Zod schema for agent card validation (subset we actually consume)
// ---------------------------------------------------------------------------

/** Validates the minimum shape our bridge requires. */
export const AgentCardShapeSchema = z
  .object({
    name: z.string().min(1),
    description: z.string().default(''),
    version: z.string().min(1),
    url: z.string().min(1).optional(),
    supportedInterfaces: z
      .array(
        z.object({
          url: z.string().min(1),
          protocolBinding: z.string().min(1),
          protocolVersion: z.string().min(1),
        }),
      )
      .min(1)
      .optional(),
    protocolVersion: z.string().optional(),
    defaultInputModes: z.array(z.string()).default([]),
    defaultOutputModes: z.array(z.string()).default([]),
    skills: z
      .array(
        z.object({
          id: z.string().min(1),
          name: z.string().min(1),
          description: z.string().optional(),
          tags: z.array(z.string()).default([]),
          inputModes: z.array(z.string()).optional(),
          outputModes: z.array(z.string()).optional(),
          inputSchema: z.record(z.string(), z.unknown()).optional(),
        }),
      )
      // An A2A 1.0 card is ProtoJSON, where an empty list may be left out.
      .default([]),
  })
  .refine((card) => card.url !== undefined || card.supportedInterfaces !== undefined, {
    message: 'Expected url or supportedInterfaces',
  });

export type AgentCardShape = z.infer<typeof AgentCardShapeSchema>;

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class AgentResolutionError extends Error {
  public readonly code: 'AGENT_FETCH_FAILED' | 'AGENT_CARD_INVALID' | 'AGENT_CARD_EMPTY';
  public readonly agentUrl: string;
  public readonly cause?: unknown;

  constructor(
    message: string,
    code: AgentResolutionError['code'],
    agentUrl: string,
    cause?: unknown,
  ) {
    super(message);
    this.name = 'AgentResolutionError';
    this.code = code;
    this.agentUrl = agentUrl;
    this.cause = cause;
  }
}

// ---------------------------------------------------------------------------
// Interface
// ---------------------------------------------------------------------------

/**
 * Function that fetches a card given the operator-supplied URL.
 *
 * Returns either:
 *   - `{ cardUrl, raw }` — the structured form, explicit about where the card
 *     was actually fetched from; or
 *   - the raw card object alone (back-compat shorthand — `cardUrl` is then
 *     assumed to equal `inputUrl`).
 */
export type AgentCardFetcher = (
  inputUrl: string,
  auth?: AgentAuthProvider,
  policy?: AgentConnectionPolicy,
  signal?: AbortSignal,
) => Promise<{ cardUrl: string; raw: unknown } | unknown>;

export interface AgentResolverOptions {
  /** Custom fetcher; default probes well-known paths via `fetch`. */
  fetcher?: AgentCardFetcher;
  /** Receives a warning for each card interface the endpoint policy leaves out. */
  logger?: Pick<Logger, 'warn'>;
}

type ProtocolVersion = '1.0' | '0.3';

interface FetchedAgentCard {
  cardUrl: string;
  raw: unknown;
  http?: ResolvedCard;
  protocolVersion?: ProtocolVersion;
}

interface CachedAgentCard extends FetchedAgentCard {
  agent: ResolvedAgent;
  auth?: AgentAuthProvider;
  policy?: AgentConnectionPolicy;
}

export class AgentResolver {
  private readonly fetcher?: AgentCardFetcher;
  private readonly logger?: Pick<Logger, 'warn'>;
  private readonly lastCards = new Map<string, CachedAgentCard>();

  constructor(options: AgentResolverOptions = {}) {
    this.fetcher = options.fetcher;
    this.logger = options.logger;
  }

  /** Fetch + validate + normalize. Returns a `ResolvedAgent`. */
  async resolve(
    agentUrl: string,
    auth?: AgentAuthProvider,
    policy?: AgentConnectionPolicy,
    signal?: AbortSignal,
  ): Promise<ResolvedAgent> {
    const previous = this.lastCards.get(agentUrl);
    const cached = previous?.auth === auth && previous?.policy === policy ? previous : undefined;
    let fetched: FetchedAgentCard;
    try {
      fetched = !this.fetcher
        ? await defaultAgentCardFetcher(agentUrl, auth, policy, cached, signal)
        : normalizeFetcherReturn(await this.fetcher(agentUrl, auth, policy, signal), agentUrl);
    } catch (err) {
      throw new AgentResolutionError(
        `Failed to fetch agent card: ${String(err instanceof Error ? err.message : err)}`,
        'AGENT_FETCH_FAILED',
        agentUrl,
        err,
      );
    }

    if (cached && fetched.raw === cached.raw && fetched.cardUrl === cached.cardUrl) {
      this.lastCards.set(agentUrl, { ...fetched, auth, policy, agent: cached.agent });
      return cached.agent;
    }

    if (fetched.raw === null || fetched.raw === undefined) {
      throw new AgentResolutionError('Agent card was empty', 'AGENT_CARD_EMPTY', agentUrl);
    }

    const parsed = AgentCardShapeSchema.safeParse(fetched.raw);
    if (!parsed.success) {
      throw new AgentResolutionError(
        `Agent card failed schema validation: ${parsed.error.issues
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; ')}`,
        'AGENT_CARD_INVALID',
        agentUrl,
        parsed.error,
      );
    }
    const card = parsed.data;
    let a2aCard: AgentCard | undefined;
    if (!this.fetcher) {
      try {
        a2aCard = prepareAgentCard(fetched.raw, agentUrl, fetched.cardUrl, policy, (skipped) =>
          this.logger?.warn({ agentUrl, ...skipped }, 'Ignoring an agent card interface'),
        );
      } catch (error) {
        throw new AgentResolutionError(
          error instanceof Error ? error.message : 'Invalid agent endpoint',
          'AGENT_CARD_INVALID',
          agentUrl,
          error,
        );
      }
    }

    const agentMeta: A2AAgentMeta = {
      agentUrl,
      agentId: deriveAgentId(card, agentUrl),
      defaultInputModes: card.defaultInputModes,
      defaultOutputModes: card.defaultOutputModes,
    };

    const { accepted, rejected } = normalizeSkills(card.skills as A2AInputSkill[], agentMeta);
    for (const { skill, error } of rejected) {
      this.logger?.warn(
        { agentUrl, skillId: skill.id, reason: error.message },
        'Ignoring a skill whose input schema is not supported',
      );
    }

    const agent: ResolvedAgent = {
      url: agentUrl,
      cardUrl: fetched.cardUrl,
      id: agentMeta.agentId,
      name: card.name,
      version: card.version,
      description: card.description,
      skills: accepted,
      rawCard: fetched.raw,
      ...(a2aCard ? { a2aCard } : {}),
    };
    if (fetched.http) this.lastCards.set(agentUrl, { ...fetched, auth, policy, agent });
    return agent;
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Accept either the structured `{ cardUrl, raw }` form or the raw card alone,
 * and always produce the structured form for downstream consumers.
 *
 * Disambiguation: a real A2A card has `name` + `skills`. The structured
 * wrapper has exactly `cardUrl` + `raw`. We require the wrapper to not
 * carry card-identifying fields so a card that happens to include a
 * `cardUrl` property would still be parsed as a card.
 */
function normalizeFetcherReturn(
  returned: unknown,
  agentUrl: string,
): { cardUrl: string; raw: unknown } {
  if (
    returned !== null &&
    typeof returned === 'object' &&
    'cardUrl' in returned &&
    'raw' in returned &&
    !('name' in returned) &&
    !('skills' in returned)
  ) {
    const r = returned as { cardUrl: unknown; raw: unknown };
    if (typeof r.cardUrl === 'string') {
      return { cardUrl: r.cardUrl, raw: r.raw };
    }
  }
  return { cardUrl: agentUrl, raw: returned };
}

/**
 * Derive a stable agent ID from the card. A2A cards do not have an explicit
 * `id` field, so we use the `name` for human-readability, stripping whitespace.
 * Callers can override via a custom resolver if they need deterministic IDs.
 */
function deriveAgentId(card: AgentCardShape, agentUrl: string): string {
  const raw = card.name ?? agentUrl;
  return raw.trim().length > 0 ? raw.trim() : agentUrl;
}

/**
 * Default fetcher: probe well-known paths via our `resolveCardUrl` helper,
 * optionally wiring outbound auth headers via a custom fetchImpl.
 */
export async function defaultAgentCardFetcher(
  agentUrl: string,
  auth?: AgentAuthProvider,
  policy?: AgentConnectionPolicy,
  cached?: FetchedAgentCard,
  signal?: AbortSignal,
): Promise<FetchedAgentCard> {
  const fetchImpl = createAgentFetch(agentUrl, { auth, policy, kind: 'card' });
  const fetchCard = (version: ProtocolVersion) =>
    resolveCardUrl(
      agentUrl,
      (input, init) => fetchImpl(input, { ...init, signal }),
      { Accept: 'application/json', 'A2A-Version': version },
      cached?.protocolVersion === version ? cached.http : undefined,
    );
  let version: ProtocolVersion = policy?.protocolVersion ?? '1.0';
  let response;
  try {
    response = await fetchCard(version);
  } catch (error) {
    if (
      policy?.protocolVersion !== undefined ||
      !(error instanceof CardUrlResolutionError) ||
      !error.attempts.some(
        ({ status }) => status !== undefined && [400, 406, 415, 426].includes(status),
      )
    )
      throw error;
    version = '0.3';
    response = await fetchCard(version);
  }
  const { cardUrl, cardText } = response;
  let raw: unknown;
  try {
    raw = cached?.http?.cardText === cardText ? cached.raw : JSON.parse(cardText);
  } catch {
    throw new Error('Invalid agent card JSON');
  }
  return { cardUrl, raw, http: response, protocolVersion: version };
}

const sdkCardResolver = new DefaultAgentCardResolver({ legacyCompat: { enabled: true } });

/**
 * Normalize a card and keep the interfaces the bridge may use: JSON-RPC or
 * REST, A2A 1.0 or 0.3, on the configured origin or an allowed host. An
 * interface outside the endpoint policy is left out and reported through
 * `onSkipped`; the card is rejected only when no usable interface remains.
 */
export function prepareAgentCard(
  raw: unknown,
  agentUrl: string,
  cardUrl: string,
  policy?: AgentConnectionPolicy,
  onSkipped?: (skipped: { interfaceUrl: string; reason: string }) => void,
): AgentCard {
  const legacy =
    raw && typeof raw === 'object' && 'url' in raw && !('supportedInterfaces' in raw)
      ? {
          description: '',
          protocolVersion: '0.3.0',
          capabilities: {},
          defaultInputModes: [],
          defaultOutputModes: [],
          ...raw,
          ...('skills' in raw && Array.isArray(raw.skills)
            ? {
                skills: raw.skills.map((skill: object) => ({
                  description: '',
                  tags: [],
                  ...skill,
                })),
              }
            : {}),
        }
      : raw;
  const card = sdkCardResolver.normalizeAgentCard(legacy);
  const reasons: string[] = [];
  const interfaces = (card?.supportedInterfaces ?? [])
    .filter((entry) => /^(?:JSONRPC|HTTP\+JSON)$/i.test(entry.protocolBinding))
    .flatMap((entry) => {
      const version = /^(1\.0|0\.3)(?:\.\d+)?$/.exec(entry.protocolVersion)?.[1];
      if (!version || (policy?.protocolVersion && policy.protocolVersion !== version)) return [];
      try {
        const endpoint = parseAgentUrl(entry.url, cardUrl);
        const url = validateAgentEndpoint(agentUrl, endpoint.href, policy);
        return [{ ...entry, url: url.href, protocolVersion: version }];
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'Invalid agent endpoint';
        reasons.push(reason);
        onSkipped?.({ interfaceUrl: String(entry.url), reason });
        return [];
      }
    });
  if (interfaces.length === 0) {
    throw new Error(
      reasons.length > 0
        ? `Agent card offers no usable JSON-RPC or REST interface: ${reasons[0]}`
        : 'Agent card offers no compatible JSON-RPC or REST interface',
    );
  }
  return { ...card, supportedInterfaces: interfaces };
}
