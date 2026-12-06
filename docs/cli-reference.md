# CLI Reference

All flags can also be supplied via environment variables or a JSON configuration file. Precedence is **CLI flag > env var > config file**.

## Flags

| Flag                       | Env var                     | Config key         | Default     | Notes                                                                                                                  |
| -------------------------- | --------------------------- | ------------------ | ----------- | ---------------------------------------------------------------------------------------------------------------------- |
| `--a2a-url <url>`          | `A2A_MCP_AGENTS`            | `agents[].url`     | _required_  | Repeatable; env var is comma-separated.                                                                                |
| `--transport <mode>`       | `A2A_MCP_TRANSPORT`         | `transport`        | `stdio`     | `stdio` \| `http`                                                                                                      |
| `--port <n>`               | `A2A_MCP_PORT`              | `http.port`        | `3000`      | HTTP port (1–65535).                                                                                                   |
| `--host <address>`         | `A2A_MCP_HOST`              | `http.host`        | `127.0.0.1` | HTTP listen address. Non-loopback binds require inbound authentication.                                                |
| `--response-mode <mode>`   | `A2A_MCP_RESPONSE_MODE`     | `responseMode`     | `artifact`  | `artifact` \| `structured` \| `compact` \| `raw`. See [operator guide](operator-guide.md#response-modes) for examples. |
| `--fallback-tool <mode>`   | `A2A_MCP_FALLBACK_TOOL`     | `fallbackTool`     | `message`   | `none` \| `message`. Controls what happens when an agent card advertises zero skills.                                  |
| `--sync-budget-ms <ms>`    | `A2A_MCP_SYNC_BUDGET_MS`    | `syncBudgetMs`     | `30000`     | Max milliseconds to wait for an A2A response before switching to async task polling. `0` = wait indefinitely.          |
| `--task-retention-ms <ms>` | `A2A_MCP_TASK_RETENTION_MS` | `taskRetentionMs`  | `3600000`   | Retention from transition to a terminal state.                                                                         |
| `--max-tasks <n>`          | —                           | `maxTasks`         | `1000`      | Maximum tracked tasks. Terminal tasks can be evicted early to admit new tasks.                                         |
| `--config <path>`          | —                           | —                  | —           | Path to a JSON config file.                                                                                            |
| `--require-all`            | —                           | `requireAllAgents` | `false`     | Fail startup when a configured agent cannot be resolved.                                                               |
| `--card-refresh-ms <ms>`   | —                           | `cardRefreshMs`    | `0`         | How often to refresh available agents. Unavailable agents are retried after partial startup.                           |
| `--log-level <level>`      | `A2A_MCP_LOG_LEVEL`         | `logging.level`    | `info`      | `trace` \| `debug` \| `info` \| `warn` \| `error` \| `fatal`                                                           |

## Additional env vars

These have no direct CLI flag; set via env or config.

| Env var                          | Config key                        | Default                             |
| -------------------------------- | --------------------------------- | ----------------------------------- |
| `A2A_MCP_RETRY_MAX_ATTEMPTS`     | `retry.maxAttempts`               | `3`                                 |
| `A2A_MCP_RETRY_INITIAL_DELAY_MS` | `retry.initialDelayMs`            | `500`                               |
| `A2A_MCP_INBOUND_AUTH_MODE`      | `http.inboundAuth.mode`           | `none`                              |
| `A2A_MCP_INBOUND_AUTH_TOKEN`     | `http.inboundAuth.token`          | —                                   |
| `A2A_MCP_INBOUND_AUTH_HEADER`    | `http.inboundAuth.headerName`     | `X-API-Key` (for `api_key`)         |
| `A2A_MCP_TRACE_FORWARDING`       | `propagation.forwardTraceContext` | `true` (`false`/`0`/`off` disables) |
| `A2A_MCP_PARENT_AGENT_ID`        | `propagation.parentAgentId`       | —                                   |

## Per-agent auth (config file only)

Use `agents[].headers` for gateway or tenant headers. JSON config string values support `${ENV}` and `${ENV:-default}`. Each agent can set `protocolVersion`, `transport`, `allowedHosts`, `blockPrivateNetworks`, `cardTimeoutMs`, and `requestTimeoutMs`. See the [multi-agent configuration example](client-setup.md#configure-multiple-agents-or-authentication).

CLI flags cannot carry per-agent credentials. Set them in the file or via environment variables your deployment pipeline injects.

```json
{
  "agents": [
    {
      "url": "https://agent-a.example.com",
      "auth": { "mode": "bearer", "token": "…" }
    },
    {
      "url": "https://agent-b.example.com",
      "auth": { "mode": "api_key", "token": "…", "headerName": "X-Custom-Key" }
    }
  ]
}
```

## Exit codes

| Code | Meaning                                                         |
| ---- | --------------------------------------------------------------- |
| `0`  | Graceful shutdown.                                              |
| `1`  | Unhandled fatal error.                                          |
| `2`  | Configuration error (invalid schema, missing agents, bad file). |
| `3`  | HTTP port unavailable.                                          |
