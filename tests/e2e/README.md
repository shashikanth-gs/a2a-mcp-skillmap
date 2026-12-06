# Wrapper end-to-end tests

Run from the repository root with Node 20 or 22.

```sh
npm ci
npm --prefix tests/e2e/fixture ci
npm run test:e2e
```

The fixture runs a real `@a2a-wrapper/core` server on a loopback address with an ephemeral port. Its fake provider echoes normal prompts, emits progress for prompts containing `slow`, and requests permission for prompts containing `approve`. The harness uses the MCP SDK to exercise the built bridge CLI over stdio and Streamable HTTP. It passes only the SDK's default child environment, with no provider credentials.

The wrapper fixture has its own lockfile because its A2A SDK and Express peer ranges differ from the bridge's baseline dependencies. The main CI matrix uses the locked fixture. A weekly workflow tests the latest published wrapper to catch compatibility drift.
