# Documentation

`a2a-mcp-skillmap` is an MCP server that turns each skill of any A2A agent into an MCP tool. Start with the [quickstart](../README.md#quickstart).

## Use it

| I want to                                                              | Read                                            |
| ---------------------------------------------------------------------- | ----------------------------------------------- |
| Connect Claude Desktop, Claude Code, Cursor, VS Code or another client | [Connect an MCP client](client-setup.md)        |
| Understand what a tool call returns                                    | [Tool results](tool-results.md)                 |
| Follow, cancel or continue a long task; keep a conversation            | [Tasks](task-workflow.md)                       |
| Fix an error message                                                   | [Troubleshooting](../README.md#troubleshooting) |
| Upgrade from 0.2.x                                                     | [Migrate to 1.0](migration-1.0.md)              |

## Run it

| I want to                                                | Read                                                                       |
| -------------------------------------------------------- | -------------------------------------------------------------------------- |
| Configure agents, HTTP, authentication, logs and tracing | [Operator guide](operator-guide.md)                                        |
| Look up a setting                                        | [Configuration reference](config-reference.md) (generated from the schema) |
| Look up a flag, an environment variable or an exit code  | [CLI reference](cli-reference.md)                                          |
| Review credentials and network policy                    | [Security](security.md)                                                    |
| See what is checked on which platform, client and server | [Compatibility](compatibility.md)                                          |

## Build on it

| I want to                                          | Read                                                                                              |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Know the tool inputs and what is sent to the agent | [API reference](api-reference.md#mcp-tools)                                                       |
| Embed the bridge in a Node.js program              | [API reference](api-reference.md#nodejs-api) · [programmatic examples](../examples/programmatic/) |
| Try it against a local agent                       | [Sample agent](../examples/sample-agent/)                                                         |
| Copy a config file                                 | [Example configs](../examples/configs/)                                                           |

## Work on it

| I want to                      | Read                                       |
| ------------------------------ | ------------------------------------------ |
| Set up, test and send a change | [Contributor guide](contributor-guide.md)  |
| Run the end-to-end suite       | [End-to-end tests](../tests/e2e/README.md) |
| Cut a release                  | [Releasing](releasing.md)                  |
| Update the public website      | [Site handoff](site-handoff.md)            |

For a bug, open a [GitHub issue](https://github.com/shashikanth-gs/a2a-mcp-skillmap/issues/new). Report vulnerabilities privately; see the [security policy](../SECURITY.md).
