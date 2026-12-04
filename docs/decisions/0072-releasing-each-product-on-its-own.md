# 0072: Releasing each product on its own

Status: accepted on 25 November 2026, amended on 27 November 2026. Changes the Mac app's tag (ADR 0037).

## Decision

1. **Own versions and changelogs.** The Mac app's version is in `apps/desktop/package.json`, its changelog the root `CHANGELOG.md` (which the app bundles as What's new). Each plugin's version is in its `orca-plugin.json` and `package.json`, its changelog in `plugins/orca/<plugin>/CHANGELOG.md`. The core packages stay private and unversioned: every product bundles them.
2. **Mac tags `mac-v<version>`** on `main`. A version tagged `v<version>` before this keeps its tag, so `v0.1.0-alpha` releases from the tag it has.
3. **Plugins release on `release/orca`.** Orca installs a plugin from the repo's files at a tag and never builds it, and its directory reads a repo at its `vX.Y.Z` tags with each plugin's version from its manifest. `pnpm release:orca <plugin> <version>` commits the built plugin to the `release/orca` branch (no history of `main`) and tags it with that branch's next `v<x.y.z>`. `main` never holds built files.
4. **The release check** runs before every plugin release: no source maps, nothing minified, a LICENSE, third-party notices of what the bundles include, the changelog section, `orca plugin validate`, and Orca's install limits.
5. **A change to `.strukt/` that both products read** bumps both, and the older reader keeps working: unknown keys are kept.
6. **New access** a plugin asks Orca for is said first in its changelog, since every user approves it again.

## Why

- Both products shipping from one repo can't share one `v<version>` tag line, and the plugins need built files at their tag while `main` keeps only source.

## Plan B

If Orca's directory only reads tags on the default branch, the plugins move their built files to `main` under `plugins/orca/<plugin>/dist` at release time only, in a release commit, and keep the same tags. A test tag on `release/orca` decides it before the first listing.

## Consequences

- `pnpm release:local` and `pnpm release` tag `mac-v<version>`. The downloads site and the Mac updater only act on Mac releases.
- Plugin releases make no GitHub release, so nothing on GitHub reacts to them.

## Amended 27 November 2026: a tag per plugin, and GitHub pre-releases

- **Each plugin tags its own version:** `orca-strukt-v<version>`, `orca-dashboards-v<version>` and `orca-editor-v<version>` on `release/orca`, in place of one shared `v<x.y.z>` line. A tag now says which product and which version it is, like `mac-v<version>`. Orca's catalog pins a release by its commit, folder and content hash, so no catalog needs plain `vX.Y.Z` tags. Plan B is moot for the same reason.
- **The Mac app's first release is `mac-v0.1.0-alpha`.** `v0.1.0-alpha` and the first plugin tags (`v0.1.0` to `v0.1.2`) were renamed on the same commits.
- **Every release gets a GitHub release** with its changelog section, a pre-release while its version is below 1.0.0 or has a suffix. Plugin releases are never marked Latest, so Latest stays the Mac app's. Nothing on GitHub builds or uploads from them.
- **`release/orca` is also the Strukt catalog.** Orca installs a plugin from a folder of a repo only through a catalog entry, so `orca-catalog.json` on `release/orca` lists every release, and `pnpm release:orca` adds each new one. Until Orca's own directory lists the plugins, they install with `orca plugin catalog add <owner>/<repo> --ref release/orca` and `orca plugin install <owner>.<id>`. The plugins publish as `ianwelerson`, the repo's owner, which Orca takes from the repository (the manifests name no `publisher`) (`ianwelerson.strukt`, `ianwelerson.strukt-dashboards`, `ianwelerson.strukt-editor`).

## Amended 29 November 2026: skills

- **Each skill tags its own version** `skills-<skill>-v<version>` on `release/skills`, made by `pnpm release:skills <skill> <version>` from `main` (ADR 0077). Its version is in `skills/<skill>/package.json` and its SKILL.md, its changelog in `skills/<skill>/CHANGELOG.md`.
