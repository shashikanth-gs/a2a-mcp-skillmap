# Contributing

Thanks for your interest.

1. Fork, branch, open a pull request.
2. Before pushing, run `npm run lint && npm run format:check && npm run check:claims && npm run test:coverage`. For a change to behaviour, also `npm run test:e2e`.
3. Use [Conventional Commits](https://www.conventionalcommits.org/).
4. For a change to the public contract (CLI, configuration, tool names and inputs, result shape, error codes, exports), add a changeset with `npm exec -- changeset`.

Set-up, commands, repository layout and testing are in the [contributor guide](docs/contributor-guide.md).

## Writing documentation

The README and the docs state what the code does and what CI shows. Open items go on [docs/compatibility.md](docs/compatibility.md) only. `npm run check:claims` checks the wording, the relative links and the generated content; see [Writing documentation](docs/contributor-guide.md#writing-documentation).

## Bugs and feature requests

Open a [GitHub issue](https://github.com/shashikanth-gs/a2a-mcp-skillmap/issues/new). For a security issue, follow [SECURITY.md](SECURITY.md) and do not open a public issue.

## Releases

Releases are prepared with Changesets and published from GitHub Actions with npm trusted publishing (OIDC) and provenance, through the protected `release` environment. The procedure is in [docs/releasing.md](docs/releasing.md).

## Code of conduct

All interaction is governed by the [Code of Conduct](CODE_OF_CONDUCT.md).
