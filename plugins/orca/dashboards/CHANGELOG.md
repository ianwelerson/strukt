# Changelog

What changed in each version of Strukt Dashboards for Orca, newest first. A release that asks Orca for new access says so first, since every user approves it again.

## 0.1.5

- **No publisher in the manifest.** Orca takes it from the repo's owner, so the install name stays `ianwelerson.strukt-dashboards`.
- **What it runs, on its page.** The README says what each access is for, what the plugin runs on your Mac and what it sends over the network.

## 0.1.4

- **Listed in Orca’s plugin directory.** The same plugin as 0.1.4-alpha.2, with a plain version number, which the directory needs. It’s still an alpha.

## 0.1.4-alpha.2

- **Orca’s plugin page.** An icon, a cover and screenshots, with alt text, and links to the docs and the repo.
- **Alpha, in its description.** The plugin page says it's an alpha and that feedback goes to the repo's issues.

## 0.1.4-alpha.1

- **Change with AI marks its agent as the dashboard's,** so a workspace's workflow doesn't count its turns.
- **Build with AI shows when the agent asks you something.** A question in its terminal now says so on the page, like a permission prompt did. After a restart, a session that already waits on you says so too.

## 0.1.3

- **Build with AI** names a chart by its title in its remove button and in Details, not by its id.
- **Build with AI** names suggested charts in the tool's own words (Daily metrics, Error budget).
- **Charts** space their dates so they don't overlap, and a timeline shows each date once.

## 0.1.2

- **Build with AI shows the dashboard itself.** The plan draws on rows sampled just now. Remove a chart with its ✕, add more from **More charts**, the survey's other views of your data, best first, each drawn on its own rows.
- **Other data** lists what the survey found with no chart yet, with its fields. Pick some and **Ask for charts of these** sends one request to the agent.
- **Details** holds what happened, the plan's calls and how often they run. Ask for changes opens from the header.

## 0.1.1

- **New dashboard** shows a connection as soon as you add it, and says it was added when the project had none.
- **Connections that sign in with OAuth** work for Build with AI and the builder once you sign in. Until then the message asks you to sign in, not for a secret.

## 0.1.0

The first release. It asks Orca to create workspaces, for changing a committed dashboard on its own branch.

- **Dashboards in the repo.** Strukt's `.strukt/dashboards/<id>.json`, opened in an Orca tab, refreshed on their own with no AI tokens. A source can read an unstructured result with AI (Claude Haiku through your Claude CLI), only when it changes.
- **The builder.** Strukt's builder: widgets, the inspector, test a source, drag and resize, undo and redo. A committed dashboard can change in a new workspace, reviewed like code.
- **Connections.** MCP servers and HTTP APIs from `.strukt/mcp.json`, with secrets in Orca's encrypted plugin storage, and OAuth sign-in in the browser for servers that use it. Strukt's safety rules decide which calls run.
- **Build and Change with AI.** Claude Code or Codex builds a plan with Strukt's builder tools. You see it drawn on real rows before anything is saved. A build survives the plugin restarting.
