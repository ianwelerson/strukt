# 0052: Always allow, per project, on this Mac

Status: accepted on 13 November 2026

## Context

Owner feedback on alpha.12 (R3-99c): approval cards for ordinary commands (`pnpm install`) only offered Allow once or Don't allow, so the same card came back every time.

## Decision

- An approval card offers **Always allow** when one rule covers everything that asked: a command prefix (the program and its first word when that is a subcommand or script: `pnpm install`, `make`, `python scripts/gen.py`) or an MCP tool's full name.
- No offer, and no stored rule ever matches, for: shells and `eval`, launchers (`env`, `xargs`, `find -exec`…), `sudo`, ssh and copy tools, network clients (`curl`, `wget`, `nc`…), interpreters given code (`node -e`, `python -c`), commands with variables set on them, words built at runtime, nested commands, and read-only or review sessions.
- A rule skips only the approval card. Every refusal rule still runs first, and the OS sandbox holds as before.
- Rules are kept per project in the app-level setting `policy.alwaysAllow`, which only the app level holds: a project's `.strukt/project.json` or a space can't set it, so a repo can't allow itself anything. Agents can't reach it. Home's chat keeps its own list (`home`).
- The project's AI tab lists them under Runs without asking, with Remove. Home's list is in Settings › AI. The guard reads the list at each call, so a change counts from the next command.

## Consequences

- A prefix covers every argument after it: Always allow `pnpm install` also allows `pnpm install some-package`. The card shows the exact rule before you choose it.
- Other approval cards (an agent's request_approval, ticket changes, push_branch) stay one-off: each is a single action, not a kind of command.
