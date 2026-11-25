# Agent guide for apps/desktop

- Electron 45 with Electron Forge 8 and its Vite plugin. The main and preload bundles are `.cjs` (`.vite/build/main.cjs`, `preload.cjs`).
- The renderer's Vite root is `apps/ui`; its output is pinned to `.vite/renderer/main_window` here, where Forge packages it from.
- Keep `src/security.ts` the single source for web preferences, CSP and navigation rules, and keep its tests passing.
- Editor frames are served on `strukt-editor://` by `src/editor.ts`; their CSP, CORS and permission rules live in `src/security.ts` with the shell's. Keep any editor-only relaxation scoped to frame URLs, and the REH token out of the daemon API (main reads it from `<home>/editor/run/reh-token`).
- New privileged features go through the preload bridge, typed in `@strukt/shared` (`StruktBridge`). Never enable `nodeIntegration` or turn off `contextIsolation` or the sandbox.
- The daemon is **not** Electron's main process. Main starts it detached with the engine helper (`Contents/Frameworks/Strukt Engine.app`, ADR 0024; `ELECTRON_RUN_AS_NODE` only from the sources or in a build made with `STRUKT_ENGINE_HELPER=off`) and talks to it over the tRPC Unix socket (D1). The RunAsNode fuse is off whenever the helper ships, so never add code that runs the app binary as Node.
- pnpm: Forge needs its packages hoisted (`publicHoistPattern` in `pnpm-workspace.yaml`), and native packages must be listed under `allowBuilds`.
- Engine access from the renderer: reads go through `engineQuery` (allowlist `BRIDGE_QUERIES`); writes through `engineWrite`, which checks the path against `BRIDGE_WRITES` and the input against an exact shape in `WRITE_SHAPES` before calling the daemon.
- Repo folders reach the engine only through the folder picker: `strukt:choose-repo` opens `dialog.showOpenDialog` in main, calls `projects.inspect` and remembers the repo root. `projects.add` from the window must name a remembered root (`isChosenRepo` in `WRITE_SHAPES`), and the daemon checks the folder again (real directory, repo top folder, no symlink).
