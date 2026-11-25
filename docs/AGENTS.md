# Agent guide for docs

- `plan/strukt-build-plan.html` is the build plan. It is a single HTML page (no build), and the repo copy is the only one.
- Keep the plan's structure. Every buildable unit has an ID `D<delivery>.<step>`. Each delivery has acceptance criteria and a "Build Dx.y" prompt you can copy. Don't renumber existing IDs; add new steps at the end of a delivery (`D3.7`) or add a new delivery.
- When a decision changes the plan, also add an ADR in `decisions/`.
- `user/` is the user guide. Pages in `user/reference/` are generated from the code by `tooling/docs/generate.ts` (`pnpm docs:generate`); never edit them by hand. A setting's words live in `tooling/docs/settingNotes.ts`. `tooling/test/docs.test.ts` fails when a generated page is stale, a setting has no entry, a screen or tab has no section, or a link points nowhere. Match labels to the UI's copy exactly.
- Write for people first: short sentences, plain words, active voice.
- Never quote or reference `.private/` material in docs. See `clean-room.md`.
