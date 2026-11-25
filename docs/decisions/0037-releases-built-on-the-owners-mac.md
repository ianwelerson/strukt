# 0037: Releases are built on the owner's Mac for now

Status: accepted on 9 November 2026. Pauses point 3 of ADR 0016 (builds on GitHub's runners) and points 3 and 4 of ADR 0021 (Start a release, the website hook on the `release` event). The checks of ADR 0021 point 1, the channels and upload of ADR 0022 and the updates of ADR 0025 are unchanged.

## Decision

1. **`pnpm release:local <version>` releases from the owner's Mac.** It makes the checks `pnpm release` makes, runs the tested services' checks, builds both Macs with `make` (Intel cross-built on Apple silicon), checks each build with the workflow's own script, writes `SHA256SUMS.txt`, tags and pushes, makes the GitHub release with the files attached, uploads to R2 with `infra/downloads/scripts/upload.ts`, and prints what the downloads site serves. A test version publishes as a prerelease. A stable one waits as a draft, and a second run with `--skip-build` sends it to R2 once it is published.
2. **The GitHub builds are off, not gone.** `release.yml` no longer runs on a pushed tag and `downloads.yml` no longer runs on a published release. Both still run by hand. Start a release stops at its first step, and `pnpm release` says to use `pnpm release:local`.
3. **One set of build checks.** The DMG and ZIP checks moved from inline shell in `release.yml` to `tooling/scripts/check-make.mjs`, which both run. They now also check the bundle id, that every binary in the app runs on its Mac type, and that the unsigned ZIP's app passes `codesign --verify` as the updater checks it.
4. **An Apple silicon Mac builds the Intel app too.** pnpm installs the x64 platform packages next to the arm64 ones (`supportedArchitectures`). The runtime ships only the target arch's prebuilds, platform packages and native addon (built with `node-gyp rebuild --arch`, checked with `lipo`). The editor server tarball is staged per arch. The Intel app's check opens it under Rosetta. Since ADR 0060 releases build Apple silicon only, and this stays for a by-hand Intel build.
5. **R2 credentials live in the Keychain.** The upload reads `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` from the environment, else from the Keychain item `strukt-release` (one account per name). The account id defaults to Strukt's, since it isn't secret. The keys reach only the upload's environment, and everything printed is cleaned of them.
6. **Unsigned only.** A signed release needs the workflow's DMG notarization, so `release:local` refuses to run with `APPLE_SIGNING_IDENTITY` set.

## Why

- The GitHub account reached its Actions limits for minutes and artifact storage. The run for v0.9.0-alpha.9 built both Macs and then failed to upload its artifacts, so nothing was released.
- macOS runners cost the most: a private repo's minutes on them count ten times a Linux minute, and each release used about 13 macOS minutes (Intel about 10, Apple silicon about 3). A release's assets and R2 don't count against Actions.
- The same checks run on the same files either way, so a local release is held to the same bar.

## Consequences

- Releasing needs the owner's Mac, with the GitHub CLI signed in, the AWS CLI, Rosetta on Apple silicon (until ADR 0060) and the R2 token in the Keychain. The release script checks each one before it builds.
- An Apple silicon Mac's `pnpm install` also downloads the Intel platform packages, the largest being the Agent SDK's Claude Code binary.
- A tag that exists on an older commit can't be released from a newer one, since tags never move. v0.9.0-alpha.9's tag is on the commit before the CI change, so it ships as a new version.

## Switching back to GitHub builds

1. `release.yml`: put back `push: tags: ['v*']` under `on:`.
2. `downloads.yml`: put back `release: types: [published]` under `on:`.
3. `release-start.yml`: remove the "Off, releases are built locally" step.
4. `tooling/scripts/release.mjs`: set `GITHUB_BUILDS` to `true`.
5. Mark this ADR replaced, and move "Releasing from this Mac" in docs/releasing.md after the GitHub flow.

`pnpm release:local` keeps working after that. Use one or the other for a version, since both make the same release.
