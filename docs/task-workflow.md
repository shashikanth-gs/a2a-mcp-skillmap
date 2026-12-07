# Tasks, progress, cancel and sessions

How a tool call maps to an A2A task, what happens when the task takes long, and how to follow, cancel and continue it. The shape of every result on this page is defined in [Tool results](tool-results.md).

## The life of a call

```mermaid
flowchart TB
    call["tools/call research__search"] --> send["A2A message to the agent"]
    send --> fast{"Done within<br/>syncBudgetMs?"}
    fast -->|yes| answer["Result with the answer"]
    fast -->|no| handle["Result with taskId<br/>taskState: running"]
    handle --> follow["task_status / task_result"]
    follow -->|still running| follow
    follow -->|completed| answer
    handle --> cancel["task_cancel"]
```

1. The skill tool sends one A2A message to the agent.
2. If the agent finishes within the sync budget, the call returns the answer.
3. Otherwise the call returns a task handle, and the bridge keeps following the task in the background.
4. `task_status` and `task_result` read the task; `task_cancel` cancels it.

## Track long-running work

The sync budget is `syncBudgetMs`, 30 seconds by default (`--sync-budget-ms`, `A2A_MCP_SYNC_BUDGET_MS`). With `0` a call waits for the agent without limit.

| Tool          | Input                                      | Returns                                                                                                                            |
| ------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `task_status` | `{ "taskId": "..." }`                      | The state of the task and the agent's latest status line. Never an error for a task that failed or was cancelled                   |
| `task_result` | `{ "taskId": "..." }`                      | The answer when the task is `completed`. The current state while it runs or waits. An error result when it failed or was cancelled |
| `task_cancel` | `{ "taskId": "..." }`                      | The task after cancellation, `taskState: "cancelled"`                                                                              |
| `task_reply`  | `{ "taskId": "...", "message"?, "data"? }` | See [When an agent asks for input](#when-an-agent-asks-for-input)                                                                  |

`taskId` is the bridge's ID from the task handle. `task_status` and `task_result` do not answer at once for a running task: they wait until the task leaves the `running` state, for at most the sync budget. A model that calls `task_result` in a loop therefore makes one call per sync budget, not thousands.

### Task states

| `taskState`      | Meaning                                          | Next step                                   |
| ---------------- | ------------------------------------------------ | ------------------------------------------- |
| `running`        | The agent is working                             | `task_status`, `task_result`, `task_cancel` |
| `input-required` | The agent asked a question                       | `task_reply`, `task_cancel`                 |
| `auth-required`  | The agent needs the user to authenticate with it | Authenticate with the agent, `task_cancel`  |
| `completed`      | The answer is ready                              | `task_result`                               |
| `failed`         | The agent failed or rejected the task            | `task_result` returns the reason            |
| `cancelled`      | The task was cancelled                           | None                                        |

The last three are final. A finished task stays readable for `taskRetentionMs` (one hour by default); after that its `taskId` returns `TASK_EXPIRED`. The bridge tracks up to `maxTasks` tasks (1000 by default) and removes the oldest finished ones first.

## How the bridge follows a task

The agent card says whether the agent streams (`capabilities.streaming`). The operations are named below as in A2A 0.3 JSON-RPC; A2A 1.0 and the REST binding have the same operations.

| Agent                                 | How the task is followed                                                                                                                                                                                                                                                           |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Streaming                             | The message is sent with `message/stream` and the bridge reads the event stream (SSE). If the stream breaks, it resubscribes to the task, up to two times, then reads the task with `tasks/get`. When the task completes, the answer is read from the task as the agent stores it. |
| Non-streaming                         | The message is sent with `message/send` and `returnImmediately: true` (A2A 1.0; `blocking: false` in 0.3). The bridge then reads the task with `tasks/get`: first after 200 ms, then at growing intervals up to 2 seconds, until the task finishes or needs input.                 |
| Non-streaming, answers only when done | An agent that holds the `message/send` response until the task is finished works as well. That one request has no time limit.                                                                                                                                                      |

In both cases the following continues after a call has returned a task handle, so `task_status` shows fresh status lines without asking the agent again.

### Timeouts

Two per-agent limits bound single HTTP requests, not tasks:

- `cardTimeoutMs` (10 seconds): one agent-card request.
- `requestTimeoutMs` (60 seconds): one A2A request. For an event stream the limit applies until the response starts; the stream may then stay open for the life of the task. The `message/send` request of a non-streaming agent is exempt, because an agent may answer it only when the task is done.

A task may run much longer than `requestTimeoutMs`. A request that does exceed it fails with `A2A_PROTOCOL_ERROR` and the message `Agent request timed out`.

## Progress

While a tool call is open, each new status line from the agent is sent to the client as an MCP `notifications/progress` message with the line as `message` and a counter as `progress`. Two conditions apply, both from the MCP specification:

- the client sent a `progressToken` with the call;
- the call has not returned yet. After the result, no further progress is sent for that call. Read the status with `task_status`.

This holds for skill tools and for `task_reply`. For a non-streaming agent the status lines come from the `tasks/get` polls.

## Cancel

There are two ways to cancel, with the same effect:

- call `task_cancel` with the `taskId`;
- cancel the MCP request (`notifications/cancelled`) while the tool call is open.

The bridge sends A2A `tasks/cancel` to the agent and stops following the task. `task_cancel` returns `taskState: "cancelled"` when the agent confirms, and `TASK_CANCEL_FAILED` when it does not. `task_cancel` on a task that is already final returns `TASK_ALREADY_TERMINAL`.

`tasks/cancel` needs the agent's task ID. If the cancellation arrives before the agent has named the task, the bridge waits up to 2 seconds for the ID. If the agent still has not named the task, the bridge aborts the request that is in flight and reports the task as `cancelled`.

A cancelled MCP request returns an error result with the code `TASK_CANCELLED`.

<!-- approvals:begin (pending final design) -->

## When an agent asks for input

An A2A task can pause in the state `input-required` or `auth-required`. The tool result then has `taskState` set to that state and `waiting = { message, parts, messageId }`: the agent's own A2A status message, passed through unchanged.

- **Reply.** `task_reply { taskId, message?, data? }` sends an ordinary A2A message on the same task, with a text part (`message`), a data part (`data`, a JSON object), or both.
- **Elicitation.** When the MCP client declares the `elicitation` capability, the bridge shows the agent's question in an MCP form with one free-text field and sends the answer as the reply. This works over stdio and over Streamable HTTP with `http.stateful: true` (HTTP is stateless by default).
- **The bridge never answers on its own.** A declined, cancelled or empty form leaves the task waiting.
- **`auth-required` is never elicited.** `task_reply` on it returns `TASK_AUTH_REQUIRED`; authentication happens directly with the agent.

<!-- approvals:end -->

## Continue a conversation

Every result carries a `sessionId`, in `structuredContent.sessionId` and in the JSON block at the end of `content`. It is the A2A `contextId`: the agent's handle for one conversation.

- Leave `sessionId` out of a call to start a new conversation.
- Pass the `sessionId` of an earlier result to a skill tool of the same agent to continue that conversation.
- When the agent assigns its own `contextId`, the result carries the agent's value. Always use the latest one.

Three IDs appear in results, and they mean different things:

| ID          | Names                           | Used for                                |
| ----------- | ------------------------------- | --------------------------------------- |
| `sessionId` | One conversation with one agent | The `sessionId` argument of skill tools |
| `taskId`    | One tracked task, in the bridge | The task tools                          |
| `a2aTaskId` | The same task, on the agent     | Looking it up in the agent's own logs   |

The `Mcp-Session-Id` of a stateful HTTP connection is a fourth, unrelated ID: it names the MCP connection, not a conversation.

One task per session at a time: a skill call on a session that still has a running or waiting task returns `SESSION_TASK_RUNNING`. The error names the task (`details.runningTaskId`). Wait for it with `task_result`, cancel it with `task_cancel`, or start a new session.

## After a restart

Task records live in the memory of the bridge process. After a restart, earlier `taskId` values return `TASK_NOT_FOUND`. The agent still knows the conversation: a call with the old `sessionId` continues it.
