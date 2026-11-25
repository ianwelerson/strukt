# 0056: An agent's shell works like your terminal

Status: accepted on 14 November 2026 (A1)

## Context

The owner asked that commands in a space's agent shell work as they do in a normal terminal, so Claude can run them too. A run of everyday commands under the real sandbox profile on a Mac (git, ssh, gh, npm, pnpm, npx, turbo, pip, uv, make, brew) found these failing:

1. `git fetch` and `git ls-remote` over ssh: the provider drops `SSH_AUTH_SOCK` from the agent's environment, so ssh never reached the SSH agent ADR 0051 allowed.
2. ssh commit signing and `ssh -T`: public keys (`~/.ssh/*.pub`) were unreadable with the rest of `~/.ssh`. Files `~/.ssh/config` includes by another name than `config.d/` were unreadable too.
3. `git switch -c`, `git branch` and `git worktree add`: only the space's own branch ref was writable.
4. `gh` in every form: its config and token are out of reach.
5. The engine took only PATH from your login shell. Agents had no locale, no `NVM_DIR` and none of what your profile exports.
6. Failures on things agents never get (a key, a token) gave Claude no hint, so it tried again.

## Decision

1. **Your terminal's variables, without credentials.** The engine reads every variable your login shell exports once, when it starts (the same read that gives it your PATH). Sessions and checks start from them, after dropping names that hold credentials (TOKEN, SECRET, PASSWORD, KEY, AUTH, CREDENTIAL, DSN, WEBHOOK and the like), values shaped like tokens or URLs with a password, one window's variables (PWD, TERM, TERM_SESSION_ID) and Strukt's, Electron's and the editor's own. `GIT_TERMINAL_PROMPT=0` makes a remote that wants a password fail at once.
2. **Your SSH agent, really.** Sessions get `SSH_AUTH_SOCK`: your shell's, else the engine's. With `sshAgent: false` the profile also denies that socket and launchd's sockets in `/private/var/run` as well as `/private/tmp`. Checks get no SSH agent.
3. **ssh reads what isn't secret.** Public keys (`~/.ssh/*.pub`), `allowed_signers` and the files `~/.ssh/config` includes from `~/.ssh` are readable. An included file that starts like a private key never is. A symlink to a key stays denied: the sandbox checks the file it points to.
4. **New branches.** The profile lists the branches there are when a session starts (loose and packed) and denies writing those refs. Everything else under `refs/heads` is writable, so the agent can make, switch to and delete its own branches. When a branch name can't be written as a rule, only the space's own branch is writable, as before. Worktrees, git config, hooks, `HEAD`, `index` and `packed-refs` of the repository stay read-only.
5. **gh through a tool.** gh's token would be readable by anything in the sandbox, so gh gets no sign-in there. Spaces get a `github` host tool that runs gh as you, outside the sandbox, in the space's folder, for commands that only read: `pr view|list|diff|checks|status`, `issue view|list|status`, `run view|list`, `workflow view|list`, `repo view`, `release view|list`, `label list`, `search`, `auth status`, and `api` with GET on a REST path. `--web`, `--watch`, `--show-token`, fields and `--input` are never passed on. Anything else is refused with what to do.
6. **Hints to the agent.** A Bash result in a sandboxed Claude session that shows a blocked path or a missing key, token or prompt comes back with one line on what to do instead: ask you to run `ssh-add`, use the `github` tool, ask you to run a token install in the space terminal, make a new branch, ask for another space. The timeline keeps its own line for you.

## What stays as it was

- `git push` goes through `push_branch` (ADR 0051). The guard refuses every raw push.
- Private keys, cloud credentials, `~/.npmrc` with a token, `~/.config/gh`, the Keychain, Strukt's data folder and other spaces stay out of reach.
- Registry tokens never enter the sandbox. A copy of a token, in a file or a variable, is readable by the agent and so ends up in a transcript.
- `git worktree add` is refused: one space is one worktree.
- Installing software (`brew install`, `npx playwright install`) writes outside the space. Claude is told to ask you.

## Consequences

- A branch made after a session started (by you, or for a new space) isn't on that session's list, so its agent could move it until the next session. The base and the other spaces' branches are on the list.
- A variable with a credential under a name the rules don't know reaches agents, as it would any program you run. Name such variables with TOKEN, SECRET or KEY.
- The `github` tool reads anything your gh login can read. That is what you could ask the agent to read in your own terminal.
- Accepted risk, as before this change: the Docker socket is reachable, and a container can mount your home folder. Docker commands still need your approval in the guard, but a program the agent wrote could talk to the socket.
