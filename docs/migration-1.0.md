# Migrate from 0.2.x to 1.0

1.0 keeps the command line you already use: `npx -y a2a-mcp-skillmap --a2a-url <url>` still starts a stdio MCP server with one tool per skill. What changes is the result shape, the start-up behaviour, the HTTP defaults and, for programs that embed the bridge, the SDK versions.

## Checklist

| You                                            | Do this                                                                                                    |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Parse tool results in code                     | Read `structuredContent.text` and the named fields. See [Result shape](#result-shape).                     |
| Use `responseMode: "compact"`                  | Expect the full answer instead of a one-line summary. See [Compact mode](#compact-mode).                   |
| Run the HTTP transport for other machines      | Set `http.host` and `http.inboundAuth`. See [HTTP defaults](#http-defaults).                               |
| Rely on start-up failing when an agent is down | Add `--require-all`. See [Start-up](#start-up).                                                            |
| Hard-code tool names or allow-lists            | Give each agent a `name`. See [Tool names](#tool-names).                                                   |
| Talk to an agent that only speaks A2A 0.3      | Nothing. Pin it with `protocolVersion: "0.3"` if you want to skip the 1.0 attempt. See [A2A 1.0](#a2a-10). |
| Embed the bridge (`createBridge`)              | Move to `@a2a-js/sdk` 1.x and Zod 4. See [Programmatic API](#programmatic-api).                            |
| Collect logs from stdout                       | Collect stderr. All logs are JSON lines on stderr.                                                         |

## Result shape

In 1.0 every successful result carries the answer in both `content` and `structuredContent`, in every mode. The full contract is in [Tool results](tool-results.md).

The same call, an agent that answers `echo: hello`, in 0.2.x and in 1.0:

### `artifact` (the default)

0.2.x returned content blocks and nothing else:

```json
{
  "content": [{ "type": "text", "text": "echo: hello" }]
}
```

1.0 adds `structuredContent` and one JSON text block at the end of `content`:

```json
{
  "content": [
    { "type": "text", "text": "echo: hello" },
    { "type": "text", "text": "{\"sessionId\":\"1d1003ab-3376-47cf-a35f-0dc07d4a429a\"}" }
  ],
  "structuredContent": {
    "status": "success",
    "text": "echo: hello",
    "sessionId": "1d1003ab-3376-47cf-a35f-0dc07d4a429a",
    "artifacts": [
      {
        "type": "application/json",
        "name": "answer",
        "parts": [{ "kind": "text" }, { "kind": "text" }]
      }
    ]
  }
}
```

What to change:

- Code that took `content[content.length - 1]` as the answer now gets the JSON block. Read `structuredContent.text`, or the blocks before the last one.
- Code that counted blocks sees one more.
- Text that an agent streams in chunks is now one text block. 0.2.x emitted one block per chunk.
- The `sessionId` is now in the result in this mode. In 0.2.x the default mode did not return it.

### `structured`

0.2.x put a summary sentence in `content`:

```json
{
  "content": [{ "type": "text", "text": "success: 1 artifact from chat on http://127.0.0.1:4599" }],
  "structuredContent": {
    "status": "success",
    "artifacts": [
      {
        "type": "application/json",
        "data": { "parts": [{ "kind": "text", "text": "echo: hello" }] }
      }
    ],
    "metadata": {
      "agentUrl": "http://127.0.0.1:4599",
      "skillId": "chat",
      "durationMs": 22,
      "correlationId": "..."
    },
    "sessionId": "..."
  }
}
```

1.0 puts the answer there, and adds `text` to `structuredContent`. `status`, `artifacts`, `metadata`, `taskId`, `taskState` and `sessionId` keep their names and places:

```json
{
  "content": [
    { "type": "text", "text": "echo: hello" },
    { "type": "text", "text": "{\"sessionId\":\"b5d6aa22-b555-4de7-aa33-17b7e8d3b359\"}" }
  ],
  "structuredContent": {
    "status": "success",
    "text": "echo: hello",
    "sessionId": "b5d6aa22-b555-4de7-aa33-17b7e8d3b359",
    "artifacts": [
      {
        "type": "application/json",
        "data": { "parts": [{ "kind": "text", "text": "echo: hello" }] }
      }
    ],
    "metadata": {
      "agentUrl": "http://127.0.0.1:4599",
      "skillId": "chat",
      "durationMs": 22,
      "correlationId": "..."
    }
  }
}
```

Code that read `structuredContent.artifacts[].data` keeps working. Code that showed `content[0].text` to a model now shows the answer instead of a count.

### Compact mode

0.2.x returned a summary of at most 280 characters and no `structuredContent`:

```json
{
  "content": [{ "type": "text", "text": "success: 1 artifact(s) from chat." }]
}
```

1.0 returns the answer:

```json
{
  "content": [
    { "type": "text", "text": "echo: hello" },
    { "type": "text", "text": "{\"sessionId\":\"44ee1402-63c6-4d5a-8b40-ccc309fb4179\"}" }
  ],
  "structuredContent": {
    "status": "success",
    "text": "echo: hello",
    "sessionId": "44ee1402-63c6-4d5a-8b40-ccc309fb4179"
  }
}
```

`compact` is now the mode with the least detail next to the answer. It is no longer limited in length: a long answer is returned in full.

### `raw`

0.2.x returned one text block with the A2A payload as JSON. 1.0 puts a text block with the answer in front of it and the JSON block behind it, and adds `text` to `structuredContent`. `structuredContent.raw` is unchanged. Code that parsed `content[0].text` as JSON must read `structuredContent.raw` or `content[1].text`.

### Task handles and errors

- A task handle is still a successful result with `taskId` and `taskState`. Its text now says which tool to call next, and `structuredContent` has it in `text` in every mode.
- `taskState` has two new values, `input-required` and `auth-required`. Such a result carries the agent's request in `waiting`, the asking `agent`, and for `input-required` a `requestId`. 0.2.x could not pass on a request for input at all. See [When an agent asks for input](task-workflow.md#when-an-agent-asks-for-input).
- Errors keep their shape: `isError: true`, `Error [CODE]: ...` in `content`, `structuredContent.error`. New codes are listed in [Tool results](tool-results.md#error-codes-in-tool-results).

## Tool names

Names are built the same way, `{prefix}__{skillId}`, and the prefix still comes from the name on the agent card. New in 1.0: `agents[].name` sets the prefix yourself.

```json
{ "agents": [{ "name": "research", "url": "https://research.example.com" }] }
```

Without `name`, your tool names do not change. With it they become `research__<skillId>` and stay the same when the agent renames itself; update allow-lists and prompts that mention the old names.

There is a fourth built-in tool, `task_reply { taskId, requestId, message?, data? }`, next to `task_status`, `task_result` and `task_cancel`. The four task tools declare an `outputSchema`. The server also returns `instructions` at `initialize`.

## Start-up

| Situation                     | 0.2.x          | 1.0                                                                                            |
| ----------------------------- | -------------- | ---------------------------------------------------------------------------------------------- |
| One of several agents is down | Start-up fails | Starts with the agents it reached, logs a warning, keeps retrying the others in the background |
| Every agent is down           | Start-up fails | Start-up fails (exit code 1)                                                                   |
| An agent comes up later       | Restart needed | Its tools are added; clients on stdio and stateful HTTP get `tools/list_changed`               |
| An agent changes its skills   | Restart needed | Picked up on the next card refresh when `cardRefreshMs` is set (default: off)                  |

To get the old behaviour, pass `--require-all` or set `"requireAllAgents": true`.

## HTTP defaults

| Setting           | 0.2.x                       | 1.0                                                                                      |
| ----------------- | --------------------------- | ---------------------------------------------------------------------------------------- |
| Bind address      | All interfaces              | `127.0.0.1`. Change it with `--host`, `A2A_MCP_HOST` or `http.host`                      |
| Non-loopback bind | Allowed without credentials | Requires `http.inboundAuth` (`bearer` or `api_key`); the process exits without it        |
| `Host` header     | Not checked                 | Loopback names on the listening port, plus `http.allowedHosts`. Anything else gets `403` |
| `Origin` header   | Not checked                 | When present, must be the listener's own loopback origin or in `http.allowedOrigins`     |
| Sessions          | Stateless                   | Stateless by default; `http.stateful: true` keeps MCP sessions                           |

A deployment that other machines call needs, at least:

```json
{
  "agents": [{ "url": "https://agent.example.com" }],
  "transport": "http",
  "http": {
    "host": "0.0.0.0",
    "port": 3000,
    "allowedHosts": ["bridge.example.com"],
    "inboundAuth": { "mode": "bearer", "token": "${MCP_BRIDGE_TOKEN}" }
  }
}
```

## A2A 1.0

- The bridge speaks A2A v1.0 and v0.3, over JSON-RPC and HTTP+JSON (REST). 0.2.x spoke v0.3 over JSON-RPC.
- It asks for a 1.0 agent card first and falls back to 0.3 when the agent refuses the 1.0 request. An agent that worked with 0.2.x keeps working.
- Per agent you can pin `protocolVersion` (`"1.0"` or `"0.3"`) and prefer a binding with `transport` (`"json-rpc"` or `"rest"`).
- Streaming agents are followed over SSE. Non-streaming agents are followed with `tasks/get`, so a task may run longer than one HTTP request.
- An agent card may point its interfaces at another host. 1.0 uses such an interface only when the host is in that agent's `allowedHosts`; credentials are never sent there. In 0.2.x the address on the card was used as it was.
- The agent URL must be HTTP or HTTPS and must not contain a user name or password.

## Configuration

Nothing was removed or renamed in the configuration schema, the CLI flags or the environment variables. Added:

| Kind         | Added in 1.0                                                                                                                   |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| Per agent    | `name`, `headers`, `allowedHosts`, `transport`, `protocolVersion`, `blockPrivateNetworks`, `cardTimeoutMs`, `requestTimeoutMs` |
| Top level    | `requireAllAgents`, `cardRefreshMs`, `maxTasks`, `approvals`, `propagation`                                                    |
| `http`       | `host`, `allowedHosts`, `allowedOrigins`, `stateful`                                                                           |
| CLI flags    | `--host`, `--require-all`, `--card-refresh-ms`, `--task-retention-ms`, `--max-tasks`, `--approvals`                            |
| Environment  | `A2A_MCP_HOST`, `A2A_MCP_APPROVALS`, `A2A_MCP_TRACE_FORWARDING`, `A2A_MCP_PARENT_AGENT_ID`                                     |
| Config files | `${NAME}` and `${NAME:-default}` in string values are replaced from the environment; `$${` gives a literal `${`                |
| Process      | SIGINT and SIGTERM close the transports and exit with code 0                                                                   |

Stricter than before:

- `agents[].url` rejects URLs with user information and schemes other than HTTP and HTTPS.
- `agents[].auth.headerName` and the keys of `agents[].headers` must be valid header names and must not be a reserved header.
- The number of tracked tasks is limited (`maxTasks`, default 1000).

The complete list is in the [Configuration reference](config-reference.md).

## Programmatic API

For programs that import from `a2a-mcp-skillmap`:

| Area                   | Change                                                                                                                                                                                                                                                         |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dependencies           | `@a2a-js/sdk` 0.3.13 to 1.3.0, `@modelcontextprotocol/sdk` 1.29.0 to 1.32.2, `zod` 3 to 4.                                                                                                                                                                     |
| `BridgeConfigSchema`   | A Zod 4 schema. Combine it only with Zod 4 schemas.                                                                                                                                                                                                            |
| `DefaultA2ADispatcher` | The constructor takes `{ agents, logger, propagation, clientFactory }`. A custom `clientFactory` returns the `Client` of `@a2a-js/sdk` 1.x (`@a2a-js/sdk/client`), no longer an `A2AClient`.                                                                   |
| `A2ADispatcher`        | A custom dispatcher receives `signal`, `onAcknowledged`, `onProgress`, `reply` and `replyMessageId` in `dispatch`, and may implement `cancelTask`, `configureAgents` and `updateAgent`. A `task-handle` response may carry `state`, `waiting` and `streaming`. |
| `TaskState`            | Adds `input-required` and `auth-required`. Update exhaustive `switch` statements and custom `TaskStore` filters.                                                                                                                                               |
| `ResponseProjector`    | A custom projector that should honour the 1.0 contract returns the answer in `structuredContent.text` as well. `CanonicalResult` gained `waiting` and `agent`. With a custom projector the task tools declare no `outputSchema`.                               |
| `createHttpAdapter`    | Accepts `host`, `allowedHosts`, `allowedOrigins` and `stateful`, and throws when the host is not loopback and no inbound auth is given.                                                                                                                        |
| `AgentConfig`          | Gained `name`, `headers` and the per-agent connection settings.                                                                                                                                                                                                |
| New exports            | `WaitingRequest`, `WaitingTaskState`, `TaskReply`, `TaskRequest`, `A2ADispatchTaskHandle`, `DispatcherPropagation`, the trace-context helpers, `startClientSpan`, `setOtelApi`.                                                                                |

Removed exports: `Telemetry`, `TelemetryEvent`, `TelemetryListener` and `withSpan`. The bridge never emitted events to that emitter and never called the helper; for spans, register a tracer with `setOtelTracer` ([Operator guide](operator-guide.md#opentelemetry-spans-programmatic)). Every other export of 0.2.1 is still there. The package no longer ships source maps.

The five programs in [`examples/programmatic`](../examples/programmatic/) compile against the 1.0 API.

## Using skillmap through a2a-wrapper

a2a-wrapper pins the skillmap version it starts. You get 1.0 when you upgrade to a wrapper release that pins it; nothing changes before that. See the wrapper's [sub-agents guide](https://github.com/shashikanth-gs/a2a-wrapper/blob/main/docs/guides/sub-agents.md).
