/**
 * AgentRegistry — manages the set of configured agents, drives card resolution
 * with retry + backoff, and caches resolved results in a `RegistryStore`.
 *
 * @module core/registry
 */

import type {
  AgentAuthProvider,
  AgentConfig,
  RegistryStore,
  ResolvedAgent,
} from '../types/index.js';
import { AgentResolver } from '../a2a/agent-resolver.js';
import { formatAgentOrigin } from '../a2a/card-url.js';
import { MemoryRegistryStore } from '../storage/memory-registry-store.js';
import { createLogger, type Logger } from './logger.js';

// ---------------------------------------------------------------------------
// Retry configuration
// ---------------------------------------------------------------------------

export interface RetryConfig {
  maxAttempts: number;
  initialDelayMs: number;
  factor?: number; // default 2
  jitterRatio?: number; // ±ratio of each delay, default 0.1
}

const DEFAULT_RETRY: Required<RetryConfig> = {
  maxAttempts: 3,
  initialDelayMs: 500,
  factor: 2,
  jitterRatio: 0.1,
};

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

export interface AgentRegistryOptions {
  resolver?: AgentResolver;
  store?: RegistryStore;
  retry?: RetryConfig;
  requireAll?: boolean;
  logger?: Pick<Logger, 'warn'>;
  /** Inject a scheduler for deterministic tests. */
  scheduler?: {
    sleep(ms: number): Promise<void>;
  };
  /** Per-agent auth provider lookup, keyed by URL. */
  authProviders?: Map<string, AgentAuthProvider>;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class AgentRegistryError extends Error {
  public readonly code: 'AGENT_FETCH_FAILED' | 'AGENT_UNKNOWN';
  public readonly agentUrl: string;
  public readonly cause?: unknown;

  constructor(
    message: string,
    code: AgentRegistryError['code'],
    agentUrl: string,
    cause?: unknown,
  ) {
    super(message);
    this.name = 'AgentRegistryError';
    this.code = code;
    this.agentUrl = agentUrl;
    this.cause = cause;
  }
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

export class AgentRegistry {
  private readonly configs = new Map<string, AgentConfig>();
  private readonly resolver: AgentResolver;
  private readonly store: RegistryStore;
  private readonly retry: Required<RetryConfig>;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly authProviders: Map<string, AgentAuthProvider>;
  private readonly requireAll: boolean;
  private readonly logger: Pick<Logger, 'warn'>;

  constructor(options: AgentRegistryOptions = {}) {
    this.resolver = options.resolver ?? new AgentResolver();
    this.store = options.store ?? new MemoryRegistryStore();
    this.retry = { ...DEFAULT_RETRY, ...(options.retry ?? {}) };
    this.sleep =
      options.scheduler?.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    this.authProviders = options.authProviders ?? new Map();
    this.requireAll = options.requireAll ?? false;
    this.logger = options.logger ?? createLogger({ destination: process.stderr });
  }

  /** Register an agent URL for later resolution. */
  registerAgent(config: AgentConfig): void {
    this.configs.set(config.url, config);
  }

  /** Resolve agents independently, preserving configured order. */
  async resolveAll(): Promise<ResolvedAgent[]> {
    const configs = Array.from(this.configs.values());
    const outcomes = await Promise.allSettled(
      configs.map((config) => this.resolveWithRetry(config)),
    );
    const agents: ResolvedAgent[] = [];
    const errors: AgentRegistryError[] = [];

    outcomes.forEach((outcome, index) => {
      if (outcome.status === 'fulfilled') {
        agents.push(outcome.value);
        return;
      }
      const config = configs[index];
      const error = outcome.reason as AgentRegistryError;
      errors.push(error);
      this.logger.warn(
        { agentOrigin: formatAgentOrigin(config.url), agentName: config.name },
        error.message,
      );
    });

    const firstError = errors[0];
    if (firstError && (agents.length === 0 || this.requireAll)) {
      const reason =
        agents.length === 0
          ? 'No configured agents resolved'
          : 'Some configured agents did not resolve';
      throw new AgentRegistryError(
        `${reason}: ${errors.map((error) => error.message).join('; ')}`,
        'AGENT_FETCH_FAILED',
        firstError.agentUrl,
        firstError,
      );
    }

    for (const agent of agents) this.store.put(agent.url, agent);
    return agents;
  }

  /** Atomically refresh one agent; on failure, retain prior cached entry. */
  async refreshAgent(agentUrl: string): Promise<ResolvedAgent> {
    const config = this.configs.get(agentUrl);
    if (!config) {
      throw new AgentRegistryError(
        `Agent ${agentUrl} is not registered`,
        'AGENT_UNKNOWN',
        agentUrl,
      );
    }
    const refreshed = await this.resolveWithRetry(config);
    this.store.put(agentUrl, refreshed);
    return refreshed;
  }

  /** Refresh healthy agents on an interval and retry unavailable agents with backoff. */
  startRefreshing(intervalMs: number, onRefresh: (agent: ResolvedAgent) => void): () => void {
    const controller = new AbortController();
    const { signal } = controller;
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    const firstRetryMs = Math.min(60_000, Math.max(250, this.retry.initialDelayMs));
    const schedule = (config: AgentConfig, waitMs: number, retryMs: number) => {
      if (signal.aborted || waitMs === 0) return;
      const timer = setTimeout(() => {
        timers.delete(config.url);
        void refresh(config, retryMs);
      }, waitMs);
      timer.unref();
      timers.set(config.url, timer);
    };
    const refresh = async (config: AgentConfig, retryMs: number) => {
      const previous = this.store.get(config.url);
      let next: ResolvedAgent;
      try {
        next = await this.resolveAgent(config, signal);
      } catch {
        schedule(config, retryMs, Math.min(60_000, retryMs * this.retry.factor));
        return;
      }
      if (signal.aborted) return;
      if (next.rawCard !== previous?.rawCard || next.cardUrl !== previous?.cardUrl) {
        this.store.put(config.url, next);
        try {
          onRefresh(next);
        } catch {
          this.logger.warn(
            { agentOrigin: formatAgentOrigin(config.url) },
            'Agent card refresh callback failed',
          );
        }
      }
      schedule(config, intervalMs, firstRetryMs);
    };
    for (const config of this.configs.values()) {
      schedule(config, this.store.get(config.url) ? intervalMs : firstRetryMs, firstRetryMs);
    }
    return () => {
      controller.abort();
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }

  getAgent(agentUrl: string): ResolvedAgent | undefined {
    return this.store.get(agentUrl);
  }

  getAllAgents(): ResolvedAgent[] {
    return this.store.list();
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private async resolveAgent(config: AgentConfig, signal?: AbortSignal): Promise<ResolvedAgent> {
    const { url, name } = config;
    const agent = await this.resolver.resolve(url, this.authProviders.get(url), config, signal);
    return name === undefined ? agent : { ...agent, toolPrefix: name };
  }

  private async resolveWithRetry(config: AgentConfig): Promise<ResolvedAgent> {
    const agentUrl = config.url;
    let lastErr: unknown;
    for (let attempt = 1; attempt <= this.retry.maxAttempts; attempt++) {
      try {
        return await this.resolveAgent(config);
      } catch (err) {
        lastErr = err;
        if (attempt === this.retry.maxAttempts) break;
        const base = this.retry.initialDelayMs * this.retry.factor ** (attempt - 1);
        const jitter = base * this.retry.jitterRatio * (Math.random() * 2 - 1);
        const delay = Math.max(0, Math.round(base + jitter));
        await this.sleep(delay);
      }
    }
    throw new AgentRegistryError(
      `Agent card fetch failed after ${this.retry.maxAttempts} attempts: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`,
      'AGENT_FETCH_FAILED',
      agentUrl,
      lastErr,
    );
  }
}
