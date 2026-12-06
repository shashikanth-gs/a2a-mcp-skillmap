/**
 * Observability: a structured pino logger with credential redaction,
 * per-request correlation IDs, caller attribution on outgoing A2A messages,
 * and (optionally) OpenTelemetry client spans.
 *
 * Start the sample agent (`examples/sample-agent`), then run:
 *   npx tsx examples/programmatic/observability.ts
 *
 * Logs are JSON lines on stderr; stdout carries the MCP stdio protocol. In
 * your own project, import from `a2a-mcp-skillmap` instead of
 * `../../src/index.js`.
 */

import {
  createBridge,
  createLogger,
  createStdioAdapter,
  DefaultA2ADispatcher,
  redactConfig,
  validateConfig,
  withCorrelation,
} from '../../src/index.js';

const config = validateConfig({
  agents: [{ url: process.env['A2A_URL'] ?? 'http://127.0.0.1:4003' }],
  logging: { level: 'debug' },
});

// 1. Structured logger. It writes to stderr and redacts credentials: the
//    `token` below is logged as "[REDACTED]".
const logger = createLogger({ level: config.logging.level });
logger.info({ auth: { mode: 'bearer', token: 'not-logged' } }, 'redaction demo');

// `redactConfig` gives a copy of the configuration that is safe to log.
logger.info({ config: redactConfig(config) }, 'starting a2a-mcp-skillmap');

// 2. A child logger bound to a correlation ID: every line it writes carries
//    `correlationId`. The bridge does the same for each tool invocation.
const startup = withCorrelation(logger, 'startup');

// 3. OpenTelemetry (optional peer dependency). With `@opentelemetry/api`
//    installed and an SDK registered, add these two lines to get one CLIENT
//    span per delegated A2A call, whose context is forwarded to the agent in
//    the W3C `traceparent` header:
//
//      import { trace } from '@opentelemetry/api';
//      setOtelTracer(trace.getTracer('a2a-mcp-skillmap'));   // from 'a2a-mcp-skillmap'

const bridge = createBridge(config, {
  // The dispatcher logs each outgoing A2A message at debug level. With
  // `propagation.parentAgentId` it also names the caller in the A2A message
  // metadata (`parent_agent_id`), so the agent can attribute the request.
  dispatcher: new DefaultA2ADispatcher({
    logger,
    propagation: { forwardTraceContext: true, parentAgentId: 'observability-example' },
  }),
});

await bridge.start();
startup.info({ tools: bridge.engine.listTools().map((tool) => tool.name) }, 'bridge ready');

const stdio = createStdioAdapter(bridge.engine);
await stdio.start();

process.on('SIGINT', async () => {
  await stdio.stop();
  await bridge.stop();
  process.exit(0);
});
