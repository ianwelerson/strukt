# @strukt/editor

The editor server side of Strukt: the pinned VSCodium REH (remote extension host server) that every editor frame connects to, and the version pin the frame shares.

- `pin.ts`: `EDITOR_PIN` (workbench `@codingame/monaco-vscode-api` version, its VS Code version and commit, the VSCodium REH version with sha256 per arch) and `OPEN_VSX`. Browser-safe; the frame imports it as `@strukt/editor/pin`.
- `install.ts`: `ensureReh()` downloads (or takes a bundled tarball), verifies the sha256, extracts and patches the REH into `<strukt home>/editor/vscodium-reh-<version>-<arch>/`. An intact install returns at once.
- `product.ts`: `patchProduct()` sets the workbench's commit (the REH refuses a client whose commit differs), Open VSX as the only gallery, and no telemetry or update URLs. `checkInstall()` is the pin check.
- `supervisor.ts`: `createRehSupervisor()` starts the server on `127.0.0.1` with a random port and a per-start token in a `0600` file, in its own process group, with the env marker `STRUKT_PROCESS=reh` (the governor leaves it alone). It checks `/version` against the pin before reporting it running, keeps checking it, restarts it on crash or failed checks (3 times in 5 minutes, then it stops and reports why) and stops a server a crashed daemon left behind.
  - `--reconnection-grace-time=30`: a sleeping frame's extension host is freed 30 s after its frame is gone (VS Code's default is 3 hours).
  - `generation` counts starts; the shell reloads open frames when it changes (new port and token).
  - Idle stop: with no `touch()` (the app calls `editor.touch` every minute while an editor is open) for 10 minutes, the server stops; the next `editor.open` starts it again.

- `workbench.ts` (browser-safe, `@strukt/editor/workbench`): the workbench settings Strukt owns (`LAYOUT_DEFAULTS`, `MANAGED_SETTINGS`), the default look (`DEFAULT_LOOK`), the `UserData` shape and the `strukt-editor-user-file` message.
- `userData.ts`: `createUserDataStore()` keeps your editor settings, keybindings and snippets under `<strukt home>/editor/user/` (files `0600`). They are one set for every space: each frame starts from them (`editor.open` returns them, without the managed settings) and writes back what you change in its workbench (`editor.saveUserData`).
- `vscodeImport.ts`: the import from VS Code (D4.5). `readVsCodeSetup()` reads `~/Library/Application Support/Code/User` (settings.json, keybindings.json, snippets/) and `~/.vscode/extensions` (extensions.json, or folder names). `scrubSettings()` leaves out anything that looks like a secret (by its name, such as `token` or `apiKey`, or its value, such as a long opaque string, a known token prefix or a URL with a password) and the settings Strukt manages; only key names are reported, never values. `previewImport()` asks Open VSX's API which extensions it has; `applyImport()` merges settings (yours win), adds keybindings, copies snippets and installs the chosen extensions with the server's CLI (`supervisor.installExtensions`, Open VSX only).

- The default look: with no color theme of your own, the daemon's first editor start (or its start-up `prepare`) installs One Dark Pro and vscode-icons from Open VSX (`DEFAULT_LOOK`) and sets `workbench.colorTheme` to One Dark Pro Night Flat and `workbench.iconTheme` to `vscode-icons`, once. Offline, the editor opens with the built-in dark theme and it tries again next start; an imported or chosen theme always wins.

The daemon owns one supervisor (`apps/daemon`); the API exposes `editor.open`, `editor.status`, `editor.stop`, `editor.importPreview`, `editor.import` and `editor.saveUserData`. The connection token is never returned by the API: the desktop main process reads it from `<strukt home>/editor/run/reh-token`, like it reads the daemon's own token.

Why the versions are what they are, and the spike numbers: [ADR 0004](../../docs/decisions/0004-editor-frame.md).

## Getting the server onto the Mac

- `pnpm install` runs `scripts/fetch-reh.mjs` (root `postinstall`, also `pnpm editor:fetch`): it downloads the pinned tarball for this Mac into `packages/editor/editor-server/` (git-ignored), checks its sha256 and skips it when it is already there. Offline it says so and exits 0; `STRUKT_SKIP_EDITOR_FETCH=1` skips it. `--arch=all` fetches both Mac builds (for release packaging).
- Packaging ships that folder in the app (`Contents/Resources/editor-server`, Forge `extraResource`), and Electron main points the daemon at it (`STRUKT_EDITOR_SERVER_DIR`), so a packaged install never downloads.
- The daemon installs the server right after it starts (`prepare()`, from the shipped or fetched tarball), so the first editor only has to start it. Without a tarball it downloads on first use.
- While an editor waits, the space shows how far it is ("Downloading the editor… 42%", "Installing the editor…", "Starting the editor…"), read from `editor.status` (`install`).

## Tests

`pnpm --filter @strukt/editor test` runs against a fake REH (`test/fixtures`). To run the real one too, download the pinned tarball and set `STRUKT_TEST_REH_ARCHIVE=<path to vscodium-reh-darwin-…tar.gz>`.
