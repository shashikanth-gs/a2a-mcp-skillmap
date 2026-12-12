#!/usr/bin/env node
/**
 * Generates docs/config-reference.md from the real configuration schema.
 *
 *   node scripts/config-reference.mjs           # write docs/config-reference.md
 *   node scripts/config-reference.mjs --check   # fail if the page is out of date
 *
 * Keys, types, limits and schema defaults come from the built Zod schema
 * (dist/config/schema.js, through `z.toJSONSchema`). CLI flags come from the built CLI
 * (dist/cli/index.js `buildProgram`). The script needs the build: run `npm run build` first
 * (`npm run docs:generate` and `npm run check:claims` do).
 *
 * The descriptions below are the only hand-written part. The script fails when a schema key has
 * no description, when a description names a key, flag or environment variable that does not
 * exist, or when a flag or `A2A_MCP_*` variable of the code is missing here.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = 'docs/config-reference.md';

/**
 * key -> description. `default` is the default the code applies when the schema itself carries
 * none (the place is named in the comment next to it). `flag` and `env` are checked against the code.
 */
const KEYS = {
  'agents[].url': {
    flag: '--a2a-url',
    env: 'A2A_MCP_AGENTS',
    text: 'Required. Base URL of the A2A agent, or the URL of its agent card (a path ending in `.json`, `.yaml` or `.yml`). HTTP or HTTPS, without user name or password. The flag is repeatable; the variable takes a comma-separated list. Either one replaces the whole `agents` list of a config file.',
  },
  'agents[].name': {
    default: 'derived from the agent card name',
    text: 'Alias used as the tool-name prefix: `{name}__{skillId}`. Unique across agents.',
  },
  'agents[].auth.mode': {
    default: '`"none"`', // the schema default of `agents[].auth`
    text: 'Credential sent to this agent: `none`, `bearer` (`Authorization: Bearer <token>`) or `api_key` (the token in `headerName`).',
  },
  'agents[].auth.token': {
    text: 'The bearer token or API key. Required for `bearer` and `api_key`. Use `${ENV}` to read it from the environment.',
  },
  'agents[].auth.headerName': {
    default: '`"X-API-Key"`', // src/auth/outbound/index.ts
    text: 'Header that carries the key in `api_key` mode.',
  },
  'agents[].headers': {
    text: 'Extra request headers for this agent, for example a gateway key or a tenant. Sent on the card fetch and on every call, only to the origin of `url`. `Host`, `Content-Length`, `Content-Type`, `Connection`, `Transfer-Encoding`, `Upgrade` and `A2A-Version` are reserved.',
  },
  'agents[].allowedHosts': {
    text: 'Other `host` or `host:port` values the agent card may point its interfaces or redirects at. Credentials and `headers` are not sent there. `host` and `host:443` name the same HTTPS endpoint.',
  },
  'agents[].transport': {
    default: '`"json-rpc"`', // src/a2a/dispatcher.ts createClient
    text: 'Preferred A2A binding when the card offers both: `json-rpc` or `rest` (HTTP+JSON).',
  },
  'agents[].protocolVersion': {
    default: '1.0 first, then 0.3', // src/a2a/agent-resolver.ts defaultAgentCardFetcher
    text: 'Pins the A2A version used with this agent. Without it the bridge asks for a 1.0 card and falls back to 0.3 when the agent refuses the 1.0 request.',
  },
  'agents[].blockPrivateNetworks': {
    default: '`false`',
    text: 'When `true`, the agent host must resolve to public IP addresses; loopback, private and link-local addresses are refused at connect time.',
  },
  'agents[].cardTimeoutMs': {
    default: '`10000`', // src/a2a/agent-fetch.ts
    text: 'Time limit for one agent-card request.',
  },
  'agents[].requestTimeoutMs': {
    default: '`60000`', // src/a2a/agent-fetch.ts
    text: 'Time limit for one A2A HTTP request. For an event stream it applies until the response starts. A task may run longer than this.',
  },
  requireAllAgents: {
    flag: '--require-all',
    default: '`false`',
    text: 'When `true`, start-up fails unless every agent card resolves. By default the bridge starts with the agents it reached and keeps retrying the others.',
  },
  cardRefreshMs: {
    flag: '--card-refresh-ms',
    default: '`0` (off)', // src/core/engine.ts
    text: 'How often the cards of reachable agents are read again (conditional request with `If-None-Match`). `0` turns the refresh off. Agents that were unreachable at start-up are retried either way.',
  },
  'retry.maxAttempts': {
    env: 'A2A_MCP_RETRY_MAX_ATTEMPTS',
    text: 'Attempts to fetch each agent card at start-up.',
  },
  'retry.initialDelayMs': {
    env: 'A2A_MCP_RETRY_INITIAL_DELAY_MS',
    text: 'Wait before the second attempt. It doubles for each further attempt.',
  },
  transport: {
    flag: '--transport',
    env: 'A2A_MCP_TRANSPORT',
    text: 'MCP transport: `stdio`, or `http` for Streamable HTTP at `/mcp`.',
  },
  'http.port': {
    flag: '--port',
    env: 'A2A_MCP_PORT',
    text: 'Port of the HTTP listener.',
  },
  'http.host': {
    flag: '--host',
    env: 'A2A_MCP_HOST',
    default: '`"127.0.0.1"`', // src/mcp/http-server.ts
    text: 'Bind address. Any address other than `localhost`, `127.0.0.1` or `::1` requires `http.inboundAuth`.',
  },
  'http.allowedHosts': {
    text: 'Extra `Host` header values to accept, with the port when there is one (for example the public name of a reverse proxy). Loopback names on the listening port are always accepted.',
  },
  'http.allowedOrigins': {
    text: 'Browser origins allowed to call the endpoint. A request without an `Origin` header is not affected.',
  },
  'http.stateful': {
    default: '`false`',
    text: 'Keep MCP sessions (`Mcp-Session-Id`). Needed for `tools/list_changed` notifications and for `approvals: "elicit"` over HTTP. Up to 256 sessions; an idle session ends after 30 minutes.',
  },
  'http.inboundAuth.mode': {
    env: 'A2A_MCP_INBOUND_AUTH_MODE',
    text: 'Credential an MCP client must send over HTTP: `none`, `bearer` or `api_key`.',
  },
  'http.inboundAuth.token': {
    env: 'A2A_MCP_INBOUND_AUTH_TOKEN',
    text: 'The expected token or key. Required for `bearer` and `api_key`.',
  },
  'http.inboundAuth.headerName': {
    env: 'A2A_MCP_INBOUND_AUTH_HEADER',
    default: '`"X-API-Key"`', // src/auth/inbound/index.ts
    text: 'Header that carries the key in `api_key` mode.',
  },
  responseMode: {
    flag: '--response-mode',
    env: 'A2A_MCP_RESPONSE_MODE',
    text: 'How much detail travels next to the answer. See [Tool results](tool-results.md).',
  },
  fallbackTool: {
    flag: '--fallback-tool',
    env: 'A2A_MCP_FALLBACK_TOOL',
    text: '`message` gives an agent whose card lists no skills one `{prefix}__message` tool. `none` gives it no tool.',
  },
  approvals: {
    flag: '--approvals',
    env: 'A2A_MCP_APPROVALS',
    text: 'How a request for input from an agent reaches a person. `tool-result`: as the tool result, for the calling model to handle. `elicit`: through an MCP elicitation form when the client declares that capability and the call is still open (stdio or `http.stateful`); in every other case as the tool result. The bridge never answers on its own. See [When an agent asks for input](task-workflow.md#when-an-agent-asks-for-input).',
  },
  syncBudgetMs: {
    flag: '--sync-budget-ms',
    env: 'A2A_MCP_SYNC_BUDGET_MS',
    text: 'How long a tool call waits for the agent before it returns a task handle. `0` waits without limit.',
  },
  taskRetentionMs: {
    flag: '--task-retention-ms',
    env: 'A2A_MCP_TASK_RETENTION_MS',
    text: 'How long a finished, failed or cancelled task stays readable.',
  },
  maxTasks: {
    flag: '--max-tasks',
    default: '`1000`', // src/core/task-manager.ts
    text: 'Most tasks tracked at once. The oldest finished tasks make room for new ones; when every slot holds a running or waiting task, a new one is refused with `TASK_CAPACITY_EXCEEDED`.',
  },
  'logging.level': {
    flag: '--log-level',
    env: 'A2A_MCP_LOG_LEVEL',
    text: 'Level of the JSON log on stderr.',
  },
  'propagation.forwardTraceContext': {
    env: 'A2A_MCP_TRACE_FORWARDING',
    text: "Forward the caller's W3C `traceparent` and `tracestate` in the HTTP headers of the A2A request. The variable accepts `true`, `1`, `on`, `false`, `0`, `off`.",
  },
  'propagation.parentAgentId': {
    env: 'A2A_MCP_PARENT_AGENT_ID',
    text: 'When set, sent as the A2A `Message.metadata` entry `parent_agent_id`. An A2A server may ignore it.',
  },
  'propagation.propagatedMetadata': {
    text: 'When set, sent as the A2A `Message.metadata` entry `propagated_metadata`. At most 64 keys and 8 KB; values of keys that look like secrets are replaced. An A2A server may ignore it.',
  },
};

const SECTIONS = [
  ['Agents', 'One entry per A2A agent. At least one is required.', ['agents[]']],
  [
    'Start-up and discovery',
    'See [Start-up and discovery](operator-guide.md#start-up-and-discovery).',
    ['requireAllAgents', 'cardRefreshMs', 'retry'],
  ],
  ['MCP transport', 'The `http` keys apply when `transport` is `http`.', ['transport', 'http']],
  [
    'Results and tasks',
    'See [Tool results](tool-results.md) and [Tasks](task-workflow.md).',
    ['responseMode', 'fallbackTool', 'approvals', 'syncBudgetMs', 'taskRetentionMs', 'maxTasks'],
  ],
  ['Logging', 'Logs are JSON lines on stderr.', ['logging']],
  [
    'Trace context and caller metadata',
    'See [Trace context](operator-guide.md#trace-context).',
    ['propagation'],
  ],
];

/** Complete examples. Both are validated against the schema every time this script runs. */
const EXAMPLES = [
  ['Smallest configuration', { agents: [{ url: 'https://agent.example.com' }] }],
  [
    'Two agents over stdio, one with a token from the environment',
    {
      agents: [
        { name: 'research', url: 'https://research.example.com' },
        {
          name: 'billing',
          url: 'https://billing.example.com',
          auth: { mode: 'bearer', token: '${BILLING_AGENT_TOKEN}' },
          requestTimeoutMs: 120000,
        },
      ],
      syncBudgetMs: 20000,
      cardRefreshMs: 300000,
    },
  ],
  [
    'Streamable HTTP behind a reverse proxy, with sessions',
    {
      agents: [{ name: 'research', url: 'https://research.example.com' }],
      transport: 'http',
      http: {
        port: 3000,
        stateful: true,
        allowedHosts: ['bridge.example.com'],
        inboundAuth: { mode: 'bearer', token: '${MCP_BRIDGE_TOKEN}' },
      },
    },
  ],
];

const code = (value) => `\`${String(value).replaceAll('|', '\\|')}\``;

function typeOf(node) {
  if (node.enum) return node.enum.map((value) => code(JSON.stringify(value))).join(', ');
  if (node.type === 'array') return `array of ${typeOf(node.items ?? {})}`;
  if (node.type === 'integer' || node.type === 'number') {
    const { minimum: min, maximum: max } = node;
    const range =
      min !== undefined && max !== undefined && max < 2_147_483_647
        ? `, ${min} to ${max}`
        : min !== undefined
          ? `, ${min} or more`
          : node.exclusiveMinimum !== undefined
            ? `, more than ${node.exclusiveMinimum}`
            : '';
    return `${node.type}${range}`;
  }
  if (node.type === 'string') {
    if (node.pattern) return `string matching ${code(node.pattern)}`;
    if (node.format === 'uri') return 'URL';
    return 'string';
  }
  if (node.type === 'object') {
    const values = node.additionalProperties;
    return values && values.type ? `object of ${values.type} values` : 'object';
  }
  return node.type ?? 'any';
}

/** Flatten the JSON Schema into `{ key, node }` leaves. */
function leaves(node, prefix = '') {
  if (node.type === 'array' && node.items?.type === 'object' && node.items.properties) {
    return leaves(node.items, `${prefix}[]`);
  }
  if (node.type === 'object' && node.properties) {
    return Object.entries(node.properties).flatMap(([name, child]) =>
      leaves(child, prefix ? `${prefix}.${name}` : name),
    );
  }
  return [{ key: prefix, node }];
}

async function build() {
  const schemaFile = join(ROOT, 'dist/config/schema.js');
  const cliFile = join(ROOT, 'dist/cli/index.js');
  if (!existsSync(schemaFile) || !existsSync(cliFile)) {
    throw new Error('dist/ is missing: run `npm run build` first');
  }
  const { BridgeConfigSchema, validateConfig } = await import(pathToFileURL(schemaFile).href);
  const { buildProgram } = await import(pathToFileURL(cliFile).href);
  const { z } = await import('zod');
  const schema = z.toJSONSchema(BridgeConfigSchema, { io: 'input', unrepresentable: 'any' });
  const all = leaves(schema);

  const problems = [];
  const known = new Set(all.map(({ key }) => key));
  for (const { key } of all) if (!KEYS[key]) problems.push(`schema key ${key} has no description`);
  for (const key of Object.keys(KEYS)) {
    if (!known.has(key)) problems.push(`description for ${key}, which is not in the schema`);
  }
  const flags = new Map(buildProgram().options.map((option) => [option.long, option.flags]));
  const usedFlags = new Set(Object.values(KEYS).flatMap(({ flag }) => (flag ? [flag] : [])));
  for (const flag of usedFlags) if (!flags.has(flag)) problems.push(`unknown CLI flag ${flag}`);
  for (const flag of flags.keys()) {
    if (flag !== '--config' && !usedFlags.has(flag))
      problems.push(`CLI flag ${flag} is not listed`);
  }
  const loader = readFileSync(join(ROOT, 'dist/config/loader.js'), 'utf8');
  const codeEnv = new Set(loader.match(/A2A_MCP_[A-Z_]+/g));
  const usedEnv = new Set(Object.values(KEYS).flatMap(({ env }) => (env ? [env] : [])));
  for (const env of usedEnv) if (!codeEnv.has(env)) problems.push(`unknown variable ${env}`);
  for (const env of codeEnv) if (!usedEnv.has(env)) problems.push(`variable ${env} is not listed`);
  for (const [title, example] of EXAMPLES) {
    try {
      validateConfig(example);
    } catch (error) {
      problems.push(`example "${title}" does not validate: ${error.message}`);
    }
  }
  if (problems.length > 0) throw new Error(`config-reference:\n  ${problems.join('\n  ')}`);

  const row = ({ key, node }) => {
    const doc = KEYS[key];
    const fallback = node.default !== undefined ? code(JSON.stringify(node.default)) : '';
    const cli = doc.flag ? code(flags.get(doc.flag)) : '';
    return `| ${code(key)} | ${typeOf(node)} | ${doc.default ?? fallback} | ${cli} | ${doc.env ? code(doc.env) : ''} | ${doc.text} |`;
  };
  const sections = SECTIONS.map(([title, intro, roots]) => {
    const rows = all.filter(({ key }) =>
      roots.some((root) => key === root || key.startsWith(`${root}.`)),
    );
    return `## ${title}\n\n${intro}\n\n| Key | Type | Default | CLI flag | Environment variable | Meaning |\n| --- | --- | --- | --- | --- | --- |\n${rows.map(row).join('\n')}`;
  });
  const placed = new Set(
    SECTIONS.flatMap(([, , roots]) =>
      all
        .filter(({ key }) => roots.some((root) => key === root || key.startsWith(`${root}.`)))
        .map(({ key }) => key),
    ),
  );
  const orphan = all.filter(({ key }) => !placed.has(key));
  if (orphan.length > 0) {
    throw new Error(`config-reference: no section for ${orphan.map(({ key }) => key).join(', ')}`);
  }

  const examples = EXAMPLES.map(
    ([title, example]) => `### ${title}\n\n\`\`\`json\n${JSON.stringify(example, null, 2)}\n\`\`\``,
  );

  return `<!-- Generated by scripts/config-reference.mjs from dist/config/schema.js. Do not edit by hand: run \`npm run docs:generate\`. -->

# Configuration reference

Every setting of \`a2a-mcp-skillmap\`, generated from the configuration schema of this version.

A setting can come from three places. The higher one wins:

1. a CLI flag,
2. an environment variable,
3. the JSON file named by \`--config <path>\`.

String values in the JSON file may contain \`\${NAME}\` or \`\${NAME:-default}\`. They are replaced from the environment when the bridge starts; an unset variable without a default stops start-up with exit code 2. Write \`$\${\` for a literal \`\${\` in a value. Tokens and keys have no CLI flag: put them in the environment.

A key with an empty "Default" cell has no default and may be left out.

${sections.join('\n\n')}

## Examples

Each example is checked against the schema when this page is generated. More files are in [\`examples/configs\`](../examples/configs/).

${examples.join('\n\n')}

## Related

- [CLI reference](cli-reference.md): flags, environment variables and exit codes.
- [Operator guide](operator-guide.md): what the settings do in operation.
- [Security](security.md): credentials and network policy.
`;
}

const prettier = await import('prettier');
const options = (await prettier.resolveConfig(join(ROOT, OUT))) ?? {};
const next = await prettier.format(await build(), { ...options, filepath: join(ROOT, OUT) });

if (process.argv.includes('--check')) {
  const current = existsSync(join(ROOT, OUT))
    ? readFileSync(join(ROOT, OUT), 'utf8').replace(/\r\n/g, '\n')
    : '';
  if (current !== next) {
    console.error(`config-reference: ${OUT} is out of date. Run: npm run docs:generate`);
    process.exit(1);
  }
  console.log(`config-reference: ${OUT} is up to date`);
} else {
  writeFileSync(join(ROOT, OUT), next);
  console.log(`config-reference: ${OUT} written`);
}
