# 0014: The project page and the project chat

Status: accepted on 6 November 2026

## Decision

1. **Clicking a project opens its page.** The sidebar row (or the head of a one-project sidebar) opens the page on Overview; the chevron only folds the project's spaces; the rail's flyout gets Open. The page has Overview, Chat, Dashboards and Connections tabs.
2. **The Overview reads one procedure, `projects.overview`.** Usage comes from `usage.projectReport`: the same `calls` rows as Activity, grouped by local day and model, for 7 or 30 days. A space's calls belong to the space's project; a call without a space belongs to the project it was tagged with (`calls.project_id`). Activity's per-project row counts both, so the two always agree.
3. **Other features plug into the Overview, never the reverse.** MCP servers, dashboards, a deployment per environment and the Saved in the repo state are optional sources passed to `projectOverview.get`; until they report, the page shows empty states. The Dashboards and Connections tabs are components (`ProjectDashboards`, `ProjectConnections`) the owning features replace under the same names and props.
4. **A project chat is Home's chat with a project id.** `home_chapters` and `home_actions` gain `project_id` (`''` is Home), so each project has its own chapters, session and cards; memory is shared with Home. Its snapshot covers that project only, `start_work` resolves to it unless you name another, its tools are Home's, and its turns are recorded with purpose `project` and the project id. It works whether the Home feature is on or not.
5. **"Explore this server" is a message, not a flow.** `projectChat.explore` asks the chat to list a server's tools with `mcp_tools` and call none of them. Building dashboards from that answer comes with the dashboards steps.

## Why

- One query per page keeps the renderer simple and the numbers consistent with Activity.
- Plug-in sources let the repo config, project MCP and dashboards work land separately without the page knowing their internals.
- Reusing Home's store, cards and tools keeps "acts only after asking" true in the project chat for free.

## Consequences

- Home's store and the renderer's chat state are scoped by project; a test checks a project chat's cards never show in Home.
- The chart series colors are theme tokens (`--series-1` to `--series-4`) derived from the theme's blue, orange, purple and cyan.
