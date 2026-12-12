/**
 * Extend the default ResponseProjector with your own result shaping.
 *
 * Use case: your MCP client wants to correlate every tool result with the
 * bridge's logs. The projector below keeps the standard result — the answer
 * in `content` and in `structuredContent.text` — and adds the tool name and
 * the correlation ID to `structuredContent`.
 *
 * Start the sample agent (`examples/sample-agent`), then run:
 *   npx tsx examples/programmatic/custom-projector.ts
 *
 * In your own project, import from `a2a-mcp-skillmap` instead of
 * `../../src/index.js`.
 */

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  createBridge,
  createStdioAdapter,
  DefaultA2ADispatcher,
  DefaultResponseProjector,
  validateConfig,
  type CanonicalResult,
  type ProjectionContext,
  type ResponseProjector,
} from '../../src/index.js';

class CorrelatedProjector implements ResponseProjector {
  private readonly base = new DefaultResponseProjector();

  project(result: CanonicalResult, context: ProjectionContext): CallToolResult {
    // Delegate first so every response mode keeps its standard shape.
    const projected = this.base.project(result, context);
    return {
      ...projected,
      structuredContent: {
        ...projected.structuredContent,
        tool: context.toolName,
        correlationId: context.correlationId,
      },
    };
  }
}

const config = validateConfig({
  agents: [{ url: process.env['A2A_URL'] ?? 'http://127.0.0.1:4003' }],
});

const bridge = createBridge(config, {
  dispatcher: new DefaultA2ADispatcher(),
  projector: new CorrelatedProjector(),
});

await bridge.start();
const stdio = createStdioAdapter(bridge.engine);
await stdio.start();

process.on('SIGINT', async () => {
  await stdio.stop();
  await bridge.stop();
  process.exit(0);
});
