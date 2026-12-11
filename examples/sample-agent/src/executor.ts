/**
 * Agent executor — routes incoming A2A messages to a skill and publishes
 * the right event shape for each reply path:
 *
 *   current_time → immediate `Message` event (fast path, no Task)
 *   run_command  → Task → status(working) → artifact → status(completed)
 *   slow_report  → Task → repeated status(working, streamed progress) →
 *                  artifact → status(completed)
 *
 * Input discovery: the bridge sends a `data` part `{ skillId, args }` for a
 * skill tool call, where `args.message` carries the caller's text. Any other
 * A2A client can send a plain `text` part; the executor then picks the skill
 * from the words in the text.
 */

import { randomUUID } from 'node:crypto';
import { Message, Task, TaskState, type Part } from '@a2a-js/sdk';
import {
  AgentEvent,
  type AgentExecutor,
  type ExecutionEventBus,
  type RequestContext,
} from '@a2a-js/sdk/server';
import { currentTime, runCommand, slowReport, SUPPORTED_COMMANDS, type Command } from './skills.js';

// ---------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------

type Routed =
  | { kind: 'current_time' }
  | { kind: 'run_command'; command: Command }
  | { kind: 'slow_report' }
  | { kind: 'unknown'; reason: string };

const COMMAND_HELP = `run_command needs one of: ${SUPPORTED_COMMANDS.join(', ')}`;

/** Find an allowlisted command named in free text. User text never reaches a shell. */
function findCommand(text: string): Command | undefined {
  const words = text.toLowerCase().split(/[^a-z]+/);
  return SUPPORTED_COMMANDS.find((command) => words.includes(command));
}

function routeText(text: string): Routed {
  const command = findCommand(text);
  if (command) return { kind: 'run_command', command };
  if (/\breport\b/i.test(text)) return { kind: 'slow_report' };
  return { kind: 'current_time' };
}

function routeSkill(skillId: unknown, args: Record<string, unknown>): Routed {
  if (skillId === 'current_time') return { kind: 'current_time' };
  if (skillId === 'slow_report') return { kind: 'slow_report' };
  if (skillId === 'run_command') {
    const requested = [args['command'], args['message']]
      .filter((value): value is string => typeof value === 'string')
      .join(' ');
    const command = findCommand(requested);
    return command ? { kind: 'run_command', command } : { kind: 'unknown', reason: COMMAND_HELP };
  }
  return { kind: 'unknown', reason: `unknown skill ${JSON.stringify(skillId)}` };
}

function routeMessage(message: Message): Routed {
  for (const { content } of message.parts) {
    if (content?.$case === 'data') {
      const data = (content.value ?? {}) as Record<string, unknown>;
      const args = (data['args'] ?? {}) as Record<string, unknown>;
      return routeSkill(data['skillId'], args);
    }
    if (content?.$case === 'text') return routeText(content.value);
  }
  return { kind: 'unknown', reason: 'the message has no text or data part' };
}

// ---------------------------------------------------------------------------
// Event helpers
// ---------------------------------------------------------------------------

function textPart(value: string): Part {
  return { content: { $case: 'text', value }, metadata: undefined, filename: '', mediaType: '' };
}

function agentMessage(taskId: string, contextId: string, text: string): Message {
  return Message.fromJSON({
    messageId: randomUUID(),
    role: 'ROLE_AGENT',
    taskId,
    contextId,
    parts: [{ text }],
  });
}

function statusUpdate(taskId: string, contextId: string, state: TaskState, note?: string) {
  return AgentEvent.statusUpdate({
    taskId,
    contextId,
    metadata: undefined,
    status: {
      state,
      message: note === undefined ? undefined : agentMessage(taskId, contextId, note),
      timestamp: new Date().toISOString(),
    },
  });
}

function textArtifact(taskId: string, contextId: string, name: string, text: string) {
  return AgentEvent.artifactUpdate({
    taskId,
    contextId,
    append: false,
    lastChunk: true,
    metadata: undefined,
    artifact: {
      artifactId: randomUUID(),
      name,
      description: '',
      parts: [textPart(text)],
      metadata: undefined,
      extensions: [],
    },
  });
}

// ---------------------------------------------------------------------------
// Executor
// ---------------------------------------------------------------------------

export class SampleAgentExecutor implements AgentExecutor {
  // Tracks cancelled tasks so execute() stops publishing for them.
  private readonly cancelled = new Set<string>();

  async execute(ctx: RequestContext, bus: ExecutionEventBus): Promise<void> {
    const { taskId, contextId, userMessage } = ctx;
    const routed = routeMessage(userMessage);

    // ---- Fast path: current_time replies immediately with a Message. No Task. ----
    if (routed.kind === 'current_time') {
      bus.publish(AgentEvent.message(agentMessage('', contextId, currentTime())));
      bus.finished();
      return;
    }

    // ---- Unroutable input: also a plain Message, no Task. ----
    if (routed.kind === 'unknown') {
      bus.publish(
        AgentEvent.message(agentMessage('', contextId, `sample-agent: ${routed.reason}`)),
      );
      bus.finished();
      return;
    }

    // ---- Task path: run_command and slow_report. ----
    // The first event of a task run is always the Task itself.
    bus.publish(
      AgentEvent.task(
        ctx.task ??
          Task.fromJSON({
            id: taskId,
            contextId,
            status: { state: 'TASK_STATE_SUBMITTED', timestamp: new Date().toISOString() },
            history: [Message.toJSON(userMessage)],
          }),
      ),
    );

    const { TASK_STATE_WORKING, TASK_STATE_COMPLETED, TASK_STATE_FAILED } = TaskState;
    try {
      if (routed.kind === 'run_command') {
        bus.publish(
          statusUpdate(taskId, contextId, TASK_STATE_WORKING, `running ${routed.command}`),
        );
        const stdout = await runCommand(routed.command);
        if (this.cancelled.has(taskId)) return;
        bus.publish(textArtifact(taskId, contextId, routed.command, stdout));
        bus.publish(statusUpdate(taskId, contextId, TASK_STATE_COMPLETED));
      } else {
        // slow_report — one working update per step, then the report.
        const steps = slowReport();
        while (true) {
          if (this.cancelled.has(taskId)) return;
          const next = await steps.next();
          if (next.done) {
            bus.publish(textArtifact(taskId, contextId, 'report', next.value));
            bus.publish(statusUpdate(taskId, contextId, TASK_STATE_COMPLETED));
            break;
          }
          bus.publish(statusUpdate(taskId, contextId, TASK_STATE_WORKING, next.value));
        }
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      bus.publish(statusUpdate(taskId, contextId, TASK_STATE_FAILED, reason));
    } finally {
      // cancelTask() already closed the bus for a cancelled task.
      if (!this.cancelled.delete(taskId)) bus.finished();
    }
  }

  async cancelTask(taskId: string, bus: ExecutionEventBus): Promise<void> {
    this.cancelled.add(taskId);
    bus.publish(statusUpdate(taskId, '', TaskState.TASK_STATE_CANCELED));
    bus.finished();
  }
}
