# 0047: Several Claude accounts, each with its own folder and sign-in

Status: accepted on 10 November 2026 (D22.3). Builds on ADR 0020 (Claude through an API key or the Claude CLI you are signed in to). The number is the next free one when this lands. Renumber if another ADR took it.

## Decision

1. **An account is a provider instance.** Besides the main Claude, you can add other Claude accounts in Settings › Connections › Claude accounts, each with a name. Each is an agent provider of its own, `claude:<id>`, shown as "Claude (name)". You pick it like any provider (`ai.provider`), for the app, a project or a space. Usage, limits and the account probe follow the provider id, so they are per account. The list is the `ai.claudeAccounts` setting, changed only through `claudeAccounts.*`.
2. **Its own Claude Code folder.** Each account runs Claude Code with `CLAUDE_CONFIG_DIR` set to `<data folder>/agents/claude/<id>` (mode 0700), where its sessions, settings and caches live. The main account keeps your own folder, as before.
3. **Its own sign-in, never a CLI login.** An account signs in with its own API key (`anthropic.apiKey.<id>`) or its own Connect Claude token (`claude.oauthToken.<id>`), both in the Keychain and handed to Claude Code in its environment. Connect Claude runs `claude setup-token` with the account's folder, so your CLI's own folder and login are untouched, and you approve in the browser while signed in to that account (ADR 0020, point 7). A new folder has no login, so a plan account without its token doesn't start: the chat says to connect it. Strukt still never reads a CLI login and builds no claude.ai sign-in.
4. **Only connected accounts are offered.** An account joins the provider registry once its key or token is saved, and leaves it when removed. Removing deletes its Keychain entries and its folder with its sessions.
5. **The sandbox gives back one account's folder.** Strukt's data folder stays denied to agents (ADR 0003). A session on an account gets its own folder back, with the same files protected as in `~/.claude` (settings, hooks, commands, agents, skills, plugins, CLAUDE.md). Other accounts' folders, the rest of the data folder and your `~/.claude` stay unreadable, and the Keychain service stays shut, since its token is in its environment.
6. **No Take over.** An account's sessions live in its folder, which your terminal's `claude` doesn't sign in to, so its sessions aren't offered to Take over.

## Why

People use more than one Claude account: a work plan and a personal one, or a team key beside their own. Separate folders keep sessions, settings and limits apart, and the sandbox keeps one account's work from reading another's transcripts.

## Limits

- Small calls (titles, handovers) still use the main account.
- A second account is "Works, not tested" until the `claude-cli` release check runs with two accounts.
- Connections in D29.2 will show accounts beside the API key, the CLI login, Bedrock and Vertex.
