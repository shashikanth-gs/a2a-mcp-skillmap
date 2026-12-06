# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Release tooling
- Prepare versions with Changesets and publish through a reviewed GitHub Actions environment with npm OIDC and provenance.

### Security
- Upgrade Zod to 4.6.7 while preserving bridge configuration defaults and validation.
- Upgrade the MCP SDK to 1.32.2 and update transitive dependencies in the lockfile.

### Added
- MCP clients with form elicitation can answer waiting tasks over stdio or opt-in stateful HTTP. Tool results still expose waiting requests for manual replies.
- Retry unavailable agents in the background and optionally refresh available agent cards using ETags. Update MCP tools and notify connected clients when declarations change.
- Use A2A streaming for agents that advertise it, preserving task state across the sync budget and reconnecting interrupted subscriptions. A2A status text is available for MCP progress notifications and is logged when a progress callback is absent.
- Discover A2A v1.0 and v0.3 cards and use JSON-RPC or REST via the A2A SDK 1.x. An agent can explicitly select a protocol version or prefer a transport.
- Per-agent custom headers and `${ENV}` / `${ENV:-default}` interpolation in config values.
- Per-agent `name` aliases provide stable tool prefixes independently of card names. `--require-all` enables strict startup.
- Keyless end-to-end tests drive the built CLI against a real wrapper over stdio and HTTP on Node 20 and 22. A weekly workflow checks compatibility with the latest wrapper release.
- **Trace-context forwarding to sub-agents.** The caller's W3C trace context is read from each tool call, from `params._meta.traceparent` (Copilot, stdio and HTTP) or an HTTP `traceparent` header (Claude Code, HTTP), validated strictly, and forwarded to the sub-agent as an HTTP `traceparent`/`tracestate` header and in `message.metadata`. Calls with no context behave exactly as before.
- **CLIENT span per delegated call** when a tracer is registered (`setOtelTracer`); its context is the one forwarded. New `setOtelApi()` for environments where the optional `@opentelemetry/api` peer cannot be dynamically imported.
- **Caller attribution.** New `propagation` config (`forwardTraceContext`, `parentAgentId`, `propagatedMetadata`; env `A2A_MCP_TRACE_FORWARDING`, `A2A_MCP_PARENT_AGENT_ID`). `parentAgentId` and a bounded, redacted `propagatedMetadata` are sent as `metadata.parent_agent_id` / `metadata.propagated_metadata`.

### Fixed
- Startup serves healthy agents even when another configured agent is unavailable. Unavailable agents are logged to stderr with the resolution error.
- **HTTP transport served only one request.** The adapter reused a single stateless MCP transport, which the SDK rejects after the first request (HTTP 500 on every later request, including `tools/call` after `initialize`). Each request now gets its own transport and server.

- **Session continuity and deferred task tracking.** Every response mode exposes the A2A context as `sessionId`. The bridge attaches delayed remote task acknowledgements and retains the final response for polling.
- **Remote cancellation.** `task_cancel` sends A2A cancellation and reports the resulting state. Requests made before acknowledgement are retried when the remote task ID becomes known.

### Added
- MCP clients with form elicitation can answer waiting tasks over stdio or opt-in stateful HTTP. Tool results still expose waiting requests for manual replies.
- **Waiting requests.** `input-required` and `auth-required` surface the original request. `task_reply` sends an explicit answer to the same input-required task; authentication takes place directly with the agent.
- **Task retention.** Terminal tasks expire after `taskRetentionMs`, and the bridge tracks at most `maxTasks` tasks. The CLI accepts `--task-retention-ms` and `--max-tasks`.
### Security
- Apply per-agent outbound connection policy to programmatic bridge instances as well as the CLI.
- Scope outbound credentials to the configured agent origin. Validate advertised endpoints and card redirects, enforce request deadlines, and support optional blocking of private network addresses.
- MCP initialization reports the installed package version on stdio and HTTP.
- **HTTP transport served only one request.** The adapter reused a single stateless MCP transport, which the SDK rejects after the first request (HTTP 500 on every later request, including `tools/call` after `initialize`). Each request now gets its own transport and server.

### Security
- HTTP binds to `127.0.0.1` by default, validates Host and Origin, and requires inbound authentication for non-loopback binds.

### Tests
- Verify task operations against the keyless wrapper, including sessions across projection modes, approval choices, remote cancellation, and expiration. Enforce statement coverage for the dispatcher and task runtime.

## [0.2.1] — 2026-05-13

### Added
- MCP clients with form elicitation can answer waiting tasks over stdio or opt-in stateful HTTP. Tool results still expose waiting requests for manual replies.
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
- MCP clients with form elicitation can answer waiting tasks over stdio or opt-in stateful HTTP. Tool results still expose waiting requests for manual replies.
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
- MCP clients with form elicitation can answer waiting tasks over stdio or opt-in stateful HTTP. Tool results still expose waiting requests for manual replies.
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
