/**
 * HTTP transport with inbound bearer auth + per-agent outbound auth.
 *
 * Start the sample agent (`examples/sample-agent`), then run:
 *   INBOUND_TOKEN=my-mcp-secret npx tsx examples/programmatic/http-auth.ts
 *
 * MCP clients then call `POST http://127.0.0.1:3000/mcp` with
 * `Authorization: Bearer my-mcp-secret`. Environment:
 *   INBOUND_TOKEN  required — the token MCP clients must present
 *   AGENT_TOKEN    optional — bearer token the bridge sends to the agent
 *   A2A_URL        agent URL (default: the sample agent)
 *   PORT           listen port (default 3000)
 *
 * In your own project, import from `a2a-mcp-skillmap` instead of
 * `../../src/index.js`.
 */

import {
  createBridge,
  createHttpAdapter,
  createInboundAuth,
  DefaultA2ADispatcher,
  validateConfig,
} from '../../src/index.js';

const inboundToken = process.env['INBOUND_TOKEN'];
if (!inboundToken) {
  console.error('Set INBOUND_TOKEN to the bearer token MCP clients must present.');
  process.exit(2);
}
const agentToken = process.env['AGENT_TOKEN'];

const config = validateConfig({
  agents: [
    {
      url: process.env['A2A_URL'] ?? 'http://127.0.0.1:4003',
      // Outbound auth is per agent: the bridge adds `Authorization: Bearer …`
      // to every request it sends to this agent, including the card fetch.
      auth: agentToken ? { mode: 'bearer', token: agentToken } : { mode: 'none' },
    },
  ],
  transport: 'http',
  http: {
    port: Number(process.env['PORT'] ?? 3000),
    inboundAuth: { mode: 'bearer', token: inboundToken },
  },
});
const http = config.http!;

const bridge = createBridge(config, {
  dispatcher: new DefaultA2ADispatcher(),
});
await bridge.start();

// The adapter binds to 127.0.0.1 unless `host` is set. Binding to any other
// address requires inbound auth; the adapter refuses to start without it.
const adapter = createHttpAdapter(bridge.engine, {
  port: http.port,
  inboundAuth: createInboundAuth(http.inboundAuth),
});
await adapter.start();

console.error(`Bridge listening on http://127.0.0.1:${adapter.actualPort}/mcp`);

process.on('SIGINT', async () => {
  await adapter.stop();
  await bridge.stop();
  process.exit(0);
});
