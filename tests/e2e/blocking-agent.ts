import { once } from 'node:events';
import { createServer } from 'node:http';

/**
 * A minimal A2A 0.3 JSON-RPC agent that does not stream and answers
 * `message/send` only when the task is done, whatever the client asked for.
 * It reports when the client drops the request.
 */
export async function startBlockingAgent(durationMs: number) {
  const events: string[] = [];
  let url = '';
  const server = createServer((request, response) => {
    if (request.url?.includes('/.well-known/')) {
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          name: 'Blocking Agent',
          description: 'Answers when the work is done',
          version: '1.0.0',
          protocolVersion: '0.3.0',
          url: url + '/rpc',
          preferredTransport: 'JSONRPC',
          capabilities: { streaming: false },
          defaultInputModes: ['text/plain'],
          defaultOutputModes: ['text/plain'],
          skills: [{ id: 'work', name: 'Work', description: 'Do the work', tags: [] }],
        }),
      );
      return;
    }
    let body = '';
    request.setEncoding('utf8').on('data', (chunk: string) => (body += chunk));
    request.on('end', () => {
      const call = JSON.parse(body) as { id: number; method: string };
      events.push(call.method);
      const timer = setTimeout(() => {
        events.push('answered');
        response.writeHead(200, { 'Content-Type': 'application/json' }).end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: call.id,
            result: {
              kind: 'task',
              id: 'task-1',
              contextId: 'context-1',
              status: { state: 'completed' },
              artifacts: [{ artifactId: 'a', parts: [{ kind: 'text', text: 'blocking done' }] }],
            },
          }),
        );
      }, durationMs);
      response.once('close', () => {
        if (response.writableFinished) return;
        clearTimeout(timer);
        events.push('client dropped the request');
      });
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No TCP address');
  url = 'http://127.0.0.1:' + address.port;
  return {
    url,
    events,
    stop: async () => {
      const stopped = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await stopped;
    },
  };
}
