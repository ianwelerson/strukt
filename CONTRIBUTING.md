# Contributing

Strukt is an early alpha. You need an Apple silicon Mac, Node 26 (LTS) and pnpm 12.

## Before you start

- Read [AGENTS.md](AGENTS.md) (it is written for people too) and [docs/original-work.md](docs/original-work.md).
- Bigger changes start from the [build plan](docs/plan/strukt-build-plan.html), where steps have IDs like `D3.2`, or from an issue. Open an issue first if you're unsure a change fits.

## Making a change

1. Branch from `main`. Name a plan step's branch after it, like `d3.2-worktree-create`.
2. Make the change with tests. A plan step is done when its acceptance criteria pass.
3. Run `pnpm lint`, `pnpm typecheck` and `pnpm test`.
4. Update `docs/` and the plan if behavior changes.
5. Commit with Conventional Commits: `feat(spaces): create worktrees from the environment base`.
6. Open a PR that says what changed and how you verified it.

## Ground rules

- Original work only. See [docs/original-work.md](docs/original-work.md).
- No secrets in the repo. No telemetry.
- Extensions come from Open VSX only.
