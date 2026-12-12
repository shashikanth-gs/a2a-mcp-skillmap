# Releasing

Releases are prepared with [Changesets](https://github.com/changesets/changesets) and published to npm from GitHub Actions with npm trusted publishing (OIDC) and provenance. No npm token is stored in the repository.

## How the pipeline fits together

| Workflow                         | Trigger                                  | What it does                                                                                                                                          |
| -------------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ci.yml` (CI)                    | push and pull request to `main`, manual  | The release gate: lint, type checks, format, examples, documentation checks, unit tests with coverage, end-to-end suite, production dependency audit. |
| `version.yml` (Version Packages) | push to `main`                           | When changeset files are pending, opens or updates the pull request `chore: version packages`, then starts CI on its branch.                          |
| `publish.yml` (Publish to npm)   | a successful CI run for a push to `main` | Publishes the version in `package.json` when it is not on npm yet, then creates the GitHub release.                                                   |
| `compat.yml` (Compatibility)     | push, pull request, weekly, manual       | End-to-end suite and packed-tarball check on Linux, macOS and Windows with Node.js 20, 22 and 24. Informational: publishing does not wait for it.     |

`publish.yml` does nothing while a changeset file is pending, when the version is already on npm with the same commit and a GitHub release, or when the repository variable `ENABLE_OIDC_RELEASE` is not `true`. Its `publish` job runs in the `release` environment, so it waits for an approval there.

## One-time setup (repository owner)

Do these once, in this order.

1. **npm trusted publisher.** On npmjs.com open the package `a2a-mcp-skillmap`, then Settings, then Trusted Publisher, and add a GitHub Actions publisher with:
   - Organization or user: `shashikanth-gs`
   - Repository: `a2a-mcp-skillmap`
   - Workflow filename: `publish.yml`
   - Environment name: `release`
2. **`release` environment.** In the GitHub repository open Settings, then Environments, and create `release`. Add yourself as a required reviewer and limit deployment branches to `main`.
3. **Gating variable.** In Settings, then Secrets and variables, then Actions, then Variables, create the repository variable `ENABLE_OIDC_RELEASE` with the value `true`. Leave it unset or `false` to keep publishing switched off.
4. **Workflow permissions.** In Settings, then Actions, then General, allow GitHub Actions to create and approve pull requests. `version.yml` needs it to open the release pull request.
5. **Branch protection (recommended).** Require the three CI checks `Lint, type-check, test (Node 20.x)`, `(Node 22.x)` and `(Node 24.x)` on `main`.

No secret is needed. `publish.yml` requests an OIDC token (`id-token: write`) and npm exchanges it for a short-lived publish credential; `--provenance` attaches the build attestation.

## Releasing 1.0.0

`package.json` and `CHANGELOG.md` already carry `1.0.0`, and no changeset file is pending. The release is therefore the merge itself.

1. Push the release-candidate branch and open the pull request to `main`.
2. Wait for CI (the gate) and Compatibility (all nine platform jobs) to pass on the pull request.
3. Merge the pull request.
4. CI runs on `main`. When it passes, `publish.yml` starts, verifies the version and waits at the `release` environment.
5. Approve the deployment. The job runs `npm publish --access public --provenance` and creates the GitHub release `v1.0.0`.
6. Check the result: `npm view a2a-mcp-skillmap@1.0.0 version dist.attestations` and the release page on GitHub.

## Later releases

1. Each pull request that changes behaviour adds a changeset: `npx changeset`, choose patch, minor or major, describe the change.
2. After such a pull request is merged, `version.yml` opens `chore: version packages`. It bumps `package.json`, updates `CHANGELOG.md` and the lockfile, and removes the changeset files.
3. The release pull request is opened with the workflow's `GITHUB_TOKEN`, and GitHub does not start `pull_request` workflows for such pull requests. `version.yml` therefore starts CI on the branch `changeset-release/main` itself; the checks appear on the pull request. To repeat them by hand: Actions, then CI, then Run workflow, branch `changeset-release/main`.
4. Review and merge the release pull request. CI runs on `main`, then `publish.yml` publishes after the approval in the `release` environment.

## Checks before you approve

```sh
npm ci
npm --prefix tests/e2e/fixture ci
npm run lint
npm run format:check
npm run typecheck:examples
npm run check:claims
npm run test:coverage
npm run test:e2e
npm run test:pack
npm audit --omit=dev
npm pack --dry-run
```

## When something goes wrong

| Situation                                              | What to do                                                                                                                                             |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `publish` job is skipped                               | `ENABLE_OIDC_RELEASE` is not `true`, a changeset file is pending, or the version is already published. The `verify` job log says which.                |
| npm answers 403 or "trusted publisher" mismatch        | The publisher entry on npm must name the workflow file `publish.yml` and the environment `release` exactly.                                            |
| The version was published but the GitHub release fails | Re-run the `publish` job. It finds the version on npm with the same commit, skips `npm publish` and creates the release.                               |
| A bad version reached npm                              | Publish a fixed patch version. Use `npm deprecate a2a-mcp-skillmap@<version> "<reason>"` for the bad one. Unpublishing breaks installs that pinned it. |
