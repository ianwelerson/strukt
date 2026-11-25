# 0016: Releases, optional signing, updates and the version handshake

Status: accepted on 6 November 2026 (D19.1, D19.2). Changes the release tag in ADR 0001. Point 4's feed is replaced by ADR 0022 (updates from downloads.strukt.app).

## Decision

1. **Signing turns on from the environment alone.** `APPLE_SIGNING_IDENTITY` signs; an App Store Connect API key or an Apple ID with an app-specific password notarizes. Without them the build is unsigned and the build output says so. CI gets the identity by importing `APPLE_CERTIFICATE_P12` from the protected `release` environment into a temporary keychain. Adding the secrets is the whole switch.
2. **What gets signed.** Electron's frameworks and helpers, plus every Mach-O file under `Contents/Resources` (the native addon, better-sqlite3's and tree-sitter's addons), with the hardened runtime. The app and its main binary get Strukt's own entitlements (JIT only); helpers keep the signer's defaults. Data files are sealed by the app's signature, not signed one by one. A binary that already carries a notarized Developer ID signature with the hardened runtime (the Agent SDK's `claude`) keeps it. Prebuilt native code for other systems is left out of the runtime.
3. **Releases are drafts on GitHub.** The release workflow runs on a `v*` tag or by hand, builds Apple silicon and Intel on their own runners (native code is per architecture), and attaches the DMGs, the ZIPs and `SHA256SUMS.txt` to a draft. The maintainer publishes it. The tag is `v0.5.0`, not `desktop-v0.5.0` as ADR 0001 said: the update feed reads release tags as versions.
4. **Updates only in signed builds.** A signed, packaged build with a feed checks `update.electronjs.org` for the repo it was built from (`STRUKT_UPDATE_REPO`), 30 seconds after launch and every 4 hours; downloads are automatic, installing is your click. Off in unsigned builds, from the sources, in a dev preview, without a feed, from a translocated copy, or with `STRUKT_UPDATES=off`. Settings › Advanced › Updates says which.
5. **Every part reports its build.** The runtime's `package.json` holds the version and the commit (`build`, `dev` from the sources). The daemon writes it to `daemon.json` and `health`; `health` also lists the editor server it runs and each provider's version (built-ins carry Strukt's; Claude also its Agent SDK's), and Setup's AI row shows the SDK's.
6. **The handshake.** When the app connects to a daemon of another build it restarts it through the existing restart path (a clean stop that pauses working spaces): at once when nothing runs; with work running it asks "now" or "when the work is done", and the default waits, checking every 30 seconds. A restart that brings back another build, or an app that only connects, is logged and left. The CLI warns once per command and says to run `strukt daemon stop`. Editor frames ship inside the app, so their check is against the daemon's editor server: a server pinned to another VS Code commit refuses to open the editor and says to restart the engine. The editor server itself is still checked against the pin when it is installed.
7. **Installing an update** asks the quit question first when work runs. The engine keeps running through the install; the new app's handshake restarts it.

## Why

- The Apple Developer membership comes later; testers need builds now, and turning signing on should not need a code change.
- Squirrel.Mac only installs an update signed like the running app, so updates in unsigned builds could never work.
- The daemon outlives the app by design, so after an update the two are different builds until the daemon restarts. Doing that only when idle (or after asking) never cuts work short.
- A build from the sources has no single commit to compare, so `dev` on either side skips the handshake; `pnpm dev` and the tests are unaffected.

## Consequences

- Release builds need two macOS runners (Apple silicon and Intel).
- Updates reach only published, non-pre-release releases.
- A daemon from before D19 reports no build and is treated like one from the sources.
