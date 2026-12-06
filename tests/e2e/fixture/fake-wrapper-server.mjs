import { createProviderServer } from '@a2a-wrapper/core';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

const options = JSON.parse(process.argv[2]);
const card = {
  name: 'Fake Coding Agent',
  description: 'Keyless test agent',
  version: '1.0.0',
  skills: [
    { id: 'code', name: 'Code', description: 'Write code', tags: [] },
    { id: 'review', name: 'Review', description: 'Review code', tags: [] },
  ],
};

const provider = {
  info() {
    return {
      id: 'fake',
      displayName: 'Fake',
      inputModes: ['text/plain'],
      outputModes: ['text/plain'],
    };
  },
  async initialize() {},
  async shutdown() {},
  async run(req, run) {
    const text = req.input.map((part) => part.text ?? JSON.stringify(part.data ?? '')).join(' ');
    const record = { taskId: run.taskId, contextId: run.contextId, text };
    process.send({ type: 'run', ...record });

    if (text.includes('slow')) {
      for (let step = 1; step <= 20; step++) {
        if (run.signal.aborted) {
          process.send({ type: 'aborted', ...record });
          return;
        }
        run.progress('step ' + step + '/20');
        await delay(100);
      }
      run.complete({ text: 'slow done' });
      return;
    }

    if (text.includes('approve')) {
      const reply = await run.ask({
        kind: 'permission',
        title: 'Allow updating the fixture?',
        subject: { tool: 'fixture', operation: 'update', risk: 'medium' },
        options: [
          { id: 'once', label: 'Allow once', kind: 'allow_once' },
          { id: 'no', label: 'Reject', kind: 'reject_once' },
        ],
      });
      run.complete({ text: 'approval outcome: ' + JSON.stringify(reply) });
      return;
    }

    run.complete({ text: 'echo: ' + text });
  },
};

const handle = await createProviderServer(
  {
    agentCard: card,
    server: { port: options.port ?? 0, hostname: '127.0.0.1', advertiseHost: '127.0.0.1' },
  },
  provider,
  {
    registry: {
      interactionPolicy: { mode: options.mode, timeoutMs: options.interactionTimeoutMs },
    },
  },
);
if (!handle.server.listening) await once(handle.server, 'listening');

process.on('disconnect', async () => {
  await handle.shutdown();
});
process.send({ type: 'ready', port: handle.server.address().port });
