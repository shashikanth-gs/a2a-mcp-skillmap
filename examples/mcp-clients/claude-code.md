# Claude Code

Claude Code launches the bridge as a stdio MCP server. Register it with `claude mcp add`, or commit a `.mcp.json` file so everyone who opens the project gets the same server.

## Command line

Everything after `--` is the command Claude Code runs. Options such as `--transport`, `--scope` and `--env` go before the server name.

```bash
claude mcp add --transport stdio skillmap -- \
  npx -y a2a-mcp-skillmap --a2a-url https://agent.example.com
```

On native Windows (not WSL), wrap `npx` in `cmd /c`:

```bash
claude mcp add --transport stdio skillmap -- cmd /c npx -y a2a-mcp-skillmap --a2a-url https://agent.example.com
```

With a bridge config file and a token for the agent. `bridge.json` reads the token as `${AGENT_API_TOKEN}`:

```bash
claude mcp add --transport stdio --env AGENT_API_TOKEN=replace-with-agent-token skillmap -- \
  npx -y a2a-mcp-skillmap --config /absolute/path/to/bridge.json
```

Add `--scope project` to write the server to `.mcp.json` in the current project instead of your personal settings. `claude mcp list` shows the registered servers; inside a session, `/mcp` shows their status and tools.

## Project file: `.mcp.json`

The equivalent of the two commands above, checked in at the project root:

```json
{
  "mcpServers": {
    "skillmap": {
      "command": "npx",
      "args": ["-y", "a2a-mcp-skillmap", "--a2a-url", "https://agent.example.com"]
    },
    "skillmap-config": {
      "command": "npx",
      "args": ["-y", "a2a-mcp-skillmap", "--config", "/absolute/path/to/bridge.json"],
      "env": {
        "AGENT_API_TOKEN": "${AGENT_API_TOKEN}"
      }
    }
  }
}
```

Claude Code expands `${VAR}` and `${VAR:-default}` in `.mcp.json` from its own environment, so the file carries no secret.

## A bridge that is already running (HTTP)

When the bridge runs with `--transport http` (see [`http-client.md`](http-client.md)), register its endpoint instead of a command:

```bash
claude mcp add --transport http skillmap http://127.0.0.1:3000/mcp \
  --header "Authorization: Bearer $MCP_BRIDGE_TOKEN"
```

```json
{
  "mcpServers": {
    "skillmap": {
      "type": "http",
      "url": "http://127.0.0.1:3000/mcp",
      "headers": {
        "Authorization": "Bearer ${MCP_BRIDGE_TOKEN}"
      }
    }
  }
}
```

## What you get

With the [sample agent](../sample-agent/) at `http://127.0.0.1:4003`, the server exposes `sample-agent__current_time`, `sample-agent__run_command`, `sample-agent__slow_report`, and the task tools `task_status`, `task_result`, `task_cancel` and `task_reply`.
