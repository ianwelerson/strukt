# 0003: The agent guard is an allowlist plus an OS sandbox

Status: accepted on 5 November 2026

## Decision

The policy guard (D7) stops trying to recognize every dangerous bash command. Instead:

1. **The OS enforces the hard limits.** Each agent process runs under a macOS sandbox profile (`sandbox-exec`) that allows writes only to the space, temp folders and the space's reference copies, and denies Strukt's state folder, the Keychain files, SSH keys and cloud credentials. Network access to code hosts goes through Strukt's own provider calls, not the agent's tools.
2. **Bash commands are allowlisted.** A command runs without asking only when every simple command in it is on an allowlist of known programs with known-safe arguments (read-only tools, the project's own scripts, git subcommands that can't move refs on the host). Anything else becomes an approval card, not a silent allow.
3. **Git pushes go through Strukt.** The agent asks Strukt to push its own branch; Strukt checks the target and that local checks passed on the exact commit, then pushes with a hardened git config. Agents never get a raw `git push` that reaches the host.
4. **The parser stays.** tree-sitter-bash still finds every simple command, so the allowlist sees launchers (`env`, `xargs`, `find -exec`), substitutions, heredocs and `bash -c` code. Anything it can't resolve is treated as not allowlisted.

## Why

The security audit (`docs/security/audit-2026-11/`) found 15 medium ways around the denylist guard: launchers that hide the real program, git aliases and abbreviated flags, wildcard refspecs, implicit push targets, code piped into a shell, brace expansion, writers the rules didn't model, `cd` and symlinks. Each can be patched, but a denylist over bash will always miss forms. An allowlist fails closed, and an OS sandbox holds even when the parser is wrong.

## Consequences

- D7.2 is rebuilt around the allowlist and the sandbox profile; the current rules stay as a second line that explains refusals.
- D7 gains a step for the sandbox profile and its tests, and one for Strukt-mediated pushes.
- The two-step paths the audit deferred (scripts the agent writes and then runs, git config that runs programs like `core.hooksPath` and `core.sshCommand`) are covered by the sandbox and by running Strukt's own git with a hardened config.
