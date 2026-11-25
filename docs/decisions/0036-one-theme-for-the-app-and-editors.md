# 0036: One theme for the app and every editor

Status: accepted on 9 November 2026.

## Decision

Strukt has one theme setting. It sets the app's colors and every space's editor at once, and you change it in one place: **Settings › Appearance › Theme**.

- **Where it lives.** In your editor settings at the app level (`workbench.colorTheme` in `editor/user/settings.json`, ADR 0004), which every space's editor reads. A small record next to it (`editor/user/theme.json`) says where the theme came from: Strukt's default, imported from VS Code, or chosen by you. `resolveTheme` in `packages/editor/src/themeChoice.ts` reads both.
- **One theme for every space.** `workbench.colorTheme` is app-only in the layered editor settings (ADR 0012): a project or space never keeps its own. A theme picked in any space's editor (its own theme picker or settings) moves to the app level as your choice, and the other open editors take it.
- **Default.** One Dark Pro Night Flat with vscode-icons, installed from Open VSX on the first editor start (D4.4), as before. Until it installs, the app shows its own dark tokens, which are that theme's.
- **Your VS Code theme.** On first run, while the default is in use, Strukt reads the theme from your VS Code settings (through `vscodeImport.ts`, never changing anything of VS Code's) and offers it in setup's Editor step and in Settings › Appearance. Using it may install the extension that brings it, from Open VSX, after a confirm. **Keep Strukt's** stops the offer.
- **Your choice wins.** A theme you chose stays when you import from VS Code later (the import's preview says so). An imported theme can be replaced by a newer import. The default never replaces either.
- **Picking.** The picker lists the installed themes: the editor's built-in ones and those of installed extensions. It searches Open VSX's Themes category (Open VSX only, per ADR 0004). Installing asks first, then uses the extension's theme when it has one.
- **The app's colors.** The engine reads the theme's colors from its file (following `include`), or from `packages/editor/src/builtinThemes.json` for a built-in theme, a copy of the theme package the editor frame bundles that a test keeps up to date. The app turns them into tokens with ui-kit's `tokensFromVsCodeTheme`, the one place tokens are derived, for light and dark themes alike. An editor on screen still shares the colors the workbench resolved. Those win for the same theme, since they are exact.
- **Settings retired.** `appearance.followTheme` (Follow the VS Code theme) and `appearance.theme` are gone. The app always uses the one theme.
- **Procedures.** `editor.theme`, `editor.searchThemes` (read), `editor.setTheme`, `editor.installTheme`, `editor.dismissThemeOffer` (confirm). Each has its bridge entry, input shape in the main process, TUI key and CLI command.
- **No engine.** With sample data, Settings › Appearance shows the theme the app last used and says it changes once Strukt is connected to its engine.

## Why

- Two places to set a theme (an editor's picker and a follow switch in Settings) let the app and the editors drift apart, and each space could keep a theme of its own.
- The app already takes every color from a VS Code theme, so the editor's theme setting is the natural single source. Keeping it in the editor settings means the workbench applies it with no extra code.
- Reading theme files in the engine lets the app change colors when no editor is open, and lets the picker show each theme's colors.

## Consequences

- A theme change reaches open editors at once (their settings are refreshed). Installing a theme reloads open editors so they load the extension.
- Upgrading the workbench means running `pnpm --filter @strukt/editor themes:generate` when the built-in themes change. A test fails until then.
- The plan needs republishing.
