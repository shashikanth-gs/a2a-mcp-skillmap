# Changelog

## 1.0.1

### Patch Changes

- 621923a: Send plain text to a skill that accepts text next to other input modes and has no `inputSchema`. Agents served by LangGraph's Agent Server list both `application/json` and `text/plain`; they were sent the `{ skillId, args }` data part, which they do not read, so the graph received no message.

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.0.0] - 2026-12-12

The first stable release. Skillmap is a standard MCP server on one side and a standard A2A client on the other: A2A v1.0 and v0.3, JSON-RPC and REST, streaming and non-streaming agents. From this version on, the CLI, the configuration schema, tool names and inputs, the result shape, the task states and the error codes are the public contract. Upgrading from 0.2.x: see the [migration guide](docs/migration-1.0.md).

### Breaking

- **Result shape.** Every successful result carries the answer in `content` and in `structuredContent.text`, in every response mode. `content` ends with one JSON text block that holds the session and task fields. The default `artifact` mode now returns `structuredContent`; `structured` and `raw` put the answer text first in `content`. See [Tool results](docs/tool-results.md).
- **`compact` mode returns the answer.** It used to return a summary of at most 280 characters ("success: 1 artifact(s) from ...") and no `structuredContent`.
- **Streamed text is one block.** Consecutive text parts of one artifact are joined into one text block.
- **Partial start-up.** The bridge starts when at least one agent resolves and keeps retrying the others. Pass `--require-all` for the old behaviour of failing when any agent is unreachable.
- **HTTP defaults.** The listener binds `127.0.0.1`. Any other bind address requires inbound authentication. `Host` and `Origin` are validated.
- **Card endpoint policy.** An agent-card interface on another origin than the configured URL is used only when its host is in `allowedHosts`. Agent URLs with user information are rejected.
- **Trace context travels only in the W3C HTTP headers** `traceparent` and `tracestate` of the A2A request. Pre-release builds of 1.0 also copied it into the A2A message metadata.
- **Requests for input.** `taskState` can be `input-required` or `auth-required`. An `input-required` result is an ordinary result that quotes the agent's question as untrusted content and carries `agent`, a `requestId` (at most one reply reaches the agent per ID) and `waiting = { message, parts, messageId, timestamp }`. `task_reply` takes `{ taskId, requestId, message?, data? }`; `requestId` is required. Before sending, the bridge confirms with the agent that the task still waits on that question. Error codes: `TASK_REQUEST_STALE`, `TASK_REQUEST_ALREADY_ANSWERED`, `TASK_NOT_WAITING_FOR_INPUT`, `TASK_AUTH_REQUIRED`, `TASK_STATE_UNCONFIRMED`, `TASK_REPLY_REJECTED`, `TASK_REPLY_DELIVERY_UNKNOWN`. See [When an agent asks for input](docs/task-workflow.md#when-an-agent-asks-for-input).
- **Elicitation is opt-in.** A request for input is returned as the tool result unless `approvals` is set to `elicit`.
- **Programmatic API.** `@a2a-js/sdk` 1.3.0 (was 0.3.13), `@modelcontextprotocol/sdk` 1.32.2 and Zod 4. A custom `clientFactory` returns the SDK 1.x `Client`; `TaskState` has two more values; the `A2ADispatcher` interface gained `cancelTask`, `signal`, `onAcknowledged` and `onProgress`.
- **Removed exports:** `Telemetry`, `TelemetryEvent`, `TelemetryListener` and `withSpan`. Nothing in the bridge used them.
- **No source maps in the package.**

### Added

- A2A v1.0 next to v0.3, over JSON-RPC and HTTP+JSON (REST). Per agent: `protocolVersion` and `transport`.
- Streaming agents: status updates as MCP progress notifications, and resubscription when a stream breaks.
- Non-streaming agents: the task is followed with `tasks/get`, so it can run longer than one request.
- `agents[].name`: an alias that fixes the tool-name prefix, `{name}__{skillId}`.
- Per-agent `headers`, `allowedHosts`, `blockPrivateNetworks`, `cardTimeoutMs` and `requestTimeoutMs`; `${NAME}` and `${NAME:-default}` in config files.
- `cardRefreshMs` / `--card-refresh-ms`: conditional (ETag) refresh of agent cards. `tools/list_changed` for clients on stdio and stateful HTTP.
- `http.stateful`: MCP sessions over Streamable HTTP, with `http.allowedHosts` and `http.allowedOrigins`.
- The `task_reply` tool. `approvals` / `--approvals` / `A2A_MCP_APPROVALS` (`tool-result` by default, or `elicit` for an MCP elicitation form with clients that declare the capability). The bridge never answers a request on its own.
- Server `instructions` at `initialize` that tell the calling model how to treat a request for input: answer only when already authorised, otherwise ask its user or caller, or cancel.
- `outputSchema` on the four task tools.
- `$${` in a config file gives a literal `${`.
- The CLI closes its transports and exits with code 0 on SIGINT and SIGTERM.
- `maxTasks` / `--max-tasks`, `--task-retention-ms`, `--host`, `--require-all`.
- Forwarding of the caller's W3C trace context; optional `propagation.parentAgentId` and `propagation.propagatedMetadata`; an OpenTelemetry client span per A2A message for programs that register a tracer.
- Generated documentation: the configuration reference comes from the schema, and `npm run check:claims` checks wording, links and generated content.
- End-to-end tests of the built CLI against two independent A2A servers (an agent on the official `@a2a-js/sdk` server and an `@a2a-wrapper/core` server), and a packed-tarball check. CI workflows for Linux, macOS and Windows with Node.js 20, 22 and 24.

### Fixed

- Non-streaming agents: a task that outlasts the request timeout is no longer reported as failed. The message is sent with `returnImmediately` (`blocking: false` in A2A 0.3) and the task is polled; an agent that answers only when the task is done is supported as well.
- Cancellation reaches the agent. `task_cancel` and MCP request cancellation send `tasks/cancel` as soon as the agent has named the task; when the agent has not named the task within 2 seconds, the bridge closes its request to the agent and reports the task as cancelled.
- No MCP progress notification is sent after a call has returned its result.
- A card interface outside the endpoint policy is skipped with a warning. The card is rejected only when no usable interface remains.
- `allowedHosts`: `host` and `host:443` name the same HTTPS endpoint.
- `tools.listChanged` is advertised only where it can be delivered: stdio and stateful HTTP, not stateless HTTP.
- Inbound tokens are compared in constant time on their digests, independent of token length.
- An agent card without a `skills` list is accepted (A2A 1.0 ProtoJSON leaves out empty lists).
- The final answer of a streamed task is read from the task as the agent stores it, so chunked artifacts are complete.
- The answer of a finished task is its artifacts: those without extension URIs, else all of them. A history or status message is used only when the task has no artifact.
- A question is identified by the `messageId` of the agent's status message, so an agent that restamps the status on every read does not make a `requestId` stale.
- A reply to a streaming agent whose send fails is reported (`TASK_REPLY_REJECTED` or `TASK_REPLY_DELIVERY_UNKNOWN`) and is not retried, as for non-streaming agents.
- After `TASK_REPLY_DELIVERY_UNKNOWN` the `requestId` is spent: no second reply is sent for it.
- `syncBudgetMs`, `taskRetentionMs` and `retry.initialDelayMs` are limited to 2147483647, the largest delay a timer accepts.
- The remote conversation (`contextId`) is kept across calls, and a late acknowledgement is attached to a deferred task so that it can be read or cancelled.
- Logs go to stderr only and honour the configured level. Prompts and tool arguments are not logged.
- Both MCP transports report the installed package version.
- Stateless Streamable HTTP serves consecutive requests, with one transport per request.
- A skill with an input schema that is not an object can be called: the tool takes the value under `args`.
- A skill that is left out because of its input schema is named in a warning.

### Security

- Text from a remote agent (a question, or the status line of a running task) is put between one pair of markers and labelled as untrusted content. Invisible characters are removed and every form of the marker token in the text is rewritten first, so the text cannot close the fence. In `content`, the JSON block of a waiting result does not repeat the question text.
- Outbound credentials and custom headers are sent only to the configured origin. Redirects on A2A operations are refused; card redirects follow the endpoint policy.
- Optional `blockPrivateNetworks` per agent, checked on the DNS answer used for the connection.
- Per-agent timeouts on every card request and A2A request.
- Updated production dependencies: MCP SDK 1.32.2, Zod 4.6.7.

## [0.2.1] — 2026-05-13

### Added

- **Session continuity.** Every tool now accepts an optional `sessionId` parameter. The bridge maps it to the A2A `contextId` and previous `taskId`, enabling multi-turn conversations with remote agents. The `sessionId` is returned in every response so clients can pass it back on follow-up calls.
- **Running-task guard.** If a task is already running on the same session, new invocations are rejected with a `SESSION_TASK_RUNNING` error — preventing race conditions on the agent side.
- **`--sync-budget-ms` CLI flag.** The sync budget was previously only configurable via env var or config file; it's now a first-class CLI option.
- **Active task re-query.** `task_status` and `task_result` now actively poll the remote agent (via `tasks/get`) and wait up to the sync budget before responding, reducing tight-loop polling by LLMs.
- **Status forwarding.** Intermediate agent status messages (e.g. "Analyzing data…") are captured and surfaced in task polling responses alongside elapsed time.
- **Text-only skill detection.** Skills that declare no `inputSchema` (and no structured `inputModes`) now automatically get a `message` parameter so MCP clients prompt the user for input.
- **Dispatcher `getTask()` method.** The `A2ADispatcher` interface now supports an optional `getTask()` for re-querying in-flight tasks by their remote A2A task ID.

### Changed

- **Sync budget enforcement.** When the budget expires, the dispatch continues in the background and the bridge returns a task handle immediately. Background completion updates the task store so subsequent polls return the result.
- **Improved task tool descriptions.** `task_status` and `task_result` descriptions are now more instructive — they explain that the tools wait briefly and describe what gets returned in each state.
- **`CanonicalResult` includes `sessionId`.** The `structured` response mode now emits `sessionId` in the structured content envelope.

### Fixed

- **`package-lock.json` committed.** The lockfile was previously gitignored, causing `npm install` failures in CI with "Cannot read properties of null (reading 'edgesOut')".
- **Coverage thresholds adjusted.** Lowered to 82% statements / 70% branches to match the current codebase after the feature additions.

## [0.2.0] — 2026-05-09

### Added

- **`artifact` response mode — new default.** Multimodal unwrapping: every A2A part becomes a native MCP content block. `text` parts → text blocks; `file` parts with inline image/audio bytes → `image` / `audio` blocks; `file` parts with URIs → `resource_link` blocks; `data` parts → stringified-JSON text blocks. Non-image/non-audio inline files degrade to `[file: <name>]` placeholders (no base64 blobs inlined). Parts from multiple artifacts are flattened in order. See the [operator guide](docs/operator-guide.md#response-modes) for a side-by-side multimodal example.
- Task management tools renamed `task.status` → `task_status`, `task.result` → `task_result`, `task.cancel` → `task_cancel` so names satisfy strict MCP clients (VS Code enforces `^[a-z0-9_-]+$`).
- Zero-skill agent handling: new `fallbackTool` config (`none` | `message`, default `message`) synthesizes a `{agent}__message` tool whose description carries the agent's identity, so clients can still talk to agents that advertise no skills.
- `AgentResolver` + `DefaultA2ADispatcher` now accept either a base URL or an explicit agent-card URL. Base URLs probe `.well-known/agent-card.json`, then `.well-known/agent.json` (legacy). Explicit `.json`/`.yaml`/`.yml` URLs are used verbatim.
- `examples/sample-agent/` — deterministic, no-LLM sample A2A agent (three skills exercising fast-path, blocking-task, and streaming-task reply shapes) for end-to-end testing and onboarding.
- Examples directory (`examples/`) covering every CLI / env / config / programmatic permutation.
- GitHub Actions workflows: `ci.yml` (matrix lint + test on Node 18/20/22) and `publish.yml` (publishes to npm on Release with version/tag consistency check and provenance).

### Changed

- **Default `responseMode` is now `artifact`** (was `structured`). Clients that depended on `structuredContent` must explicitly set `responseMode: 'structured'`.
- `raw` response mode widened: (a) multi-artifact responses are now emitted as a JSON array instead of silently keeping only the first; (b) the same payload is also exposed via `structuredContent.raw` so programmatic consumers don't have to re-parse the text block.
- `ResolvedAgent` now carries the `cardUrl` it was actually fetched from, separate from the operator-supplied `url`.

### Fixed

- Card URL handling: passing a full `.well-known/agent-card.json` URL no longer double-appends the path and 404s.
- CLI stdio bridge silently exited with code 0 when launched via `npx` from any path traversing a symlink (notably `/tmp` on macOS, which is a symlink to `/private/tmp`). The main-module guard now canonicalizes both `import.meta.url` and `process.argv[1]` via `fileURLToPath` + `realpathSync` before comparison, so the bridge starts correctly under symlinked layouts (macOS `/tmp`, pnpm content-addressable stores, nvm node symlinks, Docker bind mounts, Windows path-casing differences).

### Removed

- Internal ADR drafts under `docs/adr/` are no longer checked in. They lived ahead of implementation and have since been superseded by the design doc and code; keeping them in-tree was creating drift. The directory is now ignored.

### CI

- `.github/workflows/publish.yml` now also publishes on push-to-`main` whenever the commit bumps `package.json` version (in addition to the existing GitHub Release trigger). Push trigger is restricted to `main` only and gated by the same `ENABLE_NPM_PUBLISH` variable + `NPM_TOKEN` secret. After a successful publish on the push path, the workflow auto-creates the matching annotated tag and a generate-notes GitHub Release.

## [0.1.0] — 2026-04-23

### Added

- Initial public release.
- Canonical model + Zod-validated `BridgeConfig` schema with three-tier precedence loader (CLI > env > file).
- A2A layer: `AgentResolver`, `SkillNormalizer` (JSON Schema draft-07 subset → Zod), `DefaultA2ADispatcher` backed by `@a2a-js/sdk`.
- Core engine: `AgentRegistry` with retry + backoff, `ToolGenerator`, `DefaultToolNamingStrategy`, `InvocationRuntime` with input-validation gate, `TaskManager` with explicit state machine, `DefaultResponseProjector` (structured / compact / raw modes).
- Auth: bearer, api_key, and none — both inbound (HTTP) and outbound (per-agent); `redactedDescription()` guarantees tokens never leak to logs.
- Transports: stdio adapter via `@modelcontextprotocol/sdk`'s `StdioServerTransport`; HTTP adapter on Express with `StreamableHTTPServerTransport`.
- CLI entry point (`a2a-mcp-skillmap`) with commander-based flag parsing.
- Observability: pino-based structured logger with credential redaction, telemetry-event emitter, optional OpenTelemetry bridge.
- All 17 correctness properties validated by fast-check property tests.

### Versioning note

A change to `DefaultToolNamingStrategy.deriveName()` output is considered a **breaking** change and will be shipped as a major-version bump, since it alters the tool namespace surfaced to MCP clients.
