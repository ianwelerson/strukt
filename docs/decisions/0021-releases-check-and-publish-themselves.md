# 0021: Releases check their builds and test versions publish themselves

Status: accepted on 7 November 2026. Changes point 3 of ADR 0016 (releases are drafts).

## Decision

1. **Every build is checked before it can ship.** Each Mac's job mounts its own DMG and checks the app inside (`tooling/scripts/check-build.mjs`): the version and commit, the signature when signing is on (whole app, Developer ID, hardened runtime, and Gatekeeper and stapling when notarized), and that the app opens with an empty data folder and its engine answers the bundled `strukt` command with the same version. The ZIP's app gets the version and signature checks. A failing check stops the job before it uploads, and the release job needs both Macs.
2. **Test versions publish themselves.** A version with a suffix (`0.9.1-alpha.1`) built from its tag publishes as a prerelease once both Macs pass, with its changelog section as notes. A stable version stays a draft for a person. A build of a branch stays a draft too, since publishing it would create a tag there.
3. **One click to release.** The Start a release workflow runs the same script as `pnpm release` (version, changelog section, free tag), tags `main` and starts the Release workflow for the tag. A tag pushed by a workflow's token starts no workflow, so it starts it by name.
4. **The website hook.** A published release goes to `downloads.yml`, called by the Release workflow for a release it published and started by the `release` event for one a person published. Its files come from the GitHub release, after their checksums match. The upload to the downloads site plugs into one step there.
5. **Re-runs are safe.** A tag already on `main`'s latest commit is kept. A draft is filled again. A published release is never changed, and a run for its tag stops in its first job.

## Why

- A draft a person checks by hand was the only requirement, and a broken build could still be published. Checking each build the way people get it, on its own Mac type, catches that before any release exists.
- Prereleases are never offered to updates, so publishing a test version by itself reaches only testers who install it. A stable version reaches everyone through updates, so a person still decides.

## Consequences

- A release run opens the app on each runner for a few seconds.
- A stable release published by hand reaches the downloads site through the `release` event, a test version through the Release workflow. Both run the same workflow.
- If a ruleset protects `v*` tags, GitHub Actions needs to be on its bypass list for Start a release.
