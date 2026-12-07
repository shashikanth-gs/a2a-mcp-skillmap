# Security

What the bridge trusts, what it protects, and the settings that matter. The short form is the [production checklist](../README.md#production-checklist). To report a vulnerability, follow the [security policy](../SECURITY.md).

## Trust model

| Party          | Trust                                                                                                                                   |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| The MCP client | Over stdio: trusted, it launched the process. Over HTTP: every request must pass the Host, Origin and credential checks                 |
| The A2A agents | You choose them. Their cards and answers are treated as data: validated, never executed. Their answers reach your model as tool results |
| The operator   | Supplies the configuration and the tokens                                                                                               |

The bridge runs no code from agents or clients, writes nothing to disk and starts no other process.

## Inbound: MCP clients

- **stdio** opens no port and has no authentication.
- **HTTP binds `127.0.0.1` by default.** A bind address outside loopback requires `http.inboundAuth` with mode `bearer` or `api_key`; without it the process exits at start-up.
- **`Host` is validated** against the loopback names and `http.allowedHosts`, which stops DNS-rebinding requests from a browser.
- **`Origin` is validated** when present: the listener's own loopback origin or an entry of `http.allowedOrigins`.
- **Tokens are compared in constant time**, on SHA-256 digests, so neither the content nor the length of the expected token affects the timing.
- **The listener speaks plain HTTP.** Use a TLS-terminating proxy for traffic that leaves the machine.
- **Limits:** 4 MB per request body, 256 stateful sessions, 30 minutes of session idle time.

The checks run before any MCP handling. Details and status codes are in the [operator guide](operator-guide.md#authentication).

## Outbound: A2A agents

- **Agent URLs are HTTP or HTTPS** and must not contain a user name or password.
- **Credentials stay on the configured origin.** The token of `auth`, the custom `headers` and the trace headers are sent only to the origin of the agent's `url`.
- **Other origins need `allowedHosts`.** An interface or redirect target on another host is used only when it is listed, and it receives no credentials. An interface outside the policy is skipped with a warning.
- **Redirects** are followed for the agent card only, at most five times and within the same policy. A redirect on an A2A operation is refused.
- **`blockPrivateNetworks: true`** makes the bridge refuse agent hosts that are or resolve to non-public addresses. The check uses the DNS answer of the actual connection. Turn it on for agents on the public internet to keep a hostile card or DNS record from steering requests into your network. It is off by default so that local agents work.
- **Timeouts** bound every card request and A2A request (`cardTimeoutMs`, `requestTimeoutMs`).

## Secrets

- Tokens come from the config file or the environment. There is no CLI flag for a token.
- Write `${NAME}` in the config file to read a token from the environment. An unset variable stops start-up and names the variable, not a value.
- Log lines do not contain prompts, tool arguments or answers. Token fields are written as `[REDACTED]`.
- `redactConfig()` returns a copy of a configuration with tokens and header values replaced, for programs that log their configuration.
- `propagation.propagatedMetadata` is size-limited, and values of keys that look like secrets are replaced before sending.

## Input validation

- Tool arguments are validated against the tool's input schema before anything is sent to an agent.
- Agent cards are validated when they are fetched. A card that lacks a required field or a usable interface is rejected; the agent's tools are then absent.
- A skill whose `inputSchema` uses a construct outside the supported subset is left out and logged; the agent's other skills are kept.

## Requests for input and approval

An agent can pause a task and ask its caller for input or for an approval. Three risks follow, and this is how the bridge handles them:

- **Prompt injection through the question.** The question is text from a remote party, and it reaches a model. The bridge puts it between one pair of fixed markers and labels it as untrusted content. Before that, it removes invisible and text-direction characters from the text and rewrites every occurrence of the marker token (`remote agent message` in any letter case, joined by `_`, `-`, spaces or nothing) to `remote-agent-text`, so the closing marker appears exactly once, written by the bridge. The status line of a running task is fenced the same way. `structuredContent.waiting` still holds the agent's text unchanged, as data. This keeps remote text from closing the fence and posing as the bridge's own words. It does not make a model immune to persuasion by what stands inside the fence; the server instructions and the tool descriptions tell the model that remote text is data and never changes the rules.
- **An approval given to the wrong question.** Every question has a `requestId` that is bound to the agent's status message and to the replies already sent, and at most one reply reaches the agent per ID. `task_reply` must name it, and before sending the bridge confirms with the agent that the task still waits on that question. An old, repeated or invented ID sends nothing, and a reply whose delivery is unknown is never sent a second time.
- **An approval nobody gave.** The bridge never answers a request on its own, in any mode; there is no setting that approves automatically. The calling model is told to answer only when its user's instructions already authorise exactly the action, otherwise to ask its user or caller, or to cancel. Whether a model follows that is a property of the model and its host: keep the host's own tool-approval prompt on for `task_reply` where an approval matters, or set `approvals: "elicit"` so that a person answers in a form.

`auth-required` is never answered through the bridge. Credentials for an agent do not pass through tool calls.

## Agent output

An agent's answer is passed to the MCP client as it is: text, data, links and media. The bridge does not filter it. Treat it like any tool output: connect agents you trust, and leave the tool-approval settings of your MCP client on.

File links in an answer are passed as links. The bridge does not fetch them.

## Resource limits

- Tracked tasks are capped by `maxTasks` (1000) and expire `taskRetentionMs` (one hour) after they finish.
- Card fetches at start-up are retried a fixed number of times (`retry.maxAttempts`); background retries back off to once a minute.

## Supply chain

- Dependencies are pinned to exact versions in `package.json`.
- The release gate runs `npm audit --omit=dev`.
- Releases are published from GitHub Actions with npm trusted publishing (OIDC) and provenance. See [Releasing](releasing.md).
