# Strukt desktop

Strukt for Mac's Electron app: the main process, the preload bridge and packaging. The renderer lives in `apps/ui`.

```bash
pnpm dev            # from the repo root: opens the app with hot reload
pnpm --filter @strukt/desktop package    # builds out/Strukt-darwin-<arch>/Strukt.app
pnpm test:e2e       # packages an e2e build and runs the Playwright tests against it
```

## The engine and the CLI in a packaged app

- Packaging runs `scripts/build-runtime.mjs` (Forge's `prePackage` hook), which builds `dist/runtime`, shipped as `Contents/Resources/runtime`: the daemon, the CLI and the terminal dashboard bundled with Vite (`dist/*.mjs`), the third-party packages they import (`node_modules`), the database migrations, the native addon and `bin/strukt`, the launcher. Native code is Node-API only, so nothing is rebuilt for Electron.
- Packaging also adds the engine helper (Forge's `packageAfterCopy` hook, `src/build/engineHelper.ts`, ADR 0024): `Contents/Frameworks/Strukt Engine.app`, whose executable is the pinned official Node (checked by sha256, cached in `node_modules/.cache/strukt-engine`). `STRUKT_ENGINE_HELPER=off` packages without it.
- On launch, main calls `ensureDaemon` with `runtime/dist/daemon.mjs`: it connects when a daemon answers on the socket, otherwise starts one detached with the engine helper (or the app binary as Node in a build without it). It keeps running when the window closes or the app quits. `STRUKT_HOME` picks the data folder. `STRUKT_DAEMON_ENTRY` overrides the entry (the sample-data e2e points it at nothing).
- **Settings › Advanced** and setup's Requirements step link `~/.local/bin/strukt` to the launcher after a confirm (`src/cliLink.ts`). The launcher runs `runtime/dist/cli.mjs` with the engine helper, without `NODE_OPTIONS` (or with the app binary as Node in a build without the helper). **Restart the engine** stops the daemon and starts it again.

## Security defaults

- Every window is sandboxed, context-isolated and has no Node integration. The page only sees `window.strukt`, defined in `src/preload.ts` and typed in `@strukt/shared`.
- A strict Content Security Policy is set on every response. Development adds the Vite dev server and allows inline scripts for React refresh. Production allows only the app itself.
- Navigation away from the app is blocked, new windows are denied, and `https` links open in your browser.
- Permission requests (camera, notifications and so on) are denied until a feature asks for one on purpose.
- Electron fuses: cookie encryption on, `NODE_OPTIONS` and inspect flags off, ASAR integrity validation on, app loaded only from the ASAR, and `RunAsNode` off whenever the engine helper ships (on only in a `STRUKT_ENGINE_HELPER=off` build). The e2e build (`STRUKT_E2E=1`) allows inspect flags so Playwright can attach.
- Only the default data folder reads Chromium's cookie key ("Strukt Safe Storage") from your login Keychain. Any other `STRUKT_HOME` (tests, perf runs) runs with `use-mock-keychain`. A test build is signed ad hoc, so macOS would ask about each new build, and while that question waits, no WebSocket opens and the editor never reaches its server.

## Editor frames

A space's editor is VS Code's workbench (`apps/editor-frame`) in an `<iframe>` laid over the space view's editor slot ([ADR 0004](../../docs/decisions/0004-editor-frame.md)):

- Main serves the built frame on `strukt-editor://<space>/` (`src/editor.ts`). Packaging copies `apps/editor-frame/dist/editor-frame` into the app's resources, and `generateAssets` rebuilds it first.
- The renderer calls `window.strukt.openEditor(spaceId)`. Main asks the daemon (`editor.open`), which starts the REH if needed. Main reads the REH token from the data folder and returns the frame URL (`#spaceId=…`, nothing secret) and the connection config. The window posts the config to the frame's own origin when the frame says hello, so the token is never in a URL or an attribute. The daemon API never carries the token.
- Warm pool (D4.3, `apps/ui/src/editor`): the active frame and the two most recent stay loaded and are only hidden. Older ones are removed (sleep). While frames are open the window polls `editor.status` (a new `generation` means the REH restarted: frames reload with the new port and token) and calls `editor.touch` every minute so the daemon doesn't stop the REH as idle.
- The frame gets its own CSP (scripts from itself plus WebAssembly, network only to the local REH and Open VSX, embeddable only by the shell). The shell's CSP adds only `frame-src strukt-editor:`. REH font and image responses get CORS for the frame that asked. Clipboard read and write are allowed for editor frames only. Sub-frames can't navigate anywhere else.

```bash
# e2e for the editor, against the real pinned REH tarball (no download in the test)
STRUKT_E2E_REH_ARCHIVE=<vscodium-reh-darwin-…tar.gz> pnpm test:e2e
```

## Performance budgets and the soak (D19.3)

```bash
STRUKT_E2E=1 pnpm --filter @strukt/desktop package
npx playwright test e2e/budgets.spec.ts   # cold start, switches, opening files, project page, dashboards
pnpm soak --minutes 45                    # from the repo root; 480 minutes by default
```

`perf/` holds the fixture (the bundled engine with the fake agent, real repos, a read-only MCP server and dashboards), the probes, the soak's sampling and its leak checks. How each budget is measured, what the soak samples and how to run the 8-hour soak before 1.0: [docs/testing/performance.md](../../docs/testing/performance.md).

## Demo mode

A workspace for showing and trying the app with every screen filled, without a real account or AI tokens:

```bash
STRUKT_HOME=/tmp/sdemo/h pnpm demo:seed /tmp/sdemo     # add --reset to start over
STRUKT_HOME=/tmp/sdemo/h STRUKT_DEMO=1 pnpm dev
```

`STRUKT_DEMO=1` runs the engine with the scripted agent (its answers read like real work) and adds a demo tracker and code host kept in memory (`demo-data.ts` in `@strukt/providers/testing`): 18 issues across every status, with estimates, parents, blockers and comments, and 10 PRs with checks, reviews and comments.

`perf/demo.ts` makes the rest under the folder: two repos with a few weeks of history from a small team (a web and API monorepo, and a docs site), local bare repos standing in for the host, the projects with a Staging environment, 8 spaces (with commits, PRs, uncommitted changes, notes and one archived), tracker items and a brief in the queue waiting on those spaces, a read-only MCP server (`perf/demo-mcp.mjs`) with a dashboard in each project and one in Home, and a few AI conversations. Keep `STRUKT_HOME` short: the engine's socket path has a length limit.

## Builds, signing and updates (D19)

```bash
pnpm --filter @strukt/desktop make   # out/make: the DMG and the ZIP for this Mac
```

- `src/build/signing.ts` decides from the environment: `APPLE_SIGNING_IDENTITY` signs (hardened runtime, `build/entitlements.mac.plist` for the app), the notarization variables notarize. Without them the build is unsigned and says so.
- The runtime's `package.json` records the version, the commit (`STRUKT_BUILD_ID` or git's HEAD), whether it was signed and where the update feeds live (`STRUKT_UPDATE_URL`, default `https://downloads.strukt.app`).
- `src/updates.ts`: updates from the channel's `releases.json` on downloads.strukt.app (alpha for prereleases, stable for releases, `STRUKT_UPDATE_CHANNEL` to choose), on only in a signed build with a feed. Settings › Advanced › Updates shows the state.
- `src/handshake.ts`: on connect, a daemon of another build is restarted as this app's, at once when idle and after asking when work runs. `src/editor.ts` refuses to open the editor when the daemon's editor server is pinned to another commit than the frames.

How to cut a release and turn signing on: [docs/releasing.md](../../docs/releasing.md), [ADR 0016](../../docs/decisions/0016-releases-signing-and-version-handshake.md). Build layout: [ADR 0001](../../docs/decisions/0001-monorepo.md).
