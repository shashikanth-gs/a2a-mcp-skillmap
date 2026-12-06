# Migrate from 0.2.x to 1.0

Upgrade the bridge package in your MCP client's launch command. If the bridge runs inside a2a-wrapper, upgrade to a wrapper release that pins skillmap 1.0 and passes the configured agent name. Restart the bridge and reload the MCP client's tool list.

| Area | What to check |
| --- | --- |
| Tool names | Existing configurations without an alias derive the prefix from the agent card. Add `agents[].name` to use `{name}__{skillId}`, then update any hard-coded tool names and allowlists. |
| Response mode | The default remains `artifact`. Successful calls can include `structuredContent.sessionId` and an extra metadata text block alongside the native MCP content. Read named fields rather than depending on the number or position of text blocks. Set `responseMode: "structured"` for the full canonical envelope. |
| Tasks | Use `task_status`, `task_result`, `task_cancel`, and `task_reply` with the bridge-issued `taskId`. Use `sessionId` on subsequent skill calls. It identifies the agent's conversation, independently of any HTTP MCP session. |
| Approvals | Read the `waiting` object when `taskState` is `input-required`. Reply explicitly with the advertised option or the requested text. Enable `http.stateful` for HTTP clients that support form elicitation. Handle `auth-required` directly with the agent. |
| HTTP network access | HTTP now binds to `127.0.0.1` by default. For a remote client set `http.host`, configure inbound bearer or API-key auth, and allow the public Host and browser Origin values. |
| A2A network access | Prefer the exact origin your agent card advertises. Add `agents[].allowedHosts` for separately hosted interfaces. Configured credentials stay on the agent URL's origin. A2A 1.0 is requested by default. Set `protocolVersion: "0.3"` for a legacy agent that requires it. |
| Startup | A partially available configuration starts with the available agents. Use `--require-all` if startup should fail when any configured agent is down. |
| Diagnostics | JSON logs go to stderr. Capture stderr separately if your deployment previously collected only stdout. |
| Programmatic use | Custom A2A client factories use the A2A SDK 1.x client interface. Schemas exposed by the bridge use Zod 4. |

The bridge configuration follows CLI flags, environment variables, then the JSON config file for precedence. See the [CLI reference](cli-reference.md) for available settings.
