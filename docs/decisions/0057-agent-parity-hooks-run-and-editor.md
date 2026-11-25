# 0057: Git hooks in spaces, and the agent's Run and editor

Status: accepted on 14 November 2026 (R3c). The owner asked that a space's chat can do what you do in the editor and a terminal. An agent in a space of a pnpm monorepo with husky committed, and the project's hooks didn't run. Git said nothing. The audit that followed is in `docs/testing/agent-parity.md`.

## Context

1. When a space's lockfile matches the main checkout, Strukt clones `node_modules` and skips the setup command. The install never runs, and neither does the root `prepare` script, where husky writes `.husky/_`. That folder is gitignored and is what `core.hooksPath` names, so the new worktree doesn't have it and git skips every hook without a word. Running the setup command again doesn't help: with `node_modules` already current, `pnpm install` prints "Already up to date" in about 30 ms and runs no scripts. `npm ci` would delete the clone.
2. Hook managers that install into `.git/hooks` (lefthook, simple-git-hooks, pre-commit) are fine: worktrees share that folder.
3. The agent couldn't see or control the space's Run (the project's run command, like `pnpm dev`), so a server you started was invisible to it and one it started in its shell was invisible to you.
4. The agent didn't know what you had open, what you selected or the problems the editor showed.

## Decision

1. **Hooks run in spaces.** After cloning dependencies, space setup runs the root package's `prepare` script with the project's package manager (from its lockfile). Then, when `core.hooksPath` (read as your git reads it: worktree, repository and global config) names a relative folder the space doesn't have and the main checkout does, Strukt copies it from the main checkout. Husky 4 to 8's `.husky/_` helper beside tracked hooks is handled the same way. A failing `prepare` doesn't fail the space.
2. **A missing hooks folder is never silent.** The space's details and Settings › Setup and health say "Git hooks won't run in this space: .husky/_ is missing", with **Set up hooks**, which copies the folder from the main checkout and runs nothing (the space's files may be the agent's). When the main checkout lacks it too, they say to run the project's setup in the space terminal. After a commit in a space whose hooks folder is missing, the agent is told that the hooks didn't run, to tell you, and never to pass `--no-verify`.
3. **`run_app` host tool.** The agent reads the space's Run: whether it runs, its port and its latest output, only new lines on request. It can start, restart and stop it. It is the same process as the Run tab. Starting asks you first with a card, since the command runs as you outside the sandbox with code the agent may have changed. Reading and stopping don't ask.
4. **`editor_context` host tool.** The editor frame reports the open files, the file in front with the cursor or selection (selected text up to 4,000 characters) and the language servers' problems (up to 200, errors first), for files in the space's folder only. The app checks the shape and passes it to the engine, which keeps the last report per space in memory and forgets it when the space is archived. The tool says when the editor isn't open and how old the report is.
5. **Guard false positives.** These no longer ask in a space: `git fetch` with a remote name and plain refspecs, finishing a rebase, merge, cherry-pick or revert already under way (`--continue`, `--abort`, `--skip`, `--quit`), `curl` to a server on this Mac (no file, config, proxy or socket options, and only reads in read-only modes), and `npx` of a project tool the space already has in `node_modules/.bin`. Everything else that asked still asks. Approval levels per space come next, on top of this.

## Why

- The `prepare` script is what a fresh install runs, so running it keeps the clone as fast as before and the space as the install would leave it. The copy covers a `prepare` that does nothing on a current `node_modules` and is a plain copy of your own files.
- Set up hooks never runs code from the space: an agent could have changed `package.json`.
- One Run per space for you and the agent keeps ports, memory and the Run tab honest. The start card keeps the sandbox's line: nothing the agent writes runs as you without your yes.
- The editor already knows its problems and selection. Sending a small report when it changes costs less than the agent running the type checker for every question, and keeps "this" meaning the same thing.

## Consequences

- `editor_context` is only as fresh as the editor: a sleeping frame doesn't report, and language servers usually check open files only. The tool says both.
- `run_app` can stop a server you started. It is the space's Run either way, and starting it again asks.
- A `prepare` script that is slow runs on every space whose dependencies are cloned, as it would with a fresh install.
- Pushes through `push_branch` still use the hardened git with no hooks (ADR 0003). Strukt's checks run instead of `pre-push`.
