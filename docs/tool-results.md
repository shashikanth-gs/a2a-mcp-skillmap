# Tool results

What every tool call returns. This shape is part of the 1.0 contract: it changes only with a new major version.

The examples on this page are real results. They were captured from the built CLI over stdio against the reference agent of the test suite (`tests/e2e/sdk-agent.mjs`, built on the official `@a2a-js/sdk` server), with the MCP SDK client. IDs differ on every run.

## The rule

**A successful result carries the answer in both MCP result fields, in every response mode.**

- `content` holds the answer as MCP content blocks, followed by one text block with the session and task fields as JSON.
- `structuredContent` holds the same answer as plain text in `text`, next to the session and task fields.

A client that shows only `content` to its model and a client that reads only `structuredContent` receive the same answer. The end-to-end suite checks exactly that, in all four modes, against two different A2A servers (`tests/e2e/tool-result.test.ts`).

## `structuredContent`

```ts
{
  status: 'success',
  text: string,            // the answer, or what to do next for an unfinished task
  sessionId?: string,      // A2A contextId; pass it back to continue the conversation
  taskId?: string,         // present when the result describes a tracked task
  taskState?: 'running' | 'input-required' | 'auth-required' | 'completed' | 'failed' | 'cancelled',
  a2aTaskId?: string,      // the agent's own task ID, once the agent has named the task
  waiting?: { message?: string, parts?: unknown[], messageId?: string },

  artifacts?: object[],    // artifact, structured and raw modes
  metadata?: object,       // structured and raw modes
  raw?: unknown            // raw mode
}
```

| Field       | Present                                             | Meaning                                                                                                                 |
| ----------- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `status`    | Always                                              | `"success"`. A failed call has no `status`; see [Errors](#errors).                                                      |
| `text`      | Always                                              | The answer as text. See [How `text` is built](#how-text-is-built).                                                      |
| `sessionId` | When the agent or the bridge named the conversation | The A2A `contextId`. See [Sessions](task-workflow.md#continue-a-conversation).                                          |
| `taskId`    | Task handles and task tools                         | The bridge's ID for a tracked task. It is the argument of `task_status`, `task_result`, `task_cancel` and `task_reply`. |
| `taskState` | With `taskId`                                       | State of that task.                                                                                                     |
| `a2aTaskId` | With `taskId`, once known                           | The task ID on the agent, for correlating with the agent's own logs.                                                    |
| `waiting`   | `input-required` and `auth-required`                | The agent's request. See [When an agent asks for input](task-workflow.md#when-an-agent-asks-for-input).                 |
| `artifacts` | Per mode                                            | `artifact`: a summary. `structured` and `raw`: the full artifacts.                                                      |
| `metadata`  | `structured`, `raw`                                 | `{ agentUrl, skillId, durationMs, correlationId, a2aTaskId? }`.                                                         |
| `raw`       | `raw`                                               | The A2A payload: the one artifact or message as the agent sent it, or an array when there are several.                  |

A call that the agent answers within the sync budget has no `taskId`: there is nothing left to track. In `structured` and `raw` mode its `metadata.a2aTaskId` still names the agent's task.

## `content`

| Mode                 | Blocks, in order                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------------------ |
| `artifact` (default) | One typed block per part of the answer (see the table below), then the JSON block                |
| `compact`            | One text block with the answer, then the JSON block                                              |
| `structured`         | One text block with the answer, then the JSON block                                              |
| `raw`                | One text block with the answer, one text block with the A2A payload as JSON, then the JSON block |

"The JSON block" is one text block whose text is a JSON object with the fields `taskId`, `taskState`, `sessionId`, `a2aTaskId` and `waiting` that the result has. It is the last block. It is left out only when the result has none of these fields.

In `artifact` mode each part of the agent's answer becomes the MCP block that fits it:

| A2A part                               | MCP content block                                         | In `text`              |
| -------------------------------------- | --------------------------------------------------------- | ---------------------- |
| Text                                   | `{ "type": "text", "text" }`                              | The text               |
| Data (JSON)                            | `{ "type": "text", "text": "<the data as JSON>" }`        | The data as JSON       |
| File with a URL                        | `{ "type": "resource_link", "uri", "name", "mimeType"? }` | `[file: <name>] <uri>` |
| File with inline bytes, `image/*`      | `{ "type": "image", "data", "mimeType" }`                 | `[image: <mimeType>]`  |
| File with inline bytes, `audio/*`      | `{ "type": "audio", "data", "mimeType" }`                 | `[audio: <mimeType>]`  |
| File with inline bytes, any other type | `{ "type": "text", "text": "[file: <name>]" }`            | `[file: <name>]`       |

Image and audio bytes travel only in `content`, and only in `artifact` mode. In the other modes a file appears in the answer text as its label; `structured` and `raw` also carry the part, bytes included, inside `artifacts[].data`.

## How `text` is built

1. Each text part is taken as it is. Consecutive text parts of one artifact are the chunks of one streamed text, so they are joined without a separator.
2. A data part becomes its JSON. A file becomes a short label, as in the table above.
3. The blocks are joined by a blank line.

When a task is not finished, `text` is one line that names the task and the tool to call next:

- running: `Task <taskId> is still running (<n>s elapsed). <agent status line> Use task_status for progress or task_result for the final answer.`
- waiting for input: `Task <taskId> needs input. <agent's question> Use task_reply to continue this task.`
- waiting for authentication: `Task <taskId> requires authentication outside the bridge. <agent's message>`
- cancelled, from `task_cancel` or `task_status`: `Task <taskId> (cancelled).`

Which part of an A2A task is "the answer": its artifacts. A task that finished without artifacts is answered by the agent's last message. An agent that replies with a plain A2A message instead of a task is answered by that message.

## One real result per mode

The call is the same in all four: tool `Reference_SDK_Agent__chat` with `{ "message": "hello" }`. The agent streams its answer `echo: hello` as two chunks of one artifact.

### `artifact` (default)

```json
{
  "content": [
    { "type": "text", "text": "echo: hello" },
    { "type": "text", "text": "{\"sessionId\":\"1d1003ab-3376-47cf-a35f-0dc07d4a429a\"}" }
  ],
  "structuredContent": {
    "status": "success",
    "text": "echo: hello",
    "sessionId": "1d1003ab-3376-47cf-a35f-0dc07d4a429a",
    "artifacts": [
      {
        "type": "application/json",
        "name": "answer",
        "parts": [{ "kind": "text" }, { "kind": "text" }]
      }
    ]
  }
}
```

`artifacts` is a summary: `{ type, name?, parts?: [{ kind, mimeType?, name?, uri? }] }`. It says what each artifact holds and leaves the payload out, because the payload is already in `content` and in `text`.

### `compact`

```json
{
  "content": [
    { "type": "text", "text": "echo: hello" },
    { "type": "text", "text": "{\"sessionId\":\"44ee1402-63c6-4d5a-8b40-ccc309fb4179\"}" }
  ],
  "structuredContent": {
    "status": "success",
    "text": "echo: hello",
    "sessionId": "44ee1402-63c6-4d5a-8b40-ccc309fb4179"
  }
}
```

The smallest result: the answer and the session and task fields.

### `structured`

```json
{
  "content": [
    { "type": "text", "text": "echo: hello" },
    { "type": "text", "text": "{\"sessionId\":\"b5d6aa22-b555-4de7-aa33-17b7e8d3b359\"}" }
  ],
  "structuredContent": {
    "status": "success",
    "text": "echo: hello",
    "sessionId": "b5d6aa22-b555-4de7-aa33-17b7e8d3b359",
    "artifacts": [
      {
        "type": "application/json",
        "data": {
          "artifactId": "answer",
          "name": "answer",
          "description": "",
          "parts": [
            { "kind": "text", "text": "echo: " },
            { "kind": "text", "text": "hello" }
          ],
          "extensions": []
        }
      }
    ],
    "metadata": {
      "agentUrl": "http://127.0.0.1:4599",
      "skillId": "chat",
      "durationMs": 22,
      "correlationId": "3c84ed18-b8cf-4323-b732-bf3ecc352cea",
      "a2aTaskId": "36e1a1de-1790-4c80-8085-2d2d73c815a9"
    }
  }
}
```

`artifacts` is `[{ type, data, name? }]`: `data` is the artifact or message as the agent sent it, with parts in the form `{ kind: "text" | "data" | "file", ... }`.

### `raw`

```json
{
  "content": [
    { "type": "text", "text": "echo: hello" },
    {
      "type": "text",
      "text": "{\"artifactId\":\"answer\",\"name\":\"answer\",\"description\":\"\",\"parts\":[{\"kind\":\"text\",\"text\":\"echo: \"},{\"kind\":\"text\",\"text\":\"hello\"}],\"extensions\":[]}"
    },
    { "type": "text", "text": "{\"sessionId\":\"c0dbeac8-2b34-4f15-b360-74ba8e1a157e\"}" }
  ],
  "structuredContent": {
    "status": "success",
    "text": "echo: hello",
    "sessionId": "c0dbeac8-2b34-4f15-b360-74ba8e1a157e",
    "artifacts": [
      {
        "type": "application/json",
        "data": {
          "artifactId": "answer",
          "name": "answer",
          "description": "",
          "parts": [
            { "kind": "text", "text": "echo: " },
            { "kind": "text", "text": "hello" }
          ],
          "extensions": []
        }
      }
    ],
    "metadata": {
      "agentUrl": "http://127.0.0.1:4599",
      "skillId": "chat",
      "durationMs": 11,
      "correlationId": "95b2022f-5b7b-4fe3-a07e-6df4eac7c6de",
      "a2aTaskId": "a97a9506-eff9-4822-8958-312b65d6936f"
    },
    "raw": {
      "artifactId": "answer",
      "name": "answer",
      "description": "",
      "parts": [
        { "kind": "text", "text": "echo: " },
        { "kind": "text", "text": "hello" }
      ],
      "extensions": []
    }
  }
}
```

The first block is still the joined answer, so a reader does not have to reassemble streamed chunks from the raw JSON.

## A task handle

The same agent with `--sync-budget-ms 300` and a task that takes two seconds. The call returns after 300 ms, in the default mode:

```json
{
  "content": [
    {
      "type": "text",
      "text": "Task 197c278a-d1b1-4c2b-9cda-f5098e6e68cc is still running (0s elapsed). step 3/20 Use task_status for progress or task_result for the final answer."
    },
    {
      "type": "text",
      "text": "{\"taskId\":\"197c278a-d1b1-4c2b-9cda-f5098e6e68cc\",\"taskState\":\"running\",\"sessionId\":\"f518543c-bf72-4cee-bee8-98a79256cae5\",\"a2aTaskId\":\"14e65895-1467-4325-a4af-81e6c16749c4\"}"
    }
  ],
  "structuredContent": {
    "status": "success",
    "text": "Task 197c278a-d1b1-4c2b-9cda-f5098e6e68cc is still running (0s elapsed). step 3/20 Use task_status for progress or task_result for the final answer.",
    "taskId": "197c278a-d1b1-4c2b-9cda-f5098e6e68cc",
    "taskState": "running",
    "sessionId": "f518543c-bf72-4cee-bee8-98a79256cae5",
    "a2aTaskId": "14e65895-1467-4325-a4af-81e6c16749c4",
    "artifacts": [{ "type": "text/plain" }]
  }
}
```

`step 3/20` is the agent's latest status line. `task_status` and `task_result` return the same shape; once the task is done, `task_result` returns the answer with `taskState: "completed"`. [Tasks](task-workflow.md) describes the flow.

## Errors

A failed call has `isError: true`, and both fields name the error:

```json
{
  "content": [
    {
      "type": "text",
      "text": "Error [TASK_NOT_FOUND]: Unknown taskId: nope (correlation 40358c5f-64c0-40a1-aa7f-2d661ef7b820)"
    }
  ],
  "structuredContent": {
    "error": {
      "code": "TASK_NOT_FOUND",
      "message": "Unknown taskId: nope",
      "correlationId": "40358c5f-64c0-40a1-aa7f-2d661ef7b820",
      "details": { "taskId": "nope" }
    }
  },
  "isError": true
}
```

- `content[0].text` is `Error [CODE]: message (correlation <correlationId>)`.
- `structuredContent.error` is `{ code, message, correlationId, details? }`.
- The correlation ID is on every log line of that call.

Two errors are raised by the MCP layer before the bridge sees the call, and have no `structuredContent`: arguments that do not match the tool's input schema, and a tool name that does not exist. Both come back as `isError: true` with one text block, for example `MCP error -32602: Input validation error: Invalid arguments for tool Reference_SDK_Agent__chat: Invalid input: expected string, received undefined at message` and `MCP error -32602: Tool nope__nope not found`.

### Error codes in tool results

| Code                         | When                                                                                                                                                 |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VALIDATION_FAILED`          | A task tool was called without a `taskId`, or `task_reply` without a `message` or `data`. `details.fields` lists schema problems when there are any. |
| `TOOL_NOT_FOUND`             | The tool is not registered (for a caller that uses the engine directly; over MCP see above).                                                         |
| `SESSION_TASK_RUNNING`       | The `sessionId` of the call has a task that is still running. `details.runningTaskId` names it.                                                      |
| `TASK_NOT_FOUND`             | No task has this `taskId`.                                                                                                                           |
| `TASK_EXPIRED`               | The task finished and its record was removed after `taskRetentionMs`, or to make room.                                                               |
| `TASK_CAPACITY_EXCEEDED`     | `maxTasks` running or waiting tasks are tracked already.                                                                                             |
| `TASK_ALREADY_TERMINAL`      | `task_cancel` on a task that has finished, failed or been cancelled.                                                                                 |
| `TASK_CANCEL_FAILED`         | The agent did not confirm the cancellation.                                                                                                          |
| `TASK_CANCELLED`             | The MCP client cancelled the call, or the task was cancelled before the agent had named it.                                                          |
| `TASK_FAILED`                | `task_result` on a failed task for which the agent gave no reason.                                                                                   |
| `TASK_NOT_WAITING_FOR_INPUT` | `task_reply` on a task that is not in `input-required`.                                                                                              |
| `TASK_AUTH_REQUIRED`         | `task_reply` on a task in `auth-required`.                                                                                                           |
| `TASK_REPLY_FAILED`          | The reply could not be delivered to the agent. The task keeps waiting.                                                                               |
| `TASK_INVALID_TRANSITION`    | A task update arrived that the task's state does not allow.                                                                                          |
| `A2A_PROTOCOL_ERROR`         | The A2A request failed: no connection, a timeout (`Agent request timed out`), a refused redirect, or an invalid response.                            |
| `A2A_TASK_FAILED`            | The agent reported the task as failed. `message` is the agent's status text.                                                                         |
| `A2A_TASK_REJECTED`          | The agent rejected the task.                                                                                                                         |
| `A2A_TASK_CANCELLED`         | The task was cancelled on the agent. `task_result` returns this for a task cancelled with `task_cancel`.                                             |
| `A2A_EMPTY_RESPONSE`         | The agent sent an empty response, or its stream ended before it named a task.                                                                        |
| `A2A_UNKNOWN_RESULT`         | The agent's response is neither a task nor a message.                                                                                                |
| A number, such as `-32001`   | The agent answered with a JSON-RPC error. The code is the agent's JSON-RPC error code as a string; `message` is the agent's message.                 |

Codes outside tool results (start-up, HTTP, the programmatic API) are in the [API reference](api-reference.md#error-codes).

## How this relates to the MCP specification

The MCP specification suggests that a tool that returns `structuredContent` also puts the serialized JSON of it into a text block of `content`, for clients that do not read structured results. Skillmap serves the same clients differently: `content` holds the answer as natural blocks (text as text, images as images) and the session and task fields as one JSON block. The answer is therefore present once in each field and is not repeated as escaped JSON inside `content`.

Tools declare no `outputSchema`. The shape on this page is the contract.

## Reading a result in code

```js
const result = await client.callTool({ name: 'research__search', arguments: { message: 'hello' } });

if (result.isError) {
  const error = result.structuredContent?.error; // { code, message, correlationId, details? }
  throw new Error(error ? `${error.code}: ${error.message}` : result.content[0].text);
}

const { text, sessionId, taskId, taskState } = result.structuredContent;
if (taskState === 'running') {
  // call task_result with { taskId } to get the answer
} else if (taskState === 'input-required') {
  // see task-workflow.md#when-an-agent-asks-for-input
} else {
  console.log(text); // the answer; keep sessionId for the next turn
}
```

## Changing the mode

`--response-mode <mode>`, `A2A_MCP_RESPONSE_MODE`, or `responseMode` in the config file. The mode applies to every tool of the instance. A program that embeds the bridge can replace the projector altogether; see [`examples/programmatic/custom-projector.ts`](../examples/programmatic/custom-projector.ts).

The implementation is `src/core/response-projector.ts`.
