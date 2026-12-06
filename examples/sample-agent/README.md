# Sample A2A Agent

A deterministic, no-LLM A2A agent you can run locally to drive the bridge end-to-end. It's not part of the main build; it's a stand-alone npm package under `examples/sample-agent/`.

## What it exposes

Three skills, each exercising a different A2A reply path:

| Skill          | Reply path                                     | What it does                                                                                           |
| -------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `current_time` | Immediate `Message` (fast path)                | Returns an ISO-8601 timestamp. No Task lifecycle.                                                      |
| `run_command`  | `Task` → working → artifact → completed        | Runs one of `date`, `uptime`, `whoami`, `hostname`, `pwd` via `execFile` and returns stdout. Blocking. |
| `slow_report`  | Streaming `Task` with repeated working updates | Emits intermediate progress states, then the final artifact.                                           |

### Safety

`run_command` uses a **strict allowlist**, no shell interpretation (`execFile`, not `exec`), and no user-supplied argv. You cannot pass a free-form command to this agent. If you want to extend it, change `SUPPORTED_COMMANDS` in `src/skills.ts` — don't accept user input.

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

The bridge resolves the Agent Card and registers `sample-agent__current_time`, `sample-agent__run_command`, and `sample-agent__slow_report`. It also registers the four [shared task tools](../../docs/task-workflow.md#track-long-running-work).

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

From any MCP client attached to the bridge:

1. **Get an immediate reply.** Call `sample-agent__current_time` with `{"message":"What time is it?"}`. The result includes a UTC timestamp and a conversation `sessionId`.
2. **See progress.** Call `sample-agent__slow_report` with `{"message":"Start the sample report"}`. The agent emits status updates before returning the report. Clients that request MCP progress can show those updates during the call.
3. **Follow a task handle.** If your configured sync budget expires before the report finishes, use the returned `taskId` with `task_status` or `task_result`. The sample may finish within the budget and return its report inline.

## Code layout

```
src/
├── skills.ts      — pure skill implementations + command allowlist
├── executor.ts    — routes messages, emits the right event shape per skill
└── server.ts      — Express wiring, agent card, JSON-RPC handler
```

No build step is needed — `tsx` runs the TypeScript directly. Type-checking is available via `npx tsc --noEmit`.
