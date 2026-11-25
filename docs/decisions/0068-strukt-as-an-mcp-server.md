# 0068: Strukt as an MCP server for outside agents

Status: accepted on 23 November 2026.

## Context

People also run agents outside Strukt, in their own terminal. Those agents can't see what Strukt's spaces are doing, and the only way to tell a space something is to switch windows. The `strukt` command could already do it, but it runs anything, with no one asked.

## Decision

1. **Off by default.** `advanced.mcpServer` turns it on. Off, every call is refused by the engine.
2. **Stdio, through the CLI.** `strukt mcp-server serve` is an MCP server on stdin and stdout. It connects to the engine over its existing socket and token, like any `strukt` command. Nothing listens on a port and no new token exists.
3. **The engine decides.** The command only forwards to two procedures, `outside.tools` and `outside.callTool` (tier `never`, so Home can't call them). The list of tools, the check of arguments and the asking live in the engine.
4. **A short list, under Home's tiers.** Outside agents get `spaces.list`, `spaces.timeline`, `spaces.listening`, `ai.timeline` and `spaces.message`. A `read` procedure answers at once. A `confirm` one puts an approval card in Needs you, naming the agent as it introduced itself, and runs only when you allow it. Nothing `never` is reachable, and nothing outside the list is either.
5. **Each call is recorded** as `outside.called` with the tool and the agent's name, never its arguments.

## Why

- Stdio through the CLI reuses the socket's permissions and the daemon's token: only your user can reach it.
- Keeping the rules in the engine means a changed or replaced CLI can't widen them.
- Starting with list, read and message covers "what is that space doing" and "tell it this" without letting an outside agent start or change work.

## Not decided here

- Starting spaces or adding briefs from outside (both are `confirm` and could join the list).
- A setting per tool, and a Connections screen that shows which agents called.
