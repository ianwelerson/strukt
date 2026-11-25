# 0006: Strukt is the MCP host; skills reach sessions as a plugin

Status: accepted on 5 November 2026 (D13)

## Decision

1. **Only servers you added in Strukt run.** Adding one shows the exact command or URL, what running it does and where it comes from; nothing runs, not even to list its tools, until you confirm (`mcp.add` takes `confirmed: true`). Agent sessions get every enabled server, and the Claude provider sets `strictMcpConfig`, so a repo's own `.mcp.json` or the user's Claude settings never start a server behind your back.
2. **Secrets stay in the Keychain.** A server's config names its secret variables or headers; the values are saved as `mcp.<server>.<NAME>` (headers as `mcp.<server>.header.<Name>`) and read only when a process or connection starts. The Keychain's secret names now allow `_` and `-`.
3. **Every MCP process carries `STRUKT_PROCESS=mcp`** (ADR 0005), both the ones agents start and the ones Strukt starts itself to list tools or serve a mapped tracker.
4. **A mapped tracker is a provider called `mcp-<server>`**, not `mcp:<server>`: work item ids are `<provider>:<key>` and the app splits them at the first colon.
5. **Mapping is proposed, then confirmed.** Name heuristics with argument templates first, then the small model; its suggestions are used only when they check against the tools' schemas. Nothing uses a mapping before you confirm it. MCP-mapped providers are Community; only built-ins with contract tests are Tested.
6. **Skills from outside a space's checkout reach Claude as a local plugin.** Global skills, and repo skills installed after the space branched, are linked from a folder under the temp directory (`strukt-skills/<hash>`) and passed as a local plugin. The agent sandbox can read it; Strukt's data folder stays closed.

## Why

- MCP servers run code from npm, PyPI or Docker with the user's access. Starting one must be a decision the user sees, and a cloned repo must not be able to make it for them.
- A space is a separate git worktree. A skill installed into the repo after the space branched isn't in its checkout, yet the acceptance asks that the next session loads it.

## Consequences

- MCP servers Strukt starts itself (to list tools, to sync a mapped tracker) run outside the agent sandbox, as the user. The connect dialog says so.
- Projects that relied on `.mcp.json` add those servers in Settings › Integrations once.
- Registry search goes to the network (`registry.modelcontextprotocol.io/v0.1`); tests use recorded responses.
