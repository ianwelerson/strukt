# Contributing

Strukt is an early alpha. Every product needs Node 26 (LTS) and pnpm 12. Then:

- **Strukt for Mac** (`apps/`): an Apple silicon Mac.
- **Strukt for Orca** (`plugins/orca/`): Orca installed, for its plugin runner and to load the plugins.
- **The core** (`packages/`): nothing more. A change there runs in every product, so check each one it touches.

## Before you start

- Read [AGENTS.md](AGENTS.md) (it is written for people too) and [docs/original-work.md](docs/original-work.md).
- Bigger changes start from the [build plan](docs/plan/strukt-build-plan.html), where steps have IDs like `D3.2`, or from an issue. Open an issue first if you're unsure a change fits.

## Making a change

1. Branch from `develop`, the default branch. Name a plan step's branch after it, like `d3.2-worktree-create`. `main` holds what has been released ([ADR 0073](docs/decisions/0073-branches-and-rulesets.md)).
2. Make the change with tests. A plan step is done when its acceptance criteria pass.
3. Run `pnpm lint`, `pnpm typecheck` and `pnpm test`. A change to `plugins/orca/` or to a core package the plugins use also runs `pnpm orca:test`. These checks run on your machine.
4. Update `docs/` and the plan if behavior changes.
5. Commit with Conventional Commits: `feat(spaces): create worktrees from the environment base`.
6. Open a PR that says which product it touches, what changed and how you verified it.

## Ground rules

- Original work only. See [docs/original-work.md](docs/original-work.md).
- No secrets in the repo. No telemetry.
- Extensions come from Open VSX only.
