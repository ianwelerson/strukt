# 0024: A separate engine helper, and RunAsNode off

Status: accepted on 7 November 2026. Follow-up to the 1.0 security review (L3, L7 and L8 in [review-2026-11.md](../security/review-2026-11.md)). Changes the packaging in ADR 0016 and the launch path in ADR 0018.

## Decision

1. **The engine runs as its own program.** A packaged app ships `Contents/Frameworks/Strukt Engine.app`, a bundle with its own name and bundle id (`dev.strukt.app.engine`) whose executable is the official Node.js runtime, pinned by version and sha256 (`apps/desktop/src/build/engineHelper.ts`). The daemon, the `strukt` command and the terminal dashboard run with it. The app binary never runs as Node.
2. **RunAsNode is off.** With the helper in the bundle, the Forge config turns Electron's RunAsNode fuse off, so no other program can start `Strukt.app` as a script runner and borrow its identity and its privacy grants (Screen Recording). `STRUKT_ENGINE_HELPER=off` builds without the helper, for offline builds, and then the fuse stays on and the engine runs as the app binary, as in 1.0. A build that can't fetch the pinned Node fails instead of shipping an app with the fuse off and no helper.
3. **Who starts it.** The app's main process starts the daemon with the helper when the bundle has it (`engineRunner` in `apps/desktop/src/engine.ts`). The launcher `runtime/bin/strukt` runs the CLI with the helper when it is there, else with the app binary as Node. The CLI, and the TUI it starts, use the runtime they run on, so they follow.
4. **Nothing in the environment adds code to it.** The app's fuses keep `NODE_OPTIONS` out of the app binary. The helper is plain Node, so the launcher and `ensureDaemon` drop `NODE_OPTIONS` (and `ELECTRON_RUN_AS_NODE`) before starting it.
5. **Notifications still post as Strukt.** The daemon finds the app binary from the helper's fixed place in the bundle (`appOfEngineHelper` in `@strukt/shared`) and starts it as an app to post, as ADR 0018 says. The click flow of ADR 0023 (the route in the notification id, the helper ending after it posts) is the app binary's and is unchanged.
6. **Signing follows the app's.** The same environment that signs the app (`APPLE_SIGNING_IDENTITY`, ADR 0016) signs the helper: it is a bundle in `Contents/Frameworks`, so the signer covers it with the hardened runtime and `build/entitlements.engine.plist` (JIT only, library validation on). Unsigned builds sign the whole app ad hoc, helper included.
7. **The macOS floor follows Node.** The pinned Node needs macOS 13.5, so a build with the helper sets the app's `LSMinimumSystemVersion` to 13.5 (Electron alone needs 13.0). An older Mac is told at once instead of the engine failing to start.

## Why

- RunAsNode was the last way into the signed app binary from outside (`NODE_OPTIONS` and inspect arguments were already off). The daemon must outlive the window and start from the CLI with no app running, so it can't be an Electron utility process. It needs a runtime of its own.
- A second copy of Electron would work the same and add about 200 MB, and its fuses live in the shared framework, so it couldn't differ from the app. Node is the runtime the daemon is written for, and every native addon in the runtime is Node-API, so they load in both.
- Shipping the official build, pinned and checked, keeps the supply chain as tight as the editor server's (`packages/editor/scripts/fetch-reh.mjs`).

## Limits

- The helper is a Node runtime. Any process of the user can run a script with it, as it can with any Node on the Mac. The difference from 1.0 is whose identity that borrows: the helper's own bundle id, which has no privacy grants, instead of Strukt's. Same-user processes stay outside the threat model.
- The app grows by the Node binary (about 150 MB per architecture before compression).
- Signing is built and wired, but the first signed build is still to come with the Apple Developer membership. Check then that `codesign -dvv --entitlements -` on the helper shows the hardened runtime and JIT, that notarization accepts it, and that the daemon starts on a clean Mac. If V8 needs more than JIT under the hardened runtime on Intel, add only that entitlement to `entitlements.engine.plist`.
- A daemon from an older build, running as the app binary, keeps running until the version handshake restarts it as the new build's.
