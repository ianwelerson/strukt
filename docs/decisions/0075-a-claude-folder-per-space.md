# 0075: A Claude folder per space

Status: accepted on 29 November 2026.

## Decision

1. **A sandboxed session on the main Claude account gets its own Claude Code folder,** one per space, in Strukt's data folder (`agents/claude-spaces/<space>`), set as `CLAUDE_CONFIG_DIR`. Your `~/.claude` and `~/.claude.json` are out of the session's reach, as they already are for other accounts (D22.3).
2. **At each session start the folder gets a fresh copy** of your `CLAUDE.md`, agents, commands and skills. Nothing is copied back.
3. **Your settings, hooks, MCP servers and folder trust aren't copied.** Strukt's pinned settings apply, and a space's MCP servers come from Strukt as before.
4. **The first time, the worktree's earlier sessions are copied in,** so a space started before this change keeps resuming.
5. **Sign-in doesn't change.** A space signs in with the Connect Claude token, an API key, Bedrock or Vertex from its environment (ADR 0020).

## Why

- Claude Code writes `~/.claude.json` during every run, and the same file holds user-scope MCP servers and folder trust. An agent that could write it could plant a server your own `claude` would start outside the sandbox. Putting keys back after each turn narrows that, but a folder of its own closes it.

## Consequences

- Plugins and settings from your own `~/.claude` don't load in space sessions.
- Each space's folder is the agent's to write. What it plants there reaches only that space's later sessions, in the same sandbox.
