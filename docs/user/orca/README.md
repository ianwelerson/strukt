# Strukt for Orca

Strukt for Orca is three plugins that bring Strukt into Orca workspaces. Each one installs and updates on its own, and they work together when you have more than one.

| Plugin            | What it adds                                                                                                                       |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Strukt Engine     | The queue with dependencies and sizes, work slots, the memory governor, and workflows with phases and requirements                 |
| Strukt Dashboards | Repo dashboards from MCP servers and HTTP APIs, Strukt's builder, Build and Change with AI, and connections with encrypted secrets |
| Strukt Editor     | VS Code for the workspace in focus, in an Orca tab, with extensions from Open VSX                                                  |

![The Strukt board in Orca: memory and work slots, workspaces waiting on you and the queue.](images/board-now.png)

Strukt for Orca is coming soon. Until the plugins are listed in Orca's directory, you load them from a clone of this repo ([Install](install.md)).

## Guides

- [Install](install.md): load the plugins, approve their access and update them.
- [Strukt Engine](engine.md): the Strukt panel, the board, the queue, workflows and memory.
- [Strukt Dashboards](dashboards.md): dashboards in your repo, connections and Build with AI.
- [Strukt Editor](editor.md): VS Code in an Orca tab.
- [Shared with Strukt for Mac](shared-files.md): the `.strukt/` files both read, and what stays on each Mac.
- [Troubleshooting](troubleshooting.md): logs, data folders and starting over.
- [Reference](reference.md): every setting, command, shortcut and access, generated from the plugins.

## What stays yours

- It never merges, marks a PR ready or posts for you.
- It types into a followed workspace's agent only between turns, to say which phase starts next. It never answers an agent's question for you.
- With **Act on pressure** off (the default), the governor only writes down what it would have done. It never pauses or stops a process until you turn it on.
- Secrets stay in Orca's encrypted plugin storage, never in your repo.
