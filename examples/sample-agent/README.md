# Sample A2A Agent

A deterministic, no-LLM A2A agent you can run locally to drive the bridge end-to-end. It needs no API key and no network access. It is a stand-alone npm package under `examples/sample-agent/`, built on the official `@a2a-js/sdk` 1.3.0 server, and it is not part of the main build.

## What it exposes

Three skills, each exercising a different A2A reply path:

| Skill          | Reply path                                     | What it does                                                                                 |
| -------------- | ---------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `current_time` | Immediate `Message` (fast path)                | Returns an ISO-8601 timestamp. No Task lifecycle.                                            |
| `run_command`  | `Task` → working → artifact → completed        | Runs one of `date`, `uptime`, `whoami`, `hostname`, `pwd` via `execFile` and returns stdout. |
| `slow_report`  | Streaming `Task` with repeated working updates | Emits four progress updates over about one second, then the final artifact.                  |

The agent card advertises four interfaces, so any A2A client can connect:

| Protocol version | JSON-RPC       | HTTP+JSON (REST) |
| ---------------- | -------------- | ---------------- |
| A2A 1.0          | `/a2a/jsonrpc` | `/a2a/rest`      |
| A2A 0.3          | `/a2a/jsonrpc` | `/a2a/rest`      |

### Safety

`run_command` uses a **strict allowlist**, no shell interpretation (`execFile`, not `exec`), and no user-supplied argv. The agent only looks for one of the five allowlisted names in the request; nothing the caller sends reaches a process. If you want to extend it, change `SUPPORTED_COMMANDS` in `src/skills.ts` — don't accept user input.

## Run it

```bash
cd examples/sample-agent
npm install
npm start
```

You'll see:

```
sample-agent listening on http://127.0.0.1:4003
  agent card:   http://127.0.0.1:4003/.well-known/agent-card.json
  JSON-RPC:     http://127.0.0.1:4003/a2a/jsonrpc
  REST:         http://127.0.0.1:4003/a2a/rest
  health:       http://127.0.0.1:4003/health
  skills:       current_time, run_command, slow_report
```

Environment overrides:

- `PORT` (default `4003`)
- `HOST` (default `127.0.0.1`; set to `0.0.0.0` for non-local access)

## Use it through the bridge

In another terminal:

```bash
npx -y a2a-mcp-skillmap --a2a-url http://127.0.0.1:4003
```

The bridge resolves the Agent Card and registers seven MCP tools:

- `sample-agent__current_time`, `sample-agent__run_command`, `sample-agent__slow_report` — each takes `{ "message": string, "sessionId"?: string }`.
- `task_status`, `task_result`, `task_cancel`, `task_reply` — the [shared task tools](../../docs/task-workflow.md#track-long-running-work).

To pin the bridge to one protocol version or binding, use a config file with `protocolVersion` and `transport` on the agent entry; see [`../configs/agent-options.json`](../configs/agent-options.json).

## Wire it into VS Code

`.vscode/mcp.json`:

```json
{
  "servers": {
    "sample-agent": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "a2a-mcp-skillmap", "--a2a-url", "http://127.0.0.1:4003"]
    }
  }
}
```

Start the sample agent first, then reload the MCP server in VS Code.

## Quick tour you can try

From any MCP client attached to the bridge. The results below are what the bridge returns in the default `artifact` response mode; every result carries the answer in `structuredContent.text` and in the first `content` text block.

1. **Get an immediate reply.** Call `sample-agent__current_time` with `{"message":"What time is it?"}`:

   ```json
   {
     "status": "success",
     "text": "2026-12-06T22:19:35.898Z",
     "sessionId": "ea4a09c6-3f54-4fcb-b6ec-324353094bf3"
   }
   ```

2. **Run a task.** Call `sample-agent__run_command` with `{"message":"hostname"}`. `text` is the command's stdout. A message that names none of the five commands gets the reply `sample-agent: run_command needs one of: date, uptime, whoami, hostname, pwd`.

3. **See progress.** Call `sample-agent__slow_report` with `{"message":"Start the sample report"}` and a progress token. The client receives four `notifications/progress` messages before the result:

   ```json
   { "progress": 1, "message": "collecting system info" }
   { "progress": 2, "message": "identified user: <user>" }
   { "progress": 3, "message": "identified host: <host>" }
   { "progress": 4, "message": "capturing timestamp: 2026-12-06T22:19:36.924Z" }
   ```

   The result `text` is `report: <user>@<host> at 2026-12-06T22:19:36.924Z`.

4. **Follow a task handle.** Start the bridge with `--sync-budget-ms 300` and call `sample-agent__slow_report` again. The report takes about one second, so the call returns a handle instead of the report:

   ```json
   {
     "status": "success",
     "text": "Task 4f6baae5-… is still running (0s elapsed). identified user: <user> Use task_status for progress or task_result for the final answer.",
     "taskId": "4f6baae5-349b-4aa8-bc2b-0404ab2c03b8",
     "taskState": "running",
     "sessionId": "c3dc2e4e-803b-4748-8df0-3243983a06c4",
     "a2aTaskId": "d3607083-43f5-4d55-85c0-5afcf267f4be"
   }
   ```

   Pass `taskId` to `task_status` to read the latest progress line, and to `task_result` to get the report once `taskState` is `completed`.

## Use it from any A2A client

The agent also accepts a plain text message, so it works with A2A clients other than the bridge. Text that names an allowlisted command runs `run_command`, text containing the word `report` runs `slow_report`, and anything else gets the current time.

## Code layout

```
src/
├── skills.ts      — pure skill implementations + command allowlist
├── executor.ts    — routes messages, emits the right event shape per skill
└── server.ts      — Express wiring, agent card, JSON-RPC + REST handlers
```

No build step is needed — `tsx` runs the TypeScript directly. Type-check with `npx tsc --noEmit`.
