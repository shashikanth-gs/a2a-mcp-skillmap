/**
 * Sample A2A agent server — exposes three skills through the official
 * `@a2a-js/sdk` server: A2A 1.0 and 0.3, each over JSON-RPC and HTTP+JSON
 * (REST), plus the well-known agent card.
 *
 * Run: `npm start` (from this directory) — listens on PORT (default 4003).
 */

import express from 'express';
import type { AgentCard, AgentSkill } from '@a2a-js/sdk';
import { DefaultRequestHandler, InMemoryTaskStore } from '@a2a-js/sdk/server';
import {
  agentCardHandler,
  jsonRpcHandler,
  restHandler,
  UserBuilder,
} from '@a2a-js/sdk/server/express';
import { SampleAgentExecutor } from './executor.js';
import { SUPPORTED_COMMANDS } from './skills.js';

const PORT = Number(process.env['PORT'] ?? 4003);
const HOST = process.env['HOST'] ?? '127.0.0.1';
const BASE_URL = `http://${HOST}:${PORT}`;

const PROTOCOL_VERSIONS = ['1.0', '0.3'];
const BINDINGS = [
  { protocolBinding: 'JSONRPC', path: '/a2a/jsonrpc' },
  { protocolBinding: 'HTTP+JSON', path: '/a2a/rest' },
];

function skill(id: string, name: string, description: string, tags: string[]): AgentSkill {
  return {
    id,
    name,
    description,
    tags,
    examples: [],
    inputModes: ['text/plain', 'application/json'],
    outputModes: ['text/plain'],
    securityRequirements: [],
  };
}

const AGENT_CARD: AgentCard = {
  name: 'sample-agent',
  description:
    'Deterministic, no-LLM sample agent exposing time + allowlisted shell commands over A2A.',
  version: '1.0.0',
  // One interface per protocol version and binding. Clients pick the first one they support.
  supportedInterfaces: PROTOCOL_VERSIONS.flatMap((protocolVersion) =>
    BINDINGS.map(({ protocolBinding, path }) => ({
      url: BASE_URL + path,
      protocolBinding,
      protocolVersion,
      tenant: '',
    })),
  ),
  provider: undefined,
  documentationUrl: undefined,
  capabilities: {
    streaming: true,
    pushNotifications: false,
    extensions: [],
    extendedAgentCard: false,
  },
  securitySchemes: {},
  securityRequirements: [],
  defaultInputModes: ['text/plain', 'application/json'],
  defaultOutputModes: ['text/plain'],
  skills: [
    skill(
      'current_time',
      'Current time',
      'Returns the server-side current date and time as an ISO-8601 string.',
      ['time', 'fast'],
    ),
    skill(
      'run_command',
      'Run command',
      `Run one allowlisted read-only command and return stdout. Name the command in the message. Allowed: ${SUPPORTED_COMMANDS.join(', ')}.`,
      ['shell', 'task'],
    ),
    skill(
      'slow_report',
      'Slow report',
      'Streaming task that gathers user + host + timestamp, emitting working-state updates as it progresses.',
      ['streaming', 'task', 'slow'],
    ),
  ],
  signatures: [],
  iconUrl: undefined,
};

const requestHandler = new DefaultRequestHandler(
  AGENT_CARD,
  new InMemoryTaskStore(),
  new SampleAgentExecutor(),
);
// `legacyCompat` makes each handler also answer A2A 0.3 requests and serve the 0.3 card shape.
const legacyCompat = { enabled: true };
const handlerOptions = { requestHandler, userBuilder: UserBuilder.noAuthentication, legacyCompat };

const app = express();
app.use(express.json());

app.use(
  '/.well-known/agent-card.json',
  agentCardHandler({ agentCardProvider: async () => AGENT_CARD, legacyCompat }),
);
app.use('/a2a/jsonrpc', jsonRpcHandler(handlerOptions));
app.use('/a2a/rest', restHandler(handlerOptions));

app.get('/health', (_req, res) => {
  res.json({ ok: true, agent: AGENT_CARD.name, version: AGENT_CARD.version });
});

app.listen(PORT, HOST, () => {
  console.log(`sample-agent listening on ${BASE_URL}`);
  console.log(`  agent card:   ${BASE_URL}/.well-known/agent-card.json`);
  console.log(`  JSON-RPC:     ${BASE_URL}/a2a/jsonrpc`);
  console.log(`  REST:         ${BASE_URL}/a2a/rest`);
  console.log(`  health:       ${BASE_URL}/health`);
  console.log(`  skills:       ${AGENT_CARD.skills.map((s) => s.id).join(', ')}`);
});
