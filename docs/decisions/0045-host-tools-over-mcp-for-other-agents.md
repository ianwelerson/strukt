# 0045: Strukt's tools, state and skills for other agents

Status: accepted on 10 November 2026 (D23). Builds on ADR 0011 (Home's tools by tier), ADR 0003 (the agent sandbox) and ADR 0034 (experimental integrations).

## Context

Claude runs Strukt's host tools in process: Home's tools made from the router and a space's own tools. Other agents (Codex, Agent Client Protocol agents and more) run as separate programs and take tools only as MCP servers they start or reach. They also keep state of their own (config, hooks, rules, skills) and read skills from their own folders. Every later agent delivery needs the same ground, so it is built once.

## Decision

1. **One MCP endpoint per session.** A provider whose agent runs tools over MCP serves the session's host tools with `serveSessionHostTools` (`@strukt/providers/host-endpoint`) and closes it with the session. It is MCP over HTTP (stateless, JSON answers) on a unix socket in a folder of the session's own under the temp folder (0700, socket 0600), not Strukt's data folder, which the sandbox closes to sockets. Localhost only when the agent can't reach a socket.
2. **A bearer token per session, in the engine's memory only.** 32 random bytes, compared by hash in constant time. It reaches the agent in its MCP config over stdin or a pipe, never on a command line or in a file. A request without it, or with another session's, gets a 401 and the event `ai.host_tools_rejected`.
3. **The same checks as Claude's in-process tools.** Each call goes through the session's tool requirement as `mcp__strukt__<tool>`, so the tier rules of ADR 0011 hold and `ask` makes the same approval card. Closing the session aborts calls waiting on a card.
4. **A stdio shim for agents that take only stdio servers.** A small file with Node builtins only, shipped as `runtime/dist/mcp-shim.mjs` and run with Strukt's own Node. It gets the socket and token from the environment its config set, drops the token once read and never prints it.
5. **Space tools for agents without their own.** An agent whose questions, approvals, phases and to-dos don't reach Strukt by themselves sets `capabilities.spaceTools`. Its space sessions also get `ask_user`, `request_approval`, `add_todo`, `set_phase`, `report_blocked` and `wait_for_memory`, beside `message_space` and the rest. Claude doesn't set it.
6. **Each agent names its state folder and its skills target in its manifest.** `agentState` is protected in the sandbox by one helper (`agentStateFor`); the agent turns its own sandbox off when it runs under Strukt's. `skills` names a folder (installed to by the Skills CLI's agent id, or linked by Strukt) and whether it takes extra roots at session start. Installs go to every agent's target, Claude's folder first, and the Skills screen shows which agents get each skill.
7. **One function for gaps.** `agentGaps` turns capabilities into the lines cards, confirms and pickers show; `pickerNote` adds why an agent can't run in a place.

## Why

- A socket in the session's folder plus a per-session token means only that session's agent reaches its tools, and nothing is left behind when it ends.
- Going through the same requirement keeps Home's promise (it starts or steers work only after asking) whatever agent runs it.
- A shim with no dependencies is small to ship and to read, and the agent can't pass it anything Strukt didn't give it.
- Naming state and skills in the manifest keeps a new agent's provider the only place that knows its folders.

## Consequences

- An agent provider that runs Strukt's tools over MCP must close the endpoint with its session.
- The token is in the shim's environment while it runs, readable by your own user's processes, the same as the MCP config secrets other servers get.
- Proven with fakes only (Verified with mocks) until the first real agent (D24 or D25) uses it.
