# Strukt agent guide

Context for any AI coding agent working in this repo.
Claude Code also reads `CLAUDE.md`, which imports this file.

## What Strukt is

An open-source macOS desktop app for daily coding work with AI agents, built on VS Code's workbench.

- **Spaces:** each piece of work gets a git worktree on its own branch, its own ports, env, notes, terminals, editor state and AI session. Most spaces have no ticket.
- **Projects:** a whole repo or one app of a monorepo.
- **Engine:** a background daemon that starts queued work only when memory allows, pauses heavy processes under pressure and keeps the Mac responsive.
- **Home:** a long-running chat that knows every project and space and starts or steers work after asking.
- **Work:** your queue (Up next) of briefs, which need no ticket, and of items assigned to you when you connect a tracker. Spaces you start by hand skip the queue.
- **Code Review:** PRs waiting for you, reviewed with AI.
- **Optional features:** Home, Work, Code Review and others can each be turned off in setup or Settings; off means hidden and idle.
- **A real editor:** VS Code's workbench (monaco-vscode-api) backed by a local VSCodium REH server.
- **Everything is a provider:** trackers, code hosts, AI agents, CMSs. Linear, GitHub and Claude first; several of one kind work side by side.

Status: building. **D0 (foundations) and D1 (daemon core) are done**: the monorepo, an Electron window, and a background daemon with SQLite storage, an event log, a typed tRPC API over a Unix socket and the `strukt` CLI. **D2 (shell and UI kit)** is mostly done on sample data. D3, D7, D8, D9 and D10 (workflows and PRs) have their core logic built and tested.

## Sources of truth

| What             | Where                              | Notes                                                                                                                                                |
| ---------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Build plan       | `docs/plan/strukt-build-plan.html` | Stack, architecture, subsystems, UI kit, screens, settings, deliveries **D0–D18** with step IDs like `D3.2`.                                         |
| UI               | `apps/ui`, `packages/ui-kit`       | The app is the visual reference for every screen (ADR 0030).                                                                                         |
| Brand            | `packages/brand/`                  | Logo mark, app icon, mono mark.                                                                                                                      |
| Decisions        | `docs/decisions/`                  | Short ADRs. Add one when a decision changes the plan.                                                                                                |
| User docs        | `docs/user/`                       | The user guide. `docs/user/reference/` is generated (`pnpm docs:generate`); a test fails when it is out of date or a setting or screen has no entry. |
| Clean-room rules | `docs/clean-room.md`               | **Read before writing any product code.**                                                                                                            |

When the plan and the app disagree: the plan wins on behavior, the app wins on look. If you change behavior, update the plan in the same change.

## Clean-room rules (non-negotiable)

Some feature ideas came from a product the maintainer built at their employer. Strukt must not contain anything from it, and must never name it or the company.

- Never copy or paraphrase code, prompts, schemas, file layouts or internal names from that product.
- `.private/` holds reference material that is git-ignored on purpose. You may read it to understand **what** a feature does; design **how** independently. Never quote it into committed files, commit messages, issues or PR text.
- Nothing company-specific: no employer names, internal tools, URLs or customers. Every external service goes behind a provider interface.
- Don't name or compare Strukt with other products (editors, agent tools, IDEs) in the repo, the site, docs or commit messages. Describe what Strukt does on its own terms.
- If unsure whether something crosses the line, stop and ask.

## Repository map

```
apps/
  desktop/   the Electron app (main, preload, packaging)
  ui/        the React renderer
  daemon/    the background engine: lifecycle, engine loop, upkeep (see apps/daemon/README.md)
  cli/       the `strukt` command, generated from the router's procedure meta
  tui/       the terminal dashboard (Ink): `strukt tui`, one key per router action
  editor-frame/   scaffolded, built in a later delivery
  site/      the landing page (Astro)
packages/
  shared/    paths (STRUKT_HOME), zod config, redacting pino logger, StruktError, ids
  db/        SQLite (better-sqlite3, WAL) + Drizzle schema, migrations, event store, FTS5
  core/      domain services: settings, projects, spaces, queue (more in later deliveries)
  api/       tRPC router + procedure meta, socket server and client, ensureDaemon
  brand/     logo and icon assets (@strukt/brand)
  …          the rest are scaffolds for later deliveries
docs/
  plan/      the build plan (HTML)
  decisions/ ADRs
.claude/     Claude Code settings, skills and subagents
.private/    git-ignored local reference material
```

The plan's "Repository layout" section lists the packages D0 will add (`api`, `core`, `db`, `providers`, `policy`, `governor`, `native-darwin`, `editor`, `ui-kit`, …) and the layering rule between them.

## Working on a plan step

When asked to "build Dx.y":

1. Read the step, its delivery's acceptance criteria and the linked subsystem section in the plan.
2. Open the real screens it touches and their neighbors (`pnpm --filter @strukt/ui dev` on sample data, or the app with `STRUKT_DEMO=1`).
3. Implement with tests. A step is done only when its acceptance criteria pass.
4. Update `docs/` and the plan if behavior differs from what the plan says.
5. Keep each step to one focused change; do not start the next step unasked.

## Conventions

- **Tooling:** pnpm workspaces + Turborepo, Node 26 LTS, TypeScript 6 strict (typescript-eslint does not support 7 yet), ESM everywhere. Internal packages export their TypeScript source (`exports: ./src/index.ts`); bundlers and tsx compile it.
- **Layering:** `tooling/layers.json` gives each package a layer; ESLint (`boundaries/dependencies`) fails any import of a same or higher layer. Shared types between apps go in `@strukt/shared`.
- **Packages:** scoped `@strukt/<name>`, `private: true` unless published. Lower layers never import higher ones (enforced by lint once D0 lands).
- **Tests:** Vitest for unit and integration, Playwright `_electron` for end to end. Every step ships tests. No test spends real AI tokens except the cost-capped nightly smoke run.
- **Commits:** Conventional Commits (`feat(spaces): …`, `fix(governor): …`, `docs(plan): …`). One logical change per commit. Never commit `.private/`, secrets or `.env` files.
- **Branches:** `d3.2-worktree-create` style for plan steps.
- **Third-party APIs:** names in the plan were checked on 2026-11-04. Verify against the installed package's types before coding; if a name changed, follow the types and update the plan.
- **AI models (Claude provider):** `claude-opus-5-5` (default, effort `medium`), `claude-sonnet-5-5`, `claude-haiku-5-5` for small calls, `claude-fable-5-1` only when the account lists it. Newer versions of these families come from the account's model list (`packages/provider-claude/src/models.ts`). Don't hard-code other model IDs. Pick models through automatic model choice (`packages/providers/src/routing.ts`, ADR 0039), not by id.

## UI rules (from the app and the UI kit)

- Build UI directly in the app. Every new field, label, card and piece of content matches the app's existing screens: the same ui-kit components, tokens, spacing, header and empty-state patterns, and copy.
- Every color is a token derived from the active VS Code theme (One Dark Pro Night Flat by default). No literal colors in components.
- Type: body 13.5 px, meta 12.5, labels 11.5 uppercase, titles 15. Nothing under 11.5 px.
- Icons and avatars sit on the text's center line; flex rows use `align-items: center`.
- Motion 0.14–0.24 s with `cubic-bezier(.2,.8,.2,1)`; respect reduced motion.
- Copy: plain words from the user's side, active voice, controls say exactly what happens. No apologies, no vague errors.
- Irreversible or external actions always confirm first. Marking a PR ready, approving and merging are always the user's.

## Security and privacy

- Secrets only in the macOS login Keychain (the engine uses `/usr/bin/security`); never in files, logs or transcripts.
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
pnpm release:local 0.9.1-alpha.1 --dry-run   # release from this Mac: checks, both builds, tag, GitHub release, R2 (docs/releasing.md, ADR 0037)
```
