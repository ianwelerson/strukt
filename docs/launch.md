# Launching

Each product launches on its own. Strukt for Orca launches first (below), then Strukt for Mac 1.0.

## Strukt for Orca

Nothing here happens until the owner says go. The repo goes public before the plugins are listed.

1. **Everything is green.** _Owner or Claude._ `pnpm orca:test` and `pnpm release:orca --check-only` pass, plus `pnpm lint`, `pnpm typecheck` and `pnpm test`.
2. **A real run in Orca.** _Owner._ Each plugin installed from the Strukt catalog in Orca, light and dark, against the [guide's screenshots](user/orca/README.md). One Build with AI run with Claude and one with Codex. One turn gate and one interrupt in a real Claude session.
3. **Questions for Orca's team answered.** _Owner._ That child processes, local sockets, localhost ports and git hooks are fine for a listed plugin, and how a plugin joins Orca's official catalog.
4. **The repo is public.** _Owner._ Then `pnpm repo:rulesets` applies the rulesets ([ADR 0073](decisions/0073-branches-and-rulesets.md)), and the site's share card becomes the repo's social preview (Settings › General, 1280×640).
5. **The releases.** 0.1.0 of each plugin is on `release/orca`, in the Strukt catalog and on GitHub as a pre-release. A newer version releases with `pnpm release:orca <plugin> <version> --push` ([releasing.md](releasing.md#strukt-for-orca)). _Owner, or Claude when the owner asks for it by name._
6. **Listed by Orca.** _Owner._ Each plugin's entry in `orca-catalog.json` goes to Orca's official catalog, the way Orca's team asks for it.
7. **Check the listing.** _Owner._ Install each plugin from Orca's directory on a clean Orca profile and run the same checks as step 2.
8. **Update the site.** _Owner deploys._ The Orca page goes from Coming soon to install steps, and `GITHUB_OPEN` in `apps/site/src/links.ts` opens the GitHub links.

## Strukt for Mac 1.0

The checklist for shipping Strukt for Mac 1.0 (plan step D19.5). Nothing here happens until the owner says go: Claude prepares, the owner decides. Each step says who does it.

- **Owner:** the maintainer. Only the owner gives the go signal, tests on a clean Mac and publishes.
- **Claude, after the signal:** steps Claude may do once the owner has said go in the conversation, and not before. Claude never publishes a release or deploys the site.

What comes after 1.0 is in [roadmap.md](roadmap.md). How builds, signing and updates work is in [releasing.md](releasing.md).

### Before the go signal

1. **The 8-hour soak passes.** _Owner._ On an Apple silicon Mac on power, build the e2e app from the commit to tag and run `pnpm soak` from the repo root ([Running the full soak before 1.0](testing/performance.md#running-the-full-soak-before-10)). `summary.md` must flag no leak, the app must answer to the end, and the responsiveness columns stay within budget. Keep `summary.md` and `samples.csv` for the release notes. A flagged leak or an app that stops answering blocks the launch.
2. **Everything is green.** _Owner or Claude._ `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm test:e2e` on the same commit, with no retries needed (and CI, when it is on).
3. **The release notes read right.** _Owner._ `CHANGELOG.md`'s `## Unreleased` section holds the 1.0 notes. The app shows them as **What's new**, so read them there too: in a dev build, Settings › Advanced › Updates › What's new.
4. **Go.** _Owner._ Say go. Everything below waits for it.

### After the go signal

5. **Name the version in the changelog.** _Claude, after the signal._ Rename `## Unreleased` in `CHANGELOG.md` to `## 1.0.0`, in its own commit (`docs(changelog): 1.0.0`), and push `main`. The What's new dialog finds a version's notes by that heading.
6. **Release.** _Owner, or Claude when the owner asks for it by name._ `pnpm release:local 1.0.0` on this Mac ([releasing.md](releasing.md)). It builds for Apple silicon, checks the build, tags `mac-v1.0.0` and makes a **draft** GitHub release with the DMG, the ZIP and `SHA256SUMS.txt`. A stable version stays a draft.
7. **Test the DMG on a clean Mac account.** _Owner._ Make a new macOS user with nothing of Strukt in it. Download the DMG from the draft, check its line in `SHA256SUMS.txt` (`shasum -a 256`), drag Strukt to Applications and open it. The build is unsigned until the Apple Developer membership exists: macOS refuses it once, then **System Settings › Privacy & Security › Open Anyway** opens it ([Getting started](user/getting-started.md#install-a-test-build)). Run first-run setup, add a project, start a space, run a turn, open the editor, quit with work running, and open again. Anything that fails stops the launch: delete the draft and the tag, fix, and start again from step 1.
8. **Publish the draft.** _Owner._ Publish `Strukt 1.0.0` as the latest release, not a pre-release, then send it to the downloads site ([releasing.md](releasing.md)).
9. **Update the site.** _Owner deploys. Claude may prepare the change after the signal._ In `apps/site`, turn on downloads (`DOWNLOADS_OPEN`), replace the "Coming soon" copy with a download link and a link to the repo, check it in a browser at phone and desktop widths, then deploy.

### After launch

- Start a new `## Unreleased` section at the top of `CHANGELOG.md` for the next version.
- Mark D19.5 done in the plan's Build status.
- Signing and updates turn on once the Apple Developer membership exists; [releasing.md](releasing.md#turn-on-signing-notarization-and-updates) has the steps. Until then, people install newer builds by hand.
