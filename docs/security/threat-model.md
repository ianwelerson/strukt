# Threat model

What Strukt protects, from whom, and where each boundary is enforced. Written for the 1.0 security review (plan step D19.4). The findings of that review are in [review-2026-11.md](review-2026-11.md). Update this file when a boundary moves.

## The system

Strukt runs entirely on one Mac, as the logged-in user. There are no accounts, no servers of its own and no telemetry.

| Part                   | Runs as                                                                                    | Talks to                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| App (`apps/desktop`)   | Electron main process, plus a sandboxed renderer (`apps/ui`)                               | The daemon over its Unix socket. The renderer only through the preload bridge               |
| Editor frames          | One `strukt-editor://<space>` iframe per warm space (VS Code workbench)                    | The window by `postMessage`. The editor server (REH) on `127.0.0.1` with a connection token |
| Daemon (`apps/daemon`) | The engine helper (`Strukt Engine.app`, pinned Node, ADR 0024), detached, one per data dir | SQLite, git, the Keychain (`security`), providers over HTTPS, MCP servers, agents, the REH  |
| CLI and TUI            | The engine helper (or your Node from the sources), in your terminal                        | The daemon socket with the token from `daemon.json`                                         |
| Agents                 | The agent program (Claude Code through the Agent SDK) under `sandbox-exec`                 | Its model API. Strukt's tools through the SDK. The space's files                            |
| Local checks           | `/bin/sh -c <command>` under the same sandbox profile as the agent                         | The space's files                                                                           |
| MCP servers            | The command you confirmed (stdio) or a remote URL (HTTP/SSE)                               | Agents through the SDK. The daemon for dashboards                                           |
| Editor server (REH)    | VSCodium REH, unsandboxed, started by the daemon                                           | Editor frames. Your shell in its terminals. Extensions from Open VSX                        |

## What is protected

1. **Your credentials:** the Anthropic key, GitHub and Linear tokens, MCP secrets and OAuth tokens (all in the login Keychain, under the `Strukt` service for the default data folder and `Strukt (<hash of the folder>)` for any other), SSH keys and agents, cloud credentials.
2. **Strukt's data folder** (`STRUKT_HOME`): the database, the daemon token and socket, the editor server token, logs, Home memory, app dashboards.
3. **Your repositories outside the space**: the main checkout, other spaces, protected branches (environment bases, `main`, `release*`, …), git config and hooks.
4. **Actions that are always yours:** merging, marking ready, approving, posting reviews, publishing or deleting in a CMS, sending to production, logins and anything that costs money.
5. **The rest of the Mac:** files outside the space, other apps' settings, launch agents, the shell's startup files.

## Who might attack, and how

| Actor                                                                                   | Trust                                                                                     | Typical path                                                                           |
| --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| **A space's agent** (prompt-injected or mistaken)                                       | Low. It runs code you didn't review.                                                      | Bash and file tools. Files it leaves in the space that something else runs later       |
| **Content the AI reads**: tickets, PR comments, web pages, MCP tool results, repo files | Untrusted text                                                                            | Prompt injection into Home, the project chat or a space agent                          |
| **A repository you add** (cloned, a teammate's push)                                    | Untrusted files                                                                           | `.strukt/` config, `.strukt/mcp.json`, symlinks, workflow YAML, `package.json` scripts |
| **An MCP server** you confirmed                                                         | Trusted to be what you confirmed. Its tool results are untrusted text                     | Tool annotations (read-only claims), tool output                                       |
| **Web content in the app**: dashboard links, markdown, extension pages                  | Untrusted                                                                                 | Navigation, `window.open`, `postMessage`                                               |
| **Another local user**                                                                  | None                                                                                      | The daemon socket, the data folder, the REH port                                       |
| **Another process of your user**                                                        | Same OS authority as you. Out of scope except where Strukt makes it easier (noted below). | `security`, the engine helper as Node                                                  |
| **The supply chain**: npm packages, the REH tarball, Open VSX, updates                  | Pinned and checked where possible                                                         | Install scripts, a compromised update                                                  |

## Boundaries and where they are enforced

### Agent to Mac: the OS sandbox and the guard

- **OS sandbox** (`packages/policy/src/sandbox.ts`, ADR 0003): the hard limit. Writes only to the space, temp folders, reference copies, the agent's own state, Strukt's tool caches (package-manager and build caches pointed there by their variables, plus an npmrc copy without credentials: [tool-caches.md](tool-caches.md)) and the space's git objects and branch. Strukt's data folder, SSH keys, cloud credentials and Keychain files are neither readable nor writable. The Keychain service, SSH agents and the daemon socket can't be reached. Agent settings and hooks, `.mcp.json`, `.strukt/rules`, `.vscode/` and `*.code-workspace` are read-only wherever they are, and so are the space's own `.git` pointer and its `.claude` and `.strukt` folders (they can't be moved, replaced or removed: a renamed parent folder would swap every sealed file in it, and a `.git` pointing elsewhere would pick the git config Strukt's own git reads). A session on your main Claude account runs with a Claude Code folder of its own for its space (`CLAUDE_CONFIG_DIR`, ADR 0075), like every other account, so your `~/.claude` and `~/.claude.json` are neither readable nor writable. Without the sandbox, the keys of `~/.claude.json` that run programs or trust folders are put back after each turn.
- **Guard** (`packages/policy/src/guard.ts`, `allowlist.ts`, `rules.ts`): every tool call. Allowlisted commands run. Anything else is an approval card. Refusals (merges, raw pushes, protected branches, tampering, secrets, obfuscation, real-data requests, read-only modes) are denied with a reason. The corpus in `packages/policy/test/corpus.ts` and `audit-corpus.ts` pins these decisions.
- **Pushes** go through Strukt (`spaces.push`), which checks the target and that local checks passed on that exact commit.
- **Environment:** agents never inherit host, tracker, registry or cloud-switch credentials (`AUTH_VARS` in `packages/provider-claude/src/provider.ts`). They get only the key Strukt sets.
- **MCP secrets:** a session's MCP servers, with their secret headers and env values, reach Claude Code on a pipe (fd 3, `--mcp-config /dev/fd/3`), never in its arguments, its environment or a file (`agentSpawn` in `packages/provider-claude/src/provider.ts`). Claude Code reads the pipe once at start, before any tool runs, and it is empty after. This covers every session: spaces, Home, the project chat, reviews and AI checks. `packages/provider-claude/test/argv.test.ts` runs the real SDK and spawn with a fake `claude` and checks no secret is in its argv (F-SEC-1, 2026-11 product review).
- **Checks** the daemon runs for a space (`packages/verify/src/local-ci.ts`) run the agent's code, so they get the same sandbox profile (without agent state) and the same environment scrub (`apps/daemon/src/sandbox.ts#checksSandbox`).
- **Setup on a branch an agent may have committed to** (a restored, retried, stacked or reopened branch with commits the base doesn't have) runs like the checks: sandboxed and without credentials (`fromAgent` in `packages/core/src/spaces/create.ts`, `spaceSetup` in `apps/daemon/src/spaces.ts`). A new space's setup on your base runs your confirmed command as before.
- **Files the daemon writes for an agent** never go through a link: AI-change Revert and its Undo (`packages/core/src/ai/changes.ts`) and ACP file requests (`openChecked` in `packages/provider-acp/src/client.ts`, which binds the open to the checked file).
- **Keychain:** no session reaches the Keychain service, in any sign-in mode: a space signs in with the Connect Claude token in its environment (ADR 0020).

**A repository's own settings** never lower a safety control on their own: its `.strukt/project.json` approval level counts up to yours, above it only when you chose that level for the project on this Mac, and its real-data request rules add to yours (`fromRepoFile` in `packages/core/src/settings.ts`). Its editor layer can't set Strukt-managed settings, program or shell paths, or keybindings that install, run tasks, type into terminals or push (`fromRepo` in `packages/editor/src/layers.ts`). A PR checkout in Code Review loads none of the PR's agent settings, hooks or commands, and its sessions get no SSH agent. The Skills CLI runs from Strukt's own folder (`pinnedRunner` in `packages/skills/src/cli.ts`), so a repo's `node_modules` or `.npmrc` never picks what runs.

**Residual risk (accepted):** code the agent writes runs unsandboxed whenever _you_ run it: your terminal, Run, and the editor server's extensions that execute project files (an ESLint or Prettier config, a TypeScript plugin, a test explorer). Workspace trust is off in the editor (`apps/editor-frame/src/boot.ts`), so the editor treats every space as trusted. The automatic paths (`.vscode` tasks that run when a folder opens, `git.path` and other settings with program paths) are closed by the sandbox. Reviewing what an agent changed before you run it is still on you. A sandboxed extension host is a follow-up.

### Daemon files and processes the agent can influence

- The daemon never follows a symlink inside `.strukt/` (in a repo's main checkout or a space): `linkFree` in `packages/shared/src/struktFolder.ts`, the space notes reader and attachments.
- Space creation refuses symlinks on every path it writes (`assertNoSymlinks`, `writeFileSafely` in `packages/core/src/spaces/files.ts`).
- Strukt's own git runs with hooks and fsmonitor off and no inherited `GIT_*` variables (`packages/git/src/run.ts`). Arguments are passed as a list after `--`, and branch names are checked with `git check-ref-format` and never start with `-`.

### AI with cards: Home, the project chat, Decide for me

- Home's and the project chat's tools come from the router's meta (`packages/home/src/tools.ts`): `read` runs, `confirm` only makes a card (the procedure runs only from `home.confirm` with the stored input), `never` is left out. This is enforced in the daemon, not the window. No mutation is tier `read` (checked in `packages/api`).
- A space agent's only Strukt tool is `message_space`, which proposes a message you approve.
- MCP tools other than Strukt's own ask first. No server can take Strukt's own name (`RESERVED_SERVER_IDS` in `packages/provider-mcp/src/config.ts`).
- Dashboard refresh and sampling call only tools marked `readOnlyHint: true` and not `destructiveHint`, after you approved the exact call (`packages/core/src/dashboards/engine.ts`).
- Decide for me answers only questions with a recommendation and never ones about publishing, deleting, merging, logins, secrets or money (`autoMayAnswer` in `packages/core/src/inbox.ts`). Approvals, logins, to-dos and confirmations are never auto-answered. This is a soft control over the agent's own words. The hard limits are the guard and the sandbox, which an answer can't change.

**Residual risk (accepted):** prompt injection can still make an agent propose a harmful card, or send what it can read (the space's files) out through web tools, which are allowed. Cards show the exact call and input. The user is the check.

### Repository content

- A repo's `.strukt/workflows/<id>.yaml` sets only that project's own workflow. Ids are unique per project (`workflows_scope_id`), a space resolves an id in its own project, then app-wide, then built-in, and a file named like a built-in workflow is skipped (`packages/core/src/workflows/engine.ts`).
- `.strukt/mcp.json` servers run only after you confirm the exact command, arguments, environment names and values, URL and headers on this Mac. The confirm carries the hash of the entry you saw. An entry that changed since is refused (`confirmFromRepo` in `packages/provider-mcp/src/host.ts`), and a later change waits for you again. A repo's own `.mcp.json` never starts a server.
- Files in `.strukt/` that hold usage, costs, tokens or secrets are refused for commits.

### The app and the editor frames

- Windows: `sandbox`, `contextIsolation`, no Node integration, `webSecurity` on, a strict CSP (no inline or eval script in production), every permission denied except clipboard for editor frames (`apps/desktop/src/security.ts`).
- Navigation: only the app's own page (its exact file, or the dev server's origin). Sub-frames only `strukt-editor://`. `window.open` opens only http and https links with a host and no credentials, in your browser (`safeLink`).
- The preload bridge exposes fixed channels. The main process checks the sender is an app window and every write's input shape (`apps/desktop/src/engine.ts`) before it reaches the daemon. The daemon token never reaches the renderer.
- Editor frames: each space has its own origin. The frame only accepts messages from its parent. The window only accepts messages from the frame's own origin and answers to it. The connection token is posted to the frame's origin, never put in its URL or an attribute. Host commands are a fixed list. `vscode.open` takes only a path inside the space. The extension channel checks each method's exact params and adds the frame's own space id.
- The `strukt-editor://` handler serves only files inside the built frame folder.

### Local users and the daemon

- The data folder is `0700`. `daemon.json` (token) and the lock are `0600`. The socket is created under `umask 0177` and then `chmod 0600`. Every HTTP request and WebSocket upgrade needs the per-start token (compared in constant time). Node can't read a Unix socket's peer credentials, so the socket's mode and the token are the check.
- The REH listens on `127.0.0.1` and needs its connection token, kept in the data folder.

### Secrets

- In the login Keychain only, written by the daemon through `security -i` with the value on stdin (never as an argument). Names follow a fixed pattern. Values are checked before they are quoted.
- One Keychain service per data folder (`keychainServiceFor` in `packages/shared/src/secretStore.ts`): `Strukt` for the default folder, `Strukt (<hash>)` for any other `STRUKT_HOME`, so a test home, a perf run or a dev preview never reads or replaces the real items. `STRUKT_SECRETS=memory` keeps secrets in memory only. `strukt status` names the store, and a CLI command that starts an engine says which data folder and store it uses (F-SEC-2).
- Secret values are never a process argument: not for `security`, not for the agent (above). A stdio MCP server gets its secrets in its own environment, which it needs to read them.
- Logs redact secret keys at any depth and secret-looking values in text (`packages/shared/src/log.ts`), and links lose their query strings.
- `.strukt/` and exports name secrets, never hold them.

**Residual risk (accepted):** Keychain items written by `security` trust that tool, so any process of your user can read Strukt's items with `security find-generic-password`. Same-user processes are outside this model. Agents and checks can't reach the Keychain service. A stdio MCP server's environment holds its secrets while it runs, and the agent's own tools run as the same user. A session's MCP servers start in the space's folder with the session's environment, so the space's `.npmrc` and `node_modules` can steer an `npx` server: that stays inside the same sandbox. A space's own Claude folder is the agent's to write: a server or trust it plants there reaches only that space's later sessions, which run in the same sandbox. Before this fix, MCP secrets were in the agent's argv: a token used then may have been seen, so the user guide asks you to sign in again.

### Today: calendar sources, messages and meeting notes (ADR 0076)

Today reads more personal data than anything else in Strukt, and brings outside text (event descriptions, notes, messages, ticket text, check logs) to places an agent can act.

- **Calendar addresses** hold a private token. They live in the Keychain (for the plugins, their host's encrypted secrets), are read only when a sync needs them, and never appear in the database, events, logs, diagnostics, settings or `.strukt/`. The command line asks for one without echo. Errors name the host only.
- **A hostile calendar server** gets 5 MB, 15 s and two redirects to the same host. The outbound guard checks the address and every redirect and pins the connection to the address it checked. Recurrence expands only inside the asked range, at most 1,000 occurrences, and the parser scans lines by hand. A fuzz test runs it over 10,000 mutated files.
- **Meeting links** open only as https to a known meeting host, or a meeting app's own scheme on a short list, and only from a click.
- **Starts** happen only for entries of a plan you approved, through the queue's own `not_before`, with the governor still deciding. Approve is a `confirm` procedure.
- **Nothing posts on your behalf.** Tickets from notes, replies and the standup go out only on your click. Offline they wait in the Outbox, where each item is claimed once.
- **Outside text is data.** Notes, messages and logs reach drafts, briefs and prompts only quoted, with a line that says they are data. An AI polish of the standup is kept only when it adds no ticket or PR number.
- **Shortcuts** run only when their name is in `shortcuts list`, with `execFile` arguments.
- **Calendar permission** is read only, asked when you turn on the Mac's calendars and never at launch, from the app's main process. The engine has none.
- **Messages** come from the services you connected and stay 7 days on this Mac. Sending needs the Outbox and your Send.
- **Data in the event log** is ids and counts, never event titles, attendee addresses, notes or message text. A meeting alert's notification names no meeting.

### Packaging and updates

- Fuses: cookie encryption on. `NODE_OPTIONS` and inspect arguments off (inspect only in the e2e build). Embedded ASAR integrity and load-from-ASAR only.
- **RunAsNode is off** (ADR 0024). The daemon, the CLI and the TUI run with the engine helper, `Contents/Frameworks/Strukt Engine.app`: the official Node runtime, pinned by version and sha256, with its own bundle id. No other process can start the Strukt binary as a script runner under its signature and its privacy grants (Screen Recording). The helper is a Node runtime too, but its identity has no privacy grants, and `ensureDaemon` and the launcher keep `NODE_OPTIONS` from it. A build made with `STRUKT_ENGINE_HELPER=off` keeps the fuse on and runs the engine as the app binary, as 1.0 did.
- When signed, the helper gets the hardened runtime with JIT only (`build/entitlements.engine.plist`), with library validation on.
- Updates come from `https://downloads.strukt.app` (a feed per channel and Mac type on R2, ADR 0022). The app only follows a feed to a newer version, and only over https. Signed builds install with Squirrel.Mac, which requires the same Developer ID signature as the running app.
- **Unsigned test builds install updates themselves (ADR 0025).** The ZIP must come from the feed's origin (redirects to other hosts refused, size capped) and match the SHA-256 in the feed, which the release upload computed from the files checked against `SHA256SUMS.txt`. The app inside must be one `Strukt.app` with the same bundle id and the offered version, pass `codesign --verify --deep --strict` (an ad hoc seal) and have no symlink out of the bundle. The swap renames bundles and puts the old one back on any failure. A local `http://127.0.0.1` feed works only in an unsigned build packaged for it, and release checks refuse such a build.
- **Residual risk (accepted for test builds):** the checksum served over HTTPS from Strukt's own domain is the only evidence. Anyone with write access to the R2 bucket, the rights to publish a release, or control of the Worker, the domain's DNS or its TLS could ship an update to every unsigned build. Testers already trust the same site and release when they install a build by hand. Signed builds keep Apple's check.
- The downloads Worker keeps daily totals per version, Mac type, kind, country and referring site. It stores no IP address or user agent. Its stats page is behind Cloudflare Access, and the Worker checks the Access token itself.
- Extensions come from Open VSX only.

## Out of scope

- Malware already running as your user, and physical access.
- A compromised Anthropic, GitHub, Linear or MCP service.
- Bugs in macOS's sandbox or in Electron.
