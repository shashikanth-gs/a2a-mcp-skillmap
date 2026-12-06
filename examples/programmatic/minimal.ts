/**
 * Minimal programmatic bridge — stdio transport, one agent, no auth.
 *
 * Start the sample agent (`examples/sample-agent`), then run:
 *   npx tsx examples/programmatic/minimal.ts
 *
 * `A2A_URL` selects another agent. In your own project, import from
 * `a2a-mcp-skillmap` instead of `../../src/index.js`.
 */

import {
  createBridge,
  createStdioAdapter,
  DefaultA2ADispatcher,
  validateConfig,
} from '../../src/index.js';

// `validateConfig` checks the input and fills in every default, so only the
// agent list is required.
const config = validateConfig({
  agents: [{ url: process.env['A2A_URL'] ?? 'http://127.0.0.1:4003' }],
});

const bridge = createBridge(config, {
  dispatcher: new DefaultA2ADispatcher(),
});

// Fetches each agent card and builds the MCP tool list.
await bridge.start();

const stdio = createStdioAdapter(bridge.engine);
await stdio.start();

// Graceful shutdown on Ctrl-C.
process.on('SIGINT', async () => {
  await stdio.stop();
  await bridge.stop();
  process.exit(0);
});
