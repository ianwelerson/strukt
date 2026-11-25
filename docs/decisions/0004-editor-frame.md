# 0004: The editor frame is an iframe on a per-space origin, backed by a pinned VSCodium REH

Status: accepted on 5 November 2026 (D4.0 spike)

## Decision

1. **Versions are pinned together.** The workbench is `@codingame/monaco-vscode-api` **38.1.3** (VS Code **1.142.0**, commit `d956e8a6ac5d904486557eea07e1d6bd62a4d36f`) with its service overrides at the same version. The server is the **VSCodium REH 1.143.17232** (darwin arm64 and x64, sha256-pinned), with its `product.json` `commit` rewritten to the workbench's commit and Open VSX as its only gallery. The pin lives in `packages/editor/src/pin.ts`.
2. **Each space's workbench runs in an `<iframe>` inside the shell**, loaded from `strukt-editor://<space>/index.html`. The host part is the space id, so every space has its own origin and therefore its own IndexedDB, local storage and cache: per-space storage needs no extra code. The scheme is registered as standard and secure and served by Electron main from the built `apps/editor-frame/dist`.
3. **The frame has its own CSP**, sent by the `strukt-editor` protocol handler. The shell's CSP only gains `frame-src strukt-editor:`.

## The spike

`apps/editor-frame/spike/run.mjs` starts one REH on `127.0.0.1` with a random port and a fresh connection token, opens two frames at once (this repo and `packages/ui-kit`, one project per frame, as a monorepo app would be), opens a terminal in each and a TypeScript file in the first, waits 15 s, then measures. It ran three times in each mode on an M-series Mac (arm64, 16 GB, macOS 26, Electron 45.2.3, Chromium 156).

What worked, in both modes: the full workbench (explorer, editor, search, SCM, panel), the remote file system, git from the REH's built-in extension, a `zsh` terminal from the REH's pty host, TypeScript (two `tsserver` processes), and extensions installed from Open VSX with the REH's own CLI: **ESLint 3.0.34** (its language server started in both frames), **Prettier 12.4.0** (activated, wrote its log), **Tailwind CSS IntelliSense 0.16.0** and **GitLens 19.5.0** (its status bar item showed). Not exercised yet: a breakpoint with js-debug (shipped with the REH), webviews, and Prettier formatting on save. Those move to the D4 acceptance run.

| Measure (median of 3 runs)                                 | iframe            | WebContentsView |
| ---------------------------------------------------------- | ----------------- | --------------- |
| Frame created → workbench script running                   | 215–245 ms        | 230–240 ms      |
| Frame created → workbench rendered and restored            | 310–360 ms        | 335–355 ms      |
| Frame created → extension host up (`Eventually` phase)     | 2.8 s (5.4 s 2nd) | 2.9–3.4 s       |
| Warm switch, request → new frame painted (n = 60)          | 14.2 ms, p95 17   | 14.4 ms, p95 18 |
| Renderer per frame (physical footprint)                    | 160–222 MB        | 217–224 MB      |
| Extension host per frame, idle (host + its 2 helpers)      | 200–210 MB        | 195–215 MB      |
| Extension host with a TS file open (+ tsserver ×2, ESLint) | 1.33–1.37 GB      | 1.36–1.41 GB    |
| Shared: REH server + pty host + file watchers              | ~265 MB           | ~265 MB         |
| REH start → listening                                      | 56 ms             | 56 ms           |

Memory is the macOS physical footprint (Activity Monitor's number) read through `@strukt/native-darwin`. A cross-origin iframe gets its own renderer process (site isolation), so both modes have the same process layout and the same cost. The second iframe reached `Eventually` later in every iframe run (5.4 s); the workbench itself was usable at ~350 ms, so this is extension activation, not paint. D4.3 rechecks it.

So an idle warm space costs about **400 MB** (renderer + extension host), and a space with TypeScript and ESLint running on a large monorepo about **1.6 GB**, almost all of it language servers. The governor's "sleep all but the active editor" (D4.3, D8) is what keeps this bounded.

## Why iframe

The numbers don't separate the two: switch time, boot time and memory are within noise. The rest does:

- **Shell UI can draw over the editor.** A `WebContentsView` is a native layer above the shell's page, so the peek sidebar, flyouts, menus, dialogs and toasts would all be hidden behind the editor or need their own native views. In an iframe they just work.
- **Layout is CSS.** A view needs its bounds pushed from the renderer over IPC on every resize, sidebar toggle and split; an iframe follows the layout.
- **Isolation is the same.** Per-space origins give per-space storage and separate renderer processes, the frame never gets the preload bridge, and the frame's CSP is its own.

What a view would have given and we do without: a preload in the frame (not needed: the host passes the connection in the URL fragment, which never leaves the process and is cleared from history at once) and a separate session (per-space origins cover storage).

## What differs from the plan

- **`@codingame/monaco-vscode-server` does not exist** on npm. The REH comes from VSCodium's GitHub releases (`vscodium-reh-darwin-<arch>-<version>.tar.gz`), verified by sha256 and installed under Strukt's data folder by `packages/editor`.
- **No VSCodium build matches the workbench's VS Code version.** VS Code now ships weekly; VSCodium 1.140 and 1.143 exist, 1.142 does not, and no monaco-vscode-api release targets 1.140 or 1.143. Following monaco-vscode-api's own server guide, Strukt pins the nearest newer VSCodium REH and sets its `product.json` commit to the workbench's (the REH refuses a client whose commit differs). The extension host is therefore one minor version ahead of the workbench; nothing in the spike broke, and the pin check (D4.1) makes the pair explicit. When both projects publish a matching pair, the pin moves to it.
- **The REH serves extension fonts and images without CORS headers**, so the frame's session adds `Access-Control-Allow-Origin: strukt-editor://<space>` to responses from `http://127.0.0.1:<port>` only. Without it GitLens' icon font was blocked.
- **The REH folder must be writable** (its `product.json` is patched), so it is installed into `~/Library/Application Support/strukt/editor/`, not run from inside the signed app bundle. Packaging can ship the tarball and install it on first start instead of downloading.
- Grammars, themes and icon themes are not in the REH; the frame bundles them as `@codingame/monaco-vscode-*-default-extension` packages.

## Security

- The REH listens on `127.0.0.1` only, with a per-start 256-bit connection token passed in a `0600` token file, never on the command line.
- Frame CSP: `default-src 'self'`; `script-src 'self' 'wasm-unsafe-eval'` (TextMate's oniguruma is WebAssembly; no `unsafe-eval`); `worker-src 'self' blob:`; `connect-src` adds only `ws://` and `http://127.0.0.1:<port>` and Open VSX; `frame-ancestors` is the shell's origin; `object-src 'none'`.
- The frame gets no preload and no Node. It accepts only a small allowlist of commands from its parent (`apps/editor-frame/src/host.ts`), and `vscode.open` only for paths inside the space.
- Permission requests stay denied except clipboard read and write for `strukt-editor://` origins, which paste in the editor needs.

## Consequences

- D4.1: `packages/editor` installs, checks and supervises the REH (start, token, product.json, health via `/version`, pin check); the daemon starts it when the first editor opens.
- D4.2: `apps/editor-frame` is the Vite-built workbench page; the desktop main process serves it on `strukt-editor://` and the shell's space view hosts one iframe per warm space.
- D4.3 hides inactive frames with `visibility: hidden` (measured above) and removes the iframe to sleep a space; its extension host exits when the connection closes.
- Upgrading the workbench means bumping all `@codingame/*` packages and the REH pin together and rerunning the spike.

## D4.3: the warm/sleep pool (5 November 2026)

- **Frames live in a pool, not in the space view.** `apps/ui/src/editor` keeps the active space's frame and the two most recent ones loaded, in one layer laid over the visible editor slot (`position: fixed`, first in the app's DOM, so menus and dialogs draw over it). Leaving a space, or switching it to AI mode, only hides its frame (`visibility: hidden`, same size, so showing it needs no relayout). A fourth space removes the least recent iframe: that is sleeping.
- **Sleeping frees the extension host.** The REH now starts with `--reconnection-grace-time=30`; VS Code's default (3 hours) kept a removed frame's extension host alive. Waking reloads the frame from its per-origin storage under a "Waking language servers…" notice, shown over the workbench once it has drawn (as in the mock).
- **The token is no longer in the frame URL.** The URL carries only `#spaceId=…`. The frame posts a hello to its parent; the window answers with the connection config, posted to the frame's own origin (`strukt-editor://<space>`), and the frame accepts it only from `window.parent`.
- **REH restarts reconnect.** The supervisor counts starts (`generation`, in `editor.open` and `editor.status`). While frames are open the window polls `editor.status` every 5 s; a new generation reloads every frame against the new port and token, a stopped or failed server shows "The editor is disconnected" with Reconnect.
- **Idle stop.** The window calls `editor.touch` every minute while a frame is open; with no touch for 10 minutes the daemon stops the REH. The next `editor.open` starts it again.

Measured by `apps/desktop/e2e/editor.spec.ts` (packaged app, real REH, four one-file repos, M-series Mac, two runs):

| Measure                                                    | Result            |
| ---------------------------------------------------------- | ----------------- |
| Warm switch, request → frame painted (n = 12)              | 13–91 ms (p50 26) |
| Wake a sleeping frame → workbench restored                 | 722–725 ms        |
| First start of a frame (REH already running) → restored    | 690–1,150 ms      |
| Renderer freed when a frame sleeps (working set)           | 345–405 MB        |
| Extension host processes, 4 spaces opened, after the grace | 3 (one per warm)  |
| Extension host memory freed after the grace (RSS, approx.) | 300–370 MB        |

The plan's acceptance targets (warm switch < 150 ms, wake < 5 s) hold; the e2e asserts both. Keys typed while an editor has focus go to the workbench (⌘K is its chord prefix), so the shell's shortcuts need the shell focused; routing them is D4.6.

## D4.6: Strukt's layout around the workbench (5 November 2026)

The workbench keeps running whole (`@codingame/monaco-vscode-workbench-service-override`); its chrome is turned off by configuration instead of attaching parts one by one with the views service override. That keeps every workbench feature (split editors, drag and drop between parts, panel resizing) working without re-implementing the grid, and each piece Strukt replaces has a setting: the activity bar, status bar, title bar (menu bar hidden, command center, layout and navigation controls off, so the web title bar has nothing to show), and the floating "modern UI" panels. Strukt draws the activity bar (driving `workbench.view.*` through the frame's command allowlist) and the status bar (fed by `strukt-editor-state`). The inline AI bar is an editor view zone plus an overlay widget in the frame (the extension API has no way to put a box between lines).

## D4.5: import from VS Code and one set of editor settings (5 November 2026)

- **Your editor settings live in the daemon, not in a frame.** Each frame's user data (`vscode-userdata:`) is in memory, per origin. The daemon keeps one `settings.json`, `keybindings.json` and `snippets/` under `<strukt home>/editor/user/` (`0600`), returns them from `editor.open`, and the frame writes them into the workbench before `initialize()`. When you change settings or keybindings in a workbench, the frame posts them to the app, which saves them for that space (`editor.saveUserData`, ADR 0012); moving a setting up to the project or the app refreshes the other loaded frames.
- **This is the app level of your settings.** What the import brings and the default look live in this one store (`createUserDataStore`, `editor/user/`), which every space reads. Project and space levels read it as their base and keep only what they change (ADR 0012).
- **Strukt's own settings can't be overridden.** The layout settings (D4.6) and anything reaching an account or another gallery (`MANAGED_SETTINGS` in `@strukt/editor/workbench`) are left out of an import and removed before a frame applies your settings.
- **The import reads only VS Code's user folder and its extension list,** previews before applying, never carries a value that looks like a secret (by key name or by value) and reports only key names. Extensions install with the REH's own CLI (`--install-extension`, Open VSX is its only gallery) in one batch; open frames reload afterwards to load them.

## Editor follow-ups: tab switch performance (5 November 2026)

Measured by `apps/desktop/e2e/editor-perf.spec.ts` (packaged app, real REH, 12 open TypeScript files of 300 lines, M-series Mac, other work running on the same Mac). A tab switch is timed in the frame from the keydown or pointerdown to the paint that shows the other file; "presented" is the browser's Event Timing duration for the same input (to the frame on screen, rounded to 8 ms). A Chrome trace of the run (`STRUKT_E2E_TRACE=1`) gave the causes.

| Measure                                                  | Before               | After                 |
| -------------------------------------------------------- | -------------------- | --------------------- |
| ⌘⌥→ / ⌘⌥← (next and previous editor), ⌘1–9               | did nothing          | work                  |
| Tab switch by key, input → new file painted (n = 24)     | n/a (key dead)       | p50 20–27, p95 24–34  |
| Tab switch by click (n = 24)                             | p50 21, p95 23       | p50 21, p95 22–29     |
| Presented (Event Timing), frame input                    | 24–56 ms             | p50 48–56, p95 56–64  |
| Presented, the app's own page, for comparison            |                      | p50 32, p95 40        |
| App window repaints during 48 switches (7 s)             | 1,272 (whole window) | 16                    |
| Frame → app `strukt-editor-state` messages, 48 switches  | 49                   | 8                     |
| Space switch, request → frame painted (n = 10)           | p50 27–30, p95 78–89 | p50 29–35, p95 53–111 |
| Long tasks (> 50 ms), frame and app, during the switches | none                 | none                  |

What the trace showed and what changed:

- **The status dots repainted the whole window 60 times a second.** The working and setting-up pulse animated `box-shadow`, which the compositor can't run, so every frame repainted the app's page (2880×1800) while any space was working. The iframe is composited into that page, so its frames competed with those repaints, and an idle window kept the GPU busy. The pulse is now a ring that grows and fades (`transform` and `opacity` on a pseudo-element), and stops with reduced motion.
- **VS Code's own tab keys were dead.** The web workbench drops ⌘⌥←/→ and ⌘1–9 unless it runs as an installed app, because a browser tab owns those keys; it decides once, from the `display-mode` media query, while its modules load. `apps/editor-frame/public/standalone.js`, a classic script that runs before any module, answers that query as an installed app. With it the workbench also stops asking before closing.
- **Fewer messages to the app.** The frame posted its editor state (side view, cursor, language, problems) on every change, and each message rendered the status bar. It now sends a new side view at once, the rest after 120 ms of quiet, and never repeats itself (`stateReporter`); the app also ignores a state equal to the last one.
- **No view-zone work for files without AI changes.** The inline AI bar touched each editor's view zones on every model change, which schedules a render even when there is nothing to draw.

The JavaScript a switch runs in the frame is about 8 ms (no long tasks); what remains above the app's own presented latency is the cross-process iframe (one more compositor hop), which the iframe decision accepted. The budgets the e2e asserts: tab switch p95 under 50 ms by key and by click, space switch p95 under 150 ms, and fewer state messages than switches.

## Editor follow-ups: Strukt's editor tabs are the workbench's own (5 November 2026)

Strukt draws no editor tabs. Every editor it opens is a real workbench editor input, so its tab is VS Code's: borders, active, inactive and hover colors, the dirty dot and close button, the file icon theme, preview (italic) and double-click to keep, drag to reorder or split, overflow scrolling, keyboard navigation and every `workbench.editor.tab*` setting.

- **Turn N changes** is the multi-file diff editor (`vscode.changes`) over a `strukt-turn:` text document provider (each file before and after the turn, read through Strukt). It opens kept, not as a preview: the extension keeps it as soon as its tab appears, because the diff loads its files after and a file opened meanwhile would take a preview tab's place.
- **A file in "Claude's changes"** (source control) opens the diff editor (`vscode.diff`): the file before the turn beside the file now, titled like git's ("price.ts (turn 4)"), as a preview tab. The inline AI bar stays out of diff editors, which already show the change.
- `apps/desktop/e2e/ai-changes.spec.ts` compares the Turn tab with a regular file tab in the packaged app: computed borders, colors, font, padding, height, the close button and icon, active and inactive, under `tabSizing` fit, shrink and fixed (equal widths when fixed) at 1440 and 1000 px windows; and checks preview, double-click to keep and the diff tab. Results go to `test-results/editor-tabs.json`.

## Editor follow-ups: opening a space's editor (5 November 2026)

Measured by `apps/desktop/e2e/editor-perf.spec.ts`: each load now records when the server answered (`opened`), the frame's script ran (`script`), the workbench drew (`initialized`) and was restored, in ms since the request (`Timing.phases`); the window is sampled every 40 ms meanwhile for a flash (share of near-white pixels in the editor's part of the window). Packaged app, real REH, M-series Mac, two runs each.

| First open of a space's editor (ms since the request)   | Before                                  | After                       |
| ------------------------------------------------------- | --------------------------------------- | --------------------------- |
| First space after launch: server answered               | 1,435–1,568 (server start)              | 8–9 (already warm)          |
| First space: script ran / drew / restored               | 2,046–2,108 / 2,252–2,310 / 2,292–2,354 | 429–431 / 598–600 / 601–603 |
| Another space, server running: script ran / restored    | 512–599 / 729–837                       | 413–501 / 543–673           |
| Request to the file tree on screen (incl. the switcher) | 2,920–2,979 and 1,336–1,448             | 1,417–1,467 and 1,367–1,412 |
| Flash while opening (largest near-white share)          | 100% for one frame                      | 0.3%                        |
| `editor.spec.ts`: wake a sleeping frame → restored      | 722–1,178                               | 309                         |
| `editor.spec.ts`: start of a frame → restored           | 767–1,232                               | 518–572                     |

- **The server starts before you need it.** The app calls `editor.warm` once it is connected and some space has a folder (not while memory is tight), so the first editor no longer waits about 1.5 s for the REH. The daemon's idle stop (10 minutes without an open editor) still applies; in the e2e the server is up 1.9 s after launch.
- **The light flash was the theme bridge.** A new space's workbench has no saved theme in its new origin, and the web workbench then starts in a light placeholder theme until the real one loads. The frame shared that placeholder with the app, so the whole window turned light for a moment. Now the frame starts in the app's current theme (`initialColorTheme` from the last editor theme, sent with the frame config as `initialTheme`), and never shares a theme that hasn't loaded.
- **A loading frame is transparent, not hidden,** while it boots behind its notice, so it has drawn by the time it shows.
- **V8 code cache** for `strukt-editor:` (`codeCache` scheme privilege): a frame that loads again in the same space (wake, reconnect) skips compiling the 12 MB workbench script.

What remains is the frame's script, about 430 ms per new space (loading and running the workbench bundle in a new origin, which the code cache can't share across origins), and 170 ms to the first draw. Loading a space's frame ahead (when it is being set up, or on hover in the switcher) would hide that too; it costs a renderer per frame, so it waits for the governor's say (later).

## Editor follow-ups: dividers and Strukt's tabs (5 November 2026)

- **The editor had no dividers in the default theme.** One Dark Pro Night Flat gives its borders the background's color, and the theme bridge took them as `--line`, so the app's chrome lost its lines too. The bridge now derives a border under 1.1:1 against the background (and an accent under 3:1), and the frame (`apps/editor-frame/src/dividers.ts`) sets the workbench's border and open-tab colors from the same tokens as theme-scoped configuration defaults, so the explorer, editor, tab row, tabs and panel draw the mock's lines in the app's line color. Your own `workbench.colorCustomizations` still win.
- **No doubled line under the header:** the frame had a top border of its own under the space header's bottom line; it is gone.
- **The AI panel's tab is drawn like an editor tab:** the tab tokens read the workbench's tab colors, with its borders, a 2 px accent on top (the workbench's is raised from 1 px to match), the open tab's bottom edge when the theme has one, and a close button (it hides the panel; so does a middle click).
- `apps/desktop/e2e/chrome-borders.spec.ts` samples every boundary in a capture of the window (line color, one pixel, visible against both sides) and compares the AI panel's tab with the workbench's open tab, measured on those two tabs. Online it runs in One Dark Pro Night Flat.
