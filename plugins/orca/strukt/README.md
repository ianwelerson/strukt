# Strukt

Queue your agents' work. Each task starts in order, in its own workspace, once memory and a work slot are free. A task can wait until another is ready for review, done or merged, then build on its branch. Phases from your repo take it from plan to draft PR, each with the checks it must pass. Part of [Strukt for Orca](../../../docs/user/orca/README.md).

**Alpha.** It works end to end, and it may still change. Feedback and bug reports are welcome in the [repo's issues](https://github.com/ianwelerson/strukt/issues).

- **The queue:** briefs start as workspaces when memory and a work slot allow, with dependencies, sizes and per-project limits.
- **Workspaces:** every Orca workspace by project, with the phase it's in and what waits on you.
- **Workflows:** the repo's `.strukt/workflows/`, the same files Strukt for Mac reads.
- **Memory:** Strukt's governor, read with tools that come with macOS. It acts on memory pressure once you turn on Act on pressure.

Guide: [Strukt](../../../docs/user/orca/strukt.md). Access it asks for: [reference](../../../docs/user/orca/reference.md#strukt).

## Develop

```bash
pnpm --filter @strukt/orca-strukt build      # dist/: the worker, the Strukt panel and the board
pnpm orca:test strukt                        # types, build, tests, manifest, typecheck
orca plugin dev load plugins/orca/strukt     # load it into Orca as a development folder
```

| Where                               | What                                                                                        |
| ----------------------------------- | ------------------------------------------------------------------------------------------- |
| `src/worker/main.ts`                | Settings, the 3 s tick, the status bar, every panel request, commands and hooks             |
| `src/worker/engine.ts`              | The queue, followed workspaces, phases and requirements, the push check, workflows          |
| `src/worker/governor.ts`            | The host for Strukt's governor runtime: which processes are a workspace's, signals, samples |
| `src/worker/macos.ts`               | Memory, processes, signals and keep-awake from macOS tools                                  |
| `src/panels`, `src/board`, `src/ui` | The Strukt panel, the board and what they share                                             |
| `mcp/`                              | The workspace's MCP tools, the turn gate and the sub-agent gate its agents run              |

Data lives in `~/Library/Application Support/strukt-orca/strukt`.
