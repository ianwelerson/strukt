# Strukt for Orca

Strukt for Orca is three plugins that bring Strukt into Orca workspaces. Each one installs and updates on its own, and they work together when you have more than one.

| Plugin            | What it adds                                                                                                                       |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Strukt            | The queue with dependencies and sizes, work slots, the memory governor, and workflows with phases and requirements                 |
| Strukt Dashboards | Repo dashboards from MCP servers and HTTP APIs, Strukt's builder, Build and Change with AI, and connections with encrypted secrets |
| Strukt Editor     | VS Code for the workspace in focus, in an Orca tab, with extensions from Open VSX                                                  |

![The Strukt board in Orca: memory and work slots, workspaces waiting on you and the queue.](images/board-now.png)

Strukt for Orca is in alpha, in [Orca's plugin directory](https://orca.dev/plugins/ianwelerson/strukt) and the Strukt catalog ([Install](install.md)). Feedback is welcome in the [repo's issues](https://github.com/ianwelerson/strukt/issues).

## Guides

- [Install](install.md): load the plugins, approve their access and update them.
- [Strukt](strukt.md): the Strukt panel, the board, the queue, workflows and memory.
- [Strukt Dashboards](dashboards.md): dashboards in your repo, connections and Build with AI.
- [Strukt Editor](editor.md): VS Code in an Orca tab.
- [Shared with Strukt for Mac](shared-files.md): the `.strukt/` files both read, and what stays on each Mac.
- [Troubleshooting](troubleshooting.md): logs, data folders and starting over.
- [Reference](reference.md): every setting, command, shortcut and access, generated from the plugins.

## What stays yours

- Merging, marking a PR ready and posting are always yours.
- It types into a followed workspace's agent only between turns, to say which phase starts next. You answer the agent's questions.
- The governor writes down what it would do under memory pressure. It pauses or stops processes only after you turn on **Act on pressure**.
- Secrets stay in Orca's encrypted plugin storage, out of your repo.
