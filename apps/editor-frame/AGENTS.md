# Agent guide for apps/editor-frame

- The workbench and every `@codingame/monaco-vscode-*` package are pinned to one version, matched with the REH in `packages/editor/src/pin.ts`. Bump them all together and rerun the spike (`spike/README.md`).
- Check names against the installed types (`node_modules/@codingame/*/index.d.ts`) before using an API. The library changes between majors.
- The frame is untrusted from the shell's point of view: no preload, no Node, its own origin. Add a host command only to the allowlist in `src/host.ts`, with a test.
- Never add the Visual Studio Marketplace: extensions come from Open VSX only.
- Browser code here imports `@strukt/editor/pin` and `@strukt/editor/frame` (browser-safe), never `@strukt/editor` or `@strukt/shared`.
