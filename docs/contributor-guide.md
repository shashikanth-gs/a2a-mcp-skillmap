# Contributor guide

## Set up

```bash
git clone https://github.com/shashikanth-gs/a2a-mcp-skillmap.git
cd a2a-mcp-skillmap
npm ci
```

Node.js 20 or later. No account, key or external service is needed for any test.

## Commands

| Command                      | What it does                                                                                                                            |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run build`              | Compiles `src/` to `dist/` with `tsc`                                                                                                   |
| `npm test`                   | Unit, property and integration tests (vitest). No network                                                                               |
| `npm run test:coverage`      | The same with coverage. Thresholds: 82 % statements, 70 % branches, 85 % statements for the four core files named in `vitest.config.ts` |
| `npm run test:e2e`           | Builds, then runs the end-to-end suite against real A2A servers on loopback. See [its README](../tests/e2e/README.md)                   |
| `npm run test:pack`          | Builds, packs the npm tarball, installs it into an empty project and calls a tool through it                                            |
| `npm run lint`               | ESLint and `tsc --noEmit`                                                                                                               |
| `npm run format:check`       | Prettier                                                                                                                                |
| `npm run typecheck:examples` | Type-checks `examples/programmatic` and the sample agent                                                                                |
| `npm run check:claims`       | Builds, then checks documentation wording, links and generated content                                                                  |
| `npm run docs:generate`      | Builds, then regenerates the README "At a glance" block, `docs/at-a-glance.json` and `docs/config-reference.md`                         |

Before a pull request: `npm run lint && npm run format:check && npm run check:claims && npm run test:coverage && npm run test:e2e`. The end-to-end suite needs its fixture once: `npm --prefix tests/e2e/fixture ci`.

## Layout

| Path                                                | Contents                                                                            |
| --------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `src/a2a`                                           | A2A client side: card discovery, endpoint policy, sending, streaming, polling       |
| `src/core`                                          | The engine: registry, tool naming, invocation, tasks, result projection, tracing    |
| `src/mcp`                                           | MCP server side: stdio and Streamable HTTP adapters, tool registration, elicitation |
| `src/config`                                        | The configuration schema and loader                                                 |
| `src/auth`                                          | Inbound and outbound credentials                                                    |
| `src/types`                                         | The shared types. Everything else converts to and from these                        |
| `tests/unit`, `tests/property`, `tests/integration` | Tests without network                                                               |
| `tests/e2e`                                         | Tests that start the built CLI and real A2A servers                                 |
| `scripts`                                           | The packed-tarball check and the documentation generators and checks                |

The engine (`src/core/engine.ts`) knows nothing about stdio or HTTP, and nothing about any particular A2A server. Keep it that way: behaviour that only one agent product needs does not belong in this repository.

## Writing documentation

- State what the code does and what a test or CI job shows. Something that is still open goes on [Compatibility](compatibility.md), written as a fact, and nowhere else. `npm run check:claims` enforces the wording; a line that needs a flagged phrase for another reason carries the marker `claims:allow` in an HTML comment.
- Every command, config snippet and error message in the docs is one that was run. Config snippets must pass `validateConfig`.
- Do not edit generated content by hand: the "At a glance" block of the README (`scripts/at-a-glance.mjs`) and `docs/config-reference.md` (`scripts/config-reference.mjs`). A new configuration key needs a description in `scripts/config-reference.mjs`; the check fails until it has one.
- The flow for requests for input is described once, in [When an agent asks for input](task-workflow.md#when-an-agent-asks-for-input). Other pages give a short summary and link there. What was run with real MCP hosts is stated on [Compatibility](compatibility.md) only.
- A change to a tool name, a tool input, the result shape, an error code, a flag, a config key or a default is a change to the public contract. Update [Tool results](tool-results.md), the [API reference](api-reference.md) or the [CLI reference](cli-reference.md) in the same pull request.

## Commits and pull requests

[Conventional Commits](https://www.conventionalcommits.org/): `feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `perf:`, `chore:`. Mark a breaking change with `!` after the type or a `BREAKING CHANGE:` footer.

A change to the public contract needs a changeset: `npm exec -- changeset`. A pull request needs a passing CI run.

## Tests

- Property tests live in `tests/property/<subject>.property.test.ts` and use fast-check with at least 100 runs.
- Integration tests use the in-memory stores and stub dispatchers.
- A behaviour that depends on the A2A wire protocol belongs in `tests/e2e`, checked against the reference agent built on the official SDK and, where it applies, against the second server as well.

## Releases

Releases use Changesets and npm trusted publishing. The steps are in [Releasing](releasing.md).
