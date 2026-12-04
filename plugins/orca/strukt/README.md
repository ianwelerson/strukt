# Strukt

Queue your agents' work. Each task starts in order, in its own workspace, once memory and a work slot are free. A task can wait until another is ready for review, done or merged, then build on its branch. Phases from your repo take it from plan to draft PR, each with the checks it must pass. Part of [Strukt for Orca](https://docs.strukt.app/orca).

**Alpha.** It works end to end, and it may still change. Feedback and bug reports are welcome in the [repo's issues](https://github.com/ianwelerson/strukt/issues).

- **The queue:** briefs start as workspaces when memory and a work slot allow, with dependencies, sizes and per-project limits.
- **Workspaces:** every Orca workspace by project, with the phase it's in and what waits on you.
- **Workflows:** the repo's `.strukt/workflows/`, the same files Strukt for Mac reads.
- **Memory:** Strukt's governor, read with tools that come with macOS. It acts on memory pressure once you turn on Act on pressure.

Guide: [Strukt](https://docs.strukt.app/orca/strukt). Every setting and command: [reference](https://docs.strukt.app/orca/reference#strukt).

## Access and what it runs

Strukt is a `trusted-worker` plugin because it reads memory and processes with macOS tools and runs your repo's checks, which a panel alone can't do. The files in `dist/` are built, unminified, from the [source in this repo](https://github.com/ianwelerson/strukt/tree/main/plugins/orca/strukt), and each release commit names the commit it was built from.

| Access               | What Strukt uses it for                                                                                                                                                                               |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `workspace:read`     | List your projects and workspaces to show them by project, and follow the phase each task is in                                                                                                       |
| `workspace:write`    | Open a workspace, or one of its files, when you click it on the board                                                                                                                                 |
| `workspace:create`   | Start a queued brief as a new workspace once memory and a work slot allow                                                                                                                             |
| `agent:read`         | Hear when an agent finishes, waits for you or fails, to move its task to the next phase                                                                                                               |
| `agent:launch`       | Start the agent for a queued task, and the agents that run a phase's checks                                                                                                                           |
| `terminal:send`      | Type a phase's next step to a workspace's agent while it is idle, press Esc to stop a turn when memory is critical and you turned on Act on pressure, and close the check agents' terminals it opened |
| `notifications:show` | Tell you when an agent asks you something or memory gets tight                                                                                                                                        |
| `settings:own`       | Keep Strukt's settings                                                                                                                                                                                |
| `secrets:own`        | Keep your Linear API key and calendar address in Orca's encrypted plugin secrets                                                                                                                      |

What the worker runs on your Mac:

- **macOS tools** to read memory and processes: `vm_stat`, `sysctl`, `ps`, `lsof` and `pmset`. `caffeinate` keeps the Mac from sleeping while an agent is working.
- **Signals to a workspace's own processes** when memory gets critical: it pauses (`SIGSTOP`) or stops (`SIGKILL`) the heaviest tool run, stops tool runs hung for 15 minutes and processes left from removed workspaces, and resumes (`SIGCONT`) what it paused. None of this happens until you turn on Act on pressure. Until then the memory view only says what it would have done.
- **Your project's checks command**, from the repo's `.strukt/` config or Strukt's settings, with `/bin/sh`. It runs in a clean checkout of the task's commit, never in the agent's files, with tokens and keys removed from its environment, and stops after 30 minutes.
- **`git`** in your workspaces: the clean checkout for checks, and a pre-push hook in each task's worktree that holds an agent's push until the checks pass.
- **The GitHub CLI** you are signed in to: `gh issue list` for the issues assigned to you, and `gh pr list` to follow a task's PR. When a task built on another branch and that one merges, a card asks first. Only after Yes it rebases the task's branch, force-pushes with a lease and moves its PR's base with `gh pr edit`.
- **Its MCP servers** in `mcp/`, which the workspace's agents run for Strukt's tools and the turn gate.

What it sends over the network: requests to Linear's API with your key, and to your calendar's address, only when you add them. GitHub goes through `gh`. Nothing else, and no telemetry.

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
