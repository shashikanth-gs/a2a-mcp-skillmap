<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/banner-light.svg">
    <img alt="a2a-mcp-skillmap — turn any A2A agent into an MCP tool server" src="docs/assets/banner-light.svg" width="100%">
  </picture>
</p>

# a2a-mcp-skillmap

[![CI](https://github.com/shashikanth-gs/a2a-mcp-skillmap/actions/workflows/ci.yml/badge.svg)](https://github.com/shashikanth-gs/a2a-mcp-skillmap/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/a2a-mcp-skillmap.svg)](https://www.npmjs.com/package/a2a-mcp-skillmap)
[![node](https://img.shields.io/node/v/a2a-mcp-skillmap.svg)](https://nodejs.org)
[![license](https://img.shields.io/github/license/shashikanth-gs/a2a-mcp-skillmap.svg)](LICENSE)

**Expose A2A agent skills as MCP tools.**

Point it at one or more [A2A](https://a2aproject.org) agent URLs and it resolves their skill cards, projects every skill as an [MCP](https://modelcontextprotocol.io) tool, and serves the result over stdio or HTTP. Your MCP client sees ordinary tools; the bridge handles everything behind the scenes — validation, task lifecycle, auth, response shaping.

```bash
npx a2a-mcp-skillmap --a2a-url https://agent.example.com
```

---

## Why this bridge

|                                       |                                                                                                                                                                                                  |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **One tool per skill, not per agent** | Each A2A skill becomes its own MCP tool — `research-agent__search`, `research-agent__summarize`. LLMs pick the right one like any other typed function; no fuzzy "agent-of-many-things" wrapper. |
| **Native content blocks**             | The default `artifact` mode converts text, images, audio, and file links to MCP content blocks and includes conversation metadata.                                                               |
| **Task lifecycle**                    | Calls exceeding the sync budget return a `taskId`. Use `task_status` and `task_result` for updates, `task_cancel` to request remote cancellation, and `task_reply` to answer waiting requests.   |
| **Stable tool names**                 | Configure a unique `agents[].name` for the `{name}__{skillId}` prefix. When omitted, the agent card name supplies the prefix. Long names and collisions use a deterministic hash.                |
| **Pluggable where it matters**        | Response projector, tool-naming strategy, storage backends, and auth providers are all swappable interfaces with sensible defaults.                                                              |

---

## What you get out of the box

- **Two transports**, same engine: stdio for local MCP clients, Streamable HTTP for networked deployments.
- **Session continuity** — pass a `sessionId` across calls to maintain multi-turn conversations with agents. The bridge handles A2A context/task threading automatically.
- **Four response modes** — `artifact` (default, multimodal), `structured` (canonical envelope), `compact` (short summary), and `raw` (A2A artifact data). Each mode returns task and session metadata. See the [operator guide](docs/operator-guide.md#response-modes).
- **Structured JSON logs** (pino) with automatic correlation IDs tying every log line, every telemetry event, and every OpenTelemetry span to a single tool invocation.
- **OpenTelemetry** — programmatic integrations can register a tracer with `setOtelTracer(tracer)`.
- **Graceful startup.** The bridge logs card resolution failures to stderr and serves tools for the agents it can reach. It exits if all agents fail. Set `requireAllAgents: true` in the config or pass `--require-all` to exit if any agent fails.

---

## Quickstart

Three ways to run the bridge, in order of effort.

### 1. One agent, stdio, no config file

The simplest setup. Point it at a single A2A agent and let it listen on stdin/stdout — that's what an MCP client (Claude Desktop, VS Code, Inspector) expects when it launches the bridge as a child process.

```bash
npx a2a-mcp-skillmap --a2a-url https://agent.example.com
```

Every skill the agent advertises now shows up as a tool in your MCP client.

### 2. Multiple agents over HTTP, with a config file

When you have more than one agent, need per-agent credentials, or want to serve MCP over the network instead of stdin — use a config file. Save the following as `bridge.json` (anywhere you like — the path is passed on the command line):

```json
{
  "agents": [
    { "url": "https://research-agent.example.com", "name": "research" },
    {
      "url": "https://compliance-agent.example.com",
      "name": "compliance",
      "auth": { "mode": "bearer", "token": "${COMPLIANCE_API_TOKEN}" }
    }
  ],
  "transport": "http",
  "http": {
    "port": 3000,
    "inboundAuth": { "mode": "bearer", "token": "${MCP_BRIDGE_TOKEN}" }
  },
  "responseMode": "artifact"
}
```

Then start the bridge against that file:

```bash
npx a2a-mcp-skillmap --config ./bridge.json
```

The bridge retries unavailable agents in the background after a successful startup. Set `cardRefreshMs` or `--card-refresh-ms` to periodically check available agents. The default `0` disables periodic checks for available agents. Failed checks preserve the last valid card. Connected stdio and stateful HTTP clients receive `notifications/tools/list_changed` when the available tools change.

The bridge supports A2A 1.0 and 0.3 over JSON-RPC and REST. It requests a 1.0 card by default and accepts a 0.3 card. Set `protocolVersion` to `"0.3"` or `"1.0"` to pin an agent's version. The default transport preference is JSON-RPC then REST. Set `transport: "rest"` in an agent entry to prefer REST.

The bridge sends configured credentials and custom `headers` only to the origin of each `agents[].url`. `allowedHosts` permits other endpoints by exact hostname and optional port, with no bridge credentials. `blockPrivateNetworks: true` requires public addresses. `cardTimeoutMs` defaults to 10000 and `requestTimeoutMs` to 60000. Use `${ENV}` or `${ENV:-default}` in config string values to supply credentials and other settings from the environment.

Set an optional `name` on an agent to use it as the prefix in `{name}__{skillId}`. Names must be unique, with 1–32 ASCII letters, digits, underscores, or hyphens. Entries without `name` use the card name. The bridge sanitizes and limits tool names to 64 characters, adding a hash when truncating or resolving a collision. The task tools are global.

With both environment variables set, the bridge serves MCP at `http://127.0.0.1:3000/mcp` and uses `MCP_BRIDGE_TOKEN` to authenticate the MCP client. The compliance agent receives its separate outbound credential on the configured origin.

### 3. Embed in your own Node app (programmatic SDK)

```ts
import { createBridge, DefaultA2ADispatcher, loadConfig } from 'a2a-mcp-skillmap';

const config = loadConfig({ filePath: './bridge.json' });
const bridge = createBridge(config, {
  dispatcher: new DefaultA2ADispatcher(),
  // swap any default here — projector, naming, stores, auth providers
});

await bridge.start();
// ... bridge.engine.listTools(), bridge.engine.callTool(name, args)
await bridge.stop();
```

---

## Using with MCP clients

### VS Code (GitHub Copilot / Kiro)

Add the bridge to your workspace MCP config at `.vscode/mcp.json` (or `.kiro/settings/mcp.json` for Kiro):

```json
{
  "mcpServers": {
    "research-agent": {
      "command": "npx",
      "args": ["-y", "a2a-mcp-skillmap", "--a2a-url", "https://research-agent.example.com"]
    }
  }
}
```

For multiple agents or auth, point to a config file instead:

```json
{
  "mcpServers": {
    "my-agents": {
      "command": "npx",
      "args": ["-y", "a2a-mcp-skillmap", "--config", "./bridge.json"]
    }
  }
}
```

Restart the MCP server from the command palette and the agent's skills appear as tools in your chat.

### Claude Desktop

Add to your Claude Desktop config (`~/Library/Application Support/Claude/claude_desktop_config.json` on macOS, `%APPDATA%\Claude\claude_desktop_config.json` on Windows):

```json
{
  "mcpServers": {
    "research-agent": {
      "command": "npx",
      "args": ["-y", "a2a-mcp-skillmap", "--a2a-url", "https://research-agent.example.com"]
    }
  }
}
```

Restart Claude Desktop. The agent's skills will appear as available tools in your conversation.

### Cursor

Add to your Cursor MCP config at `.cursor/mcp.json` in your project root:

```json
{
  "mcpServers": {
    "research-agent": {
      "command": "npx",
      "args": ["-y", "a2a-mcp-skillmap", "--a2a-url", "https://research-agent.example.com"]
    }
  }
}
```

### Tips

- Use `--sync-budget-ms 10000` for interactive use (faster task-handle responses).
- Set `--log-level warn` in MCP client configs to keep stderr quiet.
- For agents requiring auth, use a config file — don't put tokens in args where they may appear in process listings.

---

## How it works

```
┌──────────────┐     MCP (stdio / HTTP)    ┌─────────────────────────┐     A2A (JSON-RPC)     ┌──────────────┐
│  MCP Client  │ ◀───────────────────────▶ │   a2a-mcp-skillmap      │ ◀────────────────────▶ │  A2A Agent   │
└──────────────┘                           │ ┌─────────────────────┐ │                        └──────────────┘
                                           │ │ AgentRegistry       │ │
                                           │ │ ToolGenerator       │ │     ↻ resolves & refreshes agent cards
                                           │ │ InvocationRuntime   │ │     ↻ validates args (Zod) pre-dispatch
                                           │ │ TaskManager         │ │     ↻ tracks long-running jobs
                                           │ │ ResponseProjector   │ │     ↻ shapes result per mode
                                           │ └─────────────────────┘ │
                                           └─────────────────────────┘
```

All external data — agent cards, skill schemas, MCP tool calls — is validated at ingress and normalized into a canonical internal model before any logic runs. That boundary is why behavior stays deterministic: the engine never sees raw wire data.

---

## Session continuity (multi-turn conversations)

Successful delegation results and task handles include `structuredContent.sessionId`, the remote A2A `contextId`. Pass it back on the next call to continue the conversation with the same agent.

```jsonc
// First call — no sessionId
{ "message": "What's the weather in Berlin?" }

// Response includes sessionId
{ "sessionId": "a1b2c3...", "artifacts": [...] }

// Follow-up — pass sessionId back
{ "message": "And tomorrow?", "sessionId": "a1b2c3..." }
```

If a previous task on the same session is still running, the bridge rejects the new call with a `SESSION_TASK_RUNNING` error and tells the LLM to wait or cancel first — preventing race conditions on the agent side.

When the agent returns `input-required`, the result includes `taskId` and a `waiting` object. Call `task_reply` with `{ taskId, message }` for a text answer or `{ taskId, interactionId, optionId }` to choose an advertised option. An `auth-required` result calls for authentication directly with the agent.

Clients with MCP form elicitation can present the answer prompt over stdio or HTTP with `http.stateful: true`. Declining or dismissing the form leaves the task available for explicit reply or cancellation while the agent is still accepting input.

---

## Sync budget

The sync budget controls how long the bridge waits for an A2A agent to respond before switching to async task polling. Default: 30 000 ms. Set to `0` to wait indefinitely.

```bash
# Wait up to 10 seconds, then return a task handle
npx a2a-mcp-skillmap --a2a-url https://agent.example.com --sync-budget-ms 10000
```

When the budget expires:

1. The bridge immediately returns a `taskId` to the MCP client.
2. The A2A dispatch continues in the background.
3. The LLM can poll via `task_result` or `task_status` — both actively re-query the remote agent and wait briefly before responding, so the LLM doesn't hammer the tool in a tight loop.

---

## Documentation

- **[Examples](examples/)** — every supported way to start the bridge (CLI, env, config file, programmatic, embedded in MCP clients), with copy-pasteable snippets.
- **[API reference](docs/api-reference.md)** — every exported symbol, its parameters, return types, and error conditions.
- **[CLI reference](docs/cli-reference.md)** — every flag, env var, config key, and exit code.
- **[Operator guide](docs/operator-guide.md)** — transport selection, authentication, response modes, session continuity, sync budget, observability, reference performance.
- **[Contributor guide](docs/contributor-guide.md)** — dev setup, commit conventions, review process, release process.
- **[Security](docs/security.md)** — threat model, secret handling, vulnerability reporting.
- **[Traceability matrix](docs/traceability-matrix.md)** — every requirement mapped to design, code, and tests.

---

## Compatibility

| Component      | Support                                                                             |
| -------------- | ----------------------------------------------------------------------------------- |
| A2A            | 1.0 and 0.3 agent cards and operations via `@a2a-js/sdk` 1.3.0                      |
| A2A transports | JSON-RPC and HTTP+JSON (REST). SSE for agents advertising streaming                 |
| MCP            | Stdio and Streamable HTTP via `@modelcontextprotocol/sdk` 1.32.2                    |
| Node.js        | ESM on Node.js 20 or newer. CI covers Node 20 and 22                                |
| a2a-wrapper    | CI exercises `@a2a-wrapper/core` 3.1.0. A weekly workflow checks the latest wrapper |

## Stability

Starting with 1.0, the documented CLI flags and exit codes, configuration schema, tool names and their input and output shapes, task tools and states, error codes, and runtime defaults are the public contract. Breaking changes to that contract require a major release. MCP defaults to stdio, HTTP binds to `127.0.0.1`, responses use `artifact` mode, and logs go to stderr at `info` level. See the [migration guide](docs/migration-1.0.md) for the changes from 0.2.x.

## Known limitations

- Task and stateful HTTP session records live in memory and are lost on restart. Conversation context is maintained by the remote agent.
- If a card's endpoint, protocol binding, version, or tenant changes, drain active tasks before switching the card. A live subscription keeps its connection while subsequent task operations use the refreshed route.
- Agents without streaming are queried for status during task polling. A running task can be cancelled once its remote ID is available.
- OAuth, mTLS and gRPC are outside the built-in transports and authentication schemes.
- Native wrapper discovery uses the skillmap version pinned in the wrapper. The standalone MCP bridge can be configured independently. A wrapper must pass the per-agent `name` to use it as the prefix.
- The bridge projects a subset of JSON Schema draft-07 for tool inputs. OpenTelemetry requires a programmatically registered tracer and the optional `@opentelemetry/api` peer.

---

## Contributing

Issues and PRs welcome. See the [contributor guide](docs/contributor-guide.md) for setup and conventions. Security issues go through [GitHub Security Advisories](../../security/advisories/new) — please don't open public issues for suspected vulnerabilities.

## License

[MIT](LICENSE)
