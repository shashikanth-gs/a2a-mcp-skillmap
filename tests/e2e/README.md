# End-to-end tests

These tests start the built CLI (`dist/cli/index.js`) as a real process and drive it with the MCP SDK client over stdio and Streamable HTTP, against real A2A servers on loopback ports. No account, key or model is involved.

```bash
npm ci
npm --prefix tests/e2e/fixture ci
npm run test:e2e
```

`npm run test:e2e` builds first. The suite runs on Node.js 20, 22 and 24; CI runs it on Linux in the release gate (`ci.yml`) and on Linux, macOS and Windows in the compatibility workflow (`compat.yml`).

## The three A2A servers

| Fixture             | File                                     | What it is                                                                                                                     | Why it exists                                                                                        |
| ------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| Reference SDK agent | [`sdk-agent.mjs`](sdk-agent.mjs)         | An agent built only on the server of the official `@a2a-js/sdk`. A2A 1.0 and 0.3, JSON-RPC and REST, with or without streaming | Shows that the bridge works with a plain standards-following A2A server                              |
| a2a-wrapper agent   | [`fixture/`](fixture/)                   | A real `@a2a-wrapper/core` server with a scripted provider                                                                     | A second, independent implementation; also used for stream interruption, card refresh and late start |
| Blocking agent      | [`blocking-agent.ts`](blocking-agent.ts) | A minimal A2A 0.3 JSON-RPC server that answers `message/send` only when the task is done                                       | Requests that outlast the request timeout, and cancelling a request the agent has not acknowledged   |

The fixtures react to words in the prompt:

| Server              | Prompt contains | Behaviour                                                                                                                          |
| ------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Reference SDK agent | `direct`        | Answers with a plain message, without a task                                                                                       |
|                     | `ask`           | Pauses in `input-required` with the question `Which colour?`. An answer that contains `more` gets a second question, `Which size?` |
|                     | `sign-in`       | Pauses in `auth-required`                                                                                                          |
|                     | `slow <ms>`     | Reports a status line every 100 ms for that long, then answers `slow done`                                                         |
|                     | anything else   | Answers `echo: <prompt>`, streamed as two chunks                                                                                   |
| a2a-wrapper agent   | `slow`          | Emits progress before the answer                                                                                                   |
|                     | `approve`       | Requests a permission                                                                                                              |
|                     | anything else   | Echoes the prompt                                                                                                                  |

Run the reference agent on its own for manual checks:

```bash
node tests/e2e/sdk-agent.mjs '{"port":4599}'
node dist/cli/index.js --a2a-url http://127.0.0.1:4599
```

Its options are `port`, `streaming` (`false` for a non-streaming agent), `restOnly`, `legacyOnly` (A2A 0.3 only) and `noSkills`.

## Test files

| File                     | Covers                                                                                                                                                                                                                                                                                               |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tool-result.test.ts`    | The result contract in all four response modes, for a client that reads only `structuredContent` and one that reads only `content`, on both agents                                                                                                                                                   |
| `approvals.test.ts`      | Requests for input on both agents: the waiting result, `requestId`, stale and repeated replies, two concurrent replies, a second question, a reply after the agent gave up, `task_cancel`, `approvals: "elicit"` and its fallbacks, the server instructions and the `outputSchema` of the task tools |
| `sdk-agent.test.ts`      | Protocol versions and bindings, direct messages, `task_reply`, elicitation, `auth-required`, progress                                                                                                                                                                                                |
| `non-streaming.test.ts`  | Tasks followed with `tasks/get`, deferred tasks, cancellation, the blocking agent                                                                                                                                                                                                                    |
| `streaming.test.ts`      | Progress, resubscription after an interrupted stream, cancellation                                                                                                                                                                                                                                   |
| `task-lifecycle.test.ts` | Sessions in all four modes, replies with text and data, deferred tasks, expiry                                                                                                                                                                                                                       |
| `elicitation.test.ts`    | The elicitation form of `approvals: "elicit"` over stdio and stateful HTTP                                                                                                                                                                                                                           |
| `protocol.test.ts`       | A2A 1.0 and 0.3, REST-only cards, the endpoint policy                                                                                                                                                                                                                                                |
| `refresh.test.ts`        | Late agents, conditional card refresh, `tools/list_changed`                                                                                                                                                                                                                                          |
| `discovery.test.ts`      | Partial start-up and aliases                                                                                                                                                                                                                                                                         |
| `wrapper.test.ts`        | stdio and HTTP transports, `serverInfo`, `Origin` validation, `tools.listChanged`                                                                                                                                                                                                                    |

`harness.ts` starts the bridge and the servers; `card-gateway.ts` serves an agent card from another origin.

The a2a-wrapper fixture has its own lockfile, because its dependency ranges differ from the bridge's. A weekly workflow (`wrapper-compatibility.yml`) runs the suite against the latest published `@a2a-wrapper/core`.
