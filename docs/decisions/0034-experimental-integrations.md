# 0034: Experimental integrations

Status: accepted on 9 November 2026. Amended the same day: the default agent follows your setup.

## Decision

Claude stays Strukt's main agent. Other agents, and later other kinds of provider, come in as experimental integrations: built in, but early, off by default and never checked on release.

- **Services list.** `packages/shared/src/services.ts` has a fourth status, `experimental`, read as "Experimental" ("early, off by default, not checked on release"). An experimental entry never claims Ready: no contract suite of its own (`provider`) and no `verified_real` run. It may name a release check. Passing that check against the real service, with its kind's contract suite, is what promotes it. An entry that isn't built yet is `planned`: the user guide lists it as not built, and the website and the app leave it out. Codex and agents through the Agent Client Protocol are listed as planned.
- **Registry.** A manifest's `stability` is `stable` (the default) or `experimental`. `register()` refuses one that is both experimental and `tested`. Registering an experimental provider never makes it a kind's default. Only your choice does (see "The default agent" below). Each is an `ExperimentalProvider` definition whose `create()` runs only when its switch turns on, so one that is off is never built, registered, probed or started.
- **Settings.** `experimental.integrations` (off) is the master switch. `experimental.providers` holds one switch per experimental provider by id, so a new provider plugs in with no new setting. Both must be on. Turning the master switch off turns every one off, so turning it on again starts nothing you didn't confirm. Only you turn one on: `settings set` refuses `experimental.providers`, and `integrations.setExperimental` is tier never and needs `confirmed`.
- **Settings › Connections.** A closed "Experimental integrations" section at the bottom, not counted in setup or health. Each card says Experimental, never Ready, lists what it can't do yet from its capabilities ("Doesn't ask before every command", "No sandbox: can't run in spaces", "Usage is estimated") and where it runs. Turning one on shows a confirm that names what isn't checked.
- **Where an agent runs.** A space session needs `capabilities.sandbox` and a way to ask before every tool (`preToolHook` or `permissionCallback`). Home needs Strukt's tools and a way to ask. A read-only review needs one of sandbox or asking. Elsewhere Claude runs instead, and the pickers show the agent disabled with the reason. `ai.provider` lists an experimental agent, marked "(experimental)", only while it is on.
- **The default agent (amended 9 November 2026).** The default follows what you set up. Claude comes first when it's connected. An agent you chose in Settings (`ai.provider`) is the default while it is connected. With no Claude connected, Strukt suggests the connected agent that fits best (it runs in spaces, then Home, then reviews, stable before experimental), asks in Setup and Settings › Connections, and keeps your answer as `ai.provider`. Small calls (titles, handovers, PR descriptions) follow the default: its own small model, else a connected text generator, else Claude's. A small model's manifest names its agent (`agent`). The rule lives in `packages/shared/src/defaultAgent.ts`. Where the chosen agent can't run, Claude runs. With no Claude there, Strukt says why instead of starting it.
- **Website and guide.** The website's grid stays Ready only. Experimental entries that ship get a small separate note under it: "Early integrations you can turn on in Settings. Not checked on release." While none ships, nothing shows. `pnpm docs:generate` gives experimental entries their own table in `docs/user/services.md`.
- **Evidence.** Each experimental provider passes its kind's contract with fakes or replays (`verified_mocks`) and has a row in `docs/testing/exploratory-providers.md`. A sample experimental agent, a fake, exercises the framework in tests and in the app's sample data. It is never registered in a real build.

## Why

- The owner wants other agents tried without weakening what Ready means or the safety Claude has in spaces (sandbox, a guard before every tool).
- Off means hidden and idle, as for optional features (ADR 0002): nothing runs, probes or costs memory until you ask for it.
- The owner's answer 7 (9 November 2026): someone without Claude should still get a working default, and small calls shouldn't need an account they don't have. Claude stays first for everyone who has it.
- Gaps come from capabilities, not copy written per agent, so a card can't promise what the provider doesn't do.
- One record of switches keeps adding a provider to code, not to the settings schema, the catalog and the docs at once.

## Not decided here

Any third-party sign-in an experimental agent needs (OpenAI, Google) is allowed, and each gets its own ADR before it ships. Installing agents from a registry gets its own ADR too: Strukt installs only the agents you picked.
