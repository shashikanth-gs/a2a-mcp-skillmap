import { describe, it, expect } from 'vitest';
import { TaskManager } from '../../src/core/task-manager.js';
import type { A2ACanceller } from '../../src/core/task-manager.js';

describe('TaskManager', () => {
  it('createTask assigns a UUID and starts in running state', () => {
    const mgr = new TaskManager({ uuid: () => 'uuid-1' });
    const t = mgr.createTask('a2a-1', 'https://a.com', 'skill');
    expect(t.taskId).toBe('uuid-1');
    expect(t.state).toBe('running');
    expect(t.a2aTaskId).toBe('a2a-1');
  });

  it('evictExpired removes terminal tasks beyond retention but keeps running ones', () => {
    let now = 0;
    const clock = {
      now: () => now,
    };
    const mgr = new TaskManager({
      retentionMs: 100,
      clock,
      uuid: (() => {
        let n = 0;
        return () => `uuid-${n++}`;
      })(),
    });
    now = 1000;
    mgr.createTask('a1', 'https://a.com', 's');
    mgr.createTask('a2', 'https://a.com', 's');
    mgr.updateTaskState('uuid-0', { newState: 'completed' });
    now = 2000; // 1000ms later — well past retention
    mgr.updateTaskState('uuid-1', { newState: 'completed' });
    now = 2050; // 50ms after uuid-1 terminal → still within retention
    const evicted = mgr.evictExpired();
    expect(evicted.map((t) => t.taskId)).toEqual(['uuid-0']);
    expect(mgr.getTask('uuid-0')).toBeUndefined();
    expect(mgr.getTask('uuid-1')?.state).toBe('completed');
  });

  it('cancelTask calls A2A canceller and transitions state', async () => {
    const calls: string[] = [];
    const canceller: A2ACanceller = {
      cancel: async (_url, id) => {
        calls.push(id);
      },
    };
    const mgr = new TaskManager({ canceller, uuid: () => 'uuid' });
    mgr.createTask('a2a', 'https://a.com', 's');
    const cancelled = await mgr.cancelTask('uuid');
    expect(cancelled.state).toBe('cancelled');
    expect(calls).toEqual(['a2a']);
  });

  it('cancelTask on terminal task throws TASK_ALREADY_TERMINAL', async () => {
    const mgr = new TaskManager({ uuid: () => 'uuid' });
    mgr.createTask('a2a', 'https://a.com', 's');
    mgr.updateTaskState('uuid', { newState: 'completed' });
    await expect(mgr.cancelTask('uuid')).rejects.toThrow();
  });
});

describe('TaskManager retention and capacity', () => {
  it('evicts terminal tasks for capacity and never evicts a waiting task', () => {
    const manager = new TaskManager({ maxTasks: 2 });
    const first = manager.createTask('first', 'https://a.com', 'job');
    const waiting = manager.createTask('second', 'https://a.com', 'job');
    manager.updateTaskState(first.taskId, { newState: 'completed' });
    manager.updateTaskState(waiting.taskId, { newState: 'input-required' });
    manager.createTask('third', 'https://a.com', 'job');
    expect(manager.wasEvicted(first.taskId)).toBe(true);
    expect(manager.listTasks()).toHaveLength(2);
    expect(manager.getTask(waiting.taskId)).toMatchObject({ state: 'input-required' });
    expect(() => manager.createTask('overflow', 'https://a.com', 'job')).toThrow(
      expect.objectContaining({ code: 'TASK_CAPACITY_EXCEEDED' }),
    );
  });

  it('expires tasks on lookup and bounds expiration records', () => {
    let now = 0;
    const manager = new TaskManager({ maxTasks: 1, retentionMs: 10, clock: { now: () => now } });
    const first = manager.createTask('first', 'https://a.com', 'job');
    manager.updateTaskState(first.taskId, { newState: 'failed' });
    now = 11;
    expect(manager.getTask(first.taskId)).toBeUndefined();
    expect(manager.wasEvicted(first.taskId)).toBe(true);
    const next = manager.createTask('next', 'https://a.com', 'job');
    manager.updateTaskState(next.taskId, { newState: 'cancelled' });
    now = 22;
    expect(manager.getTask(next.taskId)).toBeUndefined();
    expect(manager.wasEvicted(first.taskId)).toBe(false);
    expect(manager.wasEvicted(next.taskId)).toBe(true);
  });
});

describe('TaskManager context lookups', () => {
  it('looks up the latest non-expired task and scopes active work to the agent', () => {
    let now = 1;
    const manager = new TaskManager({ retentionMs: 10, clock: { now: () => now } });
    const first = manager.createTask('first', 'https://a.com', 'job', 'context');
    manager.updateTaskState(first.taskId, { newState: 'completed' });
    now = 2;
    const active = manager.createTask('second', 'https://b.com', 'job', 'context');
    const update = manager.updateStatusMessage(active.taskId, 'working');
    expect(update?.statusMessage).toBe('working');
    expect(manager.findRunningByContext('context', 'https://a.com')).toBeUndefined();
    expect(manager.findRunningByContext('context')).toEqual(update);
    expect(manager.findLatestByContext('context')).toEqual(update);
    expect(manager.updateStatusMessage(first.taskId, 'late')).toBeUndefined();
    now = 20;
    expect(manager.findLatestByContext('context')).toEqual(update);
  });
});
