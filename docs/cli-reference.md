# CLI reference

```text
a2a-mcp-skillmap [options]
```

The command starts one MCP server for the configured A2A agents. With no transport option it speaks MCP on stdin and stdout, which is what an MCP client expects from a server it launches.

```bash
npx -y a2a-mcp-skillmap --a2a-url https://agent.example.com
```

A setting can come from a flag, an environment variable or the JSON file named by `--config`. A flag wins over a variable, and a variable wins over the file. `--a2a-url` and `A2A_MCP_AGENTS` replace the whole `agents` list of the file.

## Flags

| Flag                       | Environment variable        | Config key         | Default       | Meaning                                                                                                                                                              |
| -------------------------- | --------------------------- | ------------------ | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--a2a-url <url>`          | `A2A_MCP_AGENTS`            | `agents[].url`     | required      | Agent base URL or agent-card URL. Repeat the flag; separate URLs in the variable by commas                                                                           |
| `--config <path>`          |                             |                    |               | JSON configuration file                                                                                                                                              |
| `--transport <mode>`       | `A2A_MCP_TRANSPORT`         | `transport`        | `stdio`       | `stdio` or `http`                                                                                                                                                    |
| `--port <n>`               | `A2A_MCP_PORT`              | `http.port`        | `3000`        | HTTP port                                                                                                                                                            |
| `--host <address>`         | `A2A_MCP_HOST`              | `http.host`        | `127.0.0.1`   | HTTP bind address. A non-loopback address requires inbound authentication                                                                                            |
| `--response-mode <mode>`   | `A2A_MCP_RESPONSE_MODE`     | `responseMode`     | `artifact`    | `artifact`, `compact`, `structured` or `raw`. See [Tool results](tool-results.md)                                                                                    |
| `--fallback-tool <mode>`   | `A2A_MCP_FALLBACK_TOOL`     | `fallbackTool`     | `message`     | `message` or `none`: the tool for an agent whose card lists no skills                                                                                                |
| `--approvals <mode>`       | `A2A_MCP_APPROVALS`         | `approvals`        | `tool-result` | `tool-result` or `elicit`: how a request for input from an agent reaches a person. See [When an agent asks for input](task-workflow.md#when-an-agent-asks-for-input) |
| `--sync-budget-ms <ms>`    | `A2A_MCP_SYNC_BUDGET_MS`    | `syncBudgetMs`     | `30000`       | How long a call waits before it returns a task handle. `0` waits without limit                                                                                       |
| `--task-retention-ms <ms>` | `A2A_MCP_TASK_RETENTION_MS` | `taskRetentionMs`  | `3600000`     | How long a finished task stays readable                                                                                                                              |
| `--max-tasks <n>`          |                             | `maxTasks`         | `1000`        | Most tasks tracked at once                                                                                                                                           |
| `--require-all`            |                             | `requireAllAgents` | `false`       | Exit unless every agent resolves at start-up                                                                                                                         |
| `--card-refresh-ms <ms>`   |                             | `cardRefreshMs`    | `0`           | Interval for re-reading agent cards. `0` is off                                                                                                                      |
| `--log-level <level>`      | `A2A_MCP_LOG_LEVEL`         | `logging.level`    | `info`        | `trace`, `debug`, `info`, `warn`, `error` or `fatal`                                                                                                                 |
| `-h`, `--help`             |                             |                    |               | Print the options and exit                                                                                                                                           |

## Environment variables without a flag

| Environment variable             | Config key                        | Default     |
| -------------------------------- | --------------------------------- | ----------- |
| `A2A_MCP_INBOUND_AUTH_MODE`      | `http.inboundAuth.mode`           | `none`      |
| `A2A_MCP_INBOUND_AUTH_TOKEN`     | `http.inboundAuth.token`          |             |
| `A2A_MCP_INBOUND_AUTH_HEADER`    | `http.inboundAuth.headerName`     | `X-API-Key` |
| `A2A_MCP_RETRY_MAX_ATTEMPTS`     | `retry.maxAttempts`               | `3`         |
| `A2A_MCP_RETRY_INITIAL_DELAY_MS` | `retry.initialDelayMs`            | `500`       |
| `A2A_MCP_TRACE_FORWARDING`       | `propagation.forwardTraceContext` | `true`      |
| `A2A_MCP_PARENT_AGENT_ID`        | `propagation.parentAgentId`       |             |

## Settings that need a config file

Everything that differs per agent: `name`, `auth`, `headers`, `allowedHosts`, `transport`, `protocolVersion`, `blockPrivateNetworks`, `cardTimeoutMs`, `requestTimeoutMs`. Also `http.allowedHosts`, `http.allowedOrigins`, `http.stateful` and `propagation.propagatedMetadata`.

```json
{
  "agents": [
    {
      "name": "research",
      "url": "https://research.example.com",
      "auth": { "mode": "bearer", "token": "${RESEARCH_AGENT_TOKEN}" }
    },
    {
      "name": "billing",
      "url": "https://billing.example.com",
      "auth": { "mode": "api_key", "token": "${BILLING_AGENT_KEY}", "headerName": "X-Billing-Key" }
    }
  ]
}
```

String values may contain `${NAME}` or `${NAME:-default}`; they are replaced from the environment at start-up. `$${` gives a literal `${`. Tokens have no flag, so that they do not end up in shell history or process listings.

All keys are listed in the [Configuration reference](config-reference.md).

## Exit codes

| Code | Meaning                                                                                                                                                                   |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`  | The MCP client closed the stdio connection; SIGINT or SIGTERM; `--help`                                                                                                   |
| `1`  | Fatal error: no agent resolved, `--require-all` not met, a missing token for a configured auth mode, a non-loopback HTTP bind without inbound auth, an invalid flag value |
| `2`  | Configuration error: schema validation, an unreadable or invalid config file, an unset `${NAME}` variable                                                                 |
| `3`  | The HTTP port is in use or not permitted                                                                                                                                  |

The message for each case is on stderr. [Troubleshooting](../README.md#troubleshooting) lists them with their fixes.

## Output

- **stdout:** MCP messages on the stdio transport. Nothing on the HTTP transport.
- **stderr:** JSON log lines, and the one-line message of a fatal or configuration error.
