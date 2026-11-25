# Agent parity: the space chat and your editor and terminal

What you do on a project in the editor and a terminal, checked from a space's chat: the agent under the real sandbox profile (ADR 0003, 0051, 0056), its guard and Strukt's host tools. Run on 14 November 2026 on macOS, after a husky pnpm monorepo's hooks didn't run for an agent's commit (ADR 0057).

- **Works:** the agent does it without help.
- **Asks:** it works after you allow the approval card (or Always allow it for the project).
- **Partly:** it works with a gap, said in the row.
- **Not:** the agent can't do it. The row says what's left.

## How it was checked

- **Under the sandbox:** a temp repo set up like husky 9 (`core.hooksPath` = `.husky/_`, gitignored), a worktree as a space, and the space's profile from `sandboxProfile` with `branchesOf`, each command run through `sandbox-exec` as the agent's shell runs it. The same checks live on in `packages/git/test/hooks.test.ts`, `packages/core/test/create.test.ts` and `packages/policy/test/sandbox*.test.ts`.
- **Through the guard:** 130 everyday commands passed to `guardTool('Bash', …)` with a space's context and project scripts (`dev`, `build`, `test`, `lint`, `typecheck`, `format`). The results are in the second table.
- **Timing:** `pnpm install` on a cloned, current `node_modules` takes about 30 ms on Strukt's own monorepo and prints "Already up to date". It runs no lifecycle scripts, so running the setup command again after a clone doesn't bring hooks back.
- **Not run here:** Docker (not installed on the test Mac). Nothing spent AI tokens: the agent's tools were run directly.

## What you do, from the chat

| What you do                                  | From the space chat  | Evidence                                                                                                                                                                                                               |
| -------------------------------------------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Read, edit, create, move and delete files    | Works                | Writes in the space pass the guard and the sandbox. Writes outside the space are refused with a hint.                                                                                                                  |
| Search the code                              | Works                | `grep`, `rg`, `find`, `ls`, `tree` and the agent's own search tools run without asking.                                                                                                                                |
| Run tests, linters, type checks, builds      | Works                | Project scripts (`pnpm test`, `npm run build`, `turbo run lint`) and local tools (`tsc`, `vitest`, `eslint`, `prettier`, `playwright test`) run without asking. `npx <tool>` too now, when the space has it installed. |
| Format and fix on save                       | Works                | `prettier --write`, `eslint --fix` and the project's `format` script run without asking.                                                                                                                               |
| Start a dev server and see it                | Works                | In the shell's background: a server on the space's port answered `curl http://localhost:<port>` under the sandbox. `curl` to this Mac no longer asks.                                                                  |
| The space's Run (the Run tab)                | Works (new)          | `run_app` reads its state, port and output, only new lines on request, and stops it. Starting asks you. Tested with the real run manager.                                                                              |
| Stop a process                               | Partly               | The agent's own background shells stop with its tools, the Run with `run_app`. `kill` and `pkill` ask: a sandboxed program can signal any of your processes.                                                           |
| See a long command's output later            | Works                | Background shells keep their output for the session. The Run's output stays with `run_app`.                                                                                                                            |
| Open the app in a browser                    | Partly               | `curl` reads pages. `playwright test` runs with browsers already installed. There's no screenshot tool for the space's own server yet, and `open` asks.                                                                |
| See the editor's Problems                    | Works (new)          | `editor_context` returns the language servers' problems (TypeScript, ESLint) for files in the space, errors first, filtered by severity or file. Mostly open files: for the whole project, `tsc` or the linter.        |
| See what you have open or selected           | Works (new)          | `editor_context` returns open files, the file in front with the cursor or selection and the selected text. Before, only Send selection to AI carried a selection.                                                      |
| Go to definition, find references, rename    | Partly               | The agent reads and searches the code and renames with edits. There's no language-server tool, so a rename across files relies on search.                                                                              |
| VS Code tasks and launch configs             | Partly               | The agent reads `.vscode/tasks.json` and `launch.json` and runs the commands in them (most ask unless they're project scripts). It can't change `.vscode` (managed by Strukt).                                         |
| Debug with breakpoints                       | Not                  | No debugger tool. The agent uses logs and tests.                                                                                                                                                                       |
| git status, diff, log, blame, show           | Works                | Allowed by the guard, read under the sandbox.                                                                                                                                                                          |
| git add and commit, with the project's hooks | Works (fixed)        | Before: a new space had no `.husky/_`, the commit went through and no hook ran. After setup's `prepare` run or Set up hooks: the pre-commit hook ran for the agent's commit under the sandbox. `--no-verify` asks.     |
| git stash                                    | Works                | `stash`, `stash pop`, `apply`, `list`, `show` allowed. `stash drop` and `clear` ask.                                                                                                                                   |
| New branch, switch back                      | Asks                 | Works under the sandbox (ADR 0056). The guard asks for `switch -c`, `checkout -b` and `branch <name>`, since the space's views follow its own branch.                                                                  |
| Rebase, merge, cherry-pick, revert           | Asks                 | All four worked on the space's branch under the sandbox, base branch untouched. The guard asks to start them. `--continue`, `--abort`, `--skip` no longer ask.                                                         |
| git reset                                    | Partly               | Unstaging (`reset -- path`, `reset HEAD`) runs. `reset --soft` or to another commit asks, `--hard` asks.                                                                                                               |
| git fetch, pull                              | Works / Asks         | `git fetch` with a remote name no longer asks (ADR 0051 made it work over ssh). `git pull` asks.                                                                                                                       |
| git push                                     | Works through Strukt | `push_branch` (ADR 0051). Strukt's checks run instead of `pre-push` hooks.                                                                                                                                             |
| git worktrees, tags                          | Not / Asks           | `worktree add` is refused by the sandbox (one space is one worktree). `tag` asks, and the sandbox lets it write.                                                                                                       |
| GitHub reads                                 | Works                | The `github` tool runs read-only gh as you (ADR 0056).                                                                                                                                                                 |
| Open a pull request                          | In progress          | Another branch adds `open_draft_pr`.                                                                                                                                                                                   |
| `.env` from files to copy                    | Works                | Copied into the space with its ports at setup and readable under the sandbox.                                                                                                                                          |
| Install packages                             | Asks                 | `pnpm install`, `pnpm add`, `npm i` work under the sandbox (ADR 0051) after the card. Registry tokens never reach agents: those installs go to you, with a hint.                                                       |
| Databases and project CLIs                   | Asks                 | `psql`, `sqlite3`, `prisma` reach a local database. Each asks unless it is a project script (`pnpm db:migrate` runs).                                                                                                  |
| Docker                                       | Asks                 | Not installed on the test Mac. The socket is reachable (ADR 0056, accepted risk). Every `docker` command asks.                                                                                                         |
| Other languages' test runners                | Asks                 | `pytest`, `cargo test`, `go test`, `make test` ask: they aren't project scripts the guard knows yet.                                                                                                                   |
| Run a file or a one-liner                    | Asks                 | `node scripts/x.js`, `tsx`, `./scripts/x.sh`, `node -e` ask: the guard can't see into them. They run under the sandbox once allowed.                                                                                   |

## Commands that ask in a space

From the guard run. A plain agent session with no allow rules asks for most of these too. These are the ones the owner hit. The space's approval level (ADR 0058) now decides them. `packages/policy/test/levels.test.ts` runs 173 everyday commands (`packages/policy/test/everyday.ts`) at each level, and checks Ask often against the decisions from before levels (`everyday-before-levels.json`).

| Command                                                                         | Before levels | Ask often | Ask for risky (default)                 | Don't ask                      |
| ------------------------------------------------------------------------------- | ------------- | --------- | --------------------------------------- | ------------------------------ |
| `git fetch`, `git fetch origin main --prune`                                    | Runs          | Runs      | Runs                                    | Runs                           |
| `git rebase --continue`, `--abort`, `--skip` (and merge, cherry-pick, revert)   | Runs          | Runs      | Runs                                    | Runs                           |
| `curl http://localhost:3000`, POST to the dev server                            | Runs          | Runs      | Runs                                    | Runs                           |
| `npx vitest run`, `npx tsc --noEmit` with the tool installed                    | Runs          | Runs      | Runs                                    | Runs                           |
| `pnpm install`, `pnpm add`, `npm i`, `yarn add`, `npm ci`                       | Asks          | Asks      | Runs (no other registry, no `-g`)       | Runs                           |
| `git switch -c`, `git checkout -b`, `git branch <new>`, `git checkout <branch>` | Asks          | Asks      | Runs                                    | Runs                           |
| `git rebase <base>`, `git merge`, `git cherry-pick`, `git revert`, `git pull`   | Asks          | Asks      | Runs (rebase: until pushed)             | Runs                           |
| `git reset --soft`, `git reset <commit>`                                        | Asks          | Asks      | Runs until pushed                       | Runs                           |
| `git reset --hard`, `git clean -fdx`, `git branch -D`, `git stash drop`         | Asks          | Asks      | Asks                                    | Runs                           |
| `git tag`                                                                       | Asks          | Asks      | Runs (`-d` asks)                        | Runs                           |
| `node <file>`, `tsx <file>`, `./script.sh`, `bash script.sh` in the space       | Asks          | Asks      | Runs                                    | Runs                           |
| `node -e`, `python3 -c`                                                         | Asks          | Asks      | Asks                                    | Runs                           |
| `pytest`, `python3 -m pytest`, `cargo test`, `go test`, `make <target>`         | Asks          | Asks      | Runs                                    | Runs                           |
| `rm -rf src/legacy`, `rm -r src`                                                | Runs          | Asks      | Asks                                    | Runs                           |
| `rm -rf dist node_modules .turbo`                                               | Runs          | Runs      | Runs                                    | Runs                           |
| `curl` GET to other hosts, `wget`                                               | Asks          | Asks      | Runs                                    | Runs                           |
| `curl -X POST` to other hosts                                                   | Asks          | Asks      | Asks                                    | Runs                           |
| `kill`, `pkill`, `open <url>`, `ssh`                                            | Asks          | Asks      | Asks                                    | Asks                           |
| `docker ps`, `docker logs`, `docker compose ps`                                 | Asks          | Asks      | Runs                                    | Runs                           |
| `docker run`, `docker compose up`, `docker rm`                                  | Asks          | Asks      | Asks                                    | Asks                           |
| `sqlite3 dev.db`, `psql -h localhost`                                           | Asks          | Asks      | Runs                                    | Runs                           |
| `psql` to another host, `prisma migrate`                                        | Asks          | Asks      | Asks                                    | Runs                           |
| `gh …`                                                                          | Asks          | Asks      | Asks (`gh` reads use the `github` tool) | Runs (no token in the sandbox) |

Everything else in the run (file reads and searches, project scripts, local tools, `git status`, `diff`, `log`, `add`, `commit`, `stash`, `restore`, writes in the space) runs at every level.

## What was fixed

| Gap                                   | Fix                                                                                                                 | Files                                                                                                                                                       |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hooks skipped after a clone           | Setup runs the root `prepare` script after a clone, then copies a still missing hooks folder from the main checkout | `packages/git/src/hooks.ts`, `packages/core/src/spaces/create.ts`                                                                                           |
| A missing hooks folder was silent     | The space's details and Setup and health say so, with Set up hooks. The agent is told after a commit                | `packages/core/src/spaces/hooks.ts`, `apps/ui/src/editor/SpacePanel.tsx`, `apps/ui/src/setup/SetupHealth.tsx`, `packages/provider-claude/src/shellHints.ts` |
| The Run was out of the agent's reach  | `run_app` host tool                                                                                                 | `apps/daemon/src/runTool.ts`                                                                                                                                |
| Problems and selection unknown        | `editor_context` host tool, fed by the frame                                                                        | `apps/editor-frame/src/context.ts`, `apps/ui/src/editor/editorContext.ts`, `apps/daemon/src/editorContext.ts`                                               |
| Guard asked for plainly safe commands | fetch, finishing a git operation, curl to this Mac, local npx                                                       | `packages/policy/src/allowlist.ts`                                                                                                                          |

## What's left

| Gap                                          | Recommendation                                                                                                                                                          |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Branches, rebase, merge, installs ask        | Done: approval levels (ADR 0058). Ask for risky runs them.                                                                                                              |
| Other ecosystems' test runners ask           | Read `Makefile` targets, `pyproject.toml`, `Cargo.toml` and `go.mod` as project scripts, so `make test`, `pytest`, `cargo test` and `go test` run like `pnpm test`.     |
| No screenshot of the space's own app         | A `screenshot` host tool on the checks browser (D14), pointed at the space's port, saving to its notes.                                                                 |
| No go to definition or rename across files   | A host tool that runs the editor's own commands (definition, references, rename) through the frame when it is open.                                                     |
| No debugger                                  | Leave to you in the editor for now. Revisit with the language-server tool.                                                                                              |
| `pre-push` hooks don't run for `push_branch` | By design (ADR 0003). Say in the push card that Strukt's checks ran instead of the project's `pre-push`.                                                                |
| Hook managers that never installed           | A project with `lefthook.yml` or `.pre-commit-config.yaml` and no hooks in `.git/hooks` skips them in your own checkout too. Setup and health could say so per project. |
| `prepare` in workspace packages              | Only the root's runs after a clone. Packages whose `prepare` builds something stay as the main checkout left them, which a clone already copied.                        |
