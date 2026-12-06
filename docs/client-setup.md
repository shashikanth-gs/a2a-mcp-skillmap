# Connect an MCP client

Use Node.js 20 or newer on the machine that will run Skillmap. The bridge needs a reachable A2A base URL or Agent Card URL. For a local agent, that URL must be reachable from the machine running the MCP server, including when the client runs in a container or a remote workspace.

[Claude Desktop and Cursor](#claude-desktop-and-cursor) · [VS Code and GitHub Copilot](#vs-code-and-github-copilot) · [Streamable HTTP](#streamable-http) · [Verify a source checkout](#verify-a-source-checkout) · [Troubleshooting](#troubleshooting)

## Claude Desktop and Cursor

Copy the [stdio configuration](../README.md#quickstart) and replace its example agent URL.

| Client         | Configuration                                                                                                      |
| -------------- | ------------------------------------------------------------------------------------------------------------------ |
| Claude Desktop | `claude_desktop_config.json` in `~/Library/Application Support/Claude/` on macOS or `%APPDATA%\Claude\` on Windows |
| Cursor         | Project-level `.cursor/mcp.json`                                                                                   |

Merge the `skillmap` entry into your existing `mcpServers` object. Reload the MCP server or restart the client, then look for tools named after your agent and its skills.

## VS Code and GitHub Copilot

Run **MCP: Add Server** from the Command Palette and choose **Command (stdio)**. Set the launch command to the following, replacing the URL. Name the server `skillmap` and choose a Copilot configuration destination when prompted.

```sh
npx -y a2a-mcp-skillmap --a2a-url https://agent.example.com
```

For an editor-managed workspace that uses `.vscode/mcp.json`, merge the entry from the [VS Code example](../examples/mcp-clients/vscode.json) into its top-level `servers` object. See the [VS Code MCP setup guide](https://code.visualstudio.com/docs/agent-customization/mcp-servers) for current configuration destinations.

## Configure multiple agents or authentication

Save a bridge configuration like this one as `bridge.json`:

```json
{
  "agents": [
    { "url": "https://research.example.com", "name": "research" },
    {
      "url": "https://compliance.example.com",
      "name": "compliance",
      "auth": { "mode": "bearer", "token": "${COMPLIANCE_API_TOKEN}" }
    }
  ]
}
```

Use `["-y", "a2a-mcp-skillmap", "--config", "/absolute/path/to/bridge.json"]` as the arguments to `npx`. Make sure the process that launches Skillmap has access to `COMPLIANCE_API_TOKEN`. The two agents produce distinct prefixes such as `research__search` and `compliance__review`. See [agent configuration and authentication](operator-guide.md#agent-configuration) for transport preferences and origin policy.

## Streamable HTTP

For a local HTTP client, start Skillmap yourself:

```sh
npx -y a2a-mcp-skillmap --a2a-url http://127.0.0.1:4003 --transport http --port 3000
```

In your client, choose **Streamable HTTP** and enter `http://127.0.0.1:3000/mcp`. For network deployments, configure authentication, the bind address, and the allowed Host and Origin values using the [operator guide](operator-guide.md#authentication).

## Verify a source checkout

Use this path to test a local build before its npm version is published. From the repository root, run:

```sh
npm ci
npm run build
npm install --prefix examples/sample-agent
npm start --prefix examples/sample-agent
```

Leave the sample agent running. In any local MCP client, use `node` as the command with these arguments. Replace the first argument with the absolute path to this checkout's compiled CLI.

```json
["/absolute/path/to/a2a-mcp-skillmap/dist/cli/index.js", "--a2a-url", "http://127.0.0.1:4003"]
```

For [MCP Inspector](https://github.com/modelcontextprotocol/inspector), start the Inspector using one of its supported Node.js versions, select **STDIO**, and enter the same command and arguments.

1. Connect and list tools. Look for `sample-agent__current_time`, `sample-agent__slow_report`, and the shared task tools.
2. Call `sample-agent__current_time` with `{"message":"What time is it?"}`.
3. Check the text result for a UTC timestamp and the structured result for `sessionId`. The timestamp and session ID vary on each run.

## Troubleshooting

| Symptom                                    | What to check                                                                                                                                                                                                                                        |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The client cannot start the bridge         | Run `node --version` and `npx --version` in the client's execution environment. For a source build, check that the absolute CLI path points to `dist/cli/index.js`.                                                                                  |
| The bridge starts but my tools are missing | Check that the agent serves an Agent Card and advertises the expected skills. Read stderr for discovery errors. Some agents may come online after the bridge starts. Reload the tool list if your client doesn't react to list-change notifications. |
| The stdio command waits in a terminal      | Start it through an MCP client. It reads protocol messages from stdin and writes diagnostic logs to stderr.                                                                                                                                          |
| HTTP returns 401 or 403                    | Check the inbound auth header for 401. Check the bridge's Host and Origin allowlists for 403, including the hostname and port the client actually sends.                                                                                             |
| The tool returned a `taskId`               | Call `task_status` or `task_result` using that ID. If the state is `input-required`, follow the [approval instructions](task-workflow.md#answer-a-paused-task).                                                                                      |

For persistent issues, use `--log-level debug` and include the correlation ID and relevant redacted log lines in the report.
