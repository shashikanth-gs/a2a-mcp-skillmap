# Examples

For the shortest route to a working call, start with [Client setup](../docs/client-setup.md). The examples below cover configuration sources, transports, programmatic integration, and MCP client setup for `a2a-mcp-skillmap` 1.0.

Everything here uses standard A2A (1.0 and 0.3) and standard MCP. The sample agent, every programmatic example, every config file, and every client command in this directory was run against the 1.0 build on Node 24; [What was run](#what-was-run) lists how.

| Directory                        | Contents                                                                                    |
| -------------------------------- | ------------------------------------------------------------------------------------------- |
| [`sample-agent/`](sample-agent/) | A keyless, deterministic A2A agent on `@a2a-js/sdk` 1.3.0 with three skills.                |
| [`configs/`](configs/)           | Six bridge config files, from one agent to per-agent options and inbound auth.              |
| [`programmatic/`](programmatic/) | Five TypeScript programs that embed the bridge through its public API.                      |
| [`mcp-clients/`](mcp-clients/)   | Setup for Claude Desktop, Claude Code, Cursor, VS Code, and any Streamable HTTP MCP client. |

## Don't have an A2A agent to test against?

See [`sample-agent/`](sample-agent/) — a stand-alone, no-LLM A2A agent with three skills: an immediate reply (`current_time`), a task (`run_command`, restricted to five allowlisted commands), and a streaming task with progress (`slow_report`). It serves A2A 1.0 and 0.3 over JSON-RPC and REST, so you can probe every bridge code path end-to-end without depending on any external service.

```bash
cd examples/sample-agent && npm install && npm start
# then, in another terminal, point the bridge at it:
npx -y a2a-mcp-skillmap --a2a-url http://127.0.0.1:4003
```

The bridge then exposes seven MCP tools: `sample-agent__current_time`, `sample-agent__run_command`, `sample-agent__slow_report`, and the task tools `task_status`, `task_result`, `task_cancel` and `task_reply`. Every successful result carries the answer in `structuredContent.text` and in the first `content` text block:

```json
{
  "status": "success",
  "text": "2026-12-06T22:19:35.898Z",
  "sessionId": "ea4a09c6-3f54-4fcb-b6ec-324353094bf3"
}
```

## Precedence recap

Every setting can come from three sources. Higher beats lower:

1. **CLI flag** (highest)
2. **Environment variable**
3. **Config file** (lowest)

This means you can keep a baseline in `bridge.json`, override per-environment via env vars, and override per-run via CLI flags — without editing anything. Config file strings also accept `${ENV}` and `${ENV:-default}`, which keeps credentials out of the file.

## Map of scenarios

| #   | Source mix                       | Transport | Inbound auth | Outbound (per-agent) auth | File                                                     |
| --- | -------------------------------- | --------- | ------------ | ------------------------- | -------------------------------------------------------- |
| 1   | CLI only                         | stdio     | —            | none                      | [CLI scenarios](#1-cli-only)                             |
| 2   | CLI only                         | http      | —            | none                      | [CLI scenarios](#1-cli-only)                             |
| 3   | Env vars only                    | stdio     | —            | none                      | [Env-var scenarios](#2-env-vars-only)                    |
| 4   | Env vars only                    | http      | bearer       | none                      | [Env-var scenarios](#2-env-vars-only)                    |
| 5   | Config file                      | stdio     | —            | none                      | `configs/minimal.json`                                   |
| 6   | Config file                      | stdio     | —            | bearer (per-agent)        | `configs/stdio-outbound-bearer.json`                     |
| 7   | Config file                      | stdio     | —            | none                      | `configs/tuned.json`                                     |
| 8   | Config file                      | http      | bearer       | mixed                     | `configs/http-full.json`                                 |
| 9   | Config file                      | http      | api_key      | none                      | `configs/http-apikey.json`                               |
| 10  | Config file — per-agent options  | http      | bearer       | bearer + custom headers   | `configs/agent-options.json`                             |
| 11  | Config file + CLI / env override | http      | bearer       | mixed                     | [Mixed sources](#4-mixed-sources-the-real-world-pattern) |
| 12  | Programmatic — minimal           | stdio     | —            | none                      | `programmatic/minimal.ts`                                |
| 13  | Programmatic — HTTP + auth       | http      | bearer       | bearer (optional)         | `programmatic/http-auth.ts`                              |
| 14  | Programmatic — custom projector  | stdio     | —            | none                      | `programmatic/custom-projector.ts`                       |
| 15  | Programmatic — custom storage    | stdio     | —            | none                      | `programmatic/custom-storage.ts`                         |
| 16  | Programmatic — observability     | stdio     | —            | none                      | `programmatic/observability.ts`                          |
| 17  | MCP client — Claude Desktop      | stdio     | —            | via `bridge.json`         | `mcp-clients/claude-desktop.json`                        |
| 18  | MCP client — Claude Code         | stdio     | —            | via `bridge.json`         | `mcp-clients/claude-code.md`                             |
| 19  | MCP client — Cursor              | stdio     | —            | via `bridge.json`         | `mcp-clients/cursor.json`                                |
| 20  | MCP client — VS Code             | stdio     | —            | via `bridge.json`         | `mcp-clients/vscode.json`                                |
| 21  | MCP client — networked (HTTP)    | http      | bearer       | —                         | `mcp-clients/http-client.md`                             |

---

## 1. CLI only

### Stdio, one agent, no auth (the 30-second path)

```bash
npx -y a2a-mcp-skillmap --a2a-url https://agent.example.com
```

### Stdio, multiple agents

```bash
npx -y a2a-mcp-skillmap \
  --a2a-url https://agent-a.example.com \
  --a2a-url https://agent-b.example.com
```

Tool names are `{agent}__{skill}`, where `{agent}` comes from the agent card name. To choose the prefix yourself, use a config file and set `name` on each agent.

### Stdio with response-mode override

The bridge supports four modes — `artifact` (default), `structured`, `compact`, `raw`. In every mode the answer is in `structuredContent.text` and in `content`; the mode decides how much detail travels next to it. See the [operator guide](../docs/operator-guide.md#response-modes) for side-by-side examples, including a multimodal one.

```bash
# Structured — the answer plus full artifacts and invocation metadata (agent URL, skill, duration, correlation ID)
npx -y a2a-mcp-skillmap --a2a-url https://agent.example.com --response-mode structured

# Compact — the answer and the session/task fields only, lowest tokens
npx -y a2a-mcp-skillmap --a2a-url https://agent.example.com --response-mode compact

# Raw — the original A2A payload as JSON (best for debugging or protocol-aware consumers)
npx -y a2a-mcp-skillmap --a2a-url https://agent.example.com --response-mode raw
```

Default is `artifact`, which unwraps A2A parts into native MCP blocks — text, image, audio, resource_link — so MCP clients render each block natively.

### HTTP, one agent, no inbound auth

```bash
npx -y a2a-mcp-skillmap \
  --a2a-url https://agent.example.com \
  --transport http \
  --port 3000
```

The listener binds to `127.0.0.1` and serves MCP Streamable HTTP at `http://127.0.0.1:3000/mcp`. Binding to another address with `--host` requires inbound auth.

### Tuning flags

```bash
npx -y a2a-mcp-skillmap \
  --a2a-url https://agent.example.com \
  --sync-budget-ms 10000 \
  --task-retention-ms 600000 \
  --max-tasks 200 \
  --card-refresh-ms 300000 \
  --require-all \
  --log-level debug
```

`--sync-budget-ms` is how long a tool call waits for the agent before it returns a task handle. `--require-all` makes startup fail when any agent is unreachable; without it the bridge starts with the agents it can reach and retries the rest. Run `npx -y a2a-mcp-skillmap --help` for the full list.

> **Why CLI can't carry tokens.** Inbound and outbound credentials are intentionally not accepted as CLI flags — they'd leak to shell history and `ps`. Use env vars or a config file for anything with a `token`.

---

## 2. Env vars only

See the [CLI reference](../docs/cli-reference.md) for settings with environment variable equivalents.

### Stdio, one agent

```bash
A2A_MCP_AGENTS=https://agent.example.com \
  npx -y a2a-mcp-skillmap
```

### Stdio, multiple agents (comma-separated)

```bash
A2A_MCP_AGENTS=https://agent-a.example.com,https://agent-b.example.com \
  npx -y a2a-mcp-skillmap
```

### HTTP with bearer inbound auth, all via env

```bash
A2A_MCP_AGENTS=https://agent.example.com \
A2A_MCP_TRANSPORT=http \
A2A_MCP_PORT=3000 \
A2A_MCP_INBOUND_AUTH_MODE=bearer \
A2A_MCP_INBOUND_AUTH_TOKEN="$MCP_BRIDGE_TOKEN" \
  npx -y a2a-mcp-skillmap
```

### HTTP with api-key inbound auth

```bash
A2A_MCP_AGENTS=https://agent.example.com \
A2A_MCP_TRANSPORT=http \
A2A_MCP_PORT=3000 \
A2A_MCP_INBOUND_AUTH_MODE=api_key \
A2A_MCP_INBOUND_AUTH_TOKEN="$MCP_BRIDGE_API_KEY" \
A2A_MCP_INBOUND_AUTH_HEADER=X-API-Key \
  npx -y a2a-mcp-skillmap
```

### Retry + response-mode tuning

```bash
A2A_MCP_AGENTS=https://agent.example.com \
A2A_MCP_RESPONSE_MODE=compact \
A2A_MCP_RETRY_MAX_ATTEMPTS=5 \
A2A_MCP_RETRY_INITIAL_DELAY_MS=250 \
A2A_MCP_SYNC_BUDGET_MS=60000 \
  npx -y a2a-mcp-skillmap
```

> **Env vars can't carry per-agent settings.** Different tokens, headers, names or protocol pins for different agents go in a config file (see next section).

---

## 3. Config file only

Config files express everything that is per agent: credentials, headers, tool-name prefix, protocol version, transport, timeouts. All examples live in `examples/configs/`. Files that hold credentials read them from the environment with `${ENV}`; the bridge exits with code 2 and names the variable when one is unset.

| File                                                                       | Shows                                                                                                                                                                                                                        | Environment it reads                                                                             |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| [`configs/minimal.json`](configs/minimal.json)                             | Just the required field: one agent URL.                                                                                                                                                                                      | —                                                                                                |
| [`configs/stdio-outbound-bearer.json`](configs/stdio-outbound-bearer.json) | Two named agents, each with its own bearer token.                                                                                                                                                                            | `AGENT_A_TOKEN`, `AGENT_B_TOKEN`                                                                 |
| [`configs/tuned.json`](configs/tuned.json)                                 | `compact` responses, no fallback tool, sync budget, task retention and cap, retry, debug logging.                                                                                                                            | —                                                                                                |
| [`configs/http-full.json`](configs/http-full.json)                         | HTTP with inbound bearer auth and three agents using bearer, API-key and no outbound auth.                                                                                                                                   | `MCP_BRIDGE_TOKEN`, `RESEARCH_AGENT_TOKEN`, `COMPLIANCE_AGENT_KEY`                               |
| [`configs/http-apikey.json`](configs/http-apikey.json)                     | HTTP with inbound API-key auth.                                                                                                                                                                                              | `MCP_BRIDGE_API_KEY`                                                                             |
| [`configs/agent-options.json`](configs/agent-options.json)                 | The 1.0 per-agent options — `name`, `allowedHosts`, `requestTimeoutMs`, `cardTimeoutMs`, `protocolVersion`, `transport`, `headers` — plus `requireAllAgents`, `cardRefreshMs` and a stateful HTTP session (`http.stateful`). | `MCP_BRIDGE_TOKEN`, `RESEARCH_AGENT_TOKEN`, `GATEWAY_KEY`, `RESEARCH_TENANT` (default `default`) |

Run any of them with `--config`:

```bash
npx -y a2a-mcp-skillmap --config examples/configs/minimal.json
```

### What the per-agent options do

From [`configs/agent-options.json`](configs/agent-options.json):

- `name` — the tool-name prefix: `research__<skill>`, `legacy__<skill>`. Unique, 1–32 letters, digits, `_` or `-`.
- `protocolVersion` — `"1.0"` or `"0.3"`. Pins the A2A version the bridge speaks to that agent. By default the bridge asks for a 1.0 card and accepts a 0.3 one.
- `transport` — `"json-rpc"` (preferred by default) or `"rest"`.
- `headers` — extra request headers for that agent, for example a gateway key or tenant. Sent only to the agent's own origin, on the card fetch and on every call.
- `allowedHosts` — other `host[:port]` values the agent card may point its interfaces at. Configured credentials and headers are not sent there.
- `cardTimeoutMs` / `requestTimeoutMs` — per-agent timeouts; defaults are 10 and 60 seconds.
- `requireAllAgents` (top level) — startup fails unless every agent resolves.
- `cardRefreshMs` (top level) — how often the bridge re-reads agent cards; connected stdio and stateful HTTP clients get a `tools/list_changed` notification when the tool list changes.
- `http.stateful` — the HTTP endpoint keeps MCP sessions (`mcp-session-id`), which carries those notifications and MCP elicitation.

---

## 4. Mixed sources (the real-world pattern)

Start with a checked-in config for baseline topology, override per-environment via env vars, override per-run via CLI flags.

### Config file + env var for credentials

`bridge.json` commits the topology (agent URLs, transport, port). Env vars inject secrets:

```bash
A2A_MCP_INBOUND_AUTH_MODE=bearer \
A2A_MCP_INBOUND_AUTH_TOKEN="$MCP_BRIDGE_TOKEN" \
  npx -y a2a-mcp-skillmap --config ./bridge.json
```

### Config file + CLI override for quick experiments

Base config says `responseMode: structured`; flip to `compact` for one run without editing:

```bash
npx -y a2a-mcp-skillmap --config ./bridge.json --response-mode compact
```

### Full three-tier merge

```bash
# file sets: agents, http.port=3000, responseMode=structured, logging.level=info
# env overrides: port=8080, log level
# CLI overrides: response mode for this invocation
A2A_MCP_PORT=8080 A2A_MCP_LOG_LEVEL=debug \
  npx -y a2a-mcp-skillmap --config ./bridge.json --response-mode raw
```

Result: agents from file, port from env, log level from env, response mode from CLI. `--a2a-url` and `A2A_MCP_AGENTS` replace the file's whole `agents` list, so keep them out of the mix when the file carries per-agent settings.

---

## 5. Programmatic (SDK)

When you need to embed the bridge in a larger Node service or customize a subsystem. Each program builds its configuration with `validateConfig`, which applies every default, and talks to the [sample agent](sample-agent/) unless `A2A_URL` names another agent.

| File                                                                   | Demonstrates                                                                                                         |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| [`programmatic/minimal.ts`](programmatic/minimal.ts)                   | Smallest `validateConfig` + `createBridge` + stdio.                                                                  |
| [`programmatic/http-auth.ts`](programmatic/http-auth.ts)               | HTTP transport with inbound bearer auth (`INBOUND_TOKEN`) and optional outbound bearer auth (`AGENT_TOKEN`).         |
| [`programmatic/custom-projector.ts`](programmatic/custom-projector.ts) | A `ResponseProjector` that keeps the standard result and adds the tool name and correlation ID.                      |
| [`programmatic/custom-storage.ts`](programmatic/custom-storage.ts)     | A file-backed `TaskStore`; a completed task stays readable through `task_status` after the bridge restarts.          |
| [`programmatic/observability.ts`](programmatic/observability.ts)       | pino logger with credential redaction, correlation IDs, caller attribution, and where the OpenTelemetry tracer goes. |

Run any of them with `tsx`, with the sample agent running:

```bash
npx tsx examples/programmatic/minimal.ts
INBOUND_TOKEN=my-mcp-secret npx tsx examples/programmatic/http-auth.ts
```

The stdio programs speak MCP on stdin/stdout, so launch them from an MCP client the same way you would launch the CLI. The examples import from `../../src/index.js` so they run from a checkout; in your project, import from `a2a-mcp-skillmap`.

Type-check the programmatic examples and the sample agent from the repository root:

```bash
npx tsc --noEmit -p examples/tsconfig.json
```

---

## 6. Embedding in MCP clients

Every stdio client runs the same command: `npx -y a2a-mcp-skillmap` followed by `--a2a-url <url>` or `--config <path>`.

| Client                     | File                                                                 | Where it goes                                                                                                                                                 |
| -------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Desktop             | [`mcp-clients/claude-desktop.json`](mcp-clients/claude-desktop.json) | Merge `mcpServers` into `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) or `%APPDATA%\Claude\claude_desktop_config.json` (Windows). |
| Claude Code                | [`mcp-clients/claude-code.md`](mcp-clients/claude-code.md)           | `claude mcp add …`, or `.mcp.json` at the project root.                                                                                                       |
| Cursor                     | [`mcp-clients/cursor.json`](mcp-clients/cursor.json)                 | `.cursor/mcp.json` in the project, or `~/.cursor/mcp.json` for all projects.                                                                                  |
| VS Code / GitHub Copilot   | [`mcp-clients/vscode.json`](mcp-clients/vscode.json)                 | `.vscode/mcp.json`. The `inputs` entry makes VS Code prompt for the agent token and keep it out of the file.                                                  |
| Any Streamable HTTP client | [`mcp-clients/http-client.md`](mcp-clients/http-client.md)           | Wire-level `curl` calls against `POST /mcp`: headers, auth, stateless and stateful sessions.                                                                  |

Each file shows one server that takes the agent URL on the command line and one that reads a `bridge.json`. Pick one, replace the URL or path, and remove the other. Where an entry sets `AGENT_API_TOKEN`, `bridge.json` reads it as `"token": "${AGENT_API_TOKEN}"`.

---

## Validation

Every CLI / env / config path is validated by the same Zod schema. Mistakes fail fast with exit code 2 and one line listing every bad field:

```bash
$ npx -y a2a-mcp-skillmap --config ./broken.json
Configuration error: Configuration validation failed: http.port: Too big: expected number to be <=65535; responseMode: Unsupported value
```

A `${ENV}` reference to an unset variable fails the same way:

```bash
$ npx -y a2a-mcp-skillmap --config examples/configs/http-full.json
Configuration error: Required environment variable RESEARCH_AGENT_TOKEN is unset
```

See [`docs/cli-reference.md`](../docs/cli-reference.md#exit-codes) for the full exit-code table.

## What was run

All of the following ran against `a2a-mcp-skillmap` 1.0.0 (`node dist/cli/index.js`, the binary `npx -y a2a-mcp-skillmap` starts) on Node 24, with the sample agent on `127.0.0.1`:

- **Sample agent** — through the bridge over stdio with the MCP SDK client: `tools/list` (seven tools), `current_time`, `run_command`, `slow_report` with a progress token (four progress notifications, then the report), and with `--sync-budget-ms 300` the task handle followed by `task_status` and `task_result`. Directly: A2A 1.0 JSON-RPC, A2A 0.3 JSON-RPC and A2A 1.0 REST `SendMessage` calls.
- **Config files** — each file loaded through the bridge's config loader, then the CLI started with `--config` on a copy whose agent URLs point at local sample agents. For every file: MCP `initialize`, `tools/list`, and a `current_time` and `run_command` call per agent. A recording proxy in front of the agents confirmed the outbound side: bearer and API-key credentials per agent, the `X-Tenant` and `X-Gateway-Key` headers from `${ENV}` values, `A2A-Version: 0.3` over REST for the agent pinned to `"protocolVersion": "0.3"` and `"transport": "rest"`, and `A2A-Version: 1.0` over JSON-RPC for the others. The HTTP configs answered `401` without credentials; `agent-options.json` assigned an `mcp-session-id`.
- **Programmatic examples** — each program started with `tsx` and driven over its transport: a tool call through `minimal.ts`, `custom-projector.ts` (result carries `tool` and `correlationId`) and `observability.ts` (redacted token and correlation IDs in the log); a task handle, `task_status` and `task_result` through `custom-storage.ts`, then `task_status` for the same task from a second process; `401` without the token and `tools/list` plus a tool call with it through `http-auth.ts`.
- **MCP client files** — every stdio command in `claude-desktop.json`, `cursor.json`, `vscode.json` and `claude-code.md` (12 commands) started and answered MCP `initialize` and `tools/list`. Every `curl` command in `http-client.md` ran against the HTTP transport, including the `401`, `403`, `406` and stateful-session cases.
- **Type-check** — `npx tsc --noEmit -p examples/tsconfig.json` passes for `programmatic/` and `sample-agent/src/`.
