# Contributing

Thanks for your interest. Short version:

1. Fork, branch, open a PR.
2. Run `npm run lint && npm run test:coverage` locally before pushing.
3. Follow [Conventional Commits](https://www.conventionalcommits.org/) — CI and the changelog rely on it.

Full details — dev setup, commit conventions, review process, release process, testing philosophy — live in [`docs/contributor-guide.md`](docs/contributor-guide.md).

## Reporting bugs / requesting features

Use the issue templates under the "Issues" tab. For security issues, see [`SECURITY.md`](SECURITY.md).

## Releases

Add a release note with `npm exec -- changeset` for changes to the public contract. The Version Packages workflow opens a PR with the package version, lockfile and release notes. CI tests the revision on `main`, and the Publish to npm workflow checks whether that version is already on npm and runs `npm pack --dry-run` for new versions.

The repository owner configures the `release` environment with required reviewers before setting `ENABLE_OIDC_RELEASE=true` in the repository's Actions variables. Under Trusted Publishing in the npm package settings, authorize GitHub Actions for owner `shashikanth-gs`, repository `a2a-mcp-skillmap`, workflow `publish.yml` and environment `release`. Enable the npm publish action for that connection. Approve the release job for the intended version and verified commit. The job uses npm OIDC and attaches provenance, then creates the matching GitHub release.

See the [npm trusted publishing documentation](https://docs.npmjs.com/trusted-publishers/) for the configuration screens.

## Code of conduct

All interaction is governed by our [Code of Conduct](CODE_OF_CONDUCT.md). Be kind; assume good faith.
