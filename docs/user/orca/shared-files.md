# Shared with Strukt for Mac

The plugins read and write Strukt's own `.strukt/` layout with Strukt's own parsers. Someone on Orca and someone on the Mac app see the same workflows, dashboards and connections.

| What                               | Where in the repo                                          | Shared                                    |
| ---------------------------------- | ---------------------------------------------------------- | ----------------------------------------- |
| Workflows and their phases         | `.strukt/workflows/<id>.yaml`                              | The same file                             |
| The workflow new workspaces follow | `.strukt/project.json`, `strukt["workflow.default"]`       | The same key                              |
| A project's own limit              | `.strukt/project.json`, `strukt["queue.slots.perProject"]` | The same key                              |
| Sub-agents at once                 | `.strukt/project.json`, `strukt["ai.subAgents"]`           | The same key                              |
| The checks command                 | `.strukt/project.json`, `project.commands.checks`          | The same key                              |
| Dashboards                         | `.strukt/dashboards/<id>.json`                             | The same file                             |
| Connections (MCP servers, APIs)    | `.strukt/mcp.json`, secrets only named                     | The same file, each Mac keeps its secrets |
| What stays out of git              | `.strukt/.gitignore` with `local/`                         | Strukt's file                             |

## What stays on each Mac

The queue, work slots and memory levels belong to each Mac on purpose: they're about that Mac's memory. Secret values stay in Orca's encrypted plugin storage on Orca, and in the macOS Keychain on the Mac app.

The engine also writes small openers in `.strukt/local/` (so Orca opens the board and dashboards in a tab), which git never sees, and a pre-push hook in each followed worktree.
