/**
 * Swap the default MemoryTaskStore for your own backend.
 *
 * The store below keeps tasks in memory and writes every change to a JSON
 * file, which keeps the example self-contained. It shows the five methods a
 * `TaskStore` implements; in production, back them with Redis, SQLite, or
 * whatever durable store your deployment already runs.
 *
 * Start the sample agent (`examples/sample-agent`), then run:
 *   npx tsx examples/programmatic/custom-storage.ts
 *
 * `TASKS_FILE` sets the file (default `./tasks.json`). The sync budget is
 * 300 ms here, so `sample-agent__slow_report` returns a task handle and the
 * task appears in the file. A bridge restarted with the same file answers
 * `task_status` for a task that completed before the restart.
 *
 * In your own project, import from `a2a-mcp-skillmap` instead of
 * `../../src/index.js`.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import {
  createBridge,
  createStdioAdapter,
  DefaultA2ADispatcher,
  validateConfig,
  type BridgeTask,
  type TaskFilter,
  type TaskStore,
} from '../../src/index.js';

/** File-backed TaskStore. Every method is synchronous, as the interface requires. */
class FileTaskStore implements TaskStore {
  private readonly tasks = new Map<string, BridgeTask>();

  constructor(private readonly path: string) {
    if (existsSync(path)) {
      const saved = JSON.parse(readFileSync(path, 'utf-8')) as BridgeTask[];
      for (const task of saved) this.tasks.set(task.taskId, task);
    }
  }

  private persist(): void {
    writeFileSync(this.path, JSON.stringify([...this.tasks.values()], null, 2));
  }

  put(task: BridgeTask): void {
    this.tasks.set(task.taskId, task);
    this.persist();
  }

  get(taskId: string): BridgeTask | undefined {
    return this.tasks.get(taskId);
  }

  update(task: BridgeTask): void {
    if (!this.tasks.has(task.taskId)) {
      throw new Error(`Task ${task.taskId} does not exist`);
    }
    this.tasks.set(task.taskId, task);
    this.persist();
  }

  delete(taskId: string): void {
    this.tasks.delete(taskId);
    this.persist();
  }

  list(filter?: TaskFilter): BridgeTask[] {
    const all = [...this.tasks.values()];
    if (!filter) return all;
    return all.filter((task) => {
      if (filter.state !== undefined && task.state !== filter.state) return false;
      if (filter.agentUrl !== undefined && task.agentUrl !== filter.agentUrl) return false;
      if (filter.skillId !== undefined && task.skillId !== filter.skillId) return false;
      return true;
    });
  }
}

const config = validateConfig({
  agents: [{ url: process.env['A2A_URL'] ?? 'http://127.0.0.1:4003' }],
  syncBudgetMs: 300,
});

const bridge = createBridge(config, {
  dispatcher: new DefaultA2ADispatcher(),
  taskStore: new FileTaskStore(process.env['TASKS_FILE'] ?? './tasks.json'),
});

await bridge.start();
const stdio = createStdioAdapter(bridge.engine);
await stdio.start();

process.on('SIGINT', async () => {
  await stdio.stop();
  await bridge.stop();
  process.exit(0);
});
