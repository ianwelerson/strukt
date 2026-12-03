# Strukt agent guide

Context for any AI coding agent working in this repo.
Claude Code also reads `CLAUDE.md`, which imports this file.

## What Strukt is

Open-source tooling for developers who code with AI agents. One core (`packages/`) with more than one product, each reading the same `.strukt/` folder in the repo:

- **Strukt for Mac** (`apps/`): the macOS app, in development. Details below.
- **Strukt for Orca** (`plugins/orca/`): three plugins for Orca (Strukt, Dashboards, Editor), coming soon. They run the core's queue, governor, workflows and dashboards on Orca's workspaces. See `plugins/orca/shared/README.md`.
- **Strukt Skills** (`skills/`): skills for Claude. The first, Strukt Dashboards, publishes a repo's dashboard spec as a live Claude artifact that reads the viewer's connectors (ADR 0077). See `skills/README.md`.

The core never imports a product. A product reaches the core through workspace imports and, for anything that depends on where it runs, through a host seam.

### Strukt for Mac

A macOS desktop app for daily coding work with AI agents, built on VS Code's workbench.

- **Spaces:** each piece of work gets a git worktree on its own branch, its own ports, env, notes, terminals, editor state and AI session. Most spaces have no ticket.
- **Projects:** a repo, or a single app inside a monorepo.
- **Engine:** a background daemon that starts queued work only when memory allows, pauses heavy processes under pressure and keeps the Mac responsive.
- **Home:** a long-running chat that knows every project and space and starts or steers work after asking.
- **Work:** your queue (Queued) of briefs, which need no ticket, and of items assigned to you when you connect a tracker. Spaces you start by hand skip the queue.
- **Code Review:** PRs waiting for you, reviewed with AI.
- **Optional features:** Home, Work, Code Review and others can each be turned off in setup or Settings. Off means hidden and idle.
- **A real editor:** VS Code's workbench (monaco-vscode-api) backed by a local VSCodium REH server.
- **Everything is a provider:** trackers, code hosts, AI agents, CMSs. Linear, GitHub and Claude first. Several of one kind work side by side.

Status: alpha. The Mac app (0.2.0-alpha.1), the engine, the CLI and the terminal dashboard run end to end on Apple silicon Macs. The Orca plugins (Strukt 0.2.0-alpha.1, Strukt Dashboards 0.1.4-alpha.1, Strukt Editor 0.1.1) install from the Strukt catalog on `release/orca`, and the Strukt Dashboards skill (0.1.0-alpha.1) from `release/skills`. None is listed in a public directory yet. What is built and what comes next is in the build plan's Build status and in `docs/roadmap.md`.

## Sources of truth

| What          | Where                              | Notes                                                                                                                                                |
| ------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Build plan    | `docs/plan/strukt-build-plan.html` | Stack, architecture, subsystems, UI kit, screens, settings, deliveries **D0–D37** with step IDs like `D3.2`.                                         |
| UI            | `apps/ui`, `packages/ui-kit`       | The app is the visual reference for every screen (ADR 0030).                                                                                         |
| Brand         | `packages/brand/`                  | Logo mark, app icon, mono mark.                                                                                                                      |
| Decisions     | `docs/decisions/`                  | Short ADRs. Add one when a decision changes the plan.                                                                                                |
| User docs     | `docs/user/`, `apps/docs/`         | The user guide. `docs/user/reference/` is generated (`pnpm docs:generate`). A test fails when it is out of date or a setting or screen has no entry. |
| Original work | `docs/original-work.md`            | **Read before writing any product code.**                                                                                                            |

When the plan and the app disagree: the plan wins on behavior, the app wins on look. If you change behavior, update the plan in the same change.

## Original work (non-negotiable)

Strukt is built from scratch. The rules are in `docs/original-work.md`.

- Never copy code, prompts, schemas or file layouts from another product unless its license allows it, and then keep the license and list it in `THIRD_PARTY_NOTICES.md`.
- Nothing company-specific: every external service goes behind a provider interface.
- Don't name or compare Strukt with other products (editors, agent tools, IDEs) in the repo, the site, docs or commit messages. Describe what Strukt does on its own terms.
- One exception, for host apps (ADR 0071): an app Strukt runs inside may be named where Strukt runs in it, and only there: its folder `plugins/<app>/`, its user guide (`docs/user/<app>/`), the README's products table and section, its site page and its card and button on the site's home page, and the ADRs and plan sections about it. Strukt Skills name Claude the same way, in `skills/`, `docs/user/skills/` and the other places ADR 0077 lists. Never compared, never in `packages/`, never in the Mac app or its Help.
- If unsure whether something crosses the line, stop and ask.

## Repository map

```
plugins/
  orca/           Strukt for Orca: strukt/, dashboards/, editor/ (one Orca plugin each), shared/ (build, header, theme bridge, socket and launch helpers), testing/ (a mock project for tests)
skills/
  shared/         the dashboard engine built for a browser page, its pattern runner, the skills' build
  dashboards/     Strukt Dashboards: SKILL.md and references (skill/), the page (src/page), its scripts (src/scripts)
apps/
  desktop/        the Electron app (main, preload, packaging, perf harnesses)
  ui/             the React renderer
  daemon/         the background engine: lifecycle, engine loop, housekeeping (see apps/daemon/README.md)
  cli/            the `strukt` command, generated from the router's procedure meta
  tui/            the terminal dashboard (Ink): `strukt tui`, one key per router action
  editor-frame/   the VS Code workbench inside a space
  site/           the landing page (Astro)
  docs/           docs.strukt.app, the hosted docs (Fumadocs, static)
packages/
  shared/         paths (STRUKT_HOME), zod config, settings catalog, redacting logger, ids
  host/           the host seam: what the core needs from where it runs (workspaces, agents, storage, settings, the machine)
  db/             SQLite (better-sqlite3, WAL) + Drizzle schema, migrations, event store, FTS5
  git/            git and worktree operations
  native-darwin/  the native macOS addon (memory, processes, disk)
  providers/      provider interfaces, routing and the fake providers for tests
  provider-*/     Claude, ACP agents, GitHub, Linear, MCP, OpenAI-compatible
  core/           domain services: projects, spaces, queue, workflows, PRs, AI sessions
  governor/       memory levels, work slots, pausing and resuming
  policy/         the agent guard and sandbox profiles
  verify/         local checks and preview checks
  home/           Home's chat, tools and memory
  editor/         the pinned editor server and the frame's helpers
  skills/         skills search and install
  service-checks/ contract checks against real services before a release
  strukt-vscode/  Strukt's built-in VS Code extension, run in the editor frame
  api/            tRPC router + procedure meta, socket server and client, ensureDaemon
  ui-kit/         the React components and tokens
  brand/          logo and icon assets
infra/downloads/  the Cloudflare Worker behind downloads and updates
tooling/          scripts, the docs generator, lint layers and repo tests
docs/             the plan, ADRs, user guide, testing and security notes
.claude/          Claude Code settings, skills and subagents
```

`tooling/layers.json` gives each package its layer.

## Working on the Orca plugins

- Each plugin is a workspace package (`@strukt/orca-strukt`, `-dashboards`, `-editor`) that imports the core from source: `@strukt/<package>/<file>` resolves to `packages/<package>/src/<file>` (`plugins/orca/shared/build.mjs`). Don't copy core code into a plugin. Move what both need into `packages/`.
- Orca runs a plugin's worker in Node and its panels and editors in frames with no network. Everything a frame needs goes through its worker (`orca.plugin.request`).
- No native addons and no bundled binaries: memory and processes come from macOS tools (`plugins/orca/strukt/src/worker/macos.ts`).
- Orca hooks have 2 s and pass on failure. Waits go in the agent's own hooks (the turn gate), never in an Orca hook.
- Panel answers can't hold `undefined`: leave the field out.
- Copy follows the app's words (Queued, workspace, Scope, Build, Inspect, Open PR, Confirm, Wrap up, requirements). Orca's word for a space is workspace.
- Releases ship unminified with no source maps, a LICENSE and third-party notices per plugin (`pnpm release:orca` checks it).
- Tests run with Orca's runner (`orca plugin test`), mocks only, no AI tokens. `plugins/orca/testing/acme-shop` is the mock project. `pnpm orca:test` runs everything.
- A development folder goes back to pending after its files change. Re-approve only when its access list is unchanged.

## Working on a plan step

When asked to "build Dx.y":

1. Read the step, its delivery's acceptance criteria and the linked subsystem section in the plan.
2. Open the real screens it touches and their neighbors (`pnpm --filter @strukt/ui dev` on sample data, or the app with `STRUKT_DEMO=1`).
3. Implement with tests. A step is done only when its acceptance criteria pass.
4. Update `docs/` and the plan if behavior differs from what the plan says.
5. Keep each step to one focused change. Do not start the next step unasked.

## Conventions

- **Tooling:** pnpm workspaces + Turborepo, Node 26 LTS, TypeScript 6 strict (typescript-eslint does not support 7 yet), ESM everywhere. Internal packages export their TypeScript source (`exports: ./src/index.ts`). Bundlers and tsx compile it.
- **Layering:** `tooling/layers.json` gives each package a layer. ESLint (`boundaries/dependencies`) fails any import of a same or higher layer. Shared types between apps go in `@strukt/shared`.
- **Packages:** scoped `@strukt/<name>`, `private: true` unless published.
- **Tests:** Vitest for unit and integration, Playwright `_electron` for end to end. Every step ships tests. No test spends real AI tokens except the cost-capped nightly smoke run.
- **Commits:** Conventional Commits (`feat(spaces): …`, `fix(governor): …`, `docs(plan): …`). One logical change per commit. Never commit secrets or `.env` files.
- **Branches:** work branches from `develop` (the default), `d3.2-worktree-create` style for plan steps. `main` is what has been released, `release/orca` holds the plugins' built files, and history stays linear (ADR 0073).
- **Third-party APIs:** verify names in the plan against the installed package's types before coding. If a name changed, follow the types and update the plan.
- **AI models (Claude provider):** `claude-opus-5-5` (default, effort `medium`), `claude-sonnet-5-5`, `claude-haiku-5-5` for small calls, `claude-fable-5-1` only when the account lists it. Newer versions of these families come from the account's model list (`packages/provider-claude/src/models.ts`). Don't hard-code other model IDs. Pick models through automatic model choice (`packages/providers/src/routing.ts`, ADR 0039), not by id.

## UI rules (from the app and the UI kit)

The Orca plugins follow the same rules, with one difference: their surfaces, lines, text and fonts come from Orca's theme (`plugins/orca/shared/src/frame.css` bridges them onto the kit's tokens), while Strukt's colors, accent and tints stay Strukt's.

- Build UI directly in the app. Every new field, label, card and piece of content matches the app's existing screens: the same ui-kit components, tokens, spacing, header and empty-state patterns, and copy.
- Every color is a token derived from the active VS Code theme (One Dark Pro Night Flat by default). No literal colors in components.
- Type: body 13.5 px, meta 12.5, labels 11.5 uppercase, titles 15. Nothing under 11.5 px.
- Icons and avatars sit on the text's center line. Flex rows use `align-items: center`.
- Motion 0.14–0.24 s with `cubic-bezier(.2,.8,.2,1)`. Respect reduced motion.
- Copy: plain words from the user's side, active voice, controls say exactly what happens. No apologies, no vague errors.
- Irreversible or external actions always confirm first. Marking a PR ready, approving and merging are always the user's.

## Security and privacy

- Secrets only in the macOS login Keychain (the engine uses `/usr/bin/security`), or Orca's encrypted plugin secrets for the plugins. Never in files, logs or transcripts.
- No telemetry by default. No accounts.
- Extensions only from Open VSX (Visual Studio Marketplace terms forbid non-Microsoft products).
- Claude auth: an API key, or the Claude CLI the user is signed in to (ADR 0020: Strukt runs their `claude`, never reads its login). Spaces use a token from Connect Claude (`claude setup-token`), kept in the Keychain. Bedrock and Vertex come from the engine's environment. Never build a sign-in to claude.ai inside Strukt.

## Commands

```bash
pnpm install          # install workspace deps
pnpm dev              # open the desktop app with hot reload
pnpm strukt status    # the CLI (any command starts the daemon if needed)
pnpm strukt daemon stop
pnpm --filter @strukt/db db:generate   # add a migration after changing packages/db/src/schema.ts
pnpm lint | typecheck | test   # checks across the workspace
pnpm test:e2e         # package an e2e build and run Playwright against it
pnpm notices          # regenerate THIRD_PARTY_NOTICES.md
pnpm docs:generate    # regenerate docs/user/reference/ (settings, CLI, TUI keys, shortcuts)
pnpm release:local 0.1.1-alpha.1 --dry-run   # release the Mac app from this Mac: checks, the arm64 build, tag mac-v…, GitHub release, R2 (docs/releasing.md, ADR 0037)
pnpm orca:build       # build the Orca plugins into plugins/orca/<plugin>/dist
pnpm orca:test        # build, test (orca plugin test), validate and typecheck each plugin; needs Orca installed
pnpm skills:build     # build each skill into skills/<skill>/dist/<skill>
pnpm release:skills dashboards 0.1.0 --dry-run   # release one skill: checks, the built folder on release/skills, tag skills-dashboards-v0.1.0 (ADR 0077)
pnpm release:orca strukt 0.1.1 --dry-run     # release one plugin: checks, built files and the Strukt catalog on release/orca, tag orca-strukt-v0.1.1 (docs/releasing.md, ADR 0072)
pnpm repo:rulesets --dry-run  # the branch and tag rulesets in .github/rulesets, applied once the repo is public (ADR 0073)
```
