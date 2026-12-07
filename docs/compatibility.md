# Compatibility

What `a2a-mcp-skillmap` 1.0 runs on, what it has been run against, how each statement is checked, and what is still open. This is the one page that lists open items.

## Platforms

|                               | Supported              | How it is checked                                                                                                                                                                                                                      |
| ----------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Operating system              | Linux, macOS, Windows  | The [Compatibility workflow](../.github/workflows/compat.yml) runs the end-to-end suite and the packed-tarball check on `ubuntu-latest`, `macos-latest` and `windows-latest`, on every push and pull request to `main` and once a week |
| Node.js                       | 20 and later           | The same workflow uses Node.js 20, 22 and 24 on each operating system. The [release gate](../.github/workflows/ci.yml) runs lint, type checks, unit tests with coverage and the end-to-end suite on Linux with Node.js 20, 22 and 24   |
| Package                       | The npm tarball        | `scripts/pack-smoke.mjs`: `npm pack`, install into an empty project, `--help`, then MCP `initialize`, `tools/list` and one tool call through the installed binary                                                                      |
| Local run of all of the above | Windows 11, Node.js 24 | Unit tests, end-to-end suite and packed-tarball check pass                                                                                                                                                                             |

The badge on the [README](../README.md) shows the latest result of each workflow.

## A2A servers

Skillmap is an A2A client. The end-to-end suite starts the built CLI and drives it against three servers that share no code with each other:

| Server                                                                           | What it is                                                                                                                     | Used for                                                                                             |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| Reference SDK agent ([`tests/e2e/sdk-agent.mjs`](../tests/e2e/sdk-agent.mjs))    | An agent built only on the server of the official [`@a2a-js/sdk`](https://www.npmjs.com/package/@a2a-js/sdk) 1.3.0             | Protocol versions and bindings, results, input requests, non-streaming tasks, cancellation           |
| a2a-wrapper agent ([`tests/e2e/fixture`](../tests/e2e/fixture/))                 | A real [`@a2a-wrapper/core`](https://www.npmjs.com/package/@a2a-wrapper/core) 3.1 server with a scripted provider and no model | The same contracts on a second implementation, plus stream interruption, card refresh and late start |
| Blocking agent ([`tests/e2e/blocking-agent.ts`](../tests/e2e/blocking-agent.ts)) | A minimal A2A 0.3 JSON-RPC agent that answers `message/send` only when the task is done                                        | Requests that outlast the request timeout; cancelling a request the agent has not acknowledged       |

| A2A feature                                | Covered by the suite                                                                   |
| ------------------------------------------ | -------------------------------------------------------------------------------------- |
| A2A v1.0 over JSON-RPC                     | Reference SDK agent, a2a-wrapper agent                                                 |
| A2A v1.0 over HTTP+JSON (REST)             | Reference SDK agent (REST-only card), a2a-wrapper agent (REST-only card)               |
| A2A v0.3 over JSON-RPC                     | Reference SDK agent (pinned with `protocolVersion`), a2a-wrapper agent, blocking agent |
| A2A v0.3 over HTTP+JSON (REST)             | Reference SDK agent, from a card that offers nothing else                              |
| Streaming (SSE)                            | Both agents; resubscription after an interrupted stream on the a2a-wrapper agent       |
| Non-streaming, followed with `tasks/get`   | Both agents                                                                            |
| Card discovery                             | All three servers                                                                      |
| A card without a skills list               | Reference SDK agent                                                                    |
| Conditional card refresh (`If-None-Match`) | a2a-wrapper agent                                                                      |
| gRPC                                       | Not offered                                                                            |

A weekly [workflow](../.github/workflows/wrapper-compatibility.yml) repeats the suite against the latest published `@a2a-wrapper/core`.

Other A2A servers (for example ones built with the Python, Java, Go or .NET SDKs) use the same protocol messages. No such server runs in this repository's CI. A report of one that fails is welcome; see the end of this page.

## MCP clients

Skillmap is an MCP server built on the official `@modelcontextprotocol/sdk` 1.32.2.

| Client                                                | Transport                               | How it was checked                                                                                                                                                                                                                                                                        |
| ----------------------------------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MCP SDK client (`@modelcontextprotocol/sdk` `Client`) | stdio                                   | Every end-to-end test                                                                                                                                                                                                                                                                     |
| MCP SDK client                                        | Streamable HTTP, stateless and stateful | End-to-end tests for discovery, tool calls, deferred tasks, elicitation, `tools/list_changed`, `Host` and `Origin` checks                                                                                                                                                                 |
| Claude Code 2.1.330                                   | stdio                                   | One live run, as the MCP client inside an `a2a-claude` agent with a keyless model stub: the model was handed the `structuredContent` JSON of the tool result and received the answer in the default `artifact` mode                                                                       |
| Claude Desktop, Cursor, VS Code                       | stdio                                   | The launch commands in [`examples/mcp-clients`](../examples/mcp-clients/) follow each client's documented configuration format. Each command was started with the MCP SDK client and answered `initialize` and `tools/list`. The applications themselves are not part of an automated run |
| `curl`                                                | Streamable HTTP                         | The requests in [`examples/mcp-clients/http-client.md`](../examples/mcp-clients/http-client.md)                                                                                                                                                                                           |

MCP features used, and what happens without them:

| MCP feature                                     | Used for                                                                          | Without it                                                                    |
| ----------------------------------------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `tools/list`, `tools/call`                      | Everything                                                                        | Required                                                                      |
| `structuredContent`                             | The answer and the task fields as data                                            | The answer is also in `content`                                               |
| `notifications/progress` with a `progressToken` | Status lines while a call is open                                                 | Status is read with `task_status`                                             |
| `notifications/cancelled`                       | Cancelling the A2A task                                                           | `task_cancel`                                                                 |
| `notifications/tools/list_changed`              | Agents that come up late, refreshed cards                                         | The client lists tools again when it reconnects. Not sent over stateless HTTP |
| `elicitation`                                   | See [When an agent asks for input](task-workflow.md#when-an-agent-asks-for-input) | `task_reply`                                                                  |

## What the end-to-end suite proves

`npm run test:e2e` builds the package and runs the tests under [`tests/e2e`](../tests/e2e/) against the built CLI.

| Area            | Checked behaviour                                                                                                                                                                                                                                              | Test file                                                              |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Result contract | In each of the four response modes, a client that reads only `structuredContent` and a client that reads only `content` both get the answer, a waiting task and an error; a deferred task returns its answer in both fields over HTTP. Run against both agents | `tool-result.test.ts`                                                  |
| Protocol        | A2A 1.0 and 0.3, JSON-RPC and REST, streaming and non-streaming; a direct message answer; a `message` tool for a card without skills                                                                                                                           | `sdk-agent.test.ts`, `protocol.test.ts`                                |
| Transports      | Discovery and a tool call over stdio and Streamable HTTP; the package version in `serverInfo`; browser `Origin` validation; `tools.listChanged` is `true` on stdio and stateful HTTP and `false` on stateless HTTP                                             | `wrapper.test.ts`                                                      |
| Start-up        | An aliased agent is served while another configured agent is unreachable                                                                                                                                                                                       | `discovery.test.ts`                                                    |
| Card refresh    | A late agent's tools are added and the client is notified; conditional requests; removed skills disappear                                                                                                                                                      | `refresh.test.ts`                                                      |
| Endpoint policy | Card interfaces outside the configured origin and `allowedHosts` are not used                                                                                                                                                                                  | `protocol.test.ts`                                                     |
| Sessions        | The agent's session ID is returned and reused, in all four modes                                                                                                                                                                                               | `task-lifecycle.test.ts`                                               |
| Progress        | Progress notifications during the call and none after its result                                                                                                                                                                                               | `sdk-agent.test.ts`, `streaming.test.ts`                               |
| Long tasks      | A task longer than the request timeout returns its answer in the call; a deferred task finishes in the background and `task_result` returns the answer; a stream is resumed after an interruption                                                              | `non-streaming.test.ts`, `streaming.test.ts`                           |
| Cancel          | `task_cancel` and MCP request cancellation stop the task on the agent, for streaming and non-streaming agents; a request the agent has not acknowledged is dropped                                                                                             | `non-streaming.test.ts`, `streaming.test.ts`, `task-lifecycle.test.ts` |
| Input requests  | `task_reply` with text and with data, on streaming and non-streaming agents; elicitation over stdio and stateful HTTP; a declined form leaves the task waiting; `auth-required` is reported and never answered                                                 | `sdk-agent.test.ts`, `task-lifecycle.test.ts`, `elicitation.test.ts`   |

Unit, property and integration tests (`npm test`) cover the projector, naming, configuration, registry, task manager, authentication and both transport adapters without network access.

## Open items

Nothing here is known to be broken.

| Area                                                                                  | Status                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| First GitHub run of the cross-platform workflow for 1.0                               | The workflows are in the repository. Before the release-candidate branch was pushed, the suites had been run on Windows 11 with Node.js 24. Linux, macOS, Node.js 20 and Node.js 22 are confirmed by the first run of `ci.yml` and `compat.yml` |
| Claude Desktop, Cursor, VS Code as applications                                       | The documented launch commands were started with the MCP SDK client. A run inside each application is open                                                                                                                                      |
| Claude Code                                                                           | One live run with version 2.1.330, described above. Other versions and the HTTP transport are open                                                                                                                                              |
| Whether a given MCP client passes `content`, `structuredContent` or both to its model | Differs per client and version. The result carries the answer in both for that reason                                                                                                                                                           |
| MCP elicitation in desktop clients                                                    | Checked with the MCP SDK client. Support in each application depends on its version                                                                                                                                                             |
| A2A servers built with other SDKs than `@a2a-js/sdk`                                  | Not run in this repository                                                                                                                                                                                                                      |
| Linux arm64, Windows arm64, Alpine (musl)                                             | Not in CI. The package is pure JavaScript with no native modules                                                                                                                                                                                |
| Images, audio and file links in results                                               | Covered by unit tests of the projector. The end-to-end agents answer with text                                                                                                                                                                  |
| `blockPrivateNetworks` against real DNS                                               | Covered by unit tests; no end-to-end test resolves public names                                                                                                                                                                                 |
| OpenTelemetry client spans                                                            | Covered by unit tests with a stub tracer; no run against a collector                                                                                                                                                                            |

## Report an environment that fails

Open an [issue](https://github.com/shashikanth-gs/a2a-mcp-skillmap/issues/new) with the operating system, the Node.js version, the MCP client and its version, the A2A server and its protocol version, and the stderr log at `--log-level debug` with tokens removed.
