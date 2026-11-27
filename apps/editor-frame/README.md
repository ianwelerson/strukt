# Strukt editor frame

In Strukt for Mac, the page that runs VS Code's workbench (`@codingame/monaco-vscode-api`) for one space, connected to the local VSCodium REH that the daemon supervises (`@strukt/editor`).

```bash
pnpm --filter @strukt/editor-frame build   # dist/editor-frame, served by the desktop app
pnpm --filter @strukt/editor-frame dev     # rebuilds on change
```

## How it runs

- The desktop app serves `dist/editor-frame` on `strukt-editor://<space>/` and the shell's space view embeds it in an `<iframe>`. Each space has its own origin, so its workbench storage (layout, open editors, view state) is its own.
- The frame URL carries only `#spaceId=…`. `src/boot.ts` posts `strukt-editor-hello` to its parent, which answers with `strukt-editor-config` (folder, `127.0.0.1:<port>`, REH token, commit) posted to this frame's origin only. The frame takes it only from `window.parent`, validates it (`parseConfigMessage` in `@strukt/editor/frame`) and calls `initialize()` with the service overrides in `src/services.ts`. The spike harness may still pass the config in the fragment (`parseFrameConfig`), which the frame drops from history at once.
- The shell keeps up to three frames loaded (D4.3): hidden ones keep running, a sleeping one is removed and loads again from its per-origin storage. On a REH restart the shell reloads the frames against the new server.
- Extensions run in the REH's Node extension host and install from Open VSX only. Grammars, themes and icons are bundled default extensions (`src/extensions.ts`).
- The parent can send a few commands (`src/host.ts`, an allowlist) and the frame reports boot milestones (`src/metrics.ts`).
- Theme bridge: the frame posts its workbench theme colors (the keys `@strukt/ui-kit` reads) and `editor.fontFamily` to the parent on start and on every change (`src/theme.ts`). The shell validates them, applies them with `tokensFromVsCodeTheme`/`applyTokens` and remembers them for the next start (`apps/ui/src/editorTheme.ts`).
- Your settings, keybindings and snippets (`src/userData.ts`): the config carries them (`userData`). The frame writes them into the workbench's user data before `initialize()`. When you change settings or keybindings in the workbench, the frame posts `strukt-editor-user-file` to the app, which saves them for every space (`editor.saveUserData`) and passes them to the other loaded frames.
- CSP, CORS for REH resources and permissions are set by the desktop main process (`apps/desktop/src/security.ts`).

## Strukt's layout around the workbench (D4.6)

- `src/layout.ts` turns off VS Code's own chrome (`LAYOUT_DEFAULTS`): activity bar, status bar, title and menu bar, command center, layout controls, accounts, chat, and the floating "modern UI" panels. Strukt's activity bar (`apps/ui/src/editor/ActivityBar.tsx`: Space, Explorer, Search, Source control, Review and PR, Extensions) drives the side views through the host-command allowlist, and Strukt's status bar shows what VS Code's would (cursor, language, problems), which the frame reports in `strukt-editor-state` messages.
- `src/agentBar.ts` draws the mock's inline AI bar: an editor view zone makes room between the lines (and shows the removed lines in red), and an overlay widget kept at the zone's top holds the clickable box ("◆ Claude changed this in turn 4" with Keep, Revert and Ask why). View zones sit under the text layer, so their own DOM can't take clicks. This is how VS Code's inline widgets do it. strukt-vscode hands the frame its hunks (`onChanges`) and leaves out its CodeLens bar.
- strukt-vscode adds "Linked packages" to the explorer and the "Run" and "Agent log" panels. `src/services.ts` sets storage defaults so the explorer's views (Open editors first, collapsed, the folder, Linked packages, Outline, Timeline) and the panel's tabs (Problems, Terminal, Run, Agent log, Output, Debug Console and Ports hidden) start as in the mock. You can still change them per space.
- The inline AI bar spans the editor's text area and adds the turn's one-line summary (`summaries` in `changes.hunks`: the first sentence of the agent's last message in the turn).

`spike/` is the D4.0 measurement harness. The results are in [ADR 0004](../../docs/decisions/0004-editor-frame.md).
