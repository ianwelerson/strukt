# 0073: Branches and rulesets

Status: accepted on 27 November 2026.

## Decision

1. **`develop` is where work lands,** and the default branch, so pull requests open against it. Branch from `develop`, and name a plan step's branch after it (`d3.2-worktree-create`).
2. **`main` is what has been released.** Before a release, `develop` moves to `main` by fast-forward, and every release starts from `main` (ADR 0072).
3. **`release/orca` holds the plugins' built files** and is written only by `pnpm release:orca`. No `release/mac` branch: the Mac app commits no built files, and its releases are tags on `main`.
4. **History stays linear.** No merge commits: pull requests merge by rebase or squash, and a merged branch is deleted.
5. **Rulesets in the repo.** `.github/rulesets/*.json` holds every ruleset, and `pnpm repo:rulesets` applies them:
   - `main` and `develop`: no deleting, no force push, linear history, changes through a pull request with its threads resolved.
   - `release/**`: only the repo's admins create, update or delete these branches, never by force.
   - Release tags (`mac-v*`, `orca-*-v*`, `skills-*-v*`, and `v*` for the Orca catalog listing): only admins create them, and nobody moves or deletes them.
   - The repo's admins can bypass each ruleset, so the owner's pushes and the release scripts keep working.

## Why

- Released code and work in progress stay apart, and the release scripts keep releasing from `main`.
- A tag or a release branch that moves breaks every install pinned to it.
- GitHub enforces rulesets on public repos, or on private ones with a paid plan. Keeping them as files means they are reviewed like code and applied in one step when the repo goes public.

## Consequences

- `CONTRIBUTING.md` and `AGENTS.md` say to branch from `develop`.
- CI runs on pushes to `main` and `develop`, and on every pull request.
