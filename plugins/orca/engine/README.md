# Strukt Engine

Strukt's queue, work slots, memory governor and workflows with phases and requirements, on your Orca workspaces. Part of [Strukt for Orca](../../../docs/user/orca/README.md).

- **The queue:** briefs start as workspaces when memory and a work slot allow, with dependencies, sizes and per-project limits.
- **Workspaces:** every Orca workspace by project, with the phase it's in and what waits on you.
- **Workflows:** the repo's `.strukt/workflows/`, the same files Strukt for Mac reads.
- **Memory:** Strukt's governor, read with tools that come with macOS. Act on pressure is off until you turn it on.

Guide: [Strukt Engine](../../../docs/user/orca/engine.md). Access it asks for: [reference](../../../docs/user/orca/reference.md#strukt-engine).

## Develop

```bash
pnpm --filter @strukt/orca-engine build      # dist/: the worker, the Strukt panel and the board
pnpm orca:test engine                        # types, build, tests, manifest, typecheck
orca plugin dev load plugins/orca/engine     # load it into Orca as a development folder
```

| Where                               | What                                                                                        |
| ----------------------------------- | ------------------------------------------------------------------------------------------- |
| `src/worker/main.ts`                | Settings, the 3 s tick, the status bar, every panel request, commands and hooks             |
| `src/worker/engine.ts`              | The queue, followed workspaces, phases and requirements, the push check, workflows          |
| `src/worker/governor.ts`            | The host for Strukt's governor runtime: which processes are a workspace's, signals, samples |
| `src/worker/macos.ts`               | Memory, processes, signals and keep-awake from macOS tools                                  |
| `src/panels`, `src/board`, `src/ui` | The Strukt panel, the board and what they share                                             |
| `mcp/`                              | The workspace's MCP tools, the turn gate and the sub-agent gate its agents run              |

Data lives in `~/Library/Application Support/strukt-orca/engine`.
