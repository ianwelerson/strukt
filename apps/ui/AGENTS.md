# Agent guide for apps/ui

- Build screens from `@strukt/ui-kit`. Add a component to the kit when two screens need it. No literal colors: use tokens.
- UI state lives in `src/store.ts` (Zustand, persisted to localStorage): route, sidebar mode per view, focus mode, feature switches.
- Shortcuts come from `SHORTCUTS` in `@strukt/shared`. Features from `FEATURES`. Check `isFeatureOn` wherever a feature shows up.
- Test with Testing Library in jsdom (`test/`), and check layout in a browser: jsdom doesn't do layout.
- The engine is reached through `window.strukt` only: `query` for paths in `BRIDGE_QUERIES`, `write` for paths in `BRIDGE_WRITES` (both in `@strukt/shared/browser`). A new write needs an input shape in `apps/desktop/src/engine.ts`.
- AI screens live in `src/ai/`. Test them against `test/engine.ts` (real core and router with the FakeProvider), never a real AI.
- Dialogs over the app (Add a project, New space) open through `useUi().openDialog`. Each is mounted only while open, so it starts fresh every time. Wizards use `Wizard` from the kit.
