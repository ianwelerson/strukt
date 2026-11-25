# 0051: Agents fetch over ssh and push through a tool

Status: accepted on 13 November 2026

## Context

Owner feedback on alpha.12 (R3-3b): an agent in a space couldn't do ordinary git and package work.

1. `pnpm install` failed. The sandbox protected every `.claude/settings*.json`, `.mcp.json` and `.vscode` path anywhere, and packages in `node_modules` ship those files.
2. `git push` was refused with "Local checks must pass on this commit before pushing" even after the agent ran the project's checks itself. The guard refuses every raw push in a space (ADR 0003), so nothing the agent did could satisfy it, and the message didn't say what would.
3. `git fetch` over ssh failed: the sandbox denied all of `~/.ssh`, so ssh couldn't read `known_hosts`, and SSH agent sockets were denied too.

## Decision

1. **Dependency folders aren't the project's config.** Inside `node_modules`, `bower_components`, `jspm_packages`, `site-packages`, `.venv` and `Pods` under a writable place, the sandbox lets those files be written. The space's own `.claude/hooks`, `.strukt/rules` and `.vscode` stay sealed even with a dependency folder inside them. The guard's rules were already anchored at the space root.
2. **Agents push through Strukt's tools.** Spaces get two host tools: `run_checks` runs Strukt's own checks on the space's commit and waits, and `push_branch` runs them when they haven't passed on that commit, asks you with a card, then pushes through the hardened push (D7.8). A checks run the agent does in its shell never counts: only Strukt's runner records a pass, so nothing the agent prints or writes can stand in for one. The guard's refusal of `git push` says to call `push_branch`, and that shell runs don't count.
3. **ssh can use your SSH agent.** The sandbox lets ssh read `~/.ssh/known_hosts`, `known_hosts2`, `config` and `config.d/`, and reach SSH agent sockets. Private keys and the rest of `~/.ssh` stay unreadable. A session can turn the agent off (`sshAgent: false` in the profile).
4. **Tool noise inside the sandbox.** Turbo keeps its cache in the main checkout when it runs in a git worktree, which is outside the space. Sessions and checks get `TURBO_CACHE_DIR=<space>/.turbo/cache` unless the project's `turbo.json` sets `cacheDir`. `~/.npmrc` becomes readable only when it holds no credentials, so tools that ignore `npm_config_userconfig` (tasks under turbo's strict env mode) read it quietly. With a token in it, it stays unreadable and pnpm under turbo prints a warning that changes nothing.

## Consequences

- This amends ADR 0003, point 3. The guard still refuses `git push` in every form, but a program the agent wrote (a test, a script) could now push over ssh with your agent, past the checks requirement. Branch protection on the code host is what stops a push to a protected branch from such a program. The trade buys `git fetch`, `git pull` and git dependencies over ssh, which agents need for rebases and installs. Keys never become readable.
- `push_branch` always asks first, like the other actions that reach another service. A project with no checks still hands the push to you (ADR 0007), and the Ready to push card comes up.
- Checks run on the commit, not the working tree. Both tools say when files are still uncommitted.

## Amended on 14 November 2026: draft PRs through a tool

An agent pushed its branch with `push_branch` and then couldn't open the PR: gh has no sign-in in a space and the `github` tool only reads (ADR 0056). The owner ran gh by hand.

- Spaces get a third tool, `open_draft_pr`, with a title, a markdown body and an optional base (the space's base by default).
- It needs the branch pushed at the space's last commit and nothing uncommitted. Otherwise it says "Call push_branch first". It never pushes.
- A PR already open for the branch is the answer: its link comes back and nothing new opens.
- The body keeps the What changed and How to test sections. When one is missing, Strukt adapts it the way it drafts descriptions (the small model with your PR prompt, or the sections added around the agent's words).
- It raises the same Open a draft PR? card a workflow's Draft PR phase raises, shown at once since the agent waits on it. Your yes opens a draft through the code host provider, from your account. Your token never enters the sandbox. Offline, it waits in the Outbox. Opening it from the dialog, where the agent's title and description are prefilled, also answers the agent. No or a dismissed card opens nothing.
- With `prs.openDraft` off for the space, the tool refuses and the agent tells you instead.
- It only opens drafts. Marking ready, approving and merging stay yours.
- `gh pr create` failing in the shell, and the `github` tool asked for `pr create`, both point at `open_draft_pr`.

A project with no checks command still never has its branch pushed by an agent (ADR 0007). Once you pushed it yourself, the agent may ask for the draft PR, since only your yes opens it.
