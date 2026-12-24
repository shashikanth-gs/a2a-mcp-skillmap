# API reference

Two interfaces are described here: the MCP tools that every client sees, and the Node.js API for programs that embed the bridge. Both are part of the 1.0 contract.

## MCP tools

### Skill tools

One tool per skill, named `{prefix}__{skillId}` (see [Tool names](../README.md#tool-names)). The description is the skill's description from the agent card.

| The skill on the card                 | Tool input                                                                      |
| ------------------------------------- | ------------------------------------------------------------------------------- |
| Has no `inputSchema`                  | `{ "message": string, "sessionId"?: string }`                                   |
| Has an `inputSchema` of type `object` | The properties of that schema, plus `"sessionId"?: string`                      |
| Has an `inputSchema` of another type  | `{ "args": <a value of that type>, "sessionId"?: string }`                      |
| The agent lists no skills             | One tool `{prefix}__message` with `{ "message": string, "sessionId"?: string }` |

`sessionId` is never sent to the agent as an argument; it selects the conversation. See [Continue a conversation](task-workflow.md#continue-a-conversation).

### Task tools

Always registered, whatever the agents are.

| Tool          | Input                                                                            | Purpose                                                                                                                               |
| ------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `task_status` | `{ "taskId": string }`                                                           | State and latest status line of a task                                                                                                |
| `task_result` | `{ "taskId": string }`                                                           | The answer of a task, or its current state                                                                                            |
| `task_cancel` | `{ "taskId": string }`                                                           | Cancel a running or waiting task                                                                                                      |
| `task_reply`  | `{ "taskId": string, "requestId": string, "message"?: string, "data"?: object }` | Answer the question of a task in `input-required`. `requestId` comes from the result that asked; at least one of `message` and `data` |

Behaviour is described in [Tasks](task-workflow.md); the result of every tool in [Tool results](tool-results.md). The four task tools declare an `outputSchema`; skill tools do not ([why](tool-results.md#outputschema)).

### Server instructions

The `initialize` result carries `instructions` for the calling model: how to continue a session, how to read a running task, and what to do when an agent asks for input. The text is quoted in [What the calling model is told](task-workflow.md#what-the-calling-model-is-told).

### What is sent to the agent

Every call becomes one A2A message with the role `user`, a new `messageId`, and the `contextId` of the session.

| Case                                                                                                            | Parts of the message                                                            |
| --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| The skill has no `inputSchema` and accepts text (its input modes are absent, or include `text` or `text/plain`) | One text part: the `message` argument                                           |
| The `{prefix}__message` tool                                                                                    | One text part: the `message` argument                                           |
| Any other skill                                                                                                 | One data part: `{ "skillId": "<skill id>", "args": { ...the tool arguments } }` |
| `task_reply`                                                                                                    | A text part for `message` and a data part for `data`, on the same task          |

Two of these points are conventions of skillmap and not part of the A2A specification:

- **The `{ skillId, args }` data part.** A2A does not define how a client names the skill it wants or passes typed arguments. Skillmap sends this data part for skills that take structured input; an agent needs to understand it to use the arguments. A skill without an `inputSchema` that accepts text receives plain text, also when it lists other input modes next to it, as LangGraph does.
- **`inputSchema` on a card skill.** The A2A `AgentSkill` has no field for an input schema. When a card skill carries an `inputSchema` (a JSON Schema object) anyway, skillmap uses it as the tool's input schema. The supported subset is `type` (`string`, `number`, `integer`, `boolean`, `null`, `object`, `array`), `properties`, `required`, `items` as one schema, `enum`, and boolean `additionalProperties`. A skill whose schema uses another construct is left out.

## Node.js API

```bash
npm install a2a-mcp-skillmap
```

The package is ESM and ships TypeScript types. Everything is exported from the package root.

```ts
import {
  createBridge,
  createStdioAdapter,
  DefaultA2ADispatcher,
  validateConfig,
} from 'a2a-mcp-skillmap';

const config = validateConfig({
  agents: [{ name: 'research', url: 'http://127.0.0.1:4003' }],
});

const bridge = createBridge(config, { dispatcher: new DefaultA2ADispatcher() });
await bridge.start(); // fetches the agent cards and builds the tool list

const stdio = createStdioAdapter(bridge.engine);
await stdio.start();
```

Five complete programs are in [`examples/programmatic`](../examples/programmatic/).

### `createBridge(config, options): BridgeInstance`

| Parameter                | Type                             | Description                                                                                        |
| ------------------------ | -------------------------------- | -------------------------------------------------------------------------------------------------- |
| `config`                 | `BridgeConfig`                   | The result of `validateConfig`, `parseConfig` or `loadConfig`                                      |
| `options.dispatcher`     | `A2ADispatcher`                  | Required. `new DefaultA2ADispatcher()` for the standard A2A client                                 |
| `options.projector`      | `ResponseProjector`              | Replaces the result shaping of [Tool results](tool-results.md). No `outputSchema` is then declared |
| `options.namingStrategy` | `ToolNamingStrategy`             | Replaces the `{prefix}__{skillId}` scheme                                                          |
| `options.registryStore`  | `RegistryStore`                  | Where resolved agents are kept. Default: `MemoryRegistryStore`                                     |
| `options.taskStore`      | `TaskStore`                      | Where tasks are kept. Default: `MemoryTaskStore`                                                   |
| `options.agentResolver`  | `AgentResolver`                  | Replaces card fetching, for example in tests                                                       |
| `options.authProviders`  | `Map<string, AgentAuthProvider>` | Per-agent credentials keyed by agent URL. Default: built from `config.agents`                      |
| `options.canceller`      | `A2ACanceller`                   | Replaces the dispatcher's `tasks/cancel` for `task_cancel`                                         |

```ts
interface BridgeInstance {
  readonly engine: BridgeEngine;
  start(): Promise<void>; // resolve agents, build tools, start background refresh
  stop(): Promise<void>;
}
```

`start()` rejects with an `AgentRegistryError` when no agent resolves, or when `requireAllAgents` is set and one does not.

### Configuration

| Function                              | Description                                                                                                                                                                                          |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `validateConfig(input): BridgeConfig` | Validates an object and fills in the defaults. Throws a `ZodError`                                                                                                                                   |
| `parseConfig(json): BridgeConfig`     | The same for a JSON string                                                                                                                                                                           |
| `loadConfig(sources?): BridgeConfig`  | Merges `sources.cli`, `sources.env` and the file at `sources.filePath` (in that order of precedence), replaces `${ENV}` references (`$${` gives a literal `${`), validates. Throws `ConfigLoadError` |
| `prettyPrintConfig(config): string`   | JSON with two-space indentation; `parseConfig` reads it back                                                                                                                                         |
| `redactConfig(config)`                | A copy with tokens and header values replaced by `[REDACTED]`, for logging                                                                                                                           |
| `BridgeConfigSchema`                  | The Zod 4 schema. Its keys are listed in the [Configuration reference](config-reference.md)                                                                                                          |

### `BridgeEngine`

```ts
class BridgeEngine {
  initialize(): Promise<void>;
  shutdown(): Promise<void>;
  listTools(): ToolDeclaration[]; // skill tools, then the four task tools
  callTool(
    name: string,
    args: Record<string, unknown>,
    options?: { signal?: AbortSignal; onProgress?: (message: string) => void },
  ): Promise<CallToolResult>;
  onToolsChanged(listener: () => void): () => void; // returns the unsubscribe function
}
```

`callTool` never rejects for a failed call: it resolves with an error result (`isError: true`). Aborting `signal` cancels the A2A task.

### Transport adapters

| Function                                              | Description                                                                                                                                                                          |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `createStdioAdapter(engine, { info?, elicitation? })` | An `McpServer` on stdin and stdout. `start()`, `stop()`. `elicitation: true` is what `approvals: "elicit"` sets                                                                      |
| `createHttpAdapter(engine, options)`                  | Streamable HTTP at `/mcp` on Express. Options: `port`, `host`, `allowedHosts`, `allowedOrigins`, `stateful`, `elicitation`, `inboundAuth`, `info`. `start()`, `stop()`, `actualPort` |

`createHttpAdapter` throws when `host` is not loopback and `inboundAuth` is missing or `none`. `start()` rejects with `HttpPortUnavailableError` (`code: "PORT_UNAVAILABLE"`) when the port is in use.

### A2A layer

| Export                                                                     | Description                                                                                                                                                                                         |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DefaultA2ADispatcher`                                                     | Sends messages with the `@a2a-js/sdk` 1.x client over JSON-RPC or REST, follows tasks by stream or by polling, cancels and reads tasks. Options: `agents`, `logger`, `propagation`, `clientFactory` |
| `A2ADispatcher`                                                            | The interface a custom dispatcher implements: `dispatch`, and optionally `getTask`, `cancelTask`, `configureAgents`, `updateAgent`                                                                  |
| `AgentResolver`                                                            | Fetches and validates an agent card and returns a `ResolvedAgent`. Throws `AgentResolutionError`                                                                                                    |
| `AgentRegistry`                                                            | Resolves the configured agents with retry and keeps them in a `RegistryStore`                                                                                                                       |
| `resolveCardUrl(input, fetchImpl?)`                                        | Finds the card for a base URL or card URL. Throws `CardUrlResolutionError`                                                                                                                          |
| `normalizeSkill`, `normalizeSkills`, `buildInputSchema`, `jsonSchemaToZod` | Turn card skills into `ResolvedSkill` objects and Zod input schemas                                                                                                                                 |
| `applyFallbackSkill`, `isFallbackSkill`                                    | The `message` tool for agents without skills                                                                                                                                                        |

A dispatcher answers `dispatch` with one of three shapes:

```ts
type A2ADispatchResponse =
  | {
      kind: 'final';
      artifacts: Array<{ type: string; data: unknown; name?: string }>;
      a2aTaskId?: string;
      contextId?: string;
    }
  | {
      kind: 'task-handle';
      a2aTaskId: string;
      contextId?: string;
      state?: 'input-required' | 'auth-required';
      waiting?: WaitingRequest;
      statusMessage?: string;
      streaming?: boolean;
    }
  | {
      kind: 'error';
      code: string;
      message: string;
      details?: Record<string, unknown>;
      a2aTaskId?: string;
      contextId?: string;
    };
```

### Core components

| Export                                                  | Description                                                                                                                                                                          |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ToolGenerator`                                         | Builds `ToolDeclaration[]` from resolved agents; `resolveToolSource(name)` maps a tool back to its skill                                                                             |
| `DefaultToolNamingStrategy`, `MAX_MCP_TOOL_NAME_LENGTH` | The naming scheme and its 64-character limit                                                                                                                                         |
| `InvocationRuntime`                                     | Validates arguments, applies the sync budget, tracks tasks, replies and cancels                                                                                                      |
| `TaskManager`, `VALID_TRANSITIONS`                      | The task table and its state machine                                                                                                                                                 |
| `DefaultResponseProjector`                              | The result shaping of [Tool results](tool-results.md)                                                                                                                                |
| `MemoryTaskStore`, `MemoryRegistryStore`                | The default stores. A custom `RegistryStore` implements `put`, `get`, `list`, `delete`; a custom `TaskStore` also `update`, and `list(filter?)` by `state`, `agentUrl` and `skillId` |

### Authentication

| Export                                                               | Description                                                                                      |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `createInboundAuth({ mode, token?, headerName? })`                   | The check for HTTP clients. Classes: `NoopInboundAuth`, `BearerInboundAuth`, `ApiKeyInboundAuth` |
| `createAgentAuth({ mode, token?, headerName? }, agentUrl, headers?)` | The credential for one agent. Classes: `NoopAgentAuth`, `BearerAgentAuth`, `ApiKeyAgentAuth`     |

Both factories throw (`InboundAuthMisconfiguredError`, `OutboundAuthMisconfiguredError`, `code: "AUTH_MISCONFIGURED"`) when a mode needs a token and none is given. `redactedDescription()` on an agent credential returns a string without the token.

### Logging and tracing

| Export                                                                                                                                      | Description                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createLogger({ level?, destination?, extraRedactPaths? })`                                                                                 | A pino logger on stderr with token redaction                                                                                                                                 |
| `withCorrelation(logger, correlationId)`                                                                                                    | A child logger that stamps every line with the ID                                                                                                                            |
| `setOtelTracer(tracer)`, `getOtelTracer()`                                                                                                  | Register an OpenTelemetry tracer. The dispatcher then creates one CLIENT span per A2A message; see [OpenTelemetry spans](operator-guide.md#opentelemetry-spans-programmatic) |
| `setOtelApi(api)`                                                                                                                           | Pass the `@opentelemetry/api` module where it cannot be imported dynamically                                                                                                 |
| `startClientSpan(inbound, attributes)`                                                                                                      | What the dispatcher calls for each message. Returns `{ carrier, end(error?) }`                                                                                               |
| `extractTraceContext`, `parseTraceparent`, `sanitizeTracestate`, `sanitizePropagatedMetadata`, `runWithInboundTrace`, `currentInboundTrace` | The W3C trace-context helpers behind [Trace context](operator-guide.md#trace-context)                                                                                        |

## Error codes

Codes in tool results are listed with their meaning in [Tool results](tool-results.md#error-codes-in-tool-results). The remaining codes appear at start-up, on the HTTP transport or on errors thrown by the Node.js API.

| Code                                                                                                           | Where                                                                      | Meaning                                                                          |
| -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `CONFIG_FILE_READ_ERROR`                                                                                       | `ConfigLoadError`, CLI exit code 2                                         | The config file cannot be read                                                   |
| `CONFIG_FILE_PARSE_ERROR`                                                                                      | `ConfigLoadError`, CLI exit code 2                                         | The config file is not valid JSON                                                |
| `CONFIG_ENV_MISSING`                                                                                           | `ConfigLoadError`, CLI exit code 2                                         | A `${NAME}` reference names an unset variable and has no default                 |
| `CONFIG_VALIDATION_ERROR`                                                                                      | `ConfigLoadError`, CLI exit code 2                                         | The merged configuration fails the schema. `details.fields` lists each problem   |
| `AUTH_MISCONFIGURED`                                                                                           | `InboundAuthMisconfiguredError`, `OutboundAuthMisconfiguredError`          | An auth mode needs a token and none is configured                                |
| `AGENT_FETCH_FAILED`                                                                                           | `AgentResolutionError`, `AgentRegistryError`, `CardUrlResolutionError`     | The agent card could not be fetched                                              |
| `AGENT_CARD_EMPTY`                                                                                             | `AgentResolutionError`                                                     | The card response was empty                                                      |
| `AGENT_CARD_INVALID`                                                                                           | `AgentResolutionError`                                                     | The card lacks a required field, or offers no interface the bridge may use       |
| `AGENT_UNKNOWN`                                                                                                | `AgentRegistryError`                                                       | `refreshAgent` was called for a URL that is not registered                       |
| `SKILL_INVALID`                                                                                                | `SkillNormalizationError`                                                  | A skill has no `id` or no `name`                                                 |
| `SCHEMA_UNSUPPORTED`                                                                                           | `SkillNormalizationError`                                                  | A skill's `inputSchema` uses a construct outside the supported subset            |
| `A2A_PRIVATE_NETWORK`                                                                                          | Connection error, shown as `Agent connection failed (A2A_PRIVATE_NETWORK)` | `blockPrivateNetworks` is on and the agent host resolves to a non-public address |
| `A2A_GET_TASK_FAILED`                                                                                          | `DefaultA2ADispatcher.getTask`                                             | `tasks/get` failed                                                               |
| `A2A_CANCEL_TASK_FAILED`                                                                                       | `DefaultA2ADispatcher.cancelTask`                                          | `tasks/cancel` failed and the task is not final                                  |
| `PORT_UNAVAILABLE`                                                                                             | `HttpPortUnavailableError`, CLI exit code 3                                | The HTTP port is in use or not permitted                                         |
| `HOST_NOT_ALLOWED`                                                                                             | HTTP `403`                                                                 | The `Host` header is not accepted                                                |
| `ORIGIN_NOT_ALLOWED`                                                                                           | HTTP `403`                                                                 | The `Origin` header is not accepted                                              |
| `AUTH_FAILED`                                                                                                  | HTTP `401`                                                                 | The inbound credential is missing or wrong                                       |
| `INTERNAL`                                                                                                     | HTTP `500`                                                                 | The inbound authentication provider threw                                        |
| `TASK_NOT_FOUND`, `TASK_EXPIRED`, `TASK_INVALID_TRANSITION`, `TASK_ALREADY_TERMINAL`, `TASK_CAPACITY_EXCEEDED` | `TaskManagerError`                                                         | Also returned in tool results                                                    |
