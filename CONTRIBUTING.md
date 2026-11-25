# Contributing

Strukt is early. The plan is written, and the build starts at delivery D0. You need Node 26 (LTS) and pnpm 12.

## Before you start

- Read [AGENTS.md](AGENTS.md) (it is written for people too) and [docs/clean-room.md](docs/clean-room.md).
- Pick a step from the [build plan](docs/plan/strukt-build-plan.html). Steps have IDs like `D3.2`.

## Making a change

1. Branch from `main` and name the branch after the step, like `d3.2-worktree-create`.
2. Implement the step with tests. It is done when the step's acceptance criteria pass.
3. Update `docs/` and the plan if behavior differs from the plan.
4. Commit with Conventional Commits: `feat(spaces): create worktrees from the environment base`.
5. Open a PR that names the step ID and shows how you verified it.

## Ground rules

- No code, prompts or names from any employer's product. See the clean-room rules.
- No secrets in the repo. No telemetry.
- Extensions come from Open VSX only.
