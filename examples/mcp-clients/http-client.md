# Targeting the bridge over HTTP

When the bridge runs with `--transport http`, it serves MCP Streamable HTTP at `/mcp` on the configured port. This file shows the wire-level details so you can point any MCP client (or `curl`) at it. Every command and response below was run against the [sample agent](../sample-agent/).

## 1. Start the bridge

The quickest setup is one local agent and a bearer token from the environment:

```bash
export MCP_BRIDGE_TOKEN=choose-a-long-random-value

A2A_MCP_INBOUND_AUTH_MODE=bearer \
A2A_MCP_INBOUND_AUTH_TOKEN="$MCP_BRIDGE_TOKEN" \
  npx -y a2a-mcp-skillmap --a2a-url http://127.0.0.1:4003 --transport http --port 3000
```

For several agents with their own credentials, use a config file such as [`../configs/http-full.json`](../configs/http-full.json), which reads the same `MCP_BRIDGE_TOKEN` variable:

```bash
npx -y a2a-mcp-skillmap --config ./examples/configs/http-full.json
```

The listener binds to `127.0.0.1`. To accept connections from other machines, set `http.host` (or `--host`), keep inbound auth on, and list the public host names in `http.allowedHosts`.

## 2. Speak MCP over HTTP

Every request is a JSON-RPC 2.0 message in a POST body. Two headers are required besides the credentials:

- `content-type: application/json`
- `accept: application/json, text/event-stream` — the bridge answers `406` without it.

The response is a server-sent event stream; the JSON-RPC response is on the `data:` line. The `sed` filter below extracts it.

By default the endpoint is stateless: each POST stands alone, so `tools/list` and `tools/call` work without an `initialize` handshake.

### List tools

```bash
curl -sS -X POST http://127.0.0.1:3000/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -H "authorization: Bearer $MCP_BRIDGE_TOKEN" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | sed -n 's/^data: //p'
```

### Call a tool

```bash
curl -sS -X POST http://127.0.0.1:3000/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -H "authorization: Bearer $MCP_BRIDGE_TOKEN" \
  -d '{
        "jsonrpc":"2.0",
        "id":2,
        "method":"tools/call",
        "params":{
          "name":"sample-agent__run_command",
          "arguments":{"message":"hostname"}
        }
      }' | sed -n 's/^data: //p'
```

The answer is in `result.structuredContent.text` and in the first `result.content` block:

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "result": {
    "content": [
      { "type": "text", "text": "my-host" },
      { "type": "text", "text": "{\"sessionId\":\"530836ca-6944-4589-a90b-861b7e03c0e6\"}" }
    ],
    "structuredContent": {
      "status": "success",
      "text": "my-host",
      "sessionId": "530836ca-6944-4589-a90b-861b7e03c0e6",
      "artifacts": [
        { "type": "application/json", "name": "hostname", "parts": [{ "kind": "text" }] }
      ]
    }
  }
}
```

### Check a long-running task

A call that outlasts the sync budget returns `taskId` and `taskState: "running"` in `structuredContent`. Pass that `taskId` to `task_status` (latest progress) or `task_result` (final answer):

```bash
curl -sS -X POST http://127.0.0.1:3000/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -H "authorization: Bearer $MCP_BRIDGE_TOKEN" \
  -d '{
        "jsonrpc":"2.0",
        "id":3,
        "method":"tools/call",
        "params":{"name":"task_status","arguments":{"taskId":"<taskId>"}}
      }' | sed -n 's/^data: //p'
```

## 3. What a rejected request looks like

With a missing or wrong bearer token, the bridge returns HTTP `401` with this body — **before** any MCP handling runs:

```json
{ "error": { "code": "AUTH_FAILED", "message": "Authentication required" } }
```

## 4. Using `api_key` mode instead

Set `inboundAuth.mode` to `api_key` (see [`../configs/http-apikey.json`](../configs/http-apikey.json)) and send the key in the configured header. `headerName` defaults to `X-API-Key`:

```bash
curl -sS -X POST http://127.0.0.1:3000/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -H "X-API-Key: $MCP_BRIDGE_API_KEY" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | sed -n 's/^data: //p'
```

## 5. Stateful sessions

Set `http.stateful` to `true` (see [`../configs/agent-options.json`](../configs/agent-options.json)) for clients that keep one MCP session: they receive `tools/list_changed` notifications and can answer a paused task through MCP elicitation. The flow is the standard Streamable HTTP one:

1. `POST /mcp` with an `initialize` request. The response carries an `mcp-session-id` header.
2. Send that header on every later request, starting with the `notifications/initialized` notification (answered with `202`).
3. `DELETE /mcp` with the header ends the session.

```bash
curl -sS -D - -X POST http://127.0.0.1:3000/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -H "authorization: Bearer $MCP_BRIDGE_TOKEN" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"1.0.0"}}}'
```

In stateful mode a request without the session header, other than `initialize`, gets HTTP `400` with `MCP initialize or session id required`.

## 6. Behind a reverse proxy (TLS)

The bridge itself speaks plain HTTP — terminate TLS at your reverse proxy (nginx, Caddy, AWS ALB) and forward `/mcp` unchanged, without response buffering so the event stream flows. Add the proxy's public host name (with its port, if any) to `http.allowedHosts`; the bridge answers `403` with `HOST_NOT_ALLOWED` to any other `Host`. The inbound auth check runs against the forwarded `Authorization` / custom header just like in the direct case.

Inbound auth applies to the HTTP transport. The stdio transport has no authentication by design: the caller is the local process that launched the bridge.
