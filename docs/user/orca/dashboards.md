# Strukt Dashboards

Strukt Dashboards shows your repo's dashboards inside Orca. A dashboard is a file you commit, `.strukt/dashboards/<id>.json`, the same file Strukt for Mac reads, so everyone on the project sees the same one.

![A dashboard open in Orca, with the builder.](images/dashboard-editor.png)

## The Dashboards panel

The panel lists the dashboards of the project in focus. **New dashboard** makes a file and opens it. **Build with AI** starts from what you want to see. An older `*.dashboard.json` file gets **Rename for Strukt**.

A dashboard opens in its own Orca tab and refreshes on its own.

## Building by hand

Strukt's builder runs unchanged: add a widget, set it in the inspector, test a source, drag and resize, undo and redo. Every edit is checked with Strukt's parser and saved to the file as you go. The file shows as changed in git, ready to commit.

A dashboard git already tracks is shared with everyone on the repo. **Change in a new workspace** makes a workspace on its own branch with the dashboard as you have it, and opens it there, so the change is reviewed like code.

## Connections

Data comes from the project's connections in `.strukt/mcp.json`: MCP servers (by command or URL) and HTTP APIs (bearer, header or query key, basic auth, next-page links).

- The file only names a secret. Its value goes to Orca's encrypted plugin storage, kept per project on each Mac.
- A connection that came with the repo (a clone, a pull, another branch) runs nothing and gets none of your secrets until you allow it. **Connections** shows what it runs or where it connects, and **Allow and test** allows that exact entry. When the file changes it, it waits for you again.
- **Connections** in a dashboard's tab adds, tests and removes them, and fills a secret this Mac doesn't have yet.
- A server that signs in with OAuth gets **Sign in**: the consent page opens in your browser, and its tokens are kept in Orca's encrypted plugin storage for that project, refreshed on their own. **Sign out** forgets them.

## What runs, and when

Strukt's safety rules decide which calls run:

- A tool marked destructive never runs.
- A read-only tool runs once you confirm it.
- An unmarked tool runs only after you allow that exact call.
- A tool that changes asks again.

Refreshing a dashboard calls its sources directly. It spends no AI tokens, except for a source that reads its result with AI: Claude Haiku, through the Claude CLI you're signed in to, turns the raw result into the fields the dashboard names, only when that result changed.

## Build and Change with AI

**Build with AI** (or **Change with AI** on a dashboard) starts Claude Code or Codex in the project's workspace with what you asked for. The agent uses Strukt's builder tools: it reads the catalog, surveys and samples read-only calls, then shows a plan.

![The plan: the dashboard drawn on rows sampled just now, and its exact calls.](images/ai-plan.png)

- The plan opens in a tab: the dashboard drawn on real rows, and every call it makes with calls per hour.
- **Build it** saves the file and confirms those calls. **Ask for changes** sends your note back. **Cancel** ends the build, saves nothing and closes its terminal.
- A plan that would remove something you didn't ask to remove goes back to the agent. It passes only with your own words asking for it, shown in a red Removes card.
- When the agent waits on you, the build page says so, with **Answer in terminal**.
- A build survives Orca stopping the plugin: a plan waiting on its card waits there again. **Build it** saves the plan, and **Ask for changes** goes to the agent in its terminal.
