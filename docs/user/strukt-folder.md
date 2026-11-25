# The `.strukt/` folder

A project's configuration can live in its repo, in a `.strukt/` folder at the root of the repo. Commit it, and everyone who opens the repo in Strukt gets the same setup: settings, workflows, MCP servers and dashboards. What belongs to one person or one Mac never goes there.

## What's in it

```
.strukt/
  .gitignore            written by Strukt: ignores local/ and nothing else
  project.json          the whole repo's project settings
  apps/<app>.json       each app of a monorepo, on top of project.json
  workflows/<id>.yaml   the project's workflows (an app's in apps/<app>/workflows/)
  mcp.json              MCP server definitions, secrets only named
  dashboards/<id>.json  dashboard specs
  rules.md              project rules for agents
  icons/                a logo you picked from outside the repo
  local/                never committed
```

There is one `.strukt/` per repo, in its main checkout. In a monorepo, each app project has its own `apps/<app>.json`, which `extends` `project.json`: an app gets the whole repo's values with its own on top.

Files are sorted JSON (or YAML for workflows), so they diff well in review. Strukt writes them as you change project settings. It never commits them by itself.

### Committed: configuration only

- **`project.json` and `apps/<app>.json`**: the project itself (its `project` section: name, setup, run and check commands, environments, and the logo's path in the repo), written when you add it with **In the repo** and read when anyone adds the repo. Also the settings a project can set (the ones the [settings reference](reference/settings.md) marks “A project can set its own”), and the project's editor settings and keybindings.
- **`workflows/`**: workflows as YAML. The project config's Workflow tab edits them step by step, checked on every change. A file's name is the workflow's id in this project only. Another project's workflow with the same id stays its own, and so does an app-wide one. A file named like a built-in workflow (`free-form`, `ship-draft-pr`) is skipped. When a pull deletes a workflow's file, Strukt removes the workflow too and asks whether to make a new one from it. A file missing only for a moment, during a checkout, doesn't count.
- **`mcp.json`**: the project's MCP servers and API sources. See [MCP servers](mcp.md#servers-in-the-repo) and [API sources](dashboards.md#api-sources).
- **`dashboards/`**: dashboard specs. See [Dashboards](dashboards.md).
- **`rules.md`**: rules every agent in the project follows. Agents can't change it.
- **`icons/`**: a logo you picked from outside the repo, copied in. A logo already in the repo stays where it is, and only its path is saved.

### Local: `.strukt/local/`

Everything a space writes goes under `.strukt/local/`: the brief and notes, plans, `ticket.md` (the offline ticket copy), `evidence/` and `attachments/`. The generated `.strukt/.gitignore` keeps `local/` out of git, and Strukt adds the same rule to the repo's exclude file, so it works in a clone that has never run Strukt.

### Never in the folder

Secrets, OAuth tokens, usage, tokens, costs, call logs, dashboard values and history, approvals and caches stay in Strukt's database or your Keychain. They are never in `.strukt/` and never committed.

A secret in `mcp.json` is only named, like `"SERVICE_API_KEY": { "secret": true }`. Each person enters their own value once, and it goes to their Keychain.

## Saved in the repo

**Project config › Saved in the repo** shows the folder file by file:

- each file's state: **In the repo**, **New**, **Changed**, **Deleted**, **Committed**, **In the config space** or **Changed by a pull**,
- **View** on a file, which opens it in a dialog with up to three tabs:
  - **What it holds**: MCP servers and API sources (with the secrets they name), a dashboard's calls, a workflow's phases, environments, commands and settings. A part you change in Strukt has a button to its screen, like **Edit in Connections** or **Edit in Environments**.
  - **File**: the file with line numbers. **Copy file** copies it.
  - **Changes on this Mac**: the diff against the repo, for a file that changed here.
- what's **Kept on this Mac only**: secrets (in the Keychain, only named in the repo), usage, costs and dashboard values (in Strukt's database), and approvals (which servers and dashboard calls you confirmed on this Mac).

## The config space

Changes to `.strukt/` collect in one space per repo, its **config space**. You commit them there and open a draft PR like any space. Strukt never commits or pushes them by itself.

Every place that shares config with the repo has the same button:

- **Add to the config space** when the repo has one open. The changed files are copied into it, not committed. A file deleted on this Mac is deleted there too.
- **Start a config space** when it doesn't. A space called **Project config** starts on its own branch (`strukt/config` by default) with the files and a brief that says what it is for.

A confirm lists the files and where they go first. You find the button in **Saved in the repo** (all changes), on a project dashboard you changed (its file only), on the card for a change to a team's dashboard, and when you add a project with its config in the repo.

Settings saved in the repo say where their files are, with a link in place: the logo in **Repository**, **Where it is saved** in **Manage** (all changes), and a project's **Connections** after a change to `mcp.json`. **Add to the config space** (or **Start a config space**) while the config space doesn't have them. Once it does, the line names it and its PR, with **Open the space**.

**Saved in the repo** shows the config space: each file waiting there, **Not committed** or **Committed**, and **Open the space**. A file changed in both the config space and on this Mac is named, and left as it is until you add this Mac's version or edit it in the space.

While the config space is open, Strukt watches its `.strukt/`. A change made there, by hand or by its agent, is copied to this Mac's checkout when that file has no other change here, and Dashboards, Connections, project settings and Saved in the repo show it at once.

A space Strukt opened for the config before (on a `strukt/config` branch) is the config space as it is. Another open space whose only changes are in `.strukt/` is offered as **Use as the config space**, and becomes it once you confirm. Once the config space is merged or archived, the next change starts a new one. Config branches nothing needs any more (no space uses them and their commits are in the default branch) are deleted with their clean worktrees, so they don't pile up.

`.strukt/local/` and anything ignored stay out. A file that isn't config, or a JSON file holding runtime values, is refused.

## When a pull changes it

The file wins: a teammate's change counts as soon as a pull brings it. Saved in the repo says which files a pull changed. New MCP servers and new dashboard calls from a pull still wait for you to confirm them on your Mac, and a server whose entry changed is left out of sessions until you confirm it again.

## When the repo isn't on this Mac

A project whose repo isn't on this Mac keeps its settings in Strukt's database until it is.
