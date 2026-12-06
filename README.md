# a2a-mcp-skillmap

**Turn each skill on an A2A agent into a tool your MCP client can call.**

A research agent that advertises `search` and `summarize` can appear in your client as `research__search` and `research__summarize`. Skillmap reads the Agent Card, registers a tool per skill, and sends calls back to the agent. Long-running work can report progress, pause for input, or be cancelled.

[![CI](https://github.com/shashikanth-gs/a2a-mcp-skillmap/actions/workflows/ci.yml/badge.svg)](https://github.com/shashikanth-gs/a2a-mcp-skillmap/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/a2a-mcp-skillmap.svg)](https://www.npmjs.com/package/a2a-mcp-skillmap)

[Quickstart](#quickstart) · [Local demo](#try-it-with-the-sample-agent) · [Docs](docs/README.md) · [Upgrade to 1.0](docs/migration-1.0.md)

## Quickstart

You need **Node.js 20 or newer**, an MCP client, and a reachable [A2A](https://a2aproject.org) agent URL. Your client starts the bridge as an [MCP](https://modelcontextprotocol.io) stdio server.

Add this to your Claude Desktop or Cursor MCP configuration and replace the sample URL with your agent's base URL or Agent Card URL. If you use VS Code or Copilot, follow the [client setup guide](docs/client-setup.md#vs-code-and-github-copilot).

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

Reload the MCP server and open the client's tool list. Select one of the agent's skills or ask the client to call it. For example, an agent named `research` with a `search` skill exposes `research__search`. Set `agents[].name` in a [bridge config](docs/client-setup.md#configure-multiple-agents-or-authentication) to choose a stable prefix.

### Try it with the sample agent

The bundled sample runs locally and needs no model or API key. From a checkout of this repository, start it in a terminal and leave it running:

```sh
npm install --prefix examples/sample-agent
npm start --prefix examples/sample-agent
```

Use `http://127.0.0.1:4003` in the client config above. Then call **`sample-agent__current_time`** with `{"message":"What time is it?"}`. Expect a UTC timestamp such as `2026-12-07T12:00:00.000Z` and a `sessionId` you can pass to a follow-up call. Follow the [source-build instructions](docs/client-setup.md#verify-a-source-checkout) to test the version in your checkout.

## How it works

```mermaid
flowchart TB
    A["Sample agent card<br/>current_time · slow_report"]
    B["a2a-mcp-skillmap<br/>Registers each advertised skill"]
    C["MCP client tool list<br/>sample-agent__current_time<br/>sample-agent__slow_report"]
    A -->|"Discover skills"| B
    B -->|"List MCP tools"| C
```

An MCP call goes back through Skillmap to the agent that advertised the skill. Quick replies come back in the same call. If work outlasts the sync budget, use the returned `taskId` to check status, collect the result, or cancel. If the agent asks for input, answer on that same task using `task_reply` or MCP form elicitation. See the [task and approval flow](docs/task-workflow.md).

## Documentation

| If you want to…                                       | Start here                                                                      |
| ----------------------------------------------------- | ------------------------------------------------------------------------------- |
| Connect Claude Desktop, Cursor, VS Code, or Inspector | [Client setup](docs/client-setup.md)                                            |
| Use aliases, multiple agents, or authenticated HTTP   | [Operator guide](docs/operator-guide.md)                                        |
| Handle progress, approvals, and follow-ups            | [Task workflow](docs/task-workflow.md)                                          |
| Diagnose missing tools or connection errors           | [Troubleshooting](docs/client-setup.md#troubleshooting)                         |
| Upgrade from 0.2.x                                    | [Migration guide](docs/migration-1.0.md)                                        |
| Embed the bridge or look up settings                  | [API reference](docs/api-reference.md) · [CLI reference](docs/cli-reference.md) |

## Compatibility and stability

| Component   | Support                                                                                                        |
| ----------- | -------------------------------------------------------------------------------------------------------------- |
| A2A         | 1.0 and 0.3 via JSON-RPC and HTTP+JSON (REST), with SSE for streaming agents                                   |
| MCP         | Stdio and Streamable HTTP via `@modelcontextprotocol/sdk` 1.32.2                                               |
| Node.js     | 20 or newer. CI covers Node 20 and 22                                                                          |
| a2a-wrapper | Tested with `@a2a-wrapper/core` 3.1.0. The wrapper's native integration uses the version pinned by the wrapper |

Starting with 1.0, the documented CLI flags and exit codes, config schema, tool names and input/output shapes, task tools and states, error codes, and defaults are the public contract. Breaking changes require a major release. The defaults are stdio, `127.0.0.1` for HTTP binds, `artifact` responses, and `info` logs on stderr. See [operational limits](docs/operator-guide.md#operational-limits) for deployment constraints.

[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md) · [MIT License](LICENSE)
