# @strukt/policy

The agent guard ([ADR 0003](../../docs/decisions/0003-agent-guard-allowlist-and-sandbox.md)).

The guard is the first line, the OS sandbox the second; neither is meant to stand alone. Every Claude session runs the guard in a `PreToolUse` hook (with `ask` going to an approval card through `canUseTool`) and runs under the sandbox. Pushes go through Strukt (`spaces.push`). Providers without a hook can't be guarded; the session manager reports it.

## How a command is decided

`guardBash(script, ctx)` and `guardTool(tool, input, ctx)` return `allow`, `ask` or `deny`:

1. **Parse.** tree-sitter-bash finds every simple command: pipes, lists, subshells, `$(…)`, heredocs, functions, `bash -c`, `eval`, and the program behind launchers (`env`, `command`, `exec`, `nohup`, `timeout`, `nice`, `xargs`, `find -exec`, `sudo`…). Words keep their quoting, so brace expansion is expanded and globs stay globs. `$HOME` reads as `~` unless the script changes HOME. A parse error, a runtime-built program name or code a shell gets from a runtime string is `deny`.
2. **Refusal rules** (`rules.ts`) explain what is never allowed: merges and marking ready, protected and wildcard pushes, renaming the branch, writes outside the space, tampering with agent settings, Strukt's state or `STRUKT_*` markers, secrets, git config that runs programs, code piped into a shell, encoded payloads. Paths are resolved against every folder the script may `cd` to and through realpath, case-insensitively.
3. **Raw pushes** (`git push`, `send-pack`, `http-push`, `subtree push`) are always `deny`: the agent asks Strukt to push its branch.
4. **Allowlist** (`allowlist.ts`): every simple command must be a known program with arguments its rule accepts. Read-only tools, the project's own scripts (`projectScripts(root)` reads package.json and turbo.json), local dev tools, git reads and local commits, and file writers whose destinations are all inside the space, temp folders or reference copies. Anything else, or anything with a word only known at runtime, is `ask`.

Deny wins over allow. Nothing unresolved is ever a silent allow.

## Modes

| Mode       | What runs without asking                                                               |
| ---------- | -------------------------------------------------------------------------------------- |
| `space`    | Reads, project scripts, local commits and writes inside the space; anything else asks. |
| `planning` | Read-only, except the space notes (`notesDir`).                                        |
| `ask`      | Read-only.                                                                             |
| `review`   | Read-only in the review checkout.                                                      |
| `home`     | Read-only; Home acts through Strukt tools.                                             |

In read-only modes anything that writes or runs code is `deny` (`read-only-mode`), not `ask`.

## Tests

`test/audit-corpus.ts` holds every bypass the 2026-11 audit found, by finding id; each must now be `ask` or `deny`. `test/guard.test.ts` also pins what must keep running without asking.

## OS sandbox

`sandboxProfile(options)` builds a Seatbelt profile (SBPL) for `sandbox-exec`. The daemon gives every agent session one (`apps/daemon/src/sandbox.ts`), and the Claude provider starts Claude Code under it through the Agent SDK's `spawnClaudeCodeProcess`, so every tool the agent runs inherits it.

- Writes only to the space, temp folders, reference copies and the agent's own state (`~/.claude`, minus its settings, hooks, commands, agents, skills and plugins).
- In the repository's git folder: objects, logs, the space's own branch and new branches. Never `config`, `hooks`, the branches there were when the session started (`branchesOf`), the main checkout or other worktrees.
- `.claude/settings*.json`, `.claude/hooks`, `.mcp.json` and `.strukt/rules` are read-only everywhere.
- No reading or writing Strukt's data folder, `~/.ssh` (except `known_hosts`, `config`, the files it includes, `allowed_signers` and public keys), cloud credentials (`~/.aws`, `~/.config/gcloud`, `~/.azure`, `~/.kube`, `~/.config/gh`, `~/.netrc`, `~/.git-credentials`, `~/.npmrc`, `~/.docker/config.json`, `~/.gnupg`) or Keychain files. Bedrock and Vertex sessions may read their own cloud sign-in.
- No connecting to Strukt's socket or the Keychain service (stored passwords and tokens). SSH agents are reachable unless a session turns them off (`sshAgent: false`). The provider drops inherited code-host tokens. The daemon gives the session your SSH agent's socket and your login shell's variables without credentials (`agentShellEnv`, ADR 0056).
- gh reads go through the daemon's `github` host tool, which runs only what `githubReadOnly` allows.

Seatbelt sees the real path (symlinks followed, the volume's letter case), and the last matching rule wins. `test/sandbox.test.ts` runs real commands under the profile and proves each denial (macOS only). Network access is not restricted: the agent needs its API, and code hosts are kept out by credentials, not by address. Turn the sandbox off with `STRUKT_AGENT_SANDBOX=0` (for debugging only).
