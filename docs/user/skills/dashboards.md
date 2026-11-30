# Strukt Dashboards

Strukt Dashboards turns a dashboard in your repo, `.strukt/dashboards/<id>.json`, into a private Claude artifact. The page runs Strukt's own dashboard engine and widgets, reads each source through your connectors, and refreshes while it's open. In the Claude desktop app, it installs as an app with its own window.

You don't need anything else from Strukt. In a repo that has never used it, the skill creates the `.strukt/` folder. The spec is the same file Strukt for Mac and Strukt Dashboards for Orca read ([Dashboards](../dashboards.md)), so a dashboard looks and reads the same in each.

## Publish a dashboard

Ask Claude in your repo, for example:

- "Publish the ops dashboard."
- "Make a dashboard of my Linear issues: open by state, done per week, and what I closed lately."

Claude then:

1. Finds the spec, or writes a new one with you. It shows a short plan of sources and widgets and asks before writing the file.
2. Learns each source's shape from one call of a read-only tool. It never calls a tool that writes.
3. Asks which connector reads each server in the spec, once. A server from your repo's `.strukt/mcp.json` runs on your computer and works only in the Claude desktop app.
4. Offers to add each server to `.strukt/mcp.json` by its URL, so Strukt for Mac and Strukt for Orca can read it too. That file is committed, so it asks first.
5. Checks the spec: read tools only, no secrets, a connector for each server, and values for `{{env.*}}` templates. A tool with no read-only mark needs you to confirm it only reads.
6. Builds the page and publishes it as a private artifact, then gives you the link.

Open the link in Claude and allow each connector once. The page then refreshes on the spec's refresh (5 minutes unless the spec says otherwise) while it's open. **Refresh** reads every source now.

## Change it

Ask for the change: "Add a chart of errors per day", "Drop the support queue". Claude keeps everything you didn't ask to remove, then publishes to the same link.

A changed spec file publishes to the same link too: "Publish the ops dashboard again."

## In Strukt for Mac and Strukt for Orca

Commit `.strukt/dashboards/` and `.strukt/mcp.json`, and the dashboard is there when you open the repo in Strukt for Mac or Strukt for Orca. Sign in to each server there once. A change made in either one is a change to the spec, and "Publish the ops dashboard again" brings it to the same link. It works the other way too: the skill publishes a dashboard you made in Strukt.

## On the page

- The header says when the data was fetched ("Updated 4 min ago"). A widget whose source is late says it isn't current.
- The range and filter bar works as in Strukt for Mac. Your choice is kept in this browser.
- A source that fails says why on the widgets it feeds, with one fix. When every source fails the same way, one banner says it.

| What the page says                               | What to do                                                 |
| ------------------------------------------------ | ---------------------------------------------------------- |
| Reconnect … in claude.ai Settings, Connectors    | Sign in to that connector again, then **Try again**        |
| Add … in claude.ai Settings, Connectors          | Connect it, then **Try again**                             |
| Allow this page to read …                        | **Allow**, and accept Claude's prompt                      |
| … is turned off for this page                    | **Open Permissions** and turn it on                        |
| … runs only in the Claude desktop app            | Open the page in the desktop app                           |
| … didn't answer                                  | Nothing: it tries again, and shows the last data meanwhile |
| Your organization doesn't allow this … tool here | Ask your organization's admin                              |

## Install as app

In the Claude desktop app, **Install as app** in the page's header gives the dashboard its own window and icon. It asks for no other access. Requests the app makes count toward your Claude plan, and it needs you signed in and online.

## Sources read with AI

A source whose result is plain text can be read with AI (`"read": { "from": "model" }`). On the page, Claude reads each changed result into rows, and that uses the viewer's Claude plan. Claude asks before writing such a source.

## History

A source with `keep` (like `"keep": "30d"`) keeps each refresh's rows for each viewer, privately. History grows only while the page is open.

## Sharing

You can share the artifact like any other. Each person sees their own data through their own connectors, and must have them connected. Pages stay private until you share them.

## What the skill writes in your repo

- `.strukt/dashboards/<id>.json`, the dashboard, after you agree to its plan.
- `.strukt/mcp.json`, each server's URL, after you say yes. No secrets: each person signs in.
- `.strukt/.gitignore`, when the repo has none. It keeps `.strukt/local/` out of git.

## What the skill keeps on your computer

`.strukt/local/skills/dashboards.json`, never committed:

- which connector reads each spec server,
- environment values for `{{env.<Name>.url}}`,
- the tools you confirmed only read,
- each dashboard's published link, so a republish keeps it.

## Scripts and capabilities

The skill runs four scripts with Node, and never writes the page by hand:

| Script                    | What it does                                                             |
| ------------------------- | ------------------------------------------------------------------------ |
| `scripts/check-spec.mjs`  | Checks a spec for a published page and lists what's missing              |
| `scripts/build-page.mjs`  | Writes the page with the spec, the connector map and a build stamp       |
| `scripts/local-state.mjs` | Shows and saves the connector map, env values, confirmed reads and links |
| `scripts/repo-config.mjs` | Lists and adds the spec's servers in `.strukt/mcp.json`                  |

A page declares only what it uses:

| Capability | When                     | For                                    |
| ---------- | ------------------------ | -------------------------------------- |
| `mcp`      | Always                   | Each connector, with exactly its tools |
| `desktop`  | Always                   | Install as app                         |
| `sample`   | A source is read with AI | Reading its result into rows           |
| `db`       | A source has `keep`      | Each viewer's private history          |
| `user`     | A source has `keep`      | Keeping that history per viewer        |
