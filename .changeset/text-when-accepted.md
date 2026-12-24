---
'a2a-mcp-skillmap': patch
---

Send plain text to a skill that accepts text next to other input modes and has no `inputSchema`. Agents served by LangGraph's Agent Server list both `application/json` and `text/plain`; they were sent the `{ skillId, args }` data part, which they do not read, so the graph received no message.
