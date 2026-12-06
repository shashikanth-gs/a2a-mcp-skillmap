/**
 * TaskManager — tracks long-running A2A tasks, enforces the `BridgeTask` state
 * machine, and handles eviction of expired terminal tasks.
 *
 * Running and waiting tasks can transition to terminal states. Invalid
 * transitions raise TaskManagerError and preserve the prior state.
 *
 * @module core/task-manager
 */

import { randomUUID } from 'node:crypto';
import type {
  BridgeTask,
  CanonicalError,
  CanonicalResult,
  TaskState,
  TaskStore,
  WaitingRequest,
} from '../types/index.js';
import { isTerminalTaskState, VALID_TRANSITIONS } from '../types/index.js';
import { MemoryTaskStore } from '../storage/memory-task-store.js';

// ---------------------------------------------------------------------------
// A2A cancel hook
// ---------------------------------------------------------------------------

/** Strategy that sends a cancel request to a remote A2A agent. */
export interface A2ACanceller {
  cancel(agentUrl: string, a2aTaskId: string): Promise<void>;
}

/** Clock abstraction for deterministic tests. */
export interface Clock {
  now(): number;
}

const SYSTEM_CLOCK: Clock = { now: () => Date.now() };

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class TaskManagerError extends Error {
  public readonly code:
    | 'TASK_NOT_FOUND'
    | 'TASK_EXPIRED'
    | 'TASK_CAPACITY_EXCEEDED'
    | 'TASK_INVALID_TRANSITION'
    | 'TASK_ALREADY_TERMINAL';
  public readonly taskId: string;

  constructor(message: string, code: TaskManagerError['code'], taskId: string) {
    super(message);
    this.name = 'TaskManagerError';
    this.code = code;
    this.taskId = taskId;
  }
}

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

export interface TaskManagerOptions {
  store?: TaskStore;
  retentionMs?: number; // default: 1 hour
  maxTasks?: number;
  clock?: Clock;
  canceller?: A2ACanceller;
  uuid?: () => string;
}

export interface TaskUpdatePayload {
  newState: TaskState;
  a2aTaskId?: string;
  contextId?: string;
  statusMessage?: string;
  waiting?: WaitingRequest;
  result?: CanonicalResult;
  error?: CanonicalError;
}

// ---------------------------------------------------------------------------
// Manager
// ---------------------------------------------------------------------------

export class TaskManager {
  private readonly store: TaskStore;
  private readonly retentionMs: number;
  private readonly maxTasks: number;
  private readonly expired = new Set<string>();
  private readonly clock: Clock;
  private readonly canceller: A2ACanceller | undefined;
  private readonly genId: () => string;

  constructor(options: TaskManagerOptions = {}) {
    this.store = options.store ?? new MemoryTaskStore();
    this.retentionMs = options.retentionMs ?? 3_600_000;
    this.maxTasks = options.maxTasks ?? 1_000;
    this.clock = options.clock ?? SYSTEM_CLOCK;
    this.canceller = options.canceller;
    this.genId = options.uuid ?? (() => randomUUID());
  }

  createTask(a2aTaskId: string, agentUrl: string, skillId: string, contextId?: string): BridgeTask {
    this.evictExpired();
    const active = this.store.list();
    if (active.length >= this.maxTasks) {
      const oldestTerminal = active
        .filter((task) => isTerminalTaskState(task.state))
        .sort((a, b) => a.updatedAt - b.updatedAt)
        .slice(0, active.length - this.maxTasks + 1);
      if (active.length - oldestTerminal.length >= this.maxTasks) {
        throw new TaskManagerError('Too many active tasks', 'TASK_CAPACITY_EXCEEDED', a2aTaskId);
      }
      for (const task of oldestTerminal) this.evict(task);
    }
    const now = this.clock.now();
    const task: BridgeTask = {
      taskId: this.genId(),
      a2aTaskId,
      agentUrl,
      skillId,
      state: 'running',
      createdAt: now,
      updatedAt: now,
      ...(contextId ? { contextId } : {}),
    };
    this.store.put(task);
    return task;
  }

  getTask(taskId: string): BridgeTask | undefined {
    const task = this.store.get(taskId);
    if (task && this.hasExpired(task)) {
      this.evict(task);
      return undefined;
    }
    return task;
  }

  wasEvicted(taskId: string): boolean {
    return this.expired.has(taskId);
  }

  /** Update the status message on a running task without changing state. */
  updateStatusMessage(taskId: string, statusMessage: string): BridgeTask | undefined {
    const task = this.store.get(taskId);
    if (!task || task.state !== 'running') return undefined;
    const updated: BridgeTask = {
      ...task,
      statusMessage,
      updatedAt: this.clock.now(),
    };
    this.store.update(updated);
    return updated;
  }

  /**
   * Apply a new state (and optional result/error) to an existing task.
   * Rejects invalid transitions; preserves the prior state on rejection.
   */
  updateTaskState(taskId: string, update: TaskUpdatePayload): BridgeTask {
    return this.saveTaskState(taskId, update, false);
  }

  /** Apply A2A status and identity, including normal repeated progress in one state. */
  updateRemoteTask(taskId: string, update: TaskUpdatePayload): BridgeTask {
    return this.saveTaskState(taskId, update, true);
  }

  private saveTaskState(
    taskId: string,
    update: TaskUpdatePayload,
    allowSameState: boolean,
  ): BridgeTask {
    const prior = this.store.get(taskId);
    if (!prior) {
      throw new TaskManagerError(`Task ${taskId} not found`, 'TASK_NOT_FOUND', taskId);
    }
    if (
      !VALID_TRANSITIONS[prior.state].includes(update.newState) &&
      !(allowSameState && prior.state === update.newState && !isTerminalTaskState(prior.state))
    ) {
      throw new TaskManagerError(
        `Invalid transition ${prior.state} → ${update.newState} for task ${taskId}`,
        'TASK_INVALID_TRANSITION',
        taskId,
      );
    }
    const next: BridgeTask = {
      ...prior,
      state: update.newState,
      a2aTaskId: update.a2aTaskId || prior.a2aTaskId,
      contextId: update.contextId || prior.contextId,
      statusMessage: update.statusMessage,
      waiting: update.waiting,
      updatedAt: this.clock.now(),
      ...(update.result !== undefined ? { result: update.result } : {}),
      ...(update.error !== undefined ? { error: update.error } : {}),
    };
    this.store.update(next);
    return next;
  }

  get hasCustomCanceller(): boolean {
    return this.canceller !== undefined;
  }

  async cancelTask(taskId: string): Promise<BridgeTask> {
    const task = this.store.get(taskId);
    if (!task) {
      throw new TaskManagerError(`Task ${taskId} not found`, 'TASK_NOT_FOUND', taskId);
    }
    if (isTerminalTaskState(task.state)) {
      throw new TaskManagerError(
        `Task ${taskId} already terminal (${task.state})`,
        'TASK_ALREADY_TERMINAL',
        taskId,
      );
    }
    if (this.canceller) {
      await this.canceller.cancel(task.agentUrl, task.a2aTaskId);
    }
    const current = this.store.get(taskId);
    if (current && isTerminalTaskState(current.state)) return current;
    return this.updateTaskState(taskId, { newState: 'cancelled' });
  }

  /** Remove terminal tasks older than the retention window. */
  evictExpired(): BridgeTask[] {
    const evicted = this.store.list().filter((task) => this.hasExpired(task));
    for (const task of evicted) this.evict(task);
    return evicted;
  }

  private hasExpired(task: BridgeTask): boolean {
    return isTerminalTaskState(task.state) && this.clock.now() - task.updatedAt > this.retentionMs;
  }

  private evict(task: BridgeTask): void {
    this.store.delete(task.taskId);
    this.expired.add(task.taskId);
    if (this.expired.size > this.maxTasks) {
      this.expired.delete(this.expired.values().next().value!);
    }
  }

  listTasks(): BridgeTask[] {
    return this.store.list();
  }

  /** Find any running task that belongs to the given context (session). */
  findRunningByContext(contextId: string, agentUrl?: string): BridgeTask | undefined {
    return this.store
      .list()
      .find(
        (t) =>
          t.contextId === contextId &&
          !isTerminalTaskState(t.state) &&
          (agentUrl === undefined || t.agentUrl === agentUrl),
      );
  }

  /**
   * Find the most recently updated task in the given context.
   * Used to resolve the previous A2A taskId for conversation continuity.
   */
  findLatestByContext(contextId: string): BridgeTask | undefined {
    return this.store
      .list()
      .filter((t) => t.contextId === contextId && !this.hasExpired(t))
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
  }
}
