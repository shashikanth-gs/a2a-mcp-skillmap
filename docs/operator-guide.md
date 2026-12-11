# Operator guide

How to run `a2a-mcp-skillmap` as a service: transports, agents, start-up, authentication, logs and limits. Every setting named here is listed with its type and default in the [Configuration reference](config-reference.md).

[Transports](#transports) · [Agent configuration](#agent-configuration) · [Start-up and discovery](#start-up-and-discovery) · [Authentication](#authentication) · [Card endpoint policy](#card-endpoint-policy) · [Response modes](#response-modes) · [Logging](#logging) · [Trace context](#trace-context) · [Operational limits](#operational-limits)

## Transports

| Transport         | Start it with      | Use it when                                                                          |
| ----------------- | ------------------ | ------------------------------------------------------------------------------------ |
| `stdio` (default) | nothing            | An MCP client launches the bridge as a child process. Nothing listens on the network |
| `http`            | `--transport http` | Clients connect to a running service. Streamable HTTP at `/mcp`                      |

### Streamable HTTP

```bash
npx -y a2a-mcp-skillmap --a2a-url http://127.0.0.1:4003 --transport http --port 3000
```

The endpoint is `http://127.0.0.1:3000/mcp`.

- **Stateless by default.** Each POST stands alone and needs no `initialize` first. A stateless connection has no channel for server notifications, so the server reports `tools.listChanged: false`, and `approvals: "elicit"` returns the tool result instead of a form.
- **Stateful with `http.stateful: true`.** `initialize` returns an `Mcp-Session-Id` header that the client sends on every later request; `DELETE /mcp` ends the session. Stateful sessions receive `tools/list_changed`, and can show the elicitation form of `approvals: "elicit"` ([When an agent asks for input](task-workflow.md#when-an-agent-asks-for-input)). The process keeps up to 256 sessions and ends a session after 30 idle minutes.
- The request body limit is 4 MB.

`tools.listChanged` is `true` on stdio and on stateful HTTP, and `false` on stateless HTTP.

## Agent configuration

Each entry of `agents` describes one A2A agent.

```json
{
  "agents": [
    { "name": "research", "url": "https://research.example.com" },
    {
      "name": "legacy",
      "url": "https://legacy.example.com/.well-known/agent.json",
      "protocolVersion": "0.3",
      "transport": "rest",
      "requestTimeoutMs": 30000
    }
  ]
}
```

- **`url`** is the base URL of the agent or the URL of its card. For a base URL the bridge requests `/.well-known/agent-card.json` and then the older `/.well-known/agent.json` under it. A URL whose path ends in `.json`, `.yaml` or `.yml` is used as the card URL as it is.
- **`name`** is the alias that prefixes the agent's tools: `{name}__{skillId}`. 1 to 32 letters, digits, `_` or `-`, unique. Without it the prefix is the name on the agent card, with every other character replaced by `_`.
- **`protocolVersion`** pins A2A `"1.0"` or `"0.3"`. Without it the bridge asks for a 1.0 card and repeats the request as 0.3 when the agent answers 400, 406, 415 or 426.
- **`transport`** prefers `"json-rpc"` (the default) or `"rest"` when the card offers both.
- **`cardTimeoutMs`** and **`requestTimeoutMs`** bound single HTTP requests; see [Timeouts](task-workflow.md#timeouts).

Tool names are at most 64 characters. A longer name is cut and ends in an 8-character hash. If two agents would produce the same tool name, the second one gets a prefix `ns<hash>__` derived from its URL. Agents with an alias are named first, so an alias always gets the plain name.

An agent whose card lists no skills gets one tool, `{prefix}__message`, that takes a free-form `message`. Set `fallbackTool` to `none` to leave such an agent without a tool.

## Start-up and discovery

At start-up the bridge fetches the card of every agent, all agents in parallel.

1. **Retries.** Each card is tried up to `retry.maxAttempts` times (3). The wait before the second attempt is `retry.initialDelayMs` (500 ms) and doubles for each further attempt.
2. **Partial start.** When at least one agent resolves, the bridge starts and serves the tools of the agents it reached. Each agent that failed is logged once at `warn` level with its origin and the reason.
3. **No agent.** When no agent resolves, the process exits with code 1 and `Fatal: No configured agents resolved: ...`.
4. **`requireAllAgents`** (`--require-all`). When set, one unresolved agent is enough to exit with code 1 and `Fatal: Some configured agents did not resolve: ...`.

The MCP transport opens after this first round. An MCP client therefore gets its answer to `initialize` once the reachable agents are known; an unreachable agent delays it by the retries.

After start-up:

- **Agents that failed are retried** in the background, first after `retry.initialDelayMs` (at least 250 ms), then at doubling intervals up to once a minute, until they answer. Their tools are then added.
- **Agents that resolved are refreshed** every `cardRefreshMs` milliseconds when that setting is above 0. The default is 0: no refresh. The refresh is a conditional request (`If-None-Match` with the card's `ETag`), so an unchanged card costs one `304`. When a refresh fails, the last good card stays in use and the agent is retried with the same backoff.
- **When the tool list changes**, clients on stdio and stateful HTTP receive `notifications/tools/list_changed`. A tool whose skill did not change keeps its registration.

### Exit codes

| Code | Meaning                                                                                                                                                                   |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`  | The MCP client closed the stdio connection, or the process received SIGINT or SIGTERM                                                                                     |
| `1`  | Fatal error: no agent resolved, `--require-all` not met, a missing token for a configured auth mode, a non-loopback HTTP bind without inbound auth, an invalid flag value |
| `2`  | Configuration error: schema validation, an unreadable or invalid config file, an unset `${ENV}` variable                                                                  |
| `3`  | The HTTP port is in use or not permitted                                                                                                                                  |

## Authentication

### MCP clients calling the bridge

Stdio has no authentication: the process that launched the bridge is the caller.

The HTTP listener binds `127.0.0.1`. Set `http.host` (`--host`, `A2A_MCP_HOST`) to listen elsewhere; any address that is not loopback requires inbound authentication, and the process exits at start-up without it.

```json
{
  "agents": [{ "url": "https://agent.example.com" }],
  "transport": "http",
  "http": {
    "host": "0.0.0.0",
    "port": 3000,
    "allowedHosts": ["bridge.example.com"],
    "allowedOrigins": ["https://app.example.com"],
    "inboundAuth": { "mode": "bearer", "token": "${MCP_BRIDGE_TOKEN}" }
  }
}
```

| `inboundAuth.mode` | The client sends                                         |
| ------------------ | -------------------------------------------------------- |
| `none`             | Nothing. Allowed only on a loopback bind                 |
| `bearer`           | `Authorization: Bearer <token>`                          |
| `api_key`          | The key in the header `headerName` (default `X-API-Key`) |

Every request passes three checks before any MCP handling:

1. **`Host`.** Accepted: `localhost`, `127.0.0.1` and `[::1]`, alone or with the listening port, and the entries of `http.allowedHosts` (written with the port when the client sends one). Anything else: `403` `HOST_NOT_ALLOWED`.
2. **`Origin`.** A request without an `Origin` header passes. A request with one passes when the origin is the listener's own loopback address or is listed in `http.allowedOrigins`. Anything else: `403` `ORIGIN_NOT_ALLOWED`.
3. **Credential.** A missing or wrong token: `401` `AUTH_FAILED`. Tokens are compared in constant time.

The listener speaks plain HTTP. Terminate TLS at a reverse proxy, forward `/mcp` without response buffering, and add the proxy's public host name to `http.allowedHosts`.

### The bridge calling agents

```json
{
  "agents": [
    {
      "name": "research",
      "url": "https://research.example.com",
      "auth": { "mode": "bearer", "token": "${RESEARCH_AGENT_TOKEN}" },
      "headers": { "X-Tenant": "${RESEARCH_TENANT:-default}" }
    }
  ]
}
```

`auth.mode` is `none`, `bearer` or `api_key` (with `headerName`, default `X-API-Key`). `headers` adds fixed request headers, for example for a gateway. Both are sent on the card request and on every A2A request to that agent.

Tokens have no CLI flag. Write `${NAME}` in the config file and set the variable in the environment of the bridge process; with stdio that is the environment the MCP client gives the server. A value that itself contains `${` is written with a doubled dollar sign: `$${` gives a literal `${`.

## Card endpoint policy

An agent card names the URLs of the agent's interfaces. The bridge decides which of them it uses:

- **Same origin by default.** An interface on the origin of the configured `url` is used.
- **Other origins need `allowedHosts`.** An interface on another host or port is used only when that `host` or `host:port` is listed in the agent's `allowedHosts`. `example.com` and `example.com:443` name the same HTTPS endpoint.
- **An interface outside the policy is skipped**, with a `warn` log line `Ignoring an agent card interface` that names the interface and the reason. The card is rejected only when no usable interface remains.
- **Credentials stay on the configured origin.** `auth`, `headers` and trace headers are never sent to another origin, including an allowed one.
- **Redirects.** A card request may be redirected up to five times, within the same policy. A redirect on any other A2A request is refused.
- **`blockPrivateNetworks: true`** refuses agent hosts that are, or resolve to, loopback, private, link-local or otherwise non-public addresses. The check runs on the DNS answer used for the connection. It is off by default so that local agents work.

Only JSON-RPC and HTTP+JSON interfaces of A2A 1.0 and 0.3 are considered.

## Response modes

`responseMode` (`--response-mode`, `A2A_MCP_RESPONSE_MODE`) is `artifact`, `compact`, `structured` or `raw`. The answer is in `content` and in `structuredContent.text` in every mode; the mode decides how much detail travels next to it.

| Mode                 | Choose it when                                                                     |
| -------------------- | ---------------------------------------------------------------------------------- |
| `artifact` (default) | A model or a person reads the result. Images, audio and file links keep their type |
| `compact`            | Only the answer text and the task fields are wanted                                |
| `structured`         | A program also needs the full artifacts, the duration and the correlation ID       |
| `raw`                | You debug an agent and want its A2A payload                                        |

The contract and one real result per mode are in [Tool results](tool-results.md).

## Sessions and tasks

`syncBudgetMs`, `taskRetentionMs` and `maxTasks` control how long a call waits, how long a finished task stays readable and how many tasks are tracked. `approvals` decides whether a request for input from an agent is returned as the tool result (`tool-result`, the default) or shown to the person at the client as an MCP elicitation form (`elicit`). [Tasks](task-workflow.md) describes the behaviour.

## Logging

Logs are JSON lines on stderr, one object per line, written with pino. Stdout carries only MCP messages on the stdio transport.

- `logging.level` (`--log-level`, `A2A_MCP_LOG_LEVEL`): `trace`, `debug`, `info` (default), `warn`, `error`, `fatal`.
- Lines about a tool call carry its `correlationId`, the same ID that an error result returns.
- `debug` adds a line when a tool call arrives, when the A2A message is sent and when the response arrives.
- Prompts, tool arguments and answers are not logged. An agent's status lines are logged at `info` when the client asked for no progress notifications.
- Values under `token`, `apiKey` and `authorization` keys are written as `[REDACTED]`.

```text
{"level":40,"time":1796609673170,"agentOrigin":"http://127.0.0.1:1","agentName":"down","msg":"Agent card fetch failed after 3 attempts: Failed to fetch agent card: Could not fetch agent card from http://127.0.0.1:1: /.well-known/agent-card.json failed (Agent connection failed); /.well-known/agent.json failed (Agent connection failed)"}
```

## Trace context

The bridge forwards the caller's W3C trace context to the agent, so the agent's spans can join the caller's trace.

- **Read from** the MCP tool call: `params._meta.traceparent` and `params._meta.tracestate`, or else the HTTP headers `traceparent` and `tracestate` of a Streamable HTTP request. A value that is not a valid W3C `traceparent` is ignored.
- **Sent as** the standard W3C HTTP headers `traceparent` and `tracestate` on the A2A requests of that tool call, to the agent's configured origin. It is sent nowhere else.
- **Turn it off** with `propagation.forwardTraceContext: false` or `A2A_MCP_TRACE_FORWARDING=false`.

Two optional settings add caller information to the A2A message. They are sent only when you configure them, as entries of the A2A `Message.metadata`, and an A2A server is free to ignore them:

| Setting                          | Sent as                        | Notes                                                                                                                                                                 |
| -------------------------------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `propagation.parentAgentId`      | `metadata.parent_agent_id`     | Also `A2A_MCP_PARENT_AGENT_ID`                                                                                                                                        |
| `propagation.propagatedMetadata` | `metadata.propagated_metadata` | At most 64 keys and 8 KB. Keys match `[A-Za-z0-9_.-]`. Values of keys that look like secrets (`token`, `password`, `authorization`, ...) are replaced by `[redacted]` |

The trace context comes from whoever can call the bridge. Over HTTP, use inbound authentication; the receiving agent decides how far it trusts a forwarded trace.

### OpenTelemetry spans (programmatic)

A program that embeds the bridge can have it create one OpenTelemetry CLIENT span per A2A message:

```ts
import { trace } from '@opentelemetry/api';
import { setOtelTracer } from 'a2a-mcp-skillmap';

setOtelTracer(trace.getTracer('a2a-mcp-skillmap'));
```

With a tracer registered, each outgoing message gets a span named `SendMessage` with the attributes `a2a.method.name`, `a2a.skill.id` and `a2a.bridge.correlation_id`. The span is a child of the caller's trace context, and the span's own context is what the agent receives. `@opentelemetry/api` is an optional peer dependency, loaded only when a tracer is registered; in a bundle where it cannot be imported dynamically, pass the module with `setOtelApi()`.

Without a tracer the caller's context is forwarded unchanged. The CLI registers no tracer and has no exporter settings.

## Shutdown

- **stdio:** the process ends with exit code 0 when the client closes the connection.
- **SIGINT and SIGTERM:** the CLI closes the MCP transport and the HTTP listener, stops the card refresh and exits with code 0. If that takes longer than 3 seconds it exits anyway.
- Tasks that were running stay on the agent; the bridge's records of them are gone after a restart. A program that embeds the bridge calls `stop()` on the adapter and on the bridge.

## Operational limits

- **Memory only.** Task records and stateful HTTP sessions live in the process. A restart clears them. The agent keeps its own conversation state, so a `sessionId` stays usable.
- **One process.** There is no shared store between instances. Behind a load balancer, stateful HTTP sessions and task IDs need sticky routing.
- **Bindings.** JSON-RPC and HTTP+JSON. gRPC is not offered.
- **Credentials.** Bearer token, API key and fixed headers. OAuth flows and mutual TLS are not built in; put a gateway in front of the agent for those.
- **Input schemas.** A skill's optional `inputSchema` is read as a subset of JSON Schema: `type`, `properties`, `required`, `items` (single schema), `enum`, and boolean `additionalProperties`. A skill whose schema uses anything else is left out of the tool list, with a `warn` log line `Ignoring a skill whose input schema is not supported`. A schema that is not of type `object` is accepted: the tool takes the value under `args`.
- **Sizes.** 4 MB per HTTP request body, 256 stateful sessions, 1000 tracked tasks by default.
