# Launching 1.0

The checklist for shipping Strukt 1.0 (plan step D19.5). Nothing here happens until the owner says go: Claude prepares, the owner decides. Each step says who does it.

- **Owner:** the maintainer. Only the owner gives the go signal, makes the repo public, tests on a clean Mac and publishes.
- **Claude, after the signal:** steps Claude may do once the owner has said go in the conversation, and not before. Claude never publishes a release or deploys the site.

What comes after 1.0 is in [roadmap.md](roadmap.md). How builds, signing and updates work is in [releasing.md](releasing.md).

## Before the go signal

1. **The 8-hour soak passes.** _Owner._ On an Apple silicon Mac on power, build the e2e app from the commit to tag and run `pnpm soak` from the repo root ([Running the full soak before 1.0](testing/performance.md#running-the-full-soak-before-10)). `summary.md` must flag no leak, the app must answer to the end, and the responsiveness columns stay within budget. Keep `summary.md` and `samples.csv` for the release notes. A flagged leak or an app that stops answering blocks the launch.
2. **The packaged e2e is green.** _Owner or Claude._ `pnpm test:e2e` on the same commit, locally and in CI's `e2e` job, with no retries needed. `pnpm lint`, `pnpm typecheck` and `pnpm test` are green too.
3. **The release notes read right.** _Owner._ `CHANGELOG.md`'s `## Unreleased` section holds the 1.0 notes. The app shows them as **What's new**, so read them there too: in a dev build, Settings › Advanced › Updates › What's new.
4. **Go.** _Owner._ Say go. Everything below waits for it.

## After the go signal

5. **Merge into main.** _Claude, after the signal._ Merge `build-integration` into `main` (a merge commit, no squash) and push `main`. CI must be green on `main` before the next step.
6. **Name the version in the changelog.** _Claude, after the signal._ Rename `## Unreleased` in `CHANGELOG.md` to `## 1.0.0`, in its own commit (`docs(changelog): 1.0.0`). The What's new dialog finds a version's notes by that heading; a build with no heading for its version shows Unreleased instead.
7. **Bump the version.** _Claude, after the signal._ Set `"version": "1.0.0"` in `apps/desktop/package.json` (`npm pkg set version=1.0.0` in `apps/desktop`). That file is the one the version handshake reads: `apps/desktop/scripts/build-runtime.mjs` copies it into the runtime's `package.json`, which the app, the engine and the CLI compare when they connect. The release workflow sets the same version from the tag at build time, so this step keeps the repo honest rather than changing the build. Other packages stay `0.0.0` (they are private and never published). Commit as `chore(release): 1.0.0` and push `main`.
8. **Tag v1.0.0.** _Owner, or Claude when the owner asks for it by name._ `git tag v1.0.0` on that commit and `git push origin v1.0.0`. The tag runs the **Release** workflow, which builds both architectures and attaches the DMGs, ZIPs and `SHA256SUMS.txt` to a **draft** release named `Strukt 1.0.0`. The workflow never publishes.
9. **Fill the draft.** _Claude, after the signal._ Paste the `## 1.0.0` notes into the draft's description and attach the soak's `summary.md`. An update downloaded later shows the release's notes, so they must match the changelog.
10. **Test the DMG on a clean Mac account.** _Owner._ Make a new macOS user with nothing of Strukt in it. Download the DMG for that Mac from the draft, check its line in `SHA256SUMS.txt` (`shasum -a 256`), drag Strukt to Applications and open it. The build is unsigned until the Apple Developer membership exists: macOS refuses it once, then **System Settings › Privacy & Security › Open Anyway** opens it ([Getting started](user/getting-started.md#install-a-test-build)). Run first-run setup, add a project, start a space, run a turn, open the editor, quit with work running, and open again. Anything that fails stops the launch: delete the draft and the tag, fix, and start again from step 1.
11. **Make the repo public.** _Owner._ The site promises the code goes public when Strukt ships. Check the repo has no `.private/`, secrets or `.env` in its history first (the security review's secrets scan, `docs/security/review-2026-11.md`).
12. **Publish the draft.** _Owner._ Publish `Strukt 1.0.0` as the latest release, not a pre-release.
13. **Update the site.** _Owner deploys; Claude may prepare the change after the signal._ In `apps/site`, replace "Still in development. The code goes public when it ships." and "Free and open source at launch." with a download link to the release and a link to the repo, check it in a browser at phone and desktop widths, then deploy.

## After launch

- Start a new `## Unreleased` section at the top of `CHANGELOG.md` for the next version.
- Mark D19.5 done in the plan's Build status.
- Signing and updates turn on once the Apple Developer membership exists; [releasing.md](releasing.md#turn-on-signing-notarization-and-updates) has the steps. Until then, people install newer builds by hand.
