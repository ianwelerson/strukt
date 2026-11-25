# 0061: Agents can reach MCP tools through code in a sandbox

Status: accepted on 17 November 2026, experimental. Builds on ADR 0006 (Strukt is the MCP host), ADR 0011 (Home's tools by tier), ADR 0015 (which servers a session gets) and ADR 0033 (local diagnostics).

## Context

An agent sees every tool of every server it gets, with each tool's schema, before it does anything. A few servers with many tools cost a lot of context. Each tool call is also one model turn: listing items, picking some and reading each of them takes several turns, and every answer lands in the transcript whole.

## Decision

1. **One setting, `ai.codeMode`, off by default.** `chats`: Home and project chats. `all`: spaces too. A session that has no MCP servers is unchanged. A provider that can't run Strukt's host tools keeps its servers as before.
2. **One host tool, `run_code`, in place of the servers.** The session gets no `mcpServers`. Its instructions list each server and its tools' names, not their schemas. The agent writes the body of an async JavaScript function. Each server is a namespace and each tool an async function (`await linear.list_issues({ team: 'core' })`) that gives back the tool's structured result, its JSON or its text. `strukt.describe('server.tool')` gives a tool's input and output as TypeScript types, and `strukt.search('words')` finds tools. Only what the code returns and its `console.log` lines go back to the agent, cut at 40,000 characters.
3. **The engine holds the connections.** The code never sees a server's address, command, key or token. Each call crosses back to the engine, which makes it through the MCP host (`McpHost.call`) as dashboards and mapped trackers do. A server turned off, removed or failing since the session began is refused at the call.
4. **Every call goes through the session's requirement**, as `mcp__<server>__<tool>`, the name it would have as a direct tool. A call runs or asks exactly as the direct tool would: Home by its tiers, a space with an approval card (an Inbox card) until you allow the tool for good. The code waits for your answer. A refusal throws into the code with the reason. Without a requirement only tools the server marks as read-only run. Time spent waiting on a card doesn't count toward the run's time limit.
5. **The code runs in a child process under the macOS sandbox.** Strukt's own Node runs a small runner (`-e`, Node builtins only), under a Seatbelt profile with no network, no writes but `/dev/null`, no other program, and file contents only from the system, Node's or the app's own folder and Homebrew's libraries. Your home folder, temp folders, volumes and Strukt's data stay closed. Inside the process the code runs in a context of its own with no `require`, `process`, timers or `eval`, and only plain strings cross into it. The context is a second line; the OS sandbox is the boundary. Where `sandbox-exec` is missing, nothing runs.
6. **Limits:** 2 minutes a run not counting waits on cards, 2 seconds for code before its first `await`, 100 tool calls a run, a 256 MB heap. Past any of them the run stops and says which.
7. **Every run is visible.** Each inner call is a call record (`mcp`, `mcp:<server>`, the tool) like a direct one, so Activity and usage are unchanged. Each run is logged under `part: code`, at warn when the sandbox didn't start, crashed or timed out. Diagnostics sample the runs: by outcome and purpose, calls (failed and refused), time, sandbox start time, waits on cards, results cut and runs at once. The summary has a Code runs section.

## Why

- The agent reads only the tools it uses, and filters lists in code instead of in its context.
- Several calls in one turn: fewer round trips, a shorter transcript.
- Keys stay in the engine. That was already true for API sources (ADR 0028), and code mode extends it to MCP servers.
- The requirement and the cards are the same, so approval rules, Always allow and Home's tiers hold whatever path a call takes.

## Consequences

- In code mode MCP servers run from the engine, outside the agent's sandbox, as servers Strukt starts for dashboards already do (ADR 0006). Their processes keep `STRUKT_PROCESS=mcp`.
- A running session keeps the mode it started with. Home and project chats start a new session when the mode changes; a space picks it up on its next session.
- The packaged app's runner is Electron's binary as Node, so the sandbox allows the whole app bundle.
- MCP resources and prompts aren't reachable from code yet. Elicitation requests from a server during a code run are not shown.
