# Releasing

Each product releases on its own, with its own version, changelog and tag ([ADR 0072](decisions/0072-releasing-each-product-on-its-own.md)). Work lands on `develop`, and a release starts from `main`: first move `develop` to `main` by fast-forward (`git push origin develop:main`) ([ADR 0073](decisions/0073-branches-and-rulesets.md)).

The products:

| Product         | Version in                                          | Changelog                            | Tag                                             |
| --------------- | --------------------------------------------------- | ------------------------------------ | ----------------------------------------------- |
| Strukt for Mac  | `apps/desktop/package.json`                         | `CHANGELOG.md` (shown as What's new) | `mac-v<version>` on `main`                      |
| Strukt for Orca | each plugin's `orca-plugin.json` and `package.json` | `plugins/orca/<plugin>/CHANGELOG.md` | `orca-<plugin>-v<version>` on `release/orca`    |
| Strukt Skills   | each skill's `package.json`                         | `skills/<skill>/CHANGELOG.md`        | `skills-<skill>-v<version>` on `release/skills` |

Every release also gets a GitHub release with its changelog section, marked as a pre-release while its version is below 1.0.0 or has a suffix. The first releases are `mac-v0.1.0-alpha`, `orca-strukt-v0.1.0`, `orca-dashboards-v0.1.0` and `orca-editor-v0.1.0`.

## Tags

Every release tag names its product, then `-v`, then the version: `<product>[-<part>]-v<version>`, with a version like `0.2.0` or `0.2.0-alpha.1`. A product with one thing to release uses its own name, a product with several adds the part. A future product follows the same rule, under a new prefix added to the release tag ruleset.

| Product         | Tag                             | Example                      | On               |
| --------------- | ------------------------------- | ---------------------------- | ---------------- |
| Strukt for Mac  | `mac-v<version>`                | `mac-v0.2.0-alpha.2`         | `main`           |
| Strukt for Orca | `orca-<plugin>-v<version>`      | `orca-strukt-v0.2.0-alpha.2` | `release/orca`   |
| Strukt Skills   | `skills-<skill>-v<version>`     | `skills-dashboards-v0.1.0`   | `release/skills` |
| Orca's listing  | `v<major>.<minor>.<patch>` only | `v0.1.0`                     | `release/orca`   |

The bare `v` tags belong to Orca's plugin directory, which lists the newest `vX.Y.Z` tag in the repo and nothing else ([Listing in Orca's directory](#listing-in-orcas-directory)). They never mark a product version, and no other product uses them. `pnpm release:orca` makes them: each plugin release takes the next patch after the highest one on origin, starting at `v0.1.0`. Tags never move and are never deleted. Push them one at a time, never with `git push --tags`.

## Strukt for Orca

Orca installs a plugin from a repo's files at a tag, and never builds it. So a release commits each plugin's built files to the `release/orca` branch and tags that commit. `main` never holds built files. Orca's catalog pins each release by its commit, folder and content hash.

1. On `main`, set the plugin's version in its `orca-plugin.json` and `package.json`, add its `## <version>` section to its `CHANGELOG.md`, run `pnpm docs:generate` and `node apps/docs/scripts/sync-reference.mjs` (the Orca reference prints each plugin's version), commit and push. A release that asks Orca for new access says so first in its notes: every user approves it again.
2. See the plan: `pnpm release:orca strukt 0.1.1 --dry-run`. It runs `pnpm orca:test strukt`, a release build, the release check and a check that the docs reference matches, then prints what it would commit and tag.
3. Release it: `pnpm release:orca strukt 0.1.1`. It commits the built plugin to `release/orca` (in a worktree of its own), tags it `orca-<plugin>-v<version>`, adds it to the catalog, tags the catalog commit with the next `vX.Y.Z` for Orca's directory, prints the catalog entry and asks before it pushes. Once pushed it makes the GitHub release, titled with the plugin and Orca (`Strukt Dashboards plugin for Orca 0.1.0`, as the Mac app's say Strukt for Mac), with the install command for that tag. `--push` pushes without asking, and with no terminal to ask in (like `!` in an agent's prompt) it doesn't push and prints the `git push` command.

**The release check** (`pnpm release:orca --check-only` for all three): no source maps, nothing minified, a LICENSE, `dist/THIRD_PARTY_NOTICES.md` listing every package the bundles include, the changelog section, `orca plugin validate`, and Orca's limits (2,000 files and 50 MiB per plugin, 10 MiB per panel or editor).

**The Strukt catalog.** `release/orca` also holds `orca-catalog.json`, a catalog that lists every release. `pnpm release:orca` adds each new one and checks the file with `orca plugin validate`. Anyone installs from it with `orca plugin catalog add <owner>/<repo> --ref release/orca`, then `orca plugin install <owner>.<id>` ([Install](user/orca/install.md)). A private repo needs Git signed in to GitHub on that Mac (`gh auth setup-git`). The catalog entry `release-entry` prints is also what Orca's own listing takes.

**Listing images.** Each plugin's `images/` folder holds its icon (256×256), its cover (1600×1000) and up to six screenshots of at least 1280×800, and `orca-plugin.json` names them with their alt text. A release ships the folder, and `release-entry` copies them into the catalog entry. Each cover puts the icon, the name, one line and three points on the left, and crops of the plugin's real screens on the right, the way Orca's own listings do. The screens come from `orca plugin shot` on the mock project, and the editor's from its VSCodium server in a browser. Retake a screenshot when the screen it shows changes.

### Listing in Orca's directory

Orca's community directory lists a public repo by itself, usually within an hour, once three things hold:

1. **The repo has the topic `orca-plugin`:** `gh repo edit --add-topic orca-plugin`. This is the step that publishes, so it comes last.
2. **Its newest `vX.Y.Z` tag holds a catalog.** The directory reads `orca-catalog.json` at the root of that tag's commit, and the catalog points it at each plugin's folder (the directory only looks for `orca-plugin.json` at the root or one folder down). Here the catalog lives on `release/orca`, and `pnpm release:orca` tags each new catalog commit with the next `vX.Y.Z` and pushes it with the release. A listed version never changes, and a moved tag is refused.
3. **Each plugin passes Orca's checks:** `orca plugin validate` (the release check runs it), MIT in the manifest, no binaries, symlinks, archives or TTF/OTF fonts (images and WOFF fonts are fine), and no `publisher` in the manifest: Orca takes it from the repo's owner (`ianwelerson`), and the release script names each plugin `ianwelerson.<id>` in the catalog.

The plugin page is then at `https://orca.dev/plugins/ianwelerson/strukt`, and it says what to fix when something fails. Community plugins show as "Community, unreviewed". To list in Orca's official catalog instead, open a pull request to `stablyai/orca-plugins` with the entries `orca plugin release-entry` prints.

## Strukt Skills

Each skill releases on its own ([ADR 0077](decisions/0077-strukt-skills.md)). A release commits the built skill to `release/skills`, a branch with no history of `main`, writes the Claude Code marketplace there and tags it.

1. On `main`, set the skill's version in `skills/<skill>/package.json`, add its `## <version>` section to its `CHANGELOG.md`, commit and push.
2. See the plan: `pnpm release:skills dashboards 0.1.1 --dry-run`. It runs the skill's tests and the shared engine's, builds it and runs the release check.
3. Release it: `pnpm release:skills dashboards 0.1.1`. It copies the built skill to `skills/<skill>` on `release/skills`, writes `.claude-plugin/marketplace.json` (the `strukt` marketplace, plugin `strukt`), checks the branch with `claude plugin validate` when the Claude CLI is on this Mac, tags it `skills-<skill>-v<version>`, zips the skill for claude.ai and, after you confirm, pushes and makes the GitHub release with the zip.

**The release check:** `SKILL.md` with only the front matter keys a claude.ai upload takes (name, description, license, metadata), a name of lowercase letters, digits and hyphens up to 64, a description up to 1024 characters with no `<` or `>`, the version in its metadata, the changelog section, a LICENSE and third-party notices, no source maps and nothing minified.

**The three ways to install,** each checked on 2 December 2026 against `skills-dashboards-v0.1.0-alpha.1`:

- Claude Code: `/plugin marketplace add ianwelerson/strukt@release/skills`, then `/plugin install strukt@strukt`.
- `npx skills add ianwelerson/strukt#release/skills@strukt-dashboards`, which pins the commit in `skills-lock.json`.
- claude.ai: the zip from the GitHub release, uploaded in Settings, Capabilities, Skills.

### Listing a skill

Not done yet: the skills install from this repo only. skills.sh lists skills by the installs the `skills` command reports, so a test install sets `DISABLE_TELEMETRY=1` and passes `--bypass-audit` until the skill should show there. Listing in a Claude plugin directory takes the marketplace entry above: its name, description, author, homepage, license, category and keywords.

## Strukt for Mac

How to release the Mac app, what the release workflow checks before anything ships, and how signing, notarization and updates turn on once the Apple Developer membership exists. Decisions are in [ADR 0016](decisions/0016-releases-signing-and-version-handshake.md), [ADR 0021](decisions/0021-releases-check-and-publish-themselves.md) for downloads and updates on Cloudflare, [ADR 0022](decisions/0022-downloads-and-updates-on-cloudflare.md) and, for updates of unsigned test builds, [ADR 0025](decisions/0025-updates-for-unsigned-builds.md). For now releases are built on the owner's Mac and the GitHub builds are off ([ADR 0037](decisions/0037-releases-built-on-the-owners-mac.md)).

### Releasing from this Mac

`pnpm release:local <version>` does the whole release from your Mac: the GitHub account's Actions minutes and artifact storage ran out, so GitHub no longer builds releases. It holds each build to the same checks the release workflow ran.

#### Once: what the Mac needs

The release checks each of these before it builds, and says how to fix what's missing.

- **The GitHub CLI, signed in:** `gh auth login`. It pushes the tag and makes the release with your login. Its token also runs the GitHub service check.
- **The AWS CLI:** `brew install awscli`. The R2 upload talks to R2's S3 API with it.
- **An Apple silicon Mac.** Strukt ships for Apple silicon only ([ADR 0060](decisions/0060-apple-silicon-only.md)), and the build's check opens the app. Rosetta isn't needed.
- **The Xcode command line tools:** `xcode-select --install`, for the native addon.
- **The R2 API token, in the Keychain:**
  1. In Cloudflare, open **R2 Object Storage › Manage API tokens › Create API token**.
  2. Give it **Object Read & Write**, applied to the `strukt` bucket only, and create it.
  3. Copy its **Access Key ID** and **Secret Access Key** into the Keychain. Each line asks for the value, so it never lands in your shell history:

     ```bash
     security add-generic-password -U -s strukt-release -a R2_ACCESS_KEY_ID -w
     security add-generic-password -U -s strukt-release -a R2_SECRET_ACCESS_KEY -w
     ```

  The account id defaults to Strukt's Cloudflare account, `90340d0ffa99b80a4e7c88541ea7a6d8` (not a secret). `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` in the environment override the Keychain for one run. To replace the token, run the same lines again. To remove it, `security delete-generic-password -s strukt-release -a R2_ACCESS_KEY_ID` (and the same for the secret).

#### Release a version

1. On `main`, rename `## Unreleased` in `CHANGELOG.md` to the version (`## 0.1.1-alpha.1`), commit and push. Make sure `main` is green: CI when it is on, else `pnpm lint`, `pnpm typecheck` and `pnpm test` on this Mac.
2. See the plan without changing anything:

   ```bash
   pnpm release:local 0.1.1-alpha.1 --dry-run
   ```

   It makes every check below, runs the read-only service checks and prints each step it would take, with the commit, the files and where they go. It exits 1 when a check fails.

3. Release it: `pnpm release:local 0.1.1-alpha.1`. It asks once before it starts (`--yes` doesn't ask), then, stopping at the first failure:
   1. **Checks,** as `pnpm release` makes them: a version like `0.1.1` or `0.1.1-alpha.1`, its `CHANGELOG.md` section, on `main`, nothing uncommitted, `main` the same as `origin/main`, and the tag free or already on this commit. Then the tools above and the R2 credentials. Every failure is listed with its fix, and nothing is built.
   2. **Tested services:** `pnpm release:services`, with `GITHUB_TOKEN` from `gh auth token` so GitHub is checked. It lists each service it skipped or that failed, and why ([Check the tested services](#check-the-tested-services)). `--read-only` runs only the steps that change nothing, `--skip-services` none. A tag already on this commit keeps the results it was tagged with.
   3. **Build the app:** `pnpm install --frozen-lockfile`, then for arm64 the native addon (`node-gyp rebuild --arch=arm64`) and `pnpm --filter @strukt/desktop make --arch=arm64`. The environment is the workflow's: `VERSION`, `STRUKT_BUILD_ID` (this commit) and `STRUKT_UPDATE_REPO`, with `apps/desktop`'s version set for the build and put back after. Anything that would change what ships (`STRUKT_UPDATE_TEST_URL`, `STRUKT_E2E` and the like) is left out.
   4. **Check the build** with `tooling/scripts/check-make.mjs`, the workflow's own script ([What every build is checked for](#what-every-build-is-checked-for)).
   5. **Checksums:** copies the DMG and the ZIP to `apps/desktop/out/release/<version>/` and writes `SHA256SUMS.txt` there.
   6. **Tag:** tags this commit `mac-v<version>` with the services' results in the message and pushes the tag. No build starts on GitHub.
   7. **GitHub release:** makes a draft with the changelog section and **Tested services** as notes, and attaches the DMG, the ZIP and `SHA256SUMS.txt`. A test version (anything with a `-`) then publishes as a prerelease, not marked latest. A stable version waits as a draft. Release files don't count against Actions storage.
   8. **R2:** `infra/downloads/scripts/upload.ts` sends the published release to the alpha channel, or to stable and alpha ([Downloads on Cloudflare](#downloads-on-cloudflare)). Its notes are the release's notes.
   9. **Summary:** the release's link and what `downloads.strukt.app` serves now: each channel's update feed per Mac type, and whether `/latest.json` is behind Cloudflare Access.

A **stable version** stops after step 7. Download a DMG from the draft, check it on a Mac, publish it in **Releases**, then send it to the downloads site with `pnpm release:local 0.1.1 --skip-build`.

**Running it again is safe.** A tag already on this commit is kept. `--skip-build` reuses the DMGs and ZIPs in `apps/desktop/out/make` and checks them again (a build of another commit fails the check). An existing release only gets the files it is missing. A draft's different files are replaced, a published release's never: release a new version instead. The R2 upload skips what is already there. A tag on another commit stops the release, since a tag never moves: release a new version.

Secrets never reach the output: the R2 keys go only to the upload's environment, and everything another command prints is cleaned of them and of anything shaped like a key. Only unsigned test builds are released this way. With `APPLE_SIGNING_IDENTITY` set it stops, since notarizing the DMG still needs the release workflow.

#### Switching back to GitHub builds

[ADR 0037](decisions/0037-releases-built-on-the-owners-mac.md#switching-back-to-github-builds) lists the five changes: the tag trigger in `release.yml`, the `release` trigger in `downloads.yml`, the Off step in `release-start.yml`, `GITHUB_BUILDS` in `tooling/scripts/release.mjs`, and this page's order. Until then, **Actions › Release** and **Actions › Downloads** still run by hand.

#### What uses the Actions minutes

The GitHub release builds are off, and so is CI (`.github/workflows/ci.yml`): the workflows are disabled in the repo's Actions settings (`gh workflow enable ci.yml` turns CI back on). Until then, run `pnpm lint`, `pnpm typecheck` and `pnpm test` on this Mac before a release, and `pnpm orca:test` for the plugins. CI's Orca job installs a pinned Orca on `macos-latest` and runs the same checks. In a private repo a macOS minute counts ten times a Linux minute. Public repos don't use minutes on GitHub's standard runners.

| Job                                       | Runner          | Time per run | Counts as        |
| ----------------------------------------- | --------------- | ------------ | ---------------- |
| Desktop app (macOS): native addon and e2e | `macos-latest`  | 3–15 min     | 30–150 minutes   |
| Lint, types and unit tests                | `ubuntu-latest` | 9–17 min     | 9–17 minutes     |
| Release, when on: Apple silicon build     | `macos-15`      | about 3 min  | about 30 minutes |

The macOS e2e job is the one to look at first: running it only on PRs, or only when `apps/desktop` or the packages it ships change, would save the most. The audit workflow (`audit.yml`) runs on Linux.

### What a build contains

`pnpm --filter @strukt/desktop make` builds, for the Mac it runs on:

- `out/make/dmg/<arch>/Strukt-<version>-<arch>.dmg`: what people download.
- `out/make/zip/darwin/<arch>/Strukt-darwin-<arch>-<version>.zip`: what updates install from.

The app carries `LICENSE` and `THIRD_PARTY_NOTICES.md` in `Contents/Resources` (run `pnpm notices` after changing dependencies), and the runtime in `Contents/Resources/runtime` (the daemon, the CLI, the dashboard, their packages and the native addons, built by `scripts/build-runtime.mjs`). The runtime's `package.json` records the version, the commit (`build`), whether the build was signed and where updates come from. The app, the daemon and the CLI compare those when they connect.

The app also carries the engine helper, `Contents/Frameworks/Strukt Engine.app` ([ADR 0024](decisions/0024-engine-helper-and-runasnode-off.md)): the official Node runtime, pinned by version and sha256 in `apps/desktop/src/build/engineHelper.ts`, downloaded once per architecture and cached. The daemon and the `strukt` command run with it, so the app ships with Electron's RunAsNode fuse off. The build output says so:

```
[strukt] Engine: its own helper (Strukt Engine.app, Node 26.13.0) runs the engine and the strukt command, so the RunAsNode fuse is off.
```

`STRUKT_ENGINE_HELPER=off` builds without it (no download), with the fuse on as in 1.0. To update Node, change the version and both checksums from nodejs.org's `SHASUMS256.txt` (the `.tar.xz` lines) and the minimum macOS from the binary's `minos` (`vtool -show-build`).

Releases ship for Apple silicon only ([ADR 0060](decisions/0060-apple-silicon-only.md)). 0.9.0-alpha.15 was the last release with an Intel build, and Intel Macs keep getting it: a channel keeps each Mac type's newest release besides its newest two. The build stays per architecture, because the native addons, the engine helper, the editor server tarball and the Agent SDK binary are. A one-off Intel build still works by hand: an Apple silicon Mac builds both with `make --arch=x64` and `--arch=arm64`: pnpm installs the Intel platform packages next to its own (`supportedArchitectures` in `pnpm-workspace.yaml`), the runtime ships only the target's prebuilds, platform packages and native addon (`STRUKT_TARGET_ARCH`, from the arch Forge packages), and only the target's editor server tarball is staged into `dist/editor-server`. The native addon has to be built for the target first (`node-gyp rebuild --arch=x64` in `packages/native-darwin`), or the build stops and says so. `pnpm release:local` builds arm64 only.

### Release a version through GitHub

Off for now ([ADR 0037](decisions/0037-releases-built-on-the-owners-mac.md)): a pushed tag starts no build, Start a release stops at its first step, and `pnpm release` says to use `pnpm release:local`. This is how it works once it is back on.

1. Make sure `main` is green: CI when it is on, else `pnpm lint`, `pnpm typecheck` and `pnpm test` on this Mac.
2. Rename `## Unreleased` in `CHANGELOG.md` to the version (`## 0.1.1-alpha.1`), commit and push. The app shows that section as **What's new** after it updates. Test builds of `0.1.1-test.N` show the `## 0.1.1` section when they have none of their own. The release notes use the same section.
3. Start the release, either way:
   - **From GitHub:** **Actions › Start a release › Run workflow**, on `main`, with the version.
   - **From a terminal:** `pnpm release 0.1.1-alpha.1` on `main`.

   Both check that the version looks like `0.1.1` or `0.1.1-alpha.1`, `CHANGELOG.md` has its section, and the tag is free. Then they tag `main`'s latest commit and push the tag, which starts **Actions › Release**. The terminal also checks that nothing is uncommitted and `main` matches `origin/main`, and asks first unless you pass `--yes`.

4. The Release workflow builds the Apple silicon app, checks it (below), and only when it passes makes the release:
   - **A test version** (`0.1.1-alpha.1`, `0.1.1-test.2`, anything with a `-`) publishes itself as a prerelease, with the changelog section as its notes. It goes to the alpha channel, so signed test builds update to it. Stable builds never see it.
   - **A stable version** (`0.1.1`) waits as a draft named `Strukt 0.1.1`. Download a DMG, check it on a Mac, then publish the draft in **Releases**, or delete it.

Every release has the DMG, the ZIP and `SHA256SUMS.txt`. 0.9.0-alpha.15 and earlier also have the Intel ones.

Re-running is safe at every step. A tag already on `main`'s latest commit is kept and the build starts again. A draft is filled again with the new run's files. A published release is never changed: a run for its tag stops in its first job. To fix a published release, release a new version.

#### Test builds of a branch

**Actions › Release › Run workflow** on any branch, with a version like `0.1.1-test.1` (empty means `0.0.0-test.<run number>`), builds and checks that branch. It always stays a draft, even for a test version, because publishing it would create a tag on the branch. Publish it by hand (as a prerelease) or delete it.

### What every build is checked for

After building, the build job, or `pnpm release:local`, runs `tooling/scripts/check-make.mjs`. It mounts the DMG and checks the app inside with `tooling/scripts/check-build.mjs`, then checks the ZIP. A check that fails stops that job before it uploads anything, and the release job runs only when it passes. So a failing build never reaches a release.

- **The version and bundle id.** `Info.plist` and the runtime say the version being released, the runtime names the commit that was built, and the bundle id is `dev.strukt.app`.
- **The Mac type.** Every Mach-O file in the app runs on the Mac type it was built for (thin, or universal with it). An Intel app that carries an Apple silicon binary fails.
- **The signature,** when signing is on. `codesign --deep --strict` passes for the whole app, signed with a Developer ID and the hardened runtime. When notarized, Gatekeeper accepts the app and the DMG, and both have their tickets stapled. An unsigned build says so and skips only this check. A build that should be signed but isn't, or the other way round, fails.
- **The app opens and its engine answers.** The app starts with an empty data folder of its own, opens its window and starts its bundled engine. The bundled `strukt` command then reaches the engine and gets the same version and commit back. The app has to keep running after that. Everything it started is stopped and removed afterwards.

The ZIP's app is checked too: the same version, bundle id and Mac type, and a signature that covers the whole app. For an unsigned build that is its ad hoc signature, which the updater checks too.

Run the same check on a build of your own:

```bash
pnpm --filter @strukt/desktop make
node tooling/scripts/check-make.mjs apps/desktop/out/make --arch arm64 --version <version>
```

It takes `--build <commit>`, `--signed yes|no` and `--notarized yes|no` to check those too. `check-build.mjs <dmg> --version <version> [--arch <arch>]` checks a DMG alone. Your own Strukt is not touched: the app runs with its own data folder, home and profile. A window opens for a few seconds.

Locally, `pnpm --filter @strukt/desktop make` builds the same files as the workflow, for your Mac. The output says whether signing is on:

```
[strukt] Signing: off. This is an unsigned test build: …
```

### The website follows by itself

Off on GitHub for now: `pnpm release:local` runs the same upload ([ADR 0037](decisions/0037-releases-built-on-the-owners-mac.md)). When on, `.github/workflows/downloads.yml` takes every published release to the downloads site, so the website can offer the newest version without a change of its own once downloads are public. It runs:

- after a test version publishes itself (the Release workflow calls it),
- when a person publishes a release (its `release` event),
- by hand from **Actions › Downloads**, for a tag, to send a release again.

It downloads the release's files from GitHub, checks them against `SHA256SUMS.txt`, and runs the step **Upload to the downloads site** with them in `dist/` and `VERSION`, `TAG` and `CHANNEL` (`alpha` or `stable`) in its environment. That step uploads them to Cloudflare R2 and updates the channels the app and the website read ([Downloads on Cloudflare](#downloads-on-cloudflare)). Its secrets go in a `downloads` environment. Without them it lists the files and succeeds.

### Settings in GitHub

What the owner sets once, in the repo's **Settings**:

- **Actions › General › Workflow permissions:** the workflows ask for the permissions they need, so the default (read) is fine. Start a release needs its token to push a tag and start a workflow. Nothing else to allow.
- **Rules (tag rulesets):** the release tag ruleset protects `mac-v*`, so add **GitHub Actions** to its bypass list, or Start a release can't push the tag. `pnpm release` pushes with your own login.
- **Environments › release:** the signing secrets (below). Its deployment rule must allow `mac-v*` tags and `main`, since the Release workflow runs on the tag.
- **Environments › downloads:** created the first time Downloads runs. The Cloudflare secrets go here ([Secrets for the upload](#secrets-for-the-upload)).

### Check the tested services

Strukt marks a service Ready only after its check passed against the real service ([Services Strukt works with](user/services.md)). Ready is the label of the `tested` status in `packages/shared/src/services.ts`, and each entry records its evidence (the run and its day). Today that is GitHub and Linear through MCP. Claude with an API key, Claude through the CLI and Linear have checks that wait on a key or a sign-in. Before each release, a short run against each one checks they still work:

| Service            | Steps                                                                                                                                                                                              |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude             | Connect (the key can use Strukt's models), make a space, read a file in it with a read-only session                                                                                                |
| Claude CLI         | Find `claude` and check its version, read its sign-in (`claude auth status`), look for the Connect Claude token, make a space, read a file in it with a read-only session                          |
| GitHub             | Connect, read the repo and your review requests, read one PR's details, files, checks and review threads, make a space from a clone, open a draft PR, post a comment review on that draft          |
| Linear             | Connect, read your assigned issues with their priorities, your teams, and one issue's statuses, priority, project and comments, make a space, move the issue and back, add a comment and remove it |
| Linear through MCP | Find Linear's MCP server connected as a tracker, run the tracker contract's reads on one issue, then its changes (status, comment, priority, title, assignee), each put back                       |
| Text generators    | OpenAI, OpenRouter, Ollama, LM Studio and an address you give, each its own check: list models, one tiny call, one small JSON answer                                                               |

`pnpm release` runs it before it tags, prints each step and puts the results in the tag's message. The release workflow copies them into the draft's notes under **Tested services**, and a service that failed is marked **Failed**. A failed or missing check never stops a release, and never goes unsaid: the notes say **Not checked** and the workflow shows a warning. To run it on its own:

```
pnpm release:services              # every step
pnpm release:services --read-only  # only steps that change nothing and spend no tokens
pnpm release:services --only github --notes services.md
pnpm release:services --only linear-mcp
```

It posts nothing that stays:

- The draft PR is closed and its branch deleted at the end, and the issue moves back to where it was. These undo steps run even after a failure, and a failed one says what to put back by hand.
- Write steps run only against what you set aside for them. Without these, they are skipped and the notes say so.
  - `STRUKT_CHECK_GITHUB_REPO`: an `owner/name` repo kept for checks, never a real project.
  - `STRUKT_CHECK_LINEAR_ISSUE`: an issue key kept for checks, like `HBR-99`.
  - `STRUKT_CHECK_LINEAR_MCP_ISSUE`: an issue assigned to you and kept for checks, for Linear through MCP. Its reads need it too, since the whole contract runs on that one issue.
- `STRUKT_CHECK_GITHUB_PR` (a PR link or `owner/name#12`) picks the PR that **Read a PR** reads. It can be any PR you can read, since that step posts nothing. Without it, the step reads your first review request. With neither, the step is skipped, never passed, so set it for a full pass.
- The only thing a GitHub write run posts to a PR is one comment review on the check's own draft PR, which then closes. It never approves, requests changes or marks a PR ready.
- The Claude session runs on Claude Haiku and costs a fraction of a cent. The Claude CLI session runs on Haiku too and counts against your Claude plan's limits.
- The Claude CLI check never reads the CLI's login. It runs `claude --version` and `claude auth status --json` and keeps only whether it is signed in and the plan. With a Connect Claude token its session runs Strukt's own Claude Code, as spaces do. Without one it runs your `claude`, and the notes say spaces weren't checked.
- Linear through MCP runs inside the engine that is running (the default data folder, or `STRUKT_HOME`), like `strukt connections check-tracker`. The server's sign-in stays in the engine, so the check reads no credential and never the Keychain. It never starts an engine: with none running, or without Linear's MCP server connected and mapped as a tracker, the notes say **Not checked** and why. The engine puts back every change, and one it couldn't put back fails the check and says to do it by hand.
- The text generator checks (D24.5) are experimental. Ollama and LM Studio run on this Mac with no account: each is checked whenever its app answers (`STRUKT_CHECK_OLLAMA_URL` or `STRUKT_CHECK_LM_STUDIO_URL` for another address), costs nothing, and runs in read-only runs too. It is **Not checked** when the app isn't running. OpenAI and OpenRouter need a key and the model to try, named in `STRUKT_CHECK_OPENAI_MODEL` or `STRUKT_CHECK_OPENROUTER_MODEL`, so nothing is spent on a model you didn't pick. Their two calls ask for a word and a short JSON answer, a fraction of a cent. An address you give needs `STRUKT_CHECK_OPENAI_COMPATIBLE_URL`, and its key when it needs one.
- Claude through the CLI stays Works, not tested until this check passes in a full run (not read only) with a Connect Claude token, and a space's turn runs for real.

Credentials come from the environment, then your Keychain (what Strukt saved when you connected each service). Never from files.

| Service            | Environment                                                    | Keychain                             |
| ------------------ | -------------------------------------------------------------- | ------------------------------------ |
| Claude             | `ANTHROPIC_API_KEY`                                            | `anthropic.apiKey`                   |
| Claude CLI         | `CLAUDE_CODE_OAUTH_TOKEN` (the Connect Claude token, optional) | `claude.oauthToken`                  |
| GitHub             | `GITHUB_TOKEN` or `GH_TOKEN`                                   | `github.token`                       |
| Linear             | `LINEAR_API_KEY`                                               | `linear.apiKey`                      |
| Linear through MCP | None: it runs in the engine, which keeps the server's sign-in  | None                                 |
| OpenAI             | `OPENAI_API_KEY`                                               | `generator.openai.apiKey`            |
| OpenRouter         | `OPENROUTER_API_KEY`                                           | `generator.openrouter.apiKey`        |
| Other endpoint     | `STRUKT_CHECK_OPENAI_COMPATIBLE_KEY` (when it needs one)       | `generator.openai-compatible.apiKey` |
| Ollama, LM Studio  | None: they run on this Mac                                     | None                                 |

If you connect GitHub through the GitHub CLI, run `GITHUB_TOKEN="$(gh auth token)" pnpm release 1.0.1`. Keys and tokens never reach the output or the notes: every message is cleaned of the values the checks read and of anything shaped like a key.

Start a release runs on GitHub, where there is no Keychain and no credentials, so it skips the checks and its notes say **Not checked**. Release from your Mac with `pnpm release` to have them run. A re-run of `pnpm release` for a tag already on `main` changes nothing, checks included.

`pnpm release --read-only` runs only the steps that change nothing. `pnpm release --skip-services` runs none, and the notes say they were skipped.

#### Running the checks for real

Lessons from the real runs of 2026-11-09:

- Use an isolated data folder from `mktemp -d -t strukt`. The engine's socket path must stay under 104 characters, so a deep scratch folder fails to start with that reason.
- Make the GitHub check repo through Strukt: `strukt projects create` with a starter, then `strukt projects publish --create '{"private":true}'`. It gets a private repo with one commit, and its remote follows your GitHub CLI's git protocol (`gh config get git_protocol`).
- Leave one open draft PR in the check repo with a line comment and a commit status, and point `STRUKT_CHECK_GITHUB_PR` at it. Commit statuses need only the `repo` scope. Adding an Actions workflow needs the `workflow` scope (`gh auth refresh -s workflow`), and so does rerunning its checks.
- The Claude CLI check without a Connect Claude token runs your `claude` outside the sandbox, so it proves the CLI login, not spaces. A space never signs in with the CLI's own login (ADR 0020): it says to Connect Claude and starts nothing. Run the check again with `CLAUDE_CODE_OAUTH_TOKEN` from `claude setup-token` before calling Claude through the CLI Ready.
- Linear through MCP signs in through the browser. Linear's consent page asks you to Approve access to the whole workspace, so that step is always yours.
- At the end, stop the test engine (`strukt daemon stop` with the same `STRUKT_HOME`) and remove only its own Keychain service, `Strukt (<hash>)`, which `strukt status` names.

A new service becomes Ready once its provider passes its kind's contract suite (`describeProviderContract` in `@strukt/providers/contract`, with the approval, limit, sign-in and crash scenarios for an AI agent), it has a check in `packages/service-checks`, and its entry in `packages/shared/src/services.ts` says `tested`. The services page and the website follow from that entry.

### Unsigned test builds

Until the secrets below exist, every build is unsigned:

- Testers open it once, then choose **Open Anyway** in **System Settings › Privacy & Security** ([Getting started](user/getting-started.md#install-a-test-build)).
- They update themselves from the alpha feed, with Strukt's own updater instead of Squirrel.Mac ([How updates work](#how-updates-work)). A copy that can't replace itself (still on the disk image, translocated, or in a folder it can't write) offers **Download the update** instead. Their data stays in `~/Library/Application Support/strukt`.
- When the new app opens, it sees the engine from the old build still running and restarts it as its own: at once when nothing runs, after asking when work is in progress.

### Turn on signing, notarization and updates

Needs the Apple Developer Program membership. Then:

1. **Certificate.** In Xcode or the developer site, create a **Developer ID Application** certificate. In Keychain Access, export it with its private key as a `.p12` with a password. Base64 it: `base64 -i developer-id.p12 | pbcopy`.
2. **Notarization credentials**, one of:
   - an **App Store Connect API key** (Users and Access › Integrations › App Store Connect API, role Developer): the `.p8` file, its key ID and the issuer ID. Or
   - your **Apple ID**, an **app-specific password** (appleid.apple.com › Sign-In and Security) and your **Team ID**.
3. **Secrets.** In the repo's **Settings › Environments**, create (or open) the `release` environment, limit it to protected branches and tags, and add:

   | Secret                                                        | Value                                 |
   | ------------------------------------------------------------- | ------------------------------------- |
   | `APPLE_CERTIFICATE_P12`                                       | the base64 of the `.p12`              |
   | `APPLE_CERTIFICATE_PASSWORD`                                  | its export password                   |
   | `APPLE_API_KEY`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`       | the `.p8` file's text, key ID, issuer |
   | or `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` | the Apple ID route                    |

4. Run the workflow again. Nothing else changes. The workflow imports the certificate into a temporary keychain and sets `APPLE_SIGNING_IDENTITY`. The Forge config then signs every Mach-O file in the app with the hardened runtime (`build/entitlements.mac.plist` for the app, `build/entitlements.engine.plist` for the engine helper, the Agent SDK's binary keeps its maker's notarized signature), notarizes and staples the app, and the workflow signs, notarizes and staples each DMG. The runtime records `signed: true`, so the app turns updates on.

Locally, the same variables sign a build: `APPLE_SIGNING_IDENTITY="Developer ID Application: … (TEAMID)"` with the certificate in your login keychain, plus the notarization variables.

### How updates work

Every packaged build reads its channel's feed from `https://downloads.strukt.app/updates/<channel>/darwin-<arch>/releases.json` 30 seconds after launch and every 4 hours ([ADR 0022](decisions/0022-downloads-and-updates-on-cloudflare.md)):

- A test version (`0.1.1-alpha.1`, anything with a `-`) follows **alpha**, which lists prereleases and releases. A stable version follows **stable**. `STRUKT_UPDATE_CHANNEL=alpha` or `stable` chooses for one Mac.
- The app goes on only when the feed offers a newer version, so it never moves back.
- **Signed builds:** Squirrel.Mac downloads the ZIP, checks it is signed by the same team, and **Settings › Advanced › Updates** offers **Restart to update**.
- **Unsigned test builds** ([ADR 0025](decisions/0025-updates-for-unsigned-builds.md)): the app downloads the ZIP from the feed's own site (no redirect to another host, size capped) and refuses it unless its SHA-256 is the one in the feed. It unzips it with `ditto` into a private temp folder and checks the app inside: one `Strukt.app`, the same bundle id, the offered version, `codesign --verify --deep --strict`, and no link out of the bundle. Then **Restart to update** swaps the bundle (new one next to the old, old one renamed away, new one renamed in, old one removed, the old one put back on any failure), clears the quarantine flag and opens the new app. Settings adds a short notice that the update was checked against the site's checksum, not an Apple signature.
- When an unsigned copy can't replace itself (it runs from the disk image, macOS translocated it, its folder isn't writable, the feed has no checksum, or a check or the swap failed), Settings says why and offers **Download the update**, which opens `/latest` for this Mac and channel.
- With work running, the quit question comes first (keep working, pause everything, or cancel). The new app opens and restarts the engine as its own build once nothing runs. What's new shows the feed's notes for the new version.
- Drafts are never offered. A release reaches the feeds when Downloads uploads it (below).
- `STRUKT_UPDATES=off` turns updates off for one Mac. A build made with `STRUKT_UPDATE_URL=none` has none.

#### Testing an update locally

Package an unsigned build with `STRUKT_UPDATE_TEST_URL=http://127.0.0.1:<port>`: it reads its feed from that address instead (only `127.0.0.1`, only unsigned). Package a newer version the same way, serve its ZIP and a `releases.json` with its `sha256` and `size` at `/updates/<channel>/darwin-<arch>/releases.json` on that port, and open the older app from a folder you can write. `check-build.mjs` fails any build made this way, so it can't be released.

### Downloads on Cloudflare

The **Upload to the downloads site** step in Downloads runs `infra/downloads/scripts/upload.ts`. It hashes each file itself and stops if one doesn't match `SHA256SUMS.txt`. It copies the release's DMGs and ZIPs to the `strukt` R2 bucket, then writes the channel manifests the Worker builds `releases.json` from, then removes versions no channel keeps. A stable version goes to stable and alpha, a test version to alpha. R2 keeps two versions per channel, and GitHub Releases keeps all of them. Running it again for the same release changes nothing: files already on R2 at the same size are skipped, and a manifest that already lists the release is left alone.

**Downloads aren't public yet.** Everything a person downloads is behind Cloudflare Access, the same email sign-in as the stats page (the `strukt-downloads-stats` Access app), and the Worker checks the sign-in too. Only the updater's feed and ZIPs are open, so installed test builds keep updating themselves. The website's buttons stay on Coming soon (`DOWNLOADS_OPEN` in `apps/site/src/downloads.ts`).

The `strukt-downloads` Worker then serves:

- `https://downloads.strukt.app/latest?mac=arm64` (or `x64`, which stays at 0.9.0-alpha.15): the newest DMG, stable first, else alpha. Signed in only.
- `https://downloads.strukt.app/releases/<version>/<file>`: each DMG or ZIP, counted. Signed in only.
- `/latest.json`, the newest version per channel. Signed in only.
- the update feeds above, open, with each ZIP's `sha256` and `size` beside Squirrel.Mac's keys and its address under `/updates/files/<version>/<zip>` (open, counted, update ZIPs only).

To make downloads public later: set `DOWNLOADS_OPEN = true` in the site, take `/latest`, `/latest.json` and `/releases/*` out of the Access app, and remove the sign-in check for those paths in `infra/downloads/src/index.ts`.

The Worker, its D1 schema and the upload script are in `infra/downloads/`. Their tests run with `pnpm test`.

#### Secrets for the upload

In **Settings › Environments › downloads**, add these. `R2_ACCOUNT_ID` can be an environment variable instead of a secret, since the account id isn't secret. The two keys must be secrets.

| Name                   | Value                                                                                                  |
| ---------------------- | ------------------------------------------------------------------------------------------------------ |
| `R2_ACCOUNT_ID`        | the Cloudflare account id (dashboard › R2 › Overview, under Account Details)                           |
| `R2_ACCESS_KEY_ID`     | from R2 › **Manage API tokens** › Create: **Object Read & Write**, applied to the `strukt` bucket only |
| `R2_SECRET_ACCESS_KEY` | the same token's secret access key                                                                     |

Without them the step says the release stays on GitHub only and succeeds. The script hands them to the AWS CLI through the environment and never prints them.

#### Deploying the Worker

Only when `infra/downloads/` changes:

```bash
cd infra/downloads
npx wrangler@4.151.3 login        # once, or set CLOUDFLARE_API_TOKEN
npx wrangler@4.151.3 d1 migrations apply strukt-downloads --remote   # after a new migration
npx wrangler@4.151.3 deploy
```

`wrangler.toml` binds the `strukt` bucket and the `strukt-downloads` database and serves only `downloads.strukt.app`, with no workers.dev address. Deploys keep the two variables set in the dashboard: `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`.

#### Download stats

Open `https://downloads.strukt.app/stats` and sign in with Cloudflare Access (the owner's email gets a one-time code). It shows new downloads and updates in total and per version, Mac type, country, day and referring site, for all time or the last 90, 30 or 7 days. `/stats.json` has the same data.

- Counts are daily totals: no IP addresses, user agents or anything else about people.
- The D1 console (**Storage & databases › D1 › strukt-downloads › Console**) answers any other question, like `SELECT version, SUM(count) FROM counts WHERE kind = 'download' GROUP BY version`.
- The Worker's **Observability** tab charts requests for the last few days.
- Without `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` the page doesn't exist, and the Worker checks every Access token itself.

### The website on Cloudflare

The site (`apps/site`) is served by the `strukt-site` Worker on `strukt.app` ([ADR 0031](decisions/0031-the-website-on-cloudflare.md)). Cloudflare Workers Builds is connected to this repo: a push to main that touches `apps/site`, `packages/brand`, `packages/shared` or `pnpm-lock.yaml` builds and deploys it, with no secret in GitHub. Its settings are in Cloudflare › Workers & Pages › strukt-site › Settings › Builds (build `pnpm install --frozen-lockfile --filter @strukt/site... && SITE_URL=https://strukt.app pnpm --filter @strukt/site build`, deploy `cd apps/site && npx wrangler@4.158.0 deploy --env production`, `NODE_VERSION=26`, preview builds off).

By hand, from `apps/site` after `pnpm --filter @strukt/site build` with `SITE_URL=https://strukt.app`:

- `npx wrangler@4.158.0 deploy` puts a preview on `strukt-site-preview.<account>.workers.dev`.
- `npx wrangler@4.158.0 deploy --env production` deploys `strukt.app` and `www.strukt.app`.

Web Analytics is turned on for `strukt.app` in the Cloudflare dashboard. The download buttons go through `/download/<arch>/` on the site, so a download also shows as a page view there. The Worker's own counts at `/stats` stay the real numbers.
