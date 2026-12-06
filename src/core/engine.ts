/**
 * BridgeEngine — central orchestrator. Owns AgentRegistry, ToolGenerator,
 * InvocationRuntime, TaskManager, and ResponseProjector. Exposes `listTools`
 * and `callTool` consumed by transport adapters.
 *
 * @module core/engine
 */

import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type {
  AgentAuthProvider,
  AgentConfig,
  BridgeError,
  BridgeTask,
  ProjectionContext,
  ResolvedSkill,
  ResponseMode,
  ResponseProjector,
  ToolDeclaration,
  ToolSource,
} from '../types/index.js';
import { isTerminalTaskState } from '../types/index.js';
import { createLogger, type Logger } from './logger.js';
import { AgentRegistry } from './registry.js';
import { ToolGenerator } from './tool-generator.js';
import {
  InvocationRuntime,
  type A2ADispatcher,
  type SkillLookup,
  type TaskReply,
  PENDING_TASK_ID,
  taskResult,
} from './invocation-runtime.js';
import { TaskManager } from './task-manager.js';
import { DefaultResponseProjector } from './response-projector.js';
import { buildInputSchema } from '../a2a/skill-normalizer.js';
import { applyFallbackSkill, type FallbackMode } from './fallback-skill.js';

// ---------------------------------------------------------------------------
// Built-in task-management tools
// ---------------------------------------------------------------------------

// Task tool names use underscores (not dots) to satisfy the strictest MCP
// client name regex `^[a-z0-9_-]+$`. Dot-separated names like `task.status`
// are rejected by some clients (e.g., VS Code's MCP extension).
const TASK_STATUS_TOOL = 'task_status';
const TASK_RESULT_TOOL = 'task_result';
const TASK_CANCEL_TOOL = 'task_cancel';
const TASK_REPLY_TOOL = 'task_reply';
const TASK_TOOLS = new Set([TASK_STATUS_TOOL, TASK_RESULT_TOOL, TASK_CANCEL_TOOL, TASK_REPLY_TOOL]);

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

export interface BridgeEngineOptions {
  registry: AgentRegistry;
  toolGenerator: ToolGenerator;
  dispatcher: A2ADispatcher;
  taskManager: TaskManager;
  projector?: ResponseProjector;
  responseMode?: ResponseMode;
  syncBudgetMs?: number;
  cardRefreshMs?: number;
  agentConfigs: AgentConfig[];
  authProviders?: Map<string, AgentAuthProvider>;
  fallbackTool?: FallbackMode;
  logger?: Logger;
}

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

export class BridgeEngine {
  private readonly registry: AgentRegistry;
  private readonly toolGenerator: ToolGenerator;
  private readonly dispatcher: A2ADispatcher;
  private readonly taskManager: TaskManager;
  private readonly projector: ResponseProjector;
  private readonly responseMode: ResponseMode;
  private readonly syncBudgetMs: number;
  private readonly cardRefreshMs: number;
  private readonly agentConfigs: AgentConfig[];
  private readonly authProviders: Map<string, AgentAuthProvider>;
  private readonly fallbackTool: FallbackMode;
  private readonly logger: Logger;

  private tools: ToolDeclaration[] = [];
  private readonly taskTools = this.buildTaskTools();
  private readonly toolListeners = new Set<() => void>();
  private stopRefreshing?: () => void;
  private skillByTool = new Map<string, ResolvedSkill>();
  private readonly runtime: InvocationRuntime;
  private initialized = false;

  constructor(options: BridgeEngineOptions) {
    this.registry = options.registry;
    this.toolGenerator = options.toolGenerator;
    this.dispatcher = options.dispatcher;
    this.taskManager = options.taskManager;
    this.projector = options.projector ?? new DefaultResponseProjector();
    this.responseMode = options.responseMode ?? 'artifact';
    this.syncBudgetMs = options.syncBudgetMs ?? 30_000;
    this.cardRefreshMs = options.cardRefreshMs ?? 0;
    this.agentConfigs = options.agentConfigs;
    this.authProviders = options.authProviders ?? new Map();
    this.fallbackTool = options.fallbackTool ?? 'message';
    this.logger = options.logger ?? createLogger();

    this.runtime = new InvocationRuntime({
      dispatcher: this.dispatcher,
      lookup: this.buildLookup(),
      taskManager: this.taskManager,
      logger: this.logger,
    });
  }

  async initialize(): Promise<void> {
    for (const cfg of this.agentConfigs) {
      this.registry.registerAgent(cfg);
    }
    this.stopRefreshing?.();
    const resolved = await this.registry.resolveAll();
    for (const agent of resolved) this.dispatcher.updateAgent?.(agent);
    this.initialized = true;
    this.refreshTools();
    this.stopRefreshing = this.registry.startRefreshing(this.cardRefreshMs, (agent) => {
      this.dispatcher.updateAgent?.(agent);
      this.refreshTools();
    });
  }

  async shutdown(): Promise<void> {
    this.stopRefreshing?.();
    this.stopRefreshing = undefined;
    this.toolListeners.clear();
    this.initialized = false;
  }

  onToolsChanged(listener: () => void): () => void {
    this.toolListeners.add(listener);
    return () => {
      this.toolListeners.delete(listener);
    };
  }

  private refreshTools(): void {
    // Use configured order so collisions resolve deterministically even when
    // agents become available at different times.
    const urls = new Set(this.agentConfigs.map(({ url }) => url));
    const agents = [...urls].flatMap((url) => {
      const agent = this.registry.getAgent(url);
      return agent ? [applyFallbackSkill(agent, this.fallbackTool)] : [];
    });
    const agentByUrl = new Map(agents.map((agent) => [agent.url, agent]));
    const previousTools = new Map(this.tools.map((tool) => [tool.name, tool]));
    const skills = new Map<string, ResolvedSkill>();
    const tools = this.toolGenerator.generateTools(agents).map((tool) => {
      const { agentUrl, skillId } = tool.metadata;
      const skill = agentByUrl.get(agentUrl)?.skills.find((item) => item.id === skillId);
      if (skill) skills.set(tool.name, skill);
      const previous = previousTools.get(tool.name);
      return previous && JSON.stringify(skill) === JSON.stringify(this.skillByTool.get(tool.name))
        ? previous
        : tool;
    });
    const changed =
      tools.length !== this.tools.length || tools.some((tool, index) => tool !== this.tools[index]);
    this.tools = tools;
    this.skillByTool = skills;
    if (!changed) return;
    for (const listener of this.toolListeners) {
      try {
        listener();
      } catch {
        this.logger.warn('Failed to update an MCP tool list');
      }
    }
  }

  /**
   * Return all MCP tool declarations: skill-derived tools and the
   * built-in task-management tools.
   */
  listTools(): ToolDeclaration[] {
    return [...this.tools, ...this.taskTools];
  }

  /** Execute a tool call, returning a ready-to-send `CallToolResult`. */
  async callTool(
    name: string,
    args: Record<string, unknown>,
    options: { signal?: AbortSignal; onProgress?: (message: string) => void } = {},
  ): Promise<CallToolResult> {
    const correlationId = randomUUID();
    const projectionContext: ProjectionContext = {
      mode: this.responseMode,
      toolName: name,
      correlationId,
    };

    if (TASK_TOOLS.has(name)) {
      return this.callTaskTool(name, args, projectionContext, options.signal, options.onProgress);
    }

    const source = this.toolGenerator.resolveToolSource(name);
    if (!source) {
      return this.errorResult(
        {
          code: 'TOOL_NOT_FOUND',
          message: `Unknown tool: ${name}`,
          correlationId,
        },
        projectionContext,
      );
    }

    const sessionId = typeof args['sessionId'] === 'string' ? args['sessionId'] : undefined;

    const outcome = await this.runtime.invoke(source, args, {
      correlationId,
      responseMode: this.responseMode,
      syncBudgetMs: this.syncBudgetMs,
      sessionId,
      signal: options.signal,
      onProgress: options.onProgress,
    });

    if (outcome.kind === 'error') {
      return this.errorResult(outcome.error, projectionContext);
    }
    return this.projector.project(outcome.result, projectionContext);
  }

  // -------------------------------------------------------------------------
  // Task tools
  // -------------------------------------------------------------------------

  private buildTaskTools(): ToolDeclaration[] {
    const schema = z.object({ taskId: z.string() });

    const mk = (
      n: string,
      d: string,
      inputSchema: ToolDeclaration['inputSchema'] = schema,
    ): ToolDeclaration => ({
      name: n,
      description: d,
      inputSchema,
      metadata: { agentUrl: 'bridge://internal', agentId: 'bridge', skillId: n },
    });
    return [
      mk(
        TASK_STATUS_TOOL,
        'Check the current state of a long-running task. Waits briefly for the task to settle before responding. Returns the task state, elapsed time, and the latest agent status update if available.',
      ),
      mk(
        TASK_RESULT_TOOL,
        'Retrieve the result of a long-running task. Waits briefly for the task to complete before responding. If the task is still running, returns progress information — call again later to get the final answer.',
      ),
      mk(TASK_CANCEL_TOOL, 'Cancel a running or waiting agent task by its bridge taskId.'),
      mk(
        TASK_REPLY_TOOL,
        'Reply to an input-required task. Provide message for a text answer, or interactionId and optionId for an explicit option. Authentication takes place outside the bridge.',
        schema.extend({
          message: z.string().min(1).optional(),
          interactionId: z.string().min(1).optional(),
          optionId: z.string().min(1).optional(),
        }),
      ),
    ];
  }

  private async callTaskTool(
    name: string,
    args: Record<string, unknown>,
    ctx: ProjectionContext,
    signal?: AbortSignal,
    onProgress?: (message: string) => void,
  ): Promise<CallToolResult> {
    const taskId = typeof args.taskId === 'string' ? args.taskId : '';
    const error = (code: string, message: string) =>
      this.errorResult(
        { code, message, correlationId: ctx.correlationId, details: { taskId } },
        ctx,
      );
    if (!taskId) return error('VALIDATION_FAILED', 'taskId is required');

    const task = this.taskManager.getTask(taskId);
    if (!task) {
      return this.taskManager.wasEvicted(taskId)
        ? error('TASK_EXPIRED', 'Task ' + taskId + ' expired')
        : error('TASK_NOT_FOUND', 'Unknown taskId: ' + taskId);
    }

    if (name === TASK_CANCEL_TOOL) {
      try {
        const cancelled = await this.runtime.cancel(task, ctx.correlationId);
        return this.projector.project(taskResult(cancelled, ctx.correlationId), ctx);
      } catch (err) {
        const code =
          err instanceof Error && 'code' in err && typeof err.code === 'string'
            ? err.code
            : 'TASK_CANCEL_FAILED';
        return error(code, err instanceof Error ? err.message : String(err));
      }
    }

    if (name === TASK_REPLY_TOOL) {
      if (task.state !== 'input-required') {
        return task.state === 'auth-required'
          ? error('TASK_AUTH_REQUIRED', 'Authenticate directly with the remote agent')
          : error('TASK_NOT_WAITING_FOR_INPUT', 'Task is not accepting a reply');
      }

      const { optionId, interactionId, message } = args;
      let reply: TaskReply;
      if (
        typeof message === 'string' &&
        message.trim() &&
        optionId === undefined &&
        interactionId === undefined
      ) {
        reply = { message };
      } else if (
        typeof optionId === 'string' &&
        typeof interactionId === 'string' &&
        message === undefined
      ) {
        if (
          interactionId !== task.waiting?.interactionId ||
          !task.waiting.options?.some((option) => option.id === optionId)
        ) {
          return error(
            'TASK_INVALID_OPTION',
            'The option does not belong to the current input request',
          );
        }
        reply = { optionId, interactionId };
      } else {
        return error(
          'VALIDATION_FAILED',
          'Provide either a message, or an interactionId and optionId',
        );
      }
      try {
        const updated = await this.runtime.reply(task, reply, ctx.correlationId, {
          syncBudgetMs: this.syncBudgetMs,
          signal,
          onProgress,
        });
        return this.taskOutput(updated, ctx, error);
      } catch (err) {
        return error('TASK_REPLY_FAILED', err instanceof Error ? err.message : String(err));
      }
    }

    const current = await this.readTask(task, ctx.correlationId, signal);
    return name === TASK_RESULT_TOOL
      ? this.taskOutput(current, ctx, error)
      : this.projector.project(taskResult(current, ctx.correlationId), ctx);
  }

  private taskOutput(
    task: BridgeTask,
    ctx: ProjectionContext,
    error: (code: string, message: string) => CallToolResult,
  ): CallToolResult {
    if (task.state === 'failed' || task.state === 'cancelled') {
      return error(
        task.error?.code ?? (task.state === 'cancelled' ? 'TASK_CANCELLED' : 'TASK_FAILED'),
        task.error?.message ?? 'Task ' + task.taskId + ' is ' + task.state,
      );
    }
    return this.projector.project(taskResult(task, ctx.correlationId), ctx);
  }

  private async readTask(
    task: BridgeTask,
    correlationId: string,
    signal?: AbortSignal,
  ): Promise<BridgeTask> {
    if (isTerminalTaskState(task.state) || signal?.aborted) return task;
    const deadline = Date.now() + this.syncBudgetMs;
    let current = await this.refreshTask(task, correlationId, signal);
    while (current.state === 'running' && !signal?.aborted && Date.now() < deadline) {
      try {
        await delay(Math.min(2_000, deadline - Date.now()), undefined, { signal });
      } catch {
        break;
      }
      current = this.taskManager.getTask(task.taskId) ?? current;
      if (current.state === 'running' && !signal?.aborted) {
        current = await this.refreshTask(current, correlationId, signal);
      }
    }
    return current;
  }

  private async refreshTask(
    task: BridgeTask,
    correlationId: string,
    signal?: AbortSignal,
  ): Promise<BridgeTask> {
    if (
      !this.dispatcher.getTask ||
      task.a2aTaskId === PENDING_TASK_ID ||
      this.runtime.hasActiveStream(task.taskId)
    ) {
      return task;
    }
    try {
      const fresh = await this.dispatcher.getTask({
        agentUrl: task.agentUrl,
        a2aTaskId: task.a2aTaskId,
        auth: this.authProviders.get(task.agentUrl),
        correlationId,
        signal,
      });

      const current = this.taskManager.getTask(task.taskId);
      if (
        !current ||
        current.updatedAt !== task.updatedAt ||
        current.state !== task.state ||
        current.a2aTaskId !== task.a2aTaskId ||
        current.waiting?.interactionId !== task.waiting?.interactionId
      )
        return current ?? task;
      // A transport error does not tell us whether the remote task settled.
      if (
        fresh.kind === 'error' &&
        !fresh.a2aTaskId &&
        !['A2A_TASK_FAILED', 'A2A_TASK_REJECTED', 'A2A_TASK_CANCELLED'].includes(fresh.code)
      )
        return current;
      return this.runtime.applyResponse(current, fresh, correlationId);
    } catch {
      return this.taskManager.getTask(task.taskId) ?? task;
    }
  }

  private buildLookup(): SkillLookup {
    return {
      find: (source: ToolSource) => {
        // Find via our indexed name lookup first.
        for (const [, skill] of this.skillByTool) {
          if (
            skill.agentUrl === source.agentUrl &&
            skill.agentId === source.agentId &&
            skill.id === source.skillId
          ) {
            return { skill, inputSchema: buildInputSchema(skill) };
          }
        }
        return undefined;
      },
      authFor: (agentUrl: string) => this.authProviders.get(agentUrl),
    };
  }

  private errorResult(error: BridgeError, _ctx: ProjectionContext): CallToolResult {
    return {
      content: [
        {
          type: 'text',
          text: `Error [${error.code}]: ${error.message} (correlation ${error.correlationId})`,
        },
      ],
      isError: true,
      structuredContent: {
        error: {
          code: error.code,
          message: error.message,
          correlationId: error.correlationId,
          ...(error.details !== undefined ? { details: error.details } : {}),
        },
      },
    };
  }

  // Test-only: expose readiness state.
  get isInitialized(): boolean {
    return this.initialized;
  }
}
