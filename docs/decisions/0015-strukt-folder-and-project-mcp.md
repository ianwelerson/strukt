# 0015: One `.strukt/` per repo, space notes in `local/`, and project MCP servers

Status: accepted on 6 November 2026 (D18.1, D18.2). Changes where ADR 0012 put the project files and how ADR 0006 scopes servers.

## Decision

1. **One `.strukt/` at the root of the repo's main checkout holds every project of the repo.** The whole repo's project is `project.json`; each app of a monorepo is `apps/<app>.json` (the app folder's name), which `"extends": "../project.json"`: an app project gets the whole repo's values under its own. Workflows are `workflows/<id>.yaml` (an app's in `apps/<app>/workflows/`), MCP servers `mcp.json`, dashboards `dashboards/<id>.json`, rules `rules.md`. Files keep ADR 0012's sections (`strukt`, `editor`) and stay sorted so they diff well. Workflows stay YAML (ADR 0012); the mock's `.json` name is only a label.
2. **Everything a space writes goes under `.strukt/local/`**: the brief and notes, `ticket.md`, `evidence/`, `attachments/`. The generated `.strukt/.gitignore` is just `local/`, and the repo's exclude file gets `/.strukt/local/` plus the older note names, replacing the rules that hid all of `.strukt/` but a few files. Existing spaces move their notes into `local/` when the daemon starts and when a space is created or archived; shared names, files git tracks and links are never moved. Readers still look in `.strukt/` for spaces made before.
3. **The file wins, and changes from a pull count at once.** An older `<project folder>/.strukt/settings.json` is read until the next write moves it into the new file. Strukt keeps only a hash of each committed file (`repo_config_seen`) to say what a pull changed; new servers and dashboard calls from a pull still wait for your confirm.
4. **Saved in the repo** (Project settings) lists the files, a diff of each against HEAD, and commits only them after you confirm. The default is a new branch (`strukt/config`, then `-2`, …) made from the default branch without touching any checkout, opened as a space so its draft PR goes through the usual Review and PR steps. The other choice is the main checkout's own branch, only when nothing else changed there. Strukt never pushes from here.
5. **No runtime data in `.strukt/`.** Usage, tokens, costs, metrics, approvals, OAuth tokens, caches and dashboard values stay in Strukt's database or the Keychain. Saved in the repo refuses a file that isn't config or a JSON file with runtime keys, and `mcp.json` refuses a value that looks like a secret: secrets are named (`{ "secret": true }`) and each person enters theirs once.
6. **A project's MCP servers are defined in its repo's `.strukt/mcp.json`; the database row is this Mac's confirmation.** An entry without `projects` reaches every project of the repo (the whole repo's project and each app, shown as "From <repo> (whole repo)"); with `projects: ["web"]` only those apps. Servers added in Settings › Integrations stay app-wide. Adding a server from a project's Connections tab writes its entry (secrets only named) and confirms it here. A teammate's entry starts nothing until you confirm it ("In the repo, waiting for you"), and the row keeps a hash of the entry it confirmed: when a pull changes the entry, that server is left out of sessions until you confirm again. A project can turn any server that reaches it off for itself (`mcp_project_off`).
7. **Who gets them.** Each work session in a space gets the servers that reach its project and are on there (`agentServers(projectId)`, still with `strictMcpConfig`), and so does the project chat's session. A session without a project gets the app-wide ones only.
8. **Tools are kept whole** (`title`, `annotations`, `outputSchema`, `execution`) and resources and templates are listed when a server declares them. Annotations stay hints from a server you confirmed.
9. **OAuth for remote servers** goes through the SDK's authorization flow with PKCE and a loopback redirect. Strukt registers itself with each server (dynamic client registration), so signing in never depends on a website. A Client ID Metadata Document is used only when `STRUKT_MCP_CLIENT_METADATA_URL` names one (changed on 7 November 2026: the hosted document's domain was wrong and a server that couldn't fetch it refused the sign-in). When a server turns registration down and says it takes a client document (Railway does), Strukt signs in with its hosted one, `https://strukt.app/oauth/mcp-client.json`, instead (added on 13 November 2026). Registering stays first, so servers that allow it don't depend on the website. The client and tokens are one Keychain entry (`mcp.<server>.oauth`, base64url JSON) and the access token is kept beside it (`mcp.<server>.oauth-access`) for agent sessions, which send it as a bearer header.
10. **Recommendations per project** read the app's folder first, then the repo root; the signal table stays data, with no per-service code.

## Why

- A per-app `.strukt/` scattered config over a monorepo and gave app projects nothing to inherit; the whole-repo project is where shared MCP servers and settings belong.
- With notes and config side by side, one ignore rule could not keep notes out of git without hiding config from new clones. A `local/` folder makes the rule one line that works in any clone.
- A commit built in its own index leaves your checkout, its branch and its uncommitted work alone.

## Consequences

- App projects' settings move from `apps/<app>/.strukt/settings.json` to `.strukt/apps/<app>.json` on their next change, which shows in Saved in the repo as a new file.
- Archived spaces restore their notes into `local/`.
- Agent sessions get an OAuth server's access token as it was at their start; Strukt refreshes tokens when it connects itself, so a long session may need the server checked again.
- Home itself (outside a project chat) still gets no MCP servers in its own session; it reads them through its router tools.

## Amendment (8 November 2026, WS3)

- Point 7 holds again for Home: Home's own session gets only the app-wide servers. For a while it got every project's servers for app dashboards. App dashboards don't need them in the session: they read a project's server through the router's tools and that project.
- Sessions get a server only while it works. One that needs a sign-in, a key or a fix is left out until a check or a call succeeds.
- The limit in Consequences stays: a running session keeps the OAuth token it started with. Strukt's own calls refresh on the next call.
