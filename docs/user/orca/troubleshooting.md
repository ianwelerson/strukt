# Troubleshooting

## Logs

`orca plugin logs strukt-engine` (or `strukt-dashboards`, `strukt-editor`) prints a plugin's recent log lines. The engine also writes what the governor did to its Memory tab.

## Data folders

Each plugin keeps its data in `~/Library/Application Support/strukt-orca/`:

| Plugin     | Folder        | What's there                                   |
| ---------- | ------------- | ---------------------------------------------- |
| Engine     | `engine/`     | The queue, followed workspaces, memory history |
| Dashboards | `dashboards/` | Cached rows and build sessions                 |
| Editor     | `editor/`     | The VS Code server and its extensions          |

Secrets are never in these folders. They're in Orca's encrypted plugin storage.

## A plugin asks to be approved again

A development folder goes back to waiting after its files change. Run `orca plugin inspect plugins/orca/engine` to see its access, and approve it again only when the list is the one you approved before.

## The agent didn't start a build

Orca starts Claude with its permissions prompt the first time. Answer it in the agent's terminal (**Answer in terminal** on the build page), and the build goes on.

## Start over

Unload the plugin, delete its data folder, then load it again. Your repo's `.strukt/` files stay as they are.
