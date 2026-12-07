# Connect an MCP client

Skillmap is a standard MCP server. A client either launches it as a stdio server or connects to it over Streamable HTTP. You need Node.js 20 or later on the machine that runs skillmap, and an A2A agent URL that is reachable from that machine.

[Claude Desktop](#claude-desktop) · [Claude Code](#claude-code) · [Cursor](#cursor) · [VS Code](#vs-code) · [Any other client](#any-other-stdio-client) · [Streamable HTTP](#streamable-http) · [Several agents and tokens](#several-agents-and-tokens) · [From a source checkout](#from-a-source-checkout)

The snippets below are the ones in [`examples/mcp-clients`](../examples/mcp-clients/), where each file also shows a variant with a config file and a token.

## Claude Desktop

Merge the entry into `mcpServers` in `claude_desktop_config.json` (`~/Library/Application Support/Claude/` on macOS, `%APPDATA%\Claude\` on Windows), then restart Claude Desktop.

```json
{
  "mcpServers": {
    "skillmap": {
      "command": "npx",
      "args": ["-y", "a2a-mcp-skillmap", "--a2a-url", "https://agent.example.com"]
    }
  }
}
```

## Claude Code

```bash
claude mcp add --transport stdio skillmap -- \
  npx -y a2a-mcp-skillmap --a2a-url https://agent.example.com
```

On native Windows (not WSL), wrap `npx` in `cmd /c`:

```bash
claude mcp add --transport stdio skillmap -- cmd /c npx -y a2a-mcp-skillmap --a2a-url https://agent.example.com
```

Add `--scope project` to write the server to `.mcp.json` in the project. `claude mcp list` shows the registered servers; `/mcp` inside a session shows their status and tools. More in [`claude-code.md`](../examples/mcp-clients/claude-code.md).

## Cursor

Put the entry in `.cursor/mcp.json` in the project, or in `~/.cursor/mcp.json` for all projects.

```json
{
  "mcpServers": {
    "skillmap": {
      "command": "npx",
      "args": ["-y", "a2a-mcp-skillmap", "--a2a-url", "https://agent.example.com"]
    }
  }
}
```

## VS Code

Put the entry in `.vscode/mcp.json`. GitHub Copilot in VS Code uses the same file.

```json
{
  "servers": {
    "skillmap": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "a2a-mcp-skillmap", "--a2a-url", "https://agent.example.com"]
    }
  }
}
```

[`vscode.json`](../examples/mcp-clients/vscode.json) shows an `inputs` entry that makes VS Code ask for an agent token instead of storing it in the file.

## Any other stdio client

Every client that launches MCP servers needs the same two values:

| Field     | Value                                                              |
| --------- | ------------------------------------------------------------------ |
| Command   | `npx`                                                              |
| Arguments | `-y`, `a2a-mcp-skillmap`, `--a2a-url`, `https://agent.example.com` |

An agent runtime that loads MCP servers from its own configuration uses the same command. [a2a-wrapper](https://github.com/shashikanth-gs/a2a-wrapper) generates it from its `subAgents` setting; see [the README](../README.md#as-the-mcp-server-of-a-wrapped-agent).

## Streamable HTTP

Start skillmap yourself and point the client at the endpoint:

```bash
npx -y a2a-mcp-skillmap --a2a-url http://127.0.0.1:4003 --transport http --port 3000
```

The endpoint is `http://127.0.0.1:3000/mcp`. In Claude Code:

```bash
claude mcp add --transport http skillmap http://127.0.0.1:3000/mcp
```

The listener accepts connections from the same machine only. For other machines, set a bind address, inbound authentication and the allowed host names as described in the [operator guide](operator-guide.md#authentication). [`http-client.md`](../examples/mcp-clients/http-client.md) shows the wire format with `curl`, including authentication and stateful sessions.

## Several agents and tokens

Put the agents in a JSON file and pass it with `--config` in place of `--a2a-url`.

```json
{
  "agents": [
    { "name": "research", "url": "https://research.example.com" },
    {
      "name": "billing",
      "url": "https://billing.example.com",
      "auth": { "mode": "bearer", "token": "${BILLING_AGENT_TOKEN}" }
    }
  ]
}
```

```json
{
  "mcpServers": {
    "skillmap": {
      "command": "npx",
      "args": ["-y", "a2a-mcp-skillmap", "--config", "/absolute/path/to/bridge.json"],
      "env": {
        "BILLING_AGENT_TOKEN": "replace-with-agent-token"
      }
    }
  }
}
```

The tools are then named `research__<skillId>` and `billing__<skillId>`. The token is read from the environment that the client gives the server. All settings are in the [Configuration reference](config-reference.md).

## From a source checkout

To run a local build in place of the published package:

```bash
npm ci
npm run build
npm install --prefix examples/sample-agent
npm start --prefix examples/sample-agent
```

Leave the sample agent running. In the client, use `node` as the command and these arguments, with the absolute path of your checkout:

```json
["/absolute/path/to/a2a-mcp-skillmap/dist/cli/index.js", "--a2a-url", "http://127.0.0.1:4003"]
```

The tool list then holds `sample-agent__current_time`, `sample-agent__run_command`, `sample-agent__slow_report` and the four task tools. Call `sample-agent__current_time` with `{"message":"What time is it?"}`; the result carries a UTC timestamp and a `sessionId`.

## Troubleshooting

[Troubleshooting](../README.md#troubleshooting) in the README lists the messages the CLI prints, with their causes and fixes. Two points are specific to clients:

- **The client reports that the server failed to start.** Run the same command in a terminal. A configuration error is printed on stderr and the process exits; a working server prints nothing and waits for input.
- **A token from `${NAME}` is reported as unset.** The variable must be in the environment of the server process. Set it in the `env` block of the client's server entry.
