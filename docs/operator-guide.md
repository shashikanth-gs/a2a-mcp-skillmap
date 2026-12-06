# Operator Guide

## Transports

The bridge supports two transports, selected via `--transport`:

- **`stdio`** (default): ideal for local MCP clients that spawn the bridge as a child process. Everything runs in-process; no port binding.
- **`http`**: the bridge listens on the configured port and serves an MCP StreamableHTTP endpoint at `POST /mcp`. Use this when the MCP client lives on a different host, or when you need to terminate TLS at a reverse proxy.

Stdio has the lowest overhead and is the right choice for single-user tooling. HTTP is the right choice for multi-tenant or networked deployments.

## Authentication

### Inbound (MCP clients calling the bridge)

Only applies when `transport=http`. Configure via `http.inboundAuth`:

The HTTP listener defaults to `127.0.0.1`. Set `http.host` or `--host` to change the bind address. A non-loopback bind requires bearer or API-key authentication. Set `http.allowedHosts` to the exact public Host authorities (including any port) used by your clients or reverse proxy. Browser clients on other origins need their exact origin in `http.allowedOrigins`. Keep the listener on loopback behind a local proxy when possible.

For browser or desktop MCP clients that support form elicitation over HTTP, set `http.stateful` to `true`. Clients keep the `Mcp-Session-Id` header from initialization for subsequent calls and can terminate with `DELETE /mcp`. The bridge holds up to 256 HTTP sessions per process, and idle sessions expire after 30 minutes. This setting controls the MCP connection. Agent conversation continuity still uses the tool's `sessionId` argument.

```json
"http": {
  "port": 3000,
  "inboundAuth": { "mode": "bearer", "token": "..." }
}
```

`mode` can be `none`, `bearer`, or `api_key`. For `api_key`, set `headerName` (defaults to `X-API-Key`). Credentials are read from config or environment only — they are NOT accepted on the CLI flag surface, to avoid leaking into shell history.

### Outbound (bridge calling A2A agents)

Per-agent in the `agents[]` array:

```json
{
  "url": "https://agent.example.com",
  "auth": { "mode": "bearer", "token": "..." }
}
```

When misconfigured (mode = `bearer` or `api_key` without a token), startup logs a structured error and that agent is rejected; other agents continue to load.

## Response modes

Every invocation result is shaped through one `ResponseMode` before being handed to the MCP client. Selected via `--response-mode`, env `A2A_MCP_RESPONSE_MODE`, or `responseMode` in the config file. **Default: `artifact`.**

| Mode                                      | Best for                                                                                                         | Multimodal?                         | `structuredContent`?         |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------- | ---------------------------- |
| [`artifact`](#artifact-default) (default) | LLM / chat UI consumers that want the agent's content — text, images, audio, files — mapped to native MCP blocks | ✓ text, image, audio, resource_link | —                            |
| [`structured`](#structured)               | Clients that also need the bridge's metadata (correlation IDs, duration, task ids)                               | — (single text fallback)            | ✓ canonical envelope         |
| [`compact`](#compact)                     | Bandwidth or token-budget constraints                                                                            | —                                   | —                            |
| [`raw`](#raw)                             | Debugging, analytics, protocol-aware forwarding                                                                  | —                                   | ✓ canonical envelope + `raw` |

The examples below use the `current_time` skill from `examples/sample-agent`, which returns an A2A `Message` whose first part is a text part containing an ISO timestamp. A fifth example at the end shows multimodal payloads.

### `artifact` (default)

Unwraps every artifact's `parts[]` into native MCP content blocks, one per part. Multimodal-aware:

| A2A part                                               | MCP block emitted                                                                                |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| `kind: "text"`                                         | `{ type: "text", text }`                                                                         |
| `kind: "file"` with `bytes` + `mimeType: "image/*"`    | `{ type: "image", data: bytes, mimeType }`                                                       |
| `kind: "file"` with `bytes` + `mimeType: "audio/*"`    | `{ type: "audio", data: bytes, mimeType }`                                                       |
| `kind: "file"` with `uri`                              | `{ type: "resource_link", uri, name, mimeType? }`                                                |
| `kind: "file"` with `bytes` + other mime (PDF, binary) | `{ type: "text", text: "[file: <name>]" }` — placeholder; base64 blobs intentionally not inlined |
| `kind: "data"`                                         | `{ type: "text", text: JSON.stringify(data) }` — nothing silently dropped                        |

Parts from multiple artifacts are flattened in order. Plain-string payloads pass through as a single text block. Unknown shapes fall back to JSON text.

Example (text part only):

```json
{
  "content": [{ "type": "text", "text": "2026-04-24T00:00:00.000Z" }]
}
```

Example (multimodal — text + image bytes + pdf link + audio bytes + data):

```json
{
  "content": [
    { "type": "text", "text": "Here is your chart." },
    { "type": "image", "data": "QkFTRTY0UElYRUxT", "mimeType": "image/png" },
    {
      "type": "resource_link",
      "uri": "https://cdn.example/report.pdf",
      "name": "report.pdf",
      "mimeType": "application/pdf"
    },
    { "type": "audio", "data": "QkFTRTY0", "mimeType": "audio/mpeg" },
    { "type": "text", "text": "{\"rows\":42}" }
  ]
}
```

Use it for agents whose output the client will display or feed to an LLM. An MCP-aware client will render each block natively — text reads as text, images show as images, audio plays, resource links open or download.

### `structured`

Full canonical envelope in `structuredContent` plus one short human-readable text fallback in `content`.

```json
{
  "content": [
    { "type": "text", "text": "success: 1 artifact from current_time on http://127.0.0.1:4003" }
  ],
  "structuredContent": {
    "status": "success",
    "artifacts": [
      {
        "type": "application/json",
        "data": {
          "kind": "message",
          "role": "agent",
          "parts": [{ "kind": "text", "text": "2026-04-24T00:00:00.000Z" }],
          "messageId": "...",
          "taskId": "...",
          "contextId": "..."
        }
      }
    ],
    "metadata": {
      "agentUrl": "http://127.0.0.1:4003",
      "skillId": "current_time",
      "durationMs": 12,
      "correlationId": "..."
    }
  }
}
```

Use it when your client benefits from both the text block and a parseable structured body carrying the bridge's metadata.

### `compact`

One summary string, up to 280 characters, in `content`, with task and session metadata in `structuredContent`.

```json
{
  "content": [{ "type": "text", "text": "success: 1 artifact(s) from current_time." }]
}
```

Use it when the status and artifact count are sufficient.

### `raw`

Every artifact's `data` field, byte-for-byte, in both the text content and `structuredContent.raw`. One artifact → data emitted as-is; multiple artifacts → emitted as an array so nothing is dropped.

```json
{
  "content": [
    {
      "type": "text",
      "text": "{\"kind\":\"message\",\"role\":\"agent\",\"parts\":[{\"kind\":\"text\",\"text\":\"2026-04-24T00:00:00.000Z\"}],\"messageId\":\"...\",\"taskId\":\"...\",\"contextId\":\"...\"}"
    }
  ],
  "structuredContent": {
    "status": "success",
    "artifacts": [
      /* as in structured mode */
    ],
    "metadata": {
      /* ... */
    },
    "raw": {
      "kind": "message",
      "role": "agent",
      "parts": [{ "kind": "text", "text": "2026-04-24T00:00:00.000Z" }],
      "messageId": "...",
      "taskId": "...",
      "contextId": "..."
    }
  }
}
```

Use it when the downstream consumer is protocol-aware and wants to inspect A2A's own event shape — debugging, analytics, replay, round-tripping.

### Deciding

Keep the default **`artifact`** for almost every consumer: MCP clients render each block natively, so the agent's full content reaches the user with the right UI treatment. Switch to **`structured`** when your consumer needs metadata (correlation IDs, durations, task IDs) alongside the content. Switch to **`compact`** only when bandwidth is the bottleneck. Switch to **`raw`** for debugging or when forwarding the A2A payload unchanged to another system.

### Changing mode at runtime

Three equivalent knobs, precedence CLI > env > file:

```bash
npx -y a2a-mcp-skillmap --a2a-url http://localhost:4003 --response-mode structured
```

```bash
A2A_MCP_RESPONSE_MODE=structured npx -y a2a-mcp-skillmap --a2a-url http://localhost:4003
```

```json
{ "agents": [ ... ], "responseMode": "structured" }
```

## Observability

### Logging

Logs are JSON lines on stderr. The default level is `info`. Set `logging.level`, `A2A_MCP_LOG_LEVEL` or `--log-level` to change it. Tool-invocation logs include a correlation ID and omit the prompt and arguments.

### OpenTelemetry

OpenTelemetry is an optional peer dependency. To enable span emission:

```ts
import { setOtelTracer } from 'a2a-mcp-skillmap';
import { trace } from '@opentelemetry/api';

setOtelTracer(trace.getTracer('a2a-mcp-skillmap'));
```

When no tracer is registered, `withSpan` calls are no-ops and OTel is never imported.

### Trace-context forwarding

When the bridge is the tool server of an agent (for example an `a2a-wrapper` agent delegating to sub-agents), it forwards the **caller's trace** to the sub-agent so the delegated work shows up in the same trace.

The context is read from the tool call, from either carrier (backends differ):

| Carrier                                     | Sent by                           | Transport      |
| ------------------------------------------- | --------------------------------- | -------------- |
| `params._meta.traceparent` (+ `tracestate`) | GitHub Copilot CLI (telemetry on) | stdio and HTTP |
| HTTP `traceparent` header                   | Claude Code (tracing on)          | HTTP only      |

`_meta` wins when both are present; a value that is not a valid W3C `traceparent` is ignored. Backends that send neither (OpenCode, Claude Code over stdio) get the previous behaviour: nothing is forwarded.

On the outgoing A2A request the bridge sets the HTTP `traceparent` (and `tracestate`) header and the same values in `message.metadata`, which an `a2a-wrapper` agent reads. If you register a tracer (see [OpenTelemetry](#opentelemetry)) the bridge also creates a CLIENT span per delegated call (parented on the caller's context) and forwards **that** span's context, so the sub-agent becomes a child of the delegation hop. Without a tracer the caller's context is passed through unchanged. The optional `@opentelemetry/api` peer is only loaded when a tracer is registered; use `setOtelApi()` if it cannot be resolved by dynamic import (for example in a bundle).

Caller attribution is configured, not inferred:

```json
{
  "propagation": {
    "forwardTraceContext": true,
    "parentAgentId": "orchestrator",
    "propagatedMetadata": { "tenant": "acme" }
  }
}
```

| Setting                           | Env                        | Meaning                                                                                                                                                                                                |
| --------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `propagation.forwardTraceContext` | `A2A_MCP_TRACE_FORWARDING` | Forward the caller's trace (default `true`). `false` keeps attribution but sends no trace.                                                                                                             |
| `propagation.parentAgentId`       | `A2A_MCP_PARENT_AGENT_ID`  | Sent as `metadata.parent_agent_id` so the sub-agent can attribute its events to the caller.                                                                                                            |
| `propagation.propagatedMetadata`  | —                          | Sent as `metadata.propagated_metadata`. Bounded (64 keys, 8 KB, key charset `[A-Za-z0-9_.-]`); values of secret-looking keys (`token`, `password`, `authorization`, ...) are replaced by `[redacted]`. |

Security: the context comes from whoever can call the bridge. With HTTP transport use inbound auth; the receiving agent decides how far to trust a forwarded trace (`a2a-wrapper` offers `otel.propagation.trustedPeers`).

### Telemetry hooks

For structured in-process consumption without parsing logs:

```ts
import { Telemetry } from 'a2a-mcp-skillmap';

const telemetry = new Telemetry();
telemetry.subscribe((event) => {
  // event.kind: 'invocation.start' | 'invocation.end' | 'agent.resolve' | 'task.transition'
});
```

## Retry & resilience

Agent card resolution retries with exponential backoff (`retry.maxAttempts` × `retry.initialDelayMs × 2^(n-1)` plus ±10% jitter). Failures after the retry budget terminate startup with a non-zero exit — if one agent of many fails, the rest continue; if zero agents resolve, the bridge exits.

## Session continuity

The bridge supports multi-turn conversations with A2A agents via a `sessionId` parameter that is automatically added to every generated tool's input schema.

**How it works:**

1. On the first call, omit `sessionId`. The bridge proposes an A2A context identifier and uses the remote agent’s returned `contextId` when available.
2. On follow-up calls, pass `sessionId` from the latest response. Every response mode carries it in `structuredContent` and in a JSON text block.
3. A running or waiting task on the same agent and session blocks a new skill invocation with `SESSION_TASK_RUNNING`. Use `task_status`, `task_cancel`, or `task_reply` on the existing task.

Regular follow-ups continue the A2A context. `task_reply` also targets the original remote task ID.

## Sync budget & task polling

The sync budget (`--sync-budget-ms`, default 30 000 ms) controls how long the bridge waits for an A2A agent to respond before switching to async mode.

**Behavior when the budget expires:**

1. The bridge returns a `taskId` immediately with a `text/plain` artifact explaining the task is in flight.
2. The original A2A dispatch continues in the background. When it settles, the bridge updates the task store.
3. `task_status` and `task_result` actively re-query the remote agent (via `tasks/get`) and wait up to the sync budget before responding — this prevents the LLM from polling in a tight loop and gives the agent time to finish.

**Choosing a budget:**

- **Short budget (5–10 s):** Best for interactive UIs where perceived latency matters. The LLM gets a task handle quickly and can inform the user that work is in progress.
- **Long budget (30–60 s):** Best for batch/autonomous workflows where you'd rather get the answer inline than manage polling.
- **Zero (disabled):** The bridge waits indefinitely for the agent. Use only when you trust the agent to respond in bounded time.

## Waiting and retention

An `input-required` task waits for a caller decision. Use `task_reply` with a text `message` or the returned `interactionId` and a chosen `optionId`. The bridge never picks an option on the caller's behalf. Resolve `auth-required` through the agent's sign-in flow.

The bridge retains terminal tasks for one hour by default and tracks up to 1,000 tasks. Set `taskRetentionMs` or `maxTasks` to tune retention. When capacity is reached, the bridge evicts the oldest terminal tasks first. Running and waiting tasks remain tracked.

## Status forwarding

When an A2A agent reports intermediate status updates (e.g. "Analyzing data…", "Querying database…"), the bridge captures and surfaces them:

- In `task_status` responses: the latest agent status message is included in the artifact text.
- In `task_result` responses for still-running tasks: elapsed time and agent status are reported so the LLM can relay progress to the user.

## Graceful shutdown

The CLI handle returned by `runCli` exposes `stop()`. When running as a process:

- stdio: close STDIN from the client side.
- http: SIGINT / SIGTERM — wire your own signal handler via the SDK API if you need custom teardown.

## Reference performance

Measured on a 2022 M1 MacBook Air, stdio transport, fast-path:

| Metric                 | Value                   |
| ---------------------- | ----------------------- |
| p50 invocation latency | ~2 ms                   |
| p95 invocation latency | ≤ 25 ms                 |
| HTTP throughput        | ≥ 200 req/s (stateless) |

These are the baselines the CI performance gate enforces. Production numbers depend on the A2A agent's response time, which is outside the bridge's control.
