# 0049: Agents through the Agent Client Protocol

Status: accepted on 10 November 2026 (D26.1 to D26.6, D27.10). Builds on ADR 0034 (experimental integrations), ADR 0045 (Strukt's tools for other agents) and ADR 0003 (the agent sandbox).

## Context

Many coding agents speak the Agent Client Protocol (ACP): JSON-RPC over the agent's stdin and stdout, where the editor is the client. One provider for the protocol makes each new agent a profile (its command, state folder, skills target and gaps), a licence check and a replay, instead of a provider of its own.

## Decision

1. **One generic provider on the official SDK.** `@strukt/provider-acp` uses `@agentclientprotocol/sdk` 2.0.2 (Apache-2.0, released 23 October 2026, pinned exactly). It imports the SDK's `unstable` entry, the only one whose `session/prompt` answer carries token counts. Strukt uses only stable methods from it, plus `session/fork` when an agent says it has it. Each session starts the agent's program, calls `initialize` (protocol version 1, refused otherwise with the agent's version named), `authenticate` with the profile's method when the agent lists it, then `session/new`, `session/resume` or `session/load` (whose replayed history is not shown again), and maps `session/prompt` turns to Strukt's events. Stop sends `session/cancel` and waits 10 seconds before it stops the agent.
2. **Models and effort through config options.** Version 2 of the SDK has no `set_model`: an agent lists its models as a config option of the `model` category and its effort as `thought_level`. Strukt sets them with `session/set_config_option`, and falls back to `session/set_model` only for an agent that lists models the older way. The first model is always "the agent's default". Models are learned from the agent's sessions, never written in the code.
3. **Modes.** The agent's modes are sorted into Strukt's by their ids and names: read-only (`plan`, `read-only`), ask (`default`, manual), auto (`acceptEdits`, `auto`) and unrestricted (`bypassPermissions`, `yolo`, full access). A session runs in a mode that asks, or in the read-only one when Strukt wants read-only. Strukt never picks an unrestricted mode, and an agent with only such modes doesn't start.
4. **Permissions through the tool requirement.** `session/request_permission` is checked by the session's `ToolPermit` under the guard's own tool names (`Bash` for execute, `Read`, `Edit`, `Grep`, `WebFetch`), so the same rules and approval cards apply. Strukt answers with an "allow once" or "reject once" option, never "always". Stopping a turn answers waiting requests as cancelled. A read-only session never switches mode.
5. **Strukt as the client.** Strukt offers `fs/read_text_file`, `fs/write_text_file` and the `terminal/*` methods. Each read, write and command passes the requirement first. Commands run under the session's Seatbelt profile, each in a process group of its own that is stopped on kill, release or the session's end, with the engine's environment minus its secrets. A command you just allowed on a permission card doesn't ask again when the agent runs it. An agent may still run commands itself (inside the sandbox): every ACP agent's card says "May run commands itself, not through Strukt" unless its profile says otherwise (`AgentCapabilities.ownCommands`).
6. **MCP and Strukt's tools.** Your MCP servers go in `mcpServers` with their secrets read at start, HTTP and SSE ones only when the agent says it takes them. Strukt's own tools go in as the stdio shim of ADR 0045. The endpoint's token travels only inside the protocol on stdin, never in arguments or a file.
7. **Keys.** A profile names Keychain entries by variable (`secretEnv`). They are read at start and put only in the agent's environment. The engine's own secrets (any variable named like a key, token, secret or password) never reach an agent or a command it runs.
8. **Local ACP commands.** An agent you installed is added in Settings › Connections › Experimental integrations with its program, arguments, a name, its state folder and an optional key. Adding one asks first, refuses a program that isn't there and a state folder that would hold your home folder. It is kept in `experimental.acpAgents` (only its own procedures change it, `settings set` can't), its key in the Keychain as `acp.<id>.key`. It starts off and turns on like any experimental integration. Check starts it under the sandbox and reads `initialize`, with no tokens.
9. **The Claude ACP agent is a check, not an agent.** Claude Code's ACP adapter (`@agentclientprotocol/claude-agent-acp`, Apache-2.0, checked at 0.108.0) runs only in the `claude-acp` release check and its replay: it checks the generic provider against an agent Strukt knows well. It is never registered or offered in place of the native Claude provider.

## Why

- The official SDK keeps the protocol's types out of Strukt's code (decision: no copied schemas) and follows the protocol as it changes.
- Mapping permissions and the client methods onto the requirement keeps one guard and one set of cards for every agent.
- Agents differ most in their modes and sign-ins. Sorting modes by name and naming sign-ins in a profile keeps the provider generic.

## Consequences

- Usage is estimated for an agent that reports no token counts (four characters a token). Context size comes from the agent's usage updates when it sends them.
- An agent that runs commands itself is only as contained as the sandbox and its own permission requests. Its card says so.
- Proven with a fake ACP agent and a replay (Verified with mocks). The real adapter ran on 10 November 2026 without a sign-in: initialize and a session, no prompt.
