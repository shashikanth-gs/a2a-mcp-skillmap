# Tasks, progress, and approvals

Use the skill tool for the initial request. If the bridge returns a task handle, keep its `taskId` for task operations. Keep `sessionId` to continue the agent conversation in a later skill call.

```mermaid
flowchart TB
    Call["Call an MCP skill tool"] --> Settle{"What did the agent return?"}
    Settle -->|"Completed"| Output["Read the result"]
    Settle -->|"Running after sync budget"| Handle["Keep taskId"]
    Settle -->|"input-required"| Wait["Review waiting options"]
    Settle -->|"auth-required"| Auth["Authenticate with the agent"]
    Handle -->|"task_status or task_result"| Settle
    Handle -->|"task_cancel"| Cancel["Request remote cancellation"]
    Wait -->|"Explicit reply or form answer"| Settle
```

## Track long-running work

The sync budget defaults to 30 seconds. Tune it with `--sync-budget-ms` or the config key `syncBudgetMs`. Set it to `0` to wait without a bridge sync budget. Agent request timeouts still apply.

| Tool          | Input                            | Purpose                                              |
| ------------- | -------------------------------- | ---------------------------------------------------- |
| `task_status` | `{ "taskId": "…" }`              | Read the latest state and available progress         |
| `task_result` | `{ "taskId": "…" }`              | Fetch output or the current waiting or running state |
| `task_cancel` | `{ "taskId": "…" }`              | Ask the remote agent to cancel the task              |
| `task_reply`  | `taskId` plus an explicit answer | Continue a task waiting for input                    |

For an agent that supports streaming, Skillmap keeps receiving updates after returning a task handle. During an open MCP tool call, clients that provide a progress token can receive progress notifications. Use `task_status` for later updates. For agents without streaming, the bridge checks the remote state during task reads.

## Answer a paused task

An `input-required` result contains `taskId` and a `waiting` object. Review the question or permission request and its options before replying. If the agent offers an explicit choice, send the IDs from that result:

```json
{
  "taskId": "<taskId>",
  "interactionId": "<waiting.interactionId>",
  "optionId": "<one of waiting.options[].id>"
}
```

For a text question, use `{"taskId":"<taskId>","message":"<your answer>"}`. MCP clients with form elicitation can display the prompt over stdio or over HTTP with `http.stateful: true`. Dismissing the form leaves the request available for an explicit reply or cancellation while the agent still accepts input.

An `auth-required` result calls for authentication directly with the agent. The agent's interaction policy governs when an unanswered request expires.

## Continue a conversation

Use the returned `structuredContent.sessionId` on a later call to a skill on the same agent. In artifact mode it is also included in a metadata text block. The `sessionId` identifies an A2A conversation. A `taskId` identifies one tracked task. A stateful HTTP MCP session has a separate ID for the transport connection.

If the bridge reports `SESSION_TASK_RUNNING`, use the task ID in that result to check or cancel the existing task before sending the next request on the same conversation.
